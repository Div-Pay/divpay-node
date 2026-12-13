import { createHmac, timingSafeEqual } from 'node:crypto';
import { DivPayError } from './errors';
import type { WebhookEvent } from './types';

/** The raw request body, exactly as it arrived. Never a re-encoded object. */
export type RawBody = string | Buffer | Uint8Array;

/** The name of the header that carries the signature. Node lower-cases header names. */
export const SIGNATURE_HEADER = 'divpay-signature';

/** How far the signed time `t` may be from now, in seconds, by default. */
export const DEFAULT_WEBHOOK_TOLERANCE_S = 300;

/**
 * What to pass as the signature: the `DivPay-Signature` header value, or the
 * whole headers object of the request (`req.headers`), from which it is read.
 */
export type SignatureInput =
  | string
  | string[]
  | undefined
  | null
  | Record<string, string | string[] | undefined>;

/**
 * True when `signature` is a `DivPay-Signature` DivPay would have sent for this
 * body and secret, and its signed time `t` is within `toleranceSeconds` of now.
 *
 * The header looks like `t=1764598329,v1=5257a8…`. Each `v1` is the hex
 * HMAC-SHA256 of `"<t>.<raw body>"` keyed with your endpoint secret
 * (`whsec_…`). Right after you roll the secret DivPay adds a second `v1`
 * signed with the old one; a match with either is accepted.
 *
 * Pass the body exactly as it arrived (Express: `express.raw({ type:
 * 'application/json' })`). Parsing and re-encoding the JSON changes the bytes
 * and the signature will not match.
 *
 * `toleranceSeconds` (default 300): `t` is signed with the body and set
 * freshly on every delivery attempt, retries included, so an older `t` is a
 * replay of a captured delivery. `0` or `null` turns the age check off (for a
 * recorded body in a test).
 */
export function verifyWebhook(
  rawBody: RawBody,
  signature: SignatureInput,
  secret: string,
  toleranceSeconds: number | null = DEFAULT_WEBHOOK_TOLERANCE_S,
): boolean {
  requireSecret(secret);
  requireTolerance(toleranceSeconds);
  const header = headerValue(signature);
  if (!header) return false;

  const parsed = parseSignatureHeader(header);
  if (!parsed) return false;
  if (!isFresh(parsed.t, toleranceSeconds)) return false;

  const signed = Buffer.concat([Buffer.from(`${parsed.t}.`, 'utf8'), toBuffer(rawBody)]);
  const expected = Buffer.from(createHmac('sha256', secret).update(signed).digest('hex'), 'utf8');
  // timingSafeEqual throws on a length mismatch, so the length is checked first.
  // The length of a signature is not a secret.
  return parsed.v1.some((given) => {
    const a = Buffer.from(given, 'utf8');
    return a.length === expected.length && timingSafeEqual(a, expected);
  });
}

/**
 * Verifies the signature and its age, and returns the event, or throws a
 * `DivPayError`:
 *
 * - `invalid_signature`: no `DivPay-Signature`, a wrong one, or one whose
 *   signed time is further than `toleranceSeconds` from now. Answer 401 and
 *   do nothing else.
 * - `invalid_json`: signed, but not a JSON event.
 *
 * Then, in your handler:
 *
 * - Ignore a repeat by `event.id` (`evt_…`), the same for every delivery of
 *   one event and for every event type.
 * - Check that the object in `event.data.object` belongs to you
 *   (`external_reference`, `amount`, `currency`) before you act on it.
 * - Answer 200 to an event type you do not handle.
 */
export function parseWebhook(
  rawBody: RawBody,
  signature: SignatureInput,
  secret: string,
  toleranceSeconds: number | null = DEFAULT_WEBHOOK_TOLERANCE_S,
): WebhookEvent {
  if (!verifyWebhook(rawBody, signature, secret, toleranceSeconds)) {
    throw new DivPayError({
      status: 0,
      code: 'invalid_signature',
      message:
        'The DivPay-Signature header does not match this body, or it is too old. Answer 401 ' +
        'and do nothing else.',
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(toBuffer(rawBody).toString('utf8'));
  } catch {
    throw invalidJson('The webhook body passed the signature check but is not JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidJson('The webhook body is not a JSON object.');
  }
  const event = parsed as Partial<WebhookEvent>;
  if (
    typeof event.id !== 'string' ||
    typeof event.type !== 'string' ||
    event.data === null ||
    typeof event.data !== 'object' ||
    typeof (event.data as { object?: unknown }).object !== 'object'
  ) {
    throw invalidJson(
      'The webhook body is not a DivPay event (id, type, data.object). If your endpoint was ' +
        'carried over from before webhook endpoints, add a new endpoint on the Developers page.',
    );
  }
  return event as WebhookEvent;
}

// --- internals -------------------------------------------------------------

interface ParsedSignature {
  t: number;
  v1: string[];
}

function parseSignatureHeader(header: string): ParsedSignature | null {
  let t = NaN;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === 't' && /^\d+$/.test(value)) t = Number(value);
    else if (key === 'v1' && value) v1.push(value);
  }
  return Number.isSafeInteger(t) && v1.length > 0 ? { t, v1 } : null;
}

function isFresh(t: number, toleranceSeconds: number | null): boolean {
  if (toleranceSeconds === null || toleranceSeconds === 0) return true;
  return Math.abs(Date.now() / 1000 - t) <= toleranceSeconds;
}

function headerValue(signature: SignatureInput): string | null {
  let value: unknown = signature;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const headers = value as Record<string, unknown>;
    const key = Object.keys(headers).find((k) => k.toLowerCase() === SIGNATURE_HEADER);
    value = key === undefined ? undefined : headers[key];
  }
  if (Array.isArray(value)) value = value[0];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function requireSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new DivPayError({
      status: 0,
      code: 'missing_webhook_secret',
      message: 'Webhook checks need the endpoint secret (whsec_…) DivPay gave you.',
    });
  }
}

function requireTolerance(toleranceSeconds: number | null): void {
  if (toleranceSeconds === null || toleranceSeconds === 0) return;
  if (typeof toleranceSeconds !== 'number' || !Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) {
    throw new DivPayError({
      status: 0,
      code: 'invalid_options',
      message:
        'toleranceSeconds must be a positive number of seconds, or 0 or null to turn the age check off.',
    });
  }
}

function invalidJson(message: string): DivPayError {
  return new DivPayError({ status: 0, code: 'invalid_json', message });
}

function toBuffer(rawBody: RawBody): Buffer {
  if (typeof rawBody === 'string') return Buffer.from(rawBody, 'utf8');
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody);
  throw new DivPayError({
    status: 0,
    code: 'invalid_raw_body',
    message: 'The webhook body must be the raw string, Buffer or Uint8Array as received.',
  });
}
