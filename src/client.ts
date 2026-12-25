import { DivPayError } from './errors';
import { FetchTransport, type HttpResponse, type HttpTransport } from './transport';
import type {
  CreateCheckoutParams,
  EventList,
  ListEventsParams,
  Payment,
  PaymentLink,
  CreateTerminalPaymentParams,
  PairTerminalParams,
  RefundParams,
  RefundResult,
  RechargeParams,
  RechargeResult,
  RefundTerminalPaymentParams,
  Terminal,
  TerminalList,
  TerminalPayment,
  TerminalRegistrationQr,
  TokenResponse,
  WaitForTerminalPaymentOptions,
  WebhookEvent,
} from './types';
import { USER_AGENT } from './version';
import {
  DEFAULT_WEBHOOK_TOLERANCE_S,
  parseWebhook,
  verifyWebhook,
  type RawBody,
  type SignatureInput,
} from './webhooks';

export interface DivPayClientOptions {
  /**
   * `https://pay.div-pay.com/api/v1`, for test and live keys alike: the key
   * decides the mode.
   *
   * https only. Plain http is accepted for `localhost`, `127.0.0.1` and `[::1]`
   * alone, so that a typo cannot send your API key across the network in clear.
   */
  baseUrl: string;
  /** Your merchant id, sent as the `merchant-id` header. */
  merchantId: string;
  /** Your secret API key. Server side only, from configuration, never in code. */
  apiKey: string;
  /** Per-call timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Swap the network out, in tests or behind a proxy. Default: Node's `fetch`. */
  transport?: HttpTransport;
}

/** A token is fetched again this many ms before DivPay says it runs out. */
const REFRESH_SKEW_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 30_000;
/** Used only if DivPay ever answers without `expires_in`; a token lasts an hour. */
const FALLBACK_EXPIRES_IN_S = 3600;

interface CachedToken {
  accessToken: string;
  /** Epoch ms up to which the cached token is used without asking again. */
  validUntil: number;
}

/**
 * A thin client for the DivPay hosted checkout API.
 *
 * It holds the access token in memory, fetches a new one shortly before the old
 * one runs out, and on a 401 fetches one more and retries the call once.
 */
export class DivPayClient {
  // Real private fields: `console.log(client)`, `util.inspect(client)` and
  // `JSON.stringify(client)` cannot reach them, and the two methods at the
  // bottom of this class hand out a redacted view instead.
  readonly #baseUrl: string;
  readonly #merchantId: string;
  readonly #apiKey: string;
  readonly #timeoutMs: number;
  readonly #transport: HttpTransport;

  #cached?: CachedToken;
  #pending?: Promise<string>;

