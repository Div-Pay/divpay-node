import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DivPayClient } from '../src/client';
import { DivPayError } from '../src/errors';
import { parseWebhook, verifyWebhook } from '../src/webhooks';
import type { PaymentLinkObject } from '../src/types';
import { FakeTransport, options } from './fake-transport';

const SECRET = 'whsec_PLACEHOLDER_NOT_A_REAL_SECRET';
const OLD_SECRET = 'whsec_PLACEHOLDER_OLD_SECRET';

/** An event body exactly as DivPay sends it (api_version 2026-12-01). */
const RAW =
  '{"id":"evt_3f1c9a2e5b7d4e0a9c412d8f","object":"event","type":"payment_link.paid",' +
  '"api_version":"2026-12-01","created":1764598329,"livemode":false,' +
  '"merchant_id":"dp_mer_PLACEHOLDER","data":{"object":{"id":"link-0001",' +
  '"object":"payment_link","external_reference":"ORDER-1042","status":"PAID",' +
  '"amount":49.9,"currency":"USD","attempt_count":1,"paid_at":"2026-12-01T14:12:08.000Z",' +
  '"payment_id":"payment-0001","metadata":{"cart_id":"c_981"}}}}';

const now = (): number => Math.floor(Date.now() / 1000);

const hmac = (t: number, body: string, secret = SECRET): string =>
  createHmac('sha256', secret).update(`${t}.${body}`, 'utf8').digest('hex');

/** The DivPay-Signature header DivPay would send at time `t`. */
const sign = (body: string, t = now(), secrets: string[] = [SECRET]): string =>
  [`t=${t}`, ...secrets.map((s) => `v1=${hmac(t, body, s)}`)].join(',');

const invalid = (error: unknown): true => {
  assert.ok(error instanceof DivPayError);
  assert.equal(error.status, 0);
  assert.equal(error.code, 'invalid_signature');
  return true;
};

// --- the signature ----------------------------------------------------------

test('verifyWebhook accepts the signature DivPay sends', () => {
  assert.equal(verifyWebhook(RAW, sign(RAW), SECRET), true);
});

test('verifyWebhook takes the body as a string, Buffer or Uint8Array', () => {
  const signature = sign(RAW);
  assert.equal(verifyWebhook(Buffer.from(RAW, 'utf8'), signature, SECRET), true);
  assert.equal(verifyWebhook(new Uint8Array(Buffer.from(RAW, 'utf8')), signature, SECRET), true);
});

test('verifyWebhook reads the header out of a headers object, in any case', () => {
  assert.equal(verifyWebhook(RAW, { 'divpay-signature': sign(RAW) }, SECRET), true);
  assert.equal(verifyWebhook(RAW, { 'DivPay-Signature': sign(RAW) }, SECRET), true);
  assert.equal(verifyWebhook(RAW, { 'x-signature': 'sha256=whatever' }, SECRET), false);
  assert.equal(verifyWebhook(RAW, {}, SECRET), false);
});

test('verifyWebhook reads a header given as an array, as Node may hand it over', () => {
  assert.equal(verifyWebhook(RAW, [sign(RAW)], SECRET), true);
  assert.equal(verifyWebhook(RAW, ['nope'], SECRET), false);
});

test('verifyWebhook accepts either secret while the old one is still in its grace period', () => {
  const both = sign(RAW, now(), [SECRET, OLD_SECRET]);
  assert.equal(verifyWebhook(RAW, both, SECRET), true);
  assert.equal(verifyWebhook(RAW, both, OLD_SECRET), true);
  assert.equal(verifyWebhook(RAW, both, 'whsec_SOMEONE_ELSE'), false);
});

test('verifyWebhook rejects a wrong secret', () => {
  assert.equal(verifyWebhook(RAW, sign(RAW, now(), ['whsec_OTHER_PLACEHOLDER']), SECRET), false);
});

test('verifyWebhook rejects a changed body', () => {
  const signature = sign(RAW);
  assert.equal(verifyWebhook(RAW.replace('49.9', '0.9'), signature, SECRET), false);
});

test('verifyWebhook rejects a re-encoded body', () => {
  const reEncoded = JSON.stringify(JSON.parse(RAW), null, 2);
  assert.equal(verifyWebhook(reEncoded, sign(RAW), SECRET), false);
});

test('verifyWebhook rejects a changed time: t is signed with the body', () => {
  const t = now();
  const forged = `t=${t + 1},v1=${hmac(t, RAW)}`;
  assert.equal(verifyWebhook(RAW, forged, SECRET), false);
});

test('verifyWebhook rejects a missing, empty or malformed header', () => {
  const t = now();
  for (const bad of [
    undefined,
    null,
    '',
    'not-a-signature',
    // The old body-only scheme is not accepted.
    'sha256=' + createHmac('sha256', SECRET).update(RAW).digest('hex'),
    // A signature with no time, and a time with no signature.
    `v1=${hmac(t, RAW)}`,
    `t=${t}`,
    // A time that is not whole seconds.
    `t=${t}.5,v1=${hmac(t, RAW)}`,
    `t=abc,v1=${hmac(t, RAW)}`,
    // The right hex under another scheme name.
    `t=${t},v0=${hmac(t, RAW)}`,
  ]) {
    assert.equal(verifyWebhook(RAW, bad, SECRET), false, String(bad));
  }
});

