import assert from 'node:assert/strict';
import test from 'node:test';
import { DivPayClient } from '../src/client';
import { DivPayError } from '../src/errors';
import { FakeTransport, linkReply, options, tokenReply } from './fake-transport';

const params = {
  external_reference: 'ORDER-1042',
  idempotency_key: 'order-1042-pay-1',
  amount: 49.9,
};

test('exchanges the API key at POST /auth/token', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply()]);
  const client = new DivPayClient(options(transport));

  await client.createCheckout(params);

  const token = transport.calls[0]!;
  assert.equal(token.method, 'POST');
  assert.equal(token.url, 'https://divpay.example.test/api/v1/auth/token');
  assert.equal(token.headers['merchant-id'], 'dp_mer_PLACEHOLDER');
  assert.equal(token.headers['Content-Type'], 'application/json');
  assert.match(token.headers['User-Agent']!, /^divpay-node\/0\.3\.0$/);
  assert.equal(token.headers['Authorization'], undefined);
  assert.deepEqual(JSON.parse(token.body!), {
    grant_type: 'api_key',
    api_key: 'sk_test_PLACEHOLDER',
  });
});

test('caches the token across calls', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply(), linkReply()]);
  const client = new DivPayClient(options(transport));

  await client.createCheckout(params);
  await client.createCheckout({ ...params, idempotency_key: 'order-1042-pay-2' });

  const tokenCalls = transport.calls.filter((c) => c.url.endsWith('/auth/token'));
  assert.equal(tokenCalls.length, 1);
});

test('fetches a new token when the old one is inside the 60 s refresh window', async () => {
  // 45 s of life is less than the 60 s skew, so the token is never reused.
  const transport = new FakeTransport([
    tokenReply(45, 'token-one'),
    linkReply(),
    tokenReply(45, 'token-two'),
    linkReply(),
  ]);
  const client = new DivPayClient(options(transport));

  await client.createCheckout(params);
  await client.createCheckout({ ...params, idempotency_key: 'order-1042-pay-2' });

  const tokenCalls = transport.calls.filter((c) => c.url.endsWith('/auth/token'));
  assert.equal(tokenCalls.length, 2);
  assert.equal(transport.calls[3]!.headers['Authorization'], 'Bearer token-two');
});

test('concurrent calls share one token fetch', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply(), linkReply()]);
  const client = new DivPayClient(options(transport));

  await Promise.all([
    client.createCheckout(params),
    client.createCheckout({ ...params, idempotency_key: 'order-1042-pay-2' }),
  ]);

  const tokenCalls = transport.calls.filter((c) => c.url.endsWith('/auth/token'));
  assert.equal(tokenCalls.length, 1);
});

test('on a 401 it refreshes once and retries the call once', async () => {
  const transport = new FakeTransport([
    tokenReply(3600, 'token-one'),
    { status: 401, body: { statusCode: 401, message: 'Token expired' } },
    tokenReply(3600, 'token-two'),
    linkReply(),
  ]);
  const client = new DivPayClient(options(transport));

  const link = await client.createCheckout(params);

  assert.equal(link.id, 'link-0001');
  assert.equal(transport.calls.length, 4);
  assert.equal(transport.calls[1]!.headers['Authorization'], 'Bearer token-one');
  assert.equal(transport.calls[3]!.headers['Authorization'], 'Bearer token-two');
});

test('a second 401 is raised, not retried again', async () => {
  const transport = new FakeTransport([
    tokenReply(3600, 'token-one'),
    { status: 401, body: { statusCode: 401, message: 'Token expired' } },
    tokenReply(3600, 'token-two'),
    { status: 401, body: { statusCode: 401, message: 'Invalid token for this merchant' } },
  ]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () => client.createCheckout(params),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 401);
      assert.equal(error.message, 'Invalid token for this merchant');
      return true;
    },
  );
  assert.equal(transport.calls.length, 4);
});

test('a failed token exchange raises the API message', async () => {
  const transport = new FakeTransport([
    { status: 401, body: { statusCode: 401, code: 'UNAUTHORIZED', message: 'Invalid API key' } },
  ]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () => client.createCheckout(params),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 401);
      assert.equal(error.message, 'Invalid API key');
      assert.equal(error.code, 'UNAUTHORIZED');
      return true;
    },
  );
});

test('a token answer with no access_token is an error', async () => {
  const transport = new FakeTransport([{ status: 200, body: { token_type: 'Bearer' } }]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(() => client.createCheckout(params), /no access_token/);
});

test('clearToken makes the next call fetch a new one', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply(), tokenReply(), linkReply()]);
  const client = new DivPayClient(options(transport));

  await client.createCheckout(params);
  client.clearToken();
  await client.createCheckout({ ...params, idempotency_key: 'order-1042-pay-2' });

  assert.equal(transport.calls.filter((c) => c.url.endsWith('/auth/token')).length, 2);
});

test('the constructor refuses empty credentials', () => {
  assert.throws(
    () => new DivPayClient({ baseUrl: '', merchantId: 'dp_mer_PLACEHOLDER', apiKey: 'sk_test_X' }),
    /baseUrl is required/,
  );
  assert.throws(
    () =>
      new DivPayClient({
        baseUrl: 'https://divpay.example.test/api/v1',
        merchantId: '  ',
        apiKey: 'sk_test_X',
      }),
    /merchantId is required/,
  );
});