  constructor(options: DivPayClientOptions) {
    if (!options || typeof options !== 'object') {
      throw new DivPayError({
        status: 0,
        code: 'invalid_options',
        message: 'new DivPayClient needs an options object with baseUrl, merchantId and apiKey.',
      });
    }
    this.#baseUrl = requireSecureBaseUrl(options.baseUrl);
    this.#merchantId = requireText(options.merchantId, 'merchantId');
    this.#apiKey = requireText(options.apiKey, 'apiKey');
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#transport = options.transport ?? new FetchTransport();

    if (!Number.isFinite(this.#timeoutMs) || this.#timeoutMs <= 0) {
      throw new DivPayError({
        status: 0,
        code: 'invalid_options',
        message: 'timeoutMs must be a positive number of milliseconds.',
      });
    }
  }

  /**
   * Creates a payment link. Send the payer to the `pay_url` that comes back, and
   * mark the order paid only from the webhook or from `getCheckout`.
   *
   * `idempotency_key` is required. This SDK will not invent one: a key it made up
   * would be different on every retry, which is exactly when the key has to be
   * the same.
   */
  async createCheckout(params: CreateCheckoutParams): Promise<PaymentLink> {
    if (!params || typeof params !== 'object') {
      throw new DivPayError({
        status: 0,
        code: 'invalid_request',
        message: 'createCheckout needs the payment fields as an object.',
      });
    }
    if (typeof params.idempotency_key !== 'string' || params.idempotency_key.trim() === '') {
      throw new DivPayError({
        status: 0,
        code: 'missing_idempotency_key',
        message:
          'createCheckout needs an idempotency_key of your own, derived from the order (for ' +
          'example "order-1042-pay-1"). It is what makes a retry answer with the same link ' +
          'instead of a second payable one, so this SDK will not generate one for you.',
      });
    }
    requireText(params.external_reference, 'external_reference');
    if (params.replaces_link_id !== undefined) {
      requireText(params.replaces_link_id, 'replaces_link_id');
    }
    // A link that replaces a card may charge nothing: 0 means "check the card only".
    if (!(params.replaces_link_id !== undefined && params.amount === 0)) {
      requireAmount(params.amount);
    }

    return this.call<PaymentLink>('POST', '/payment-links', params);
  }

  /** Reads a payment link, to see whether it has been paid. */
  async getCheckout(id: string): Promise<PaymentLink> {
    requireText(id, 'id');
    return this.call<PaymentLink>('GET', `/payment-links/${encodeURIComponent(id)}`);
  }

  /**
   * Charges the card a paid `save_card` link kept: one later payment of the
   * agreement the payer accepted (a month of a membership). Nobody is at a
   * browser; the answer is the result.
   *
   * - `paid`: charged.
   * - `declined`: not charged. `decline_code` says why and `retryable` whether
   *   a later attempt (another day, a NEW key) can succeed.
   * - `processing`: no answer from the card processor yet. Call again with the
   *   SAME `idempotency_key` until it is `paid` or `declined`.
   *
   * Your webhook also receives `payment.completed` or `payment.failed` for
   * the charge, with its own `external_reference` and `metadata`.
   */
  async recharge(linkId: string, params: RechargeParams): Promise<RechargeResult> {
    requireText(linkId, 'linkId');
    if (!params || typeof params !== 'object') {
      throw invalid('recharge needs the charge fields as an object.');
    }
    const key = requireIdempotencyKey(params.idempotency_key, 'recharge');
    if (key.length < 8 || key.length > 255) {
      throw invalid('recharge needs an idempotency_key of 8 to 255 characters.');
    }
    requireText(params.external_reference, 'external_reference');
    requireAmount(params.amount);
    const body: Record<string, unknown> = {
      amount: params.amount,
      idempotency_key: key,
      external_reference: params.external_reference,
    };
    if (params.metadata !== undefined) body.metadata = params.metadata;
    return this.call<RechargeResult>(
      'POST',
      `/payment-links/${encodeURIComponent(linkId)}/recharges`,
      body,
    );
  }

  /**
   * Closes a payment link so it can no longer be paid. The way to end a
   * reusable link; a single-use link can be closed the same way.
   *
   * On a PAID `save_card` link it ends the recurring agreement instead: the
   * saved card is forgotten, `card_saved` becomes false and every later
   * `recharge` is refused with 409. The payments already taken stay. Safe to
   * repeat.
   */
  async deactivateCheckout(id: string): Promise<PaymentLink> {
    requireText(id, 'id');
    return this.call<PaymentLink>('POST', `/payment-links/${encodeURIComponent(id)}/deactivate`, {});
  }

  /**
   * Reads a payment as it stands now, refunds included. `order_id` is the
   * `external_reference` of its link and `payment_link_id` the link's id, so a
   * refund or dispute event leads back to your order.
   */
  async getPayment(paymentId: string): Promise<Payment> {
    requireText(paymentId, 'paymentId');
    return this.call<Payment>('GET', `/payments/${encodeURIComponent(paymentId)}`);
  }

  /**
   * Lists the events of the last 30 days, newest first: to catch up after an
   * outage, or to reconcile. Page with `starting_after` while `has_more`.
   */
  async listEvents(params: ListEventsParams = {}): Promise<EventList> {
    const query = new URLSearchParams();
    const types = Array.isArray(params.type) ? params.type : params.type ? [params.type] : [];
    if (types.length > 0) query.set('type', types.join(','));
    if (params.limit !== undefined) {
      if (!Number.isInteger(params.limit) || params.limit < 1 || params.limit > 100) {
        throw new DivPayError({
          status: 0,
          code: 'invalid_request',
          message: 'limit must be a whole number from 1 to 100.',
        });
      }
      query.set('limit', String(params.limit));
    }
    if (params.starting_after !== undefined) {
      query.set('starting_after', requireText(params.starting_after, 'starting_after'));
    }
    const qs = query.toString();
    return this.call<EventList>('GET', `/events${qs ? `?${qs}` : ''}`);
  }

  /** Reads one event by its `evt_` id: to check a webhook before acting on it. */
  async getEvent(id: string): Promise<WebhookEvent> {
    requireText(id, 'id');
    return this.call<WebhookEvent>('GET', `/events/${encodeURIComponent(id)}`);
  }

  /**
   * Returns money on a payment, using the `payment_id` from the webhook.
   *
   * A full refund is asked for by **leaving `amount` out of `params`**. If the
   * `amount` key is there at all — even as `null` or `undefined` — it must be a
   * finite number greater than 0 with at most 2 decimals, or this throws
   * `invalid_amount` and sends nothing. A `NaN` out of your own arithmetic would
   * otherwise travel as JSON `null`, which DivPay reads as "refund everything".
   */
  async refund(paymentId: string, params: RefundParams): Promise<RefundResult> {
    requireText(paymentId, 'paymentId');
    if (!params || typeof params !== 'object') {
      throw new DivPayError({
        status: 0,
        code: 'invalid_request',
        message: 'refund needs an object with an idempotency_key.',
      });
    }
    if (typeof params.idempotency_key !== 'string' || params.idempotency_key.trim() === '') {
      throw new DivPayError({
        status: 0,
        code: 'missing_idempotency_key',
        message:
          'refund needs an idempotency_key of your own (for example "order-1042-refund-1"), so ' +
          'that a retry after a timeout cannot refund twice.',
      });
    }

    const body: Record<string, unknown> = { idempotency_key: params.idempotency_key };
    // The key being present at all is the caller saying "a partial refund of
    // this much", so it has to be a real amount. Only its absence means "all".
    if ('amount' in params) body.amount = requireAmount(params.amount);

    return this.call<RefundResult>(
      'POST',
      `/payments/${encodeURIComponent(paymentId)}/refund`,
      body,
    );
  }

  // --- card terminals -----------------------------------------------------
  //
  // Amounts on these calls are whole numbers of CENTS (2300 is $23.00), unlike
  // the payment-link calls above, which take major units (23.00).

  /**
   * Pairs a card terminal to one of your tills. `code` is the 6 digits the
   * terminal shows after "Request code" in DivPay Connect; `till_ref` is your
   * own name for the till. The terminal then shows "Waiting for payment".
   *
   * Keep the `id` that comes back: it is the `terminal_id` of every charge.
   */
  async pairTerminal(params: PairTerminalParams): Promise<Terminal> {
    if (!params || typeof params !== 'object') {
      throw invalid('pairTerminal needs an object with code and till_ref.');
    }
    if (typeof params.code !== 'string' || !/^\d{6}$/.test(params.code.trim())) {
      throw invalid('code must be the 6 digits the terminal shows, as a string.');
    }
    requireText(params.till_ref, 'till_ref');
    return this.call<Terminal>('POST', '/terminals/pair', {
      code: params.code.trim(),
      till_ref: params.till_ref,
      ...('android_package' in params ? { android_package: params.android_package } : {}),
    });
  }

  /** Your paired terminals, and whether each one is online right now. */
  async listTerminals(): Promise<TerminalList> {
    return this.call<TerminalList>('GET', '/terminals');
  }

  /**
   * Names the Android app on the terminal that may start charges there, or
   * `null` to switch that off. Only for a point of sale that runs on the
   * terminal itself; a web or desktop point of sale never needs it.
   */
  async updateTerminal(
    terminalId: string,
    params: { android_package: string | null },
  ): Promise<Terminal> {
    requireText(terminalId, 'terminalId');
    if (!params || typeof params !== 'object' || !('android_package' in params)) {
      throw invalid('updateTerminal needs { android_package }, a package name or null.');
    }
    return this.call<Terminal>('PATCH', `/terminals/${encodeURIComponent(terminalId)}`, {
      android_package: params.android_package,
    });
  }

  /** Unpairs a terminal. It goes back to its pairing screen. */
  async unpairTerminal(terminalId: string): Promise<Terminal> {
    requireText(terminalId, 'terminalId');
    return this.call<Terminal>('DELETE', `/terminals/${encodeURIComponent(terminalId)}`);
  }

  /**
   * The QR code a brand-new terminal scans at first start to register under
   * this merchant and install DivPay Connect. Show `png_data_url` in your
   * set-up screen. It carries no secret.
   */
  async getTerminalRegistrationQr(): Promise<TerminalRegistrationQr> {
    return this.call<TerminalRegistrationQr>('GET', '/terminals/registration-qr');
  }

  /**
   * Sends a charge to a terminal. The terminal shows the amount within a few
   * seconds and takes the card. The answer comes back at once with status
   * `pending`: the result arrives by webhook (`terminal_payment.succeeded`,
   * `.declined`, `.cancelled`, `.expired`), or ask with `getTerminalPayment`
   * or `waitForTerminalPayment`.
   *
   * `idempotency_key` is required and is yours to choose (for example
   * `"order-1042-card-1"`): a retry with the same key answers with the same
   * charge instead of putting a second one on the terminal.
   *
   * The tip is one of three things: leave `tip` out for no tip, send
   * `tip: { amount }` when your own screen already took it, or send
   * `tip: { prompt: true }` for the terminal to ask the customer.
   */
  async createTerminalPayment(params: CreateTerminalPaymentParams): Promise<TerminalPayment> {
    if (!params || typeof params !== 'object') {
      throw invalid('createTerminalPayment needs the charge fields as an object.');
    }
    const key = requireIdempotencyKey(params.idempotency_key, 'createTerminalPayment');
    requireText(params.terminal_id, 'terminal_id');
    requireText(params.reference, 'reference');
    requireCents(params.amount, 'amount');
    if (params.tip !== undefined) {
      if (!params.tip || typeof params.tip !== 'object') {
        throw invalid('tip must be { amount: cents } or { prompt: true }.');
      }
      if (params.tip.amount !== undefined && params.tip.prompt === true) {
        throw invalid(
          'Send tip.amount or tip.prompt, not both: the tip is taken on your screen or on the terminal.',
        );
      }
      if (params.tip.amount !== undefined) requireCents(params.tip.amount, 'tip.amount', true);
    }
    const { idempotency_key: _key, ...body } = params;
    return this.call<TerminalPayment>(
      'POST',
      '/terminal-payments',
      { currency: 'USD', ...body },
      { 'Idempotency-Key': key },
    );
  }

  /** Reads a terminal charge: its status, and the card and totals once it is paid. */
  async getTerminalPayment(id: string): Promise<TerminalPayment> {
    requireText(id, 'id');
    return this.call<TerminalPayment>('GET', `/terminal-payments/${encodeURIComponent(id)}`);
  }

  /**
   * Asks for a terminal charge until it has ended (`succeeded`, `declined`,
   * `cancelled` or `expired`) and returns it. For a server that has no webhook
   * yet. Throws `wait_timeout` if it has not ended in time; the charge itself
   * is untouched, so read it again or cancel it.
   */
  async waitForTerminalPayment(
    id: string,
    options: WaitForTerminalPaymentOptions = {},
  ): Promise<TerminalPayment> {
    requireText(id, 'id');
    const timeoutMs = options.timeoutMs ?? 180_000;
    const intervalMs = options.intervalMs ?? 1500;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isFinite(intervalMs) || intervalMs < 250) {
      throw invalid('timeoutMs must be positive and intervalMs at least 250.');
    }
    const until = Date.now() + timeoutMs;
    for (;;) {
      const payment = await this.getTerminalPayment(id);
      if (TERMINAL_PAYMENT_ENDED.has(payment.status)) return payment;
      if (Date.now() + intervalMs > until) {
        throw new DivPayError({
          status: 0,
          code: 'wait_timeout',
          message: `Terminal payment ${id} was still "${payment.status}" after ${timeoutMs} ms.`,
          body: payment,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  /**
   * Cancels a charge the card has not been presented for yet. Once the card
   * is being read DivPay answers 409 `not_cancellable`: wait for the result.
   */
  async cancelTerminalPayment(id: string): Promise<TerminalPayment> {
    requireText(id, 'id');
    return this.call<TerminalPayment>(
      'POST',
      `/terminal-payments/${encodeURIComponent(id)}/cancel`,
      {},
    );
  }

  /**
   * Returns money on a paid terminal charge. Leave `amount` out for all that
   * is left; send cents for a part. `idempotency_key` is required, so a retry
   * cannot refund twice.
   *
   * `refund_type` chooses the part: `order_only` leaves the tip with the
   * staff, `tip_only` leaves the order paid, `custom` takes `amount` in all
   * with `tip_amount` of it from the tip. A part the charge cannot give is
   * refused by DivPay with 422 (`tip_over_refund`, `order_over_refund`…), and
   * the error's `body` says what is left: `remaining_order`, `remaining_tip`.
   */
  async refundTerminalPayment(
    id: string,
    params: RefundTerminalPaymentParams,
  ): Promise<TerminalPayment> {
    requireText(id, 'id');
    if (!params || typeof params !== 'object') {
      throw invalid('refundTerminalPayment needs an object with an idempotency_key.');
    }
    const key = requireIdempotencyKey(params.idempotency_key, 'refundTerminalPayment');
    const body: Record<string, unknown> = {};
    // As with refund(): the key being present means "this much", so it must be real.
    if ('amount' in params) body.amount = requireCents(params.amount, 'amount');
    if (params.refund_type !== undefined) {
      if (!TERMINAL_REFUND_TYPES.has(params.refund_type)) {
        throw invalid('refund_type must be full, order_only, tip_only or custom.');
      }
      body.refund_type = params.refund_type;
    }
    if ('tip_amount' in params) {
      body.tip_amount = requireCents(params.tip_amount, 'tip_amount', true);
    }
    if (params.refund_type === 'custom' && !('amount' in params)) {
      throw invalid('A custom refund needs an amount; tip_amount says how much of it is tip.');
    }
    return this.call<TerminalPayment>(
      'POST',
      `/terminal-payments/${encodeURIComponent(id)}/refund`,
      body,
      { 'Idempotency-Key': key },
    );
  }

  /** `verifyWebhook` as a method, for code that already holds a client. */
  verifyWebhook(
    rawBody: RawBody,
    signature: SignatureInput,
    secret: string,
    toleranceSeconds: number | null = DEFAULT_WEBHOOK_TOLERANCE_S,
  ): boolean {
    return verifyWebhook(rawBody, signature, secret, toleranceSeconds);
  }

  /**
   * `parseWebhook` as a method, for code that already holds a client.
   *
   * `toleranceSeconds` (default 300) is how far the signed time `t` may be
   * from now; `0` or `null` turns that check off.
   */
  parseWebhook(
    rawBody: RawBody,
    signature: SignatureInput,
    secret: string,
    toleranceSeconds: number | null = DEFAULT_WEBHOOK_TOLERANCE_S,
  ): WebhookEvent {
    return parseWebhook(rawBody, signature, secret, toleranceSeconds);
  }

  /** Drops the cached token. The next call fetches a new one. */
  clearToken(): void {
    this.#cached = undefined;
  }

  /**
   * What `JSON.stringify(client)` sees: the addressing, never the secrets.
   *
   * The API key and the cached access token are `#private` fields, so they are
   * out of reach of `JSON.stringify`, `util.inspect` and `Object.keys` anyway;
   * this only makes the redaction visible.
   */
  toJSON(): Record<string, unknown> {
    return this.#redacted();
  }

  /** What `console.log(client)` and `util.inspect(client)` print. */
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    const view = this.#redacted();
    const fields = Object.entries(view)
      .map(([key, value]) => `${key}: ${typeof value === 'string' ? `'${value}'` : String(value)}`)
      .join(', ');
    return `DivPayClient { ${fields} }`;
  }

  // --- internals ---------------------------------------------------------

  #redacted(): Record<string, unknown> {
    return {
      baseUrl: this.#baseUrl,
      merchantId: this.#merchantId,
      timeoutMs: this.#timeoutMs,
      apiKey: '[redacted]',
      accessToken: this.#cached ? '[redacted]' : null,
    };
  }

  private async call<T>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const first = await this.send(method, path, body, await this.token(), headers);
    if (first.status !== 401) return this.read<T>(first);

    // The token was refused: ask for one more and try the call again, once.
    const second = await this.send(method, path, body, await this.token(true), headers);
    return this.read<T>(second);
  }

  private send(
    method: HttpMethod,
    path: string,
    body: unknown,
    accessToken: string,
    headers: Record<string, string>,
  ): Promise<HttpResponse> {
    return this.#transport.request({
      method,
      url: `${this.#baseUrl}${path}`,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'merchant-id': this.#merchantId,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      timeoutMs: this.#timeoutMs,
    });
  }

