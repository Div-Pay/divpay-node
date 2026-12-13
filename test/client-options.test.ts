import assert from 'node:assert/strict';
import test from 'node:test';
import { inspect } from 'node:util';
import { DivPayClient } from '../src/client';
import { DivPayError } from '../src/errors';
import { FakeTransport, linkReply, options, tokenReply } from './fake-transport';

const API_KEY = 'sk_test_PLACEHOLDER_SECRET_VALUE';
const ACCESS_TOKEN = 'token-one';

const client = (over: Record<string, unknown> = {}): DivPayClient =>
  new DivPayClient({
    ...options(new FakeTransport([])),
    apiKey: API_KEY,
    ...over,
  } as never);

// --- the base URL must be https -----------------------------------------

test('the constructor refuses a plain http base URL on a public host', () => {
  const insecure = [
    'http://pay.div-pay.com/api/v1',
    'http://pay.div-pay.com/api/v1',
    'http://192.168.1.10:8080/api/v1',
    'http://localhost.attacker.example/api/v1',
    'http://127.0.0.1.attacker.example/api/v1',
    'HTTP://PAY.DIV-PAY.COM/api/v1',
  ];

  for (const baseUrl of insecure) {
    assert.throws(
      () => client({ baseUrl }),
      (error: unknown) => {
        assert.ok(error instanceof DivPayError, `${baseUrl} was accepted`);
        assert.equal(error.status, 0);
        assert.equal(error.code, 'invalid_base_url');
        assert.match(error.message, /https/);
        return true;
      },
      `${baseUrl} should have been refused`,
    );
  }
});

test('the constructor refuses a base URL that is not http(s) or not a URL at all', () => {
  for (const baseUrl of [
    'ftp://pay.div-pay.com/api/v1',
    'file:///etc/passwd',
    'pay.div-pay.com/api/v1',
    '//pay.div-pay.com/api/v1',
    'not a url at all',
  ]) {
    assert.throws(
      () => client({ baseUrl }),
      (error: unknown) => {
        assert.ok(error instanceof DivPayError, `${baseUrl} was accepted`);
        assert.equal(error.code, 'invalid_base_url');
        return true;
      },
      `${baseUrl} should have been refused`,
    );
  }
});

test('https is accepted, and http only on a local address', () => {
  for (const baseUrl of [
    'https://pay.div-pay.com/api/v1',
    'https://pay.div-pay.com/api/v1/',
    'http://localhost:3000/api/v1',
    'http://LOCALHOST:3000/api/v1',
    'http://127.0.0.1:3000/api/v1',
    'http://[::1]:3000/api/v1',
    'https://localhost:3000/api/v1',
  ]) {
    assert.ok(client({ baseUrl }) instanceof DivPayClient, `${baseUrl} was refused`);
  }
});

test('an empty base URL is still refused as a missing option', () => {
  assert.throws(() => client({ baseUrl: '' }), /baseUrl is required/);
  assert.throws(() => client({ baseUrl: '   ' }), /baseUrl is required/);
});

test('a local http base URL is used as given', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply()]);
  const local = new DivPayClient({
    ...options(transport),
    baseUrl: 'http://localhost:3000/api/v1/',
  });

  await local.createCheckout({
    external_reference: 'ORDER-1',
    idempotency_key: 'order-1-pay-1',
    amount: 1.5,
  });

  assert.equal(transport.calls[0]!.url, 'http://localhost:3000/api/v1/auth/token');
  assert.equal(transport.calls[1]!.url, 'http://localhost:3000/api/v1/payment-links');
});

// --- the key and the token do not print ---------------------------------

test('console.log, util.inspect and JSON.stringify never show the API key', async () => {
  const transport = new FakeTransport([tokenReply(3600, ACCESS_TOKEN), linkReply()]);
  const divpay = new DivPayClient({ ...options(transport), apiKey: API_KEY });

  // Once with no token yet, once with a token cached.
  const views: string[] = [];
  const collect = (): void => {
    views.push(inspect(divpay));
    views.push(inspect({ divpay }, { depth: 5 }));
    views.push(inspect([divpay], { depth: 5 }));
    views.push(JSON.stringify(divpay));
    views.push(JSON.stringify({ config: divpay }));
    views.push(String(divpay));
    views.push(`${divpay}`);
    views.push(Object.keys(divpay).join(','));
    views.push(JSON.stringify(Object.getOwnPropertyNames(divpay)));
    // What console.log itself would write.
    views.push(inspect(divpay, { showHidden: true, depth: 10, customInspect: false }));
  };

  collect();
  await divpay.createCheckout({
    external_reference: 'ORDER-1',
    idempotency_key: 'order-1-pay-1',
    amount: 1.5,
  });
  collect();

  for (const view of views) {
    assert.ok(!view.includes(API_KEY), `the API key leaked into: ${view}`);
    assert.ok(!view.includes(ACCESS_TOKEN), `the access token leaked into: ${view}`);
  }
});

test('console.log writes nothing but a redacted view of the client', () => {
  const written: string[] = [];
  const realLog = console.log;
  console.log = (...args: unknown[]): void => {
    written.push(args.map((a) => (typeof a === 'string' ? a : inspect(a))).join(' '));
  };
  try {
    console.log(client());
  } finally {
    console.log = realLog;
  }

  assert.equal(written.length, 1);
  assert.ok(!written[0]!.includes(API_KEY));
  assert.match(written[0]!, /DivPayClient \{/);
  assert.match(written[0]!, /\[redacted\]/);
});

test('the redacted view keeps the addressing, which is not secret', () => {
  const view = JSON.parse(JSON.stringify(client())) as Record<string, unknown>;

  assert.deepEqual(view, {
    baseUrl: 'https://divpay.example.test/api/v1',
    merchantId: 'dp_mer_PLACEHOLDER',
    timeoutMs: 30_000,
    apiKey: '[redacted]',
    accessToken: null,
  });
});

test('the cached token shows only as [redacted] once it exists', async () => {
  const transport = new FakeTransport([tokenReply(3600, ACCESS_TOKEN), linkReply()]);
  const divpay = new DivPayClient({ ...options(transport), apiKey: API_KEY });

  await divpay.createCheckout({
    external_reference: 'ORDER-1',
    idempotency_key: 'order-1-pay-1',
    amount: 1.5,
  });

  assert.equal((divpay.toJSON() as Record<string, unknown>).accessToken, '[redacted]');
  divpay.clearToken();
  assert.equal((divpay.toJSON() as Record<string, unknown>).accessToken, null);
});

test('the key is still the one sent to DivPay, redaction and all', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply()]);
  const divpay = new DivPayClient({ ...options(transport), apiKey: API_KEY });

  await divpay.createCheckout({
    external_reference: 'ORDER-1',
    idempotency_key: 'order-1-pay-1',
    amount: 1.5,
  });

  assert.deepEqual(JSON.parse(transport.calls[0]!.body!), {
    grant_type: 'api_key',
    api_key: API_KEY,
  });
});

test('the constructor refuses no options at all', () => {
  assert.throws(() => new DivPayClient(undefined as never), /options object/);
});