test('verifyWebhook refuses to run without a secret', () => {
  assert.throws(() => verifyWebhook(RAW, sign(RAW), ''), /secret/);
  assert.throws(() => verifyWebhook(RAW, sign(RAW), undefined as never), /secret/);
});

// --- the replay window ------------------------------------------------------

test('a delivery inside the default 300 s window is accepted', () => {
  for (const ago of [0, 120, -120, 299]) {
    assert.equal(verifyWebhook(RAW, sign(RAW, now() - ago), SECRET), true, `ago ${ago}`);
  }
});

test('a delivery older than the tolerance, or too far ahead, is refused', () => {
  assert.equal(verifyWebhook(RAW, sign(RAW, now() - 301), SECRET), false);
  assert.equal(verifyWebhook(RAW, sign(RAW, now() - 86_400), SECRET), false);
  assert.equal(verifyWebhook(RAW, sign(RAW, now() + 900), SECRET), false);
});

test('a tolerance of its own is honoured; 0 or null turns the age check off', () => {
  const old = sign(RAW, now() - 600);
  assert.equal(verifyWebhook(RAW, old, SECRET, 300), false);
  assert.equal(verifyWebhook(RAW, old, SECRET, 900), true);
  const ancient = sign(RAW, now() - 86_400 * 30);
  assert.equal(verifyWebhook(RAW, ancient, SECRET, 0), true);
  assert.equal(verifyWebhook(RAW, ancient, SECRET, null), true);
});

test('a tolerance that is not a positive number is refused', () => {
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '300' as never]) {
    assert.throws(
      () => parseWebhook(RAW, sign(RAW), SECRET, bad),
      (error: unknown) => {
        assert.ok(error instanceof DivPayError);
        assert.equal(error.code, 'invalid_options');
        return true;
      },
    );
  }
});

// --- parseWebhook -----------------------------------------------------------

test('parseWebhook returns the event when the signature holds', () => {
  const event = parseWebhook(RAW, sign(RAW), SECRET);
  assert.equal(event.id, 'evt_3f1c9a2e5b7d4e0a9c412d8f');
  assert.equal(event.type, 'payment_link.paid');
  assert.equal(event.livemode, false);
  const link = event.data.object as PaymentLinkObject;
  assert.equal(link.object, 'payment_link');
  assert.equal(link.external_reference, 'ORDER-1042');
  assert.equal(link.amount, 49.9);
  assert.equal(link.payment_id, 'payment-0001');
  assert.deepEqual(link.metadata, { cart_id: 'c_981' });
});

test('parseWebhook takes the request headers as they are', () => {
  const event = parseWebhook(RAW, { 'divpay-signature': sign(RAW), 'x-event': 'x' }, SECRET);
  assert.equal(event.type, 'payment_link.paid');
});

test('parseWebhook throws invalid_signature on a bad or stale signature', () => {
  assert.throws(() => parseWebhook(RAW, `t=${now()},v1=deadbeef`, SECRET), invalid);
  assert.throws(() => parseWebhook(RAW, sign(RAW, now() - 3600), SECRET), invalid);
  assert.throws(() => parseWebhook(RAW, undefined, SECRET), invalid);
});

test('parseWebhook throws invalid_json when a signed body is not an event', () => {
  for (const body of [
    'this is not json',
    '[1,2,3]',
    'null',
    // The body format from before webhook endpoints.
    '{"event":"payment_link.paid","timestamp":"2026-12-01T14:12:09.000Z","idempotency_key":"k","data":{}}',
    '{"id":"evt_1","type":"payment.completed","data":{}}',
  ]) {
    assert.throws(
      () => parseWebhook(body, sign(body), SECRET),
      (error: unknown) => {
        assert.ok(error instanceof DivPayError);
        assert.equal(error.code, 'invalid_json');
        return true;
      },
      body,
    );
  }
});

test('a refund event carries the way back to the order', () => {
  const raw =
    '{"id":"evt_aaaaaaaaaaaaaaaaaaaaaaaa","object":"event","type":"payment.refunded",' +
    '"api_version":"2026-12-01","created":1764598329,"livemode":true,"merchant_id":"dp_mer_P",' +
    '"data":{"object":{"id":"payment-0001","object":"payment","order_id":"ORDER-1042",' +
    '"payment_link_id":"link-0001","amount":49.9,"currency":"USD","status":"APPROVED",' +
    '"refunded_amount":10,"refund_id":"payment-0002"}}}';
  const event = parseWebhook(raw, sign(raw), SECRET);
  assert.equal(event.type, 'payment.refunded');
  assert.equal(event.data.object.object, 'payment');
  assert.equal((event.data.object as { order_id: string }).order_id, 'ORDER-1042');
  assert.equal((event.data.object as { refunded_amount: number }).refunded_amount, 10);
});

test('the client exposes both as methods and passes the tolerance through', () => {
  const client = new DivPayClient(options(new FakeTransport([])));
  assert.equal(client.verifyWebhook(RAW, sign(RAW), SECRET), true);
  assert.equal(client.parseWebhook(RAW, sign(RAW), SECRET).id, 'evt_3f1c9a2e5b7d4e0a9c412d8f');
  const old = sign(RAW, now() - 3600);
  assert.throws(() => client.parseWebhook(RAW, old, SECRET), invalid);
  assert.equal(client.parseWebhook(RAW, old, SECRET, null).type, 'payment_link.paid');
});