  private async token(force = false): Promise<string> {
    if (!force) {
      if (this.#cached && Date.now() < this.#cached.validUntil) return this.#cached.accessToken;
      // A second caller waits for the fetch already under way instead of starting
      // one of its own.
      if (this.#pending) return this.#pending;
    }

    const pending = this.fetchToken();
    this.#pending = pending;
    try {
      return await pending;
    } finally {
      if (this.#pending === pending) this.#pending = undefined;
    }
  }

  private async fetchToken(): Promise<string> {
    const res = await this.#transport.request({
      method: 'POST',
      url: `${this.#baseUrl}/auth/token`,
      headers: {
        'merchant-id': this.#merchantId,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({ grant_type: 'api_key', api_key: this.#apiKey }),
      timeoutMs: this.#timeoutMs,
    });

    const token = this.read<TokenResponse>(res);
    if (typeof token.access_token !== 'string' || token.access_token === '') {
      throw new DivPayError({
        status: res.status,
        code: 'no_access_token',
        message: 'The DivPay token answer carried no access_token.',
        body: token,
      });
    }

    const lifetimeS =
      typeof token.expires_in === 'number' && Number.isFinite(token.expires_in) && token.expires_in > 0
        ? token.expires_in
        : FALLBACK_EXPIRES_IN_S;
    this.#cached = {
      accessToken: token.access_token,
      validUntil: Date.now() + Math.max(lifetimeS * 1000 - REFRESH_SKEW_MS, 0),
    };
    return token.access_token;
  }

  /** Turns an answer into the parsed body, or throws a DivPayError. */
  private read<T>(res: HttpResponse): T {
    const text = res.body ?? '';
    let parsed: unknown = undefined;
    let parsedOk = false;
    if (text.trim() !== '') {
      try {
        parsed = JSON.parse(text);
        parsedOk = true;
      } catch {
        parsedOk = false;
      }
    }

    if (res.status >= 400) {
      const record = isRecord(parsed);
      throw new DivPayError({
        status: res.status,
        message:
          (typeof record?.message === 'string' && record.message) ||
          (text.trim() !== '' ? text.slice(0, 500) : `DivPay answered ${res.status}.`),
        ...(typeof record?.code === 'string' ? { code: record.code } : {}),
        ...(typeof record?.correlation_id === 'string'
          ? { correlationId: record.correlation_id }
          : {}),
        body: parsedOk ? parsed : text,
      });
    }

    if (text.trim() === '') return undefined as T;
    if (!parsedOk) {
      throw new DivPayError({
        status: res.status,
        code: 'invalid_json',
        message: 'The DivPay answer could not be read as JSON.',
        body: text,
      });
    }
    return parsed as T;
  }
}

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** The statuses a terminal charge ends in. */
const TERMINAL_PAYMENT_ENDED = new Set(['succeeded', 'declined', 'cancelled', 'expired']);

const TERMINAL_REFUND_TYPES = new Set(['full', 'order_only', 'tip_only', 'custom']);

/** The largest terminal charge, in cents. */
const CENTS_MAX = 99_999_999;

function invalid(message: string): DivPayError {
  return new DivPayError({ status: 0, code: 'invalid_request', message });
}

function requireIdempotencyKey(value: unknown, method: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new DivPayError({
      status: 0,
      code: 'missing_idempotency_key',
      message:
        `${method} needs an idempotency_key of your own, derived from the order (for example ` +
        '"order-1042-card-1"). It is what makes a retry safe, so this SDK will not generate one.',
    });
  }
  return value;
}

/**
 * Checks an amount in cents: a whole number from 1 (or 0 where a zero is
 * meaningful) to the largest charge. 23.5 here is almost always dollars sent
 * by mistake, so it is refused before any request.
 */
function requireCents(value: unknown, name: string, allowZero = false): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < (allowZero ? 0 : 1) ||
    value > CENTS_MAX
  ) {
    throw new DivPayError({
      status: 0,
      code: 'invalid_amount',
      message:
        `${name} must be a whole number of cents (2300 for 23.00), from ${allowZero ? 0 : 1} to ` +
        `${CENTS_MAX}. Got ${describeAmount(value)}.`,
    });
  }
  return value;
}

/** The only hosts this SDK will talk to over plain http. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Checks the base URL and strips any trailing slashes.
 *
 * https only: the API key travels in the token call's body, so one `http://`
 * typo would put it on the wire in clear. Plain http is allowed for a local
 * address alone, where there is no network to listen on.
 */
function requireSecureBaseUrl(value: unknown): string {
  const text = requireText(value, 'baseUrl');

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new DivPayError({
      status: 0,
      code: 'invalid_base_url',
      message: `baseUrl must be an absolute URL, for example https://pay.div-pay.com/api/v1 (got "${text}").`,
    });
  }

  const secure =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname.toLowerCase()));
  if (!secure) {
    throw new DivPayError({
      status: 0,
      code: 'invalid_base_url',
      message:
        `baseUrl must use https (got "${url.protocol}//${url.host}"). Plain http would send your ` +
        'API key in clear text; it is accepted only for localhost, 127.0.0.1 and [::1].',
    });
  }

  return text.replace(/\/+$/, '');
}

/**
 * Checks an amount in major units: a finite number greater than 0 with at most
 * 2 decimals. `NaN` and `Infinity` are refused here, before any request, since
 * `JSON.stringify` would turn both into `null` and DivPay reads a null amount as
 * a full refund.
 */
function requireAmount(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= 0 ||
    !hasAtMostTwoDecimals(value)
  ) {
    throw new DivPayError({
      status: 0,
      code: 'invalid_amount',
      message:
        'amount must be a number greater than 0, in major units with at most 2 decimals ' +
        `(for example 49.90). Got ${describeAmount(value)}. Leave amount out entirely for a full refund.`,
    });
  }
  return value;
}

/** True when the shortest text for this number has 2 decimals or fewer. */
function hasAtMostTwoDecimals(value: number): boolean {
  // `toString` gives the shortest decimal text that reads back as this double,
  // so 49.9 is "49.9" and not "49.899999999999999". Exponent forms (1e-7,
  // 1e+21) are refused rather than guessed at.
  const text = value.toString();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return false;
  const dot = text.indexOf('.');
  return dot === -1 || text.length - dot - 1 <= 2;
}

function describeAmount(value: unknown): string {
  if (typeof value === 'number') return Number.isNaN(value) ? 'NaN' : String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  return typeof value;
}

function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new DivPayError({
      status: 0,
      code: 'invalid_options',
      message: `${name} is required and must be a non-empty string.`,
    });
  }
  return value;
}

function isRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
