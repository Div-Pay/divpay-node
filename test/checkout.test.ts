import assert from 'node:assert/strict';
import test from 'node:test';
import { DivPayClient } from '../src/client';
import { DivPayError, isRetryable } from '../src/errors';
import { FakeTransport, linkReply, options, tokenReply } from './fake-transport';

const params = {
  external_reference: 'ORDER-1042',
  idempotency_key: 'order-1042-pay-1',
  amount: 49.9,
  currency: 'USD',
  title: 'Order 1042',
  return_url: 'https://shop.example.com/checkout/complete',
  cancel_url: 'https://shop.example.com/cart',
  expires_in_minutes: 60,
  metadata: { cart_id: 'c_981' },
};

test('createCheckout posts the fields to /payment-links with both headers', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply()]);
  const client = new DivPayClient(options(transport));

  const link = await client.createCheckout(params);

  const call = transport.calls[1]!;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'https://divpay.example.test/api/v1/payment-links');
  assert.equal(call.headers['Authorization'], 'Bearer token-one');
  assert.equal(call.headers['merchant-id'], 'dp_mer_PLACEHOLDER');
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.equal(call.headers['User-Agent'], 'divpay-node/0.2.1');
  assert.deepEqual(JSON.parse(call.body!), params);

  assert.equal(link.id, 'link-0001');
  assert.equal(link.pay_url, 'https://pay.example-divpay.test/pay/link-0001');
  assert.equal(link.status, 'PENDING');
  assert.equal(link.payment_id, null);
});

test('createCheckout sends no field the caller did not give', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply()]);
  const client = new DivPayClient(options(transport));

  await client.createCheckout({
    external_reference: 'ORDER-1',
    idempotency_key: 'order-1-pay-1',
    amount: 1.5,
  });

  assert.deepEqual(Object.keys(JSON.parse(transport.calls[1]!.body!)).sort(), [
    'amount',
    'external_reference',
    'idempotency_key',
  ]);
});

test('createCheckout refuses a missing idempotency_key and sends nothing', async () => {
  const transport = new FakeTransport([]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () => client.createCheckout({ external_reference: 'ORDER-1', amount: 5 } as never),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 0);
      assert.equal(error.code, 'missing_idempotency_key');
      assert.match(error.message, /idempotency_key/);
      return true;
    },
  );
  assert.equal(transport.calls.length, 0);
});

test('createCheckout refuses a blank idempotency_key', async () => {
  const client = new DivPayClient(options(new FakeTransport([])));
  await assert.rejects(
    () => client.createCheckout({ ...params, idempotency_key: '   ' }),
    /missing_idempotency_key|idempotency_key/,
  );
});

test('createCheckout refuses a missing external_reference and a bad amount', async () => {
  const client = new DivPayClient(options(new FakeTransport([])));
  await assert.rejects(
    () => client.createCheckout({ ...params, external_reference: '' }),
    /external_reference is required/,
  );
  await assert.rejects(
    () => client.createCheckout({ ...params, amount: 'free' as never }),
    /amount must be a number/,
  );
});

test('createCheckout refuses every amount that is not a real one, and sends nothing', async () => {
  const bad: unknown[] = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    null,
    undefined,
    '49.90',
    0,
    -5,
    49.999,
    1e-7,
    {},
  ];

  for (const amount of bad) {
    const transport = new FakeTransport([]);
    const client = new DivPayClient(options(transport));
    await assert.rejects(
      () => client.createCheckout({ ...params, amount: amount as never }),
      (error: unknown) => {
        assert.ok(error instanceof DivPayError, `${String(amount)} was accepted`);
        assert.equal(error.status, 0);
        assert.equal(error.code, 'invalid_amount');
        return true;
      },
      `amount ${String(amount)} should have been refused`,
    );
    assert.equal(transport.calls.length, 0);
  }
});

test('createCheckout accepts amounts with 0, 1 or 2 decimals', async () => {
  for (const amount of [1, 0.01, 49.9, 49.99, 123456.78]) {
    const transport = new FakeTransport([tokenReply(), linkReply()]);
    const client = new DivPayClient(options(transport));
    await client.createCheckout({ ...params, amount });
    assert.equal(JSON.parse(transport.calls[1]!.body!).amount, amount);
  }
});

test('getCheckout reads the link by id', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    {
      status: 200,
      body: {
        id: 'link-0001',
        pay_url: 'https://pay.example-divpay.test/pay/link-0001',
        status: 'PAID',
        external_reference: 'ORDER-1042',
        amount: 49.9,
        currency: 'USD',
        expires_at: '2026-12-01T15:00:00.000Z',
        paid_at: '2026-12-01T14:12:08.000Z',
        payment_id: 'payment-0001',
      },
    },
  ]);
  const client = new DivPayClient(options(transport));

  const link = await client.getCheckout('link-0001');

  const call = transport.calls[1]!;
  assert.equal(call.method, 'GET');
  assert.equal(call.url, 'https://divpay.example.test/api/v1/payment-links/link-0001');
  assert.equal(call.body, undefined);
  assert.equal(link.status, 'PAID');
  assert.equal(link.payment_id, 'payment-0001');
});

test('getCheckout escapes the id into the path', async () => {
  const transport = new FakeTransport([tokenReply(), { status: 200, body: {} }]);
  const client = new DivPayClient(options(transport));

  await client.getCheckout('a/../b');

  assert.equal(transport.calls[1]!.url.endsWith('/payment-links/a%2F..%2Fb'), true);
});

test('getCheckout refuses an empty id', async () => {
  const client = new DivPayClient(options(new FakeTransport([])));
  await assert.rejects(() => client.getCheckout(''), /id is required/);
});

test('a 400 becomes a DivPayError with the status and the API message', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    {
      status: 400,
      body: {
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'amount must be a number with at most 2 decimal places',
        correlation_id: 'corr-1234',
      },
    },
  ]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () => client.createCheckout(params),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.name, 'DivPayError');
      assert.equal(error.status, 400);
      assert.equal(error.message, 'amount must be a number with at most 2 decimal places');
      assert.equal(error.code, 'VALIDATION_FAILED');
      assert.equal(error.correlationId, 'corr-1234');
      assert.equal(isRetryable(error), false);
      return true;
    },
  );
});

test('a 429 and a 500 are retryable with the same idempotency_key', async () => {
  for (const status of [429, 500]) {
    const transport = new FakeTransport([
      tokenReply(),
      { status, body: { statusCode: status, message: 'later' } },
    ]);
    const client = new DivPayClient(options(transport));
    await assert.rejects(
      () => client.createCheckout(params),
      (error: unknown) => {
        assert.ok(error instanceof DivPayError);
        assert.equal(error.status, status);
        assert.equal(isRetryable(error), true);
        return true;
      },
    );
  }
});

test('an error body that is not JSON still carries the status', async () => {
  const transport = new FakeTransport([tokenReply(), { status: 502, body: '<html>oops</html>' }]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () => client.createCheckout(params),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 502);
      assert.equal(error.body, '<html>oops</html>');
      return true;
    },
  );
});

test('a trailing slash on the baseUrl does not double up', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply()]);
  const client = new DivPayClient({
    ...options(transport),
    baseUrl: 'https://divpay.example.test/api/v1/',
  });

  await client.createCheckout(params);

  assert.equal(transport.calls[1]!.url, 'https://divpay.example.test/api/v1/payment-links');
});

test('the timeout is handed to the transport', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply()]);
  const client = new DivPayClient({ ...options(transport), timeoutMs: 1234 });

  await client.createCheckout(params);

  assert.equal(transport.calls[0]!.timeoutMs, 1234);
  assert.equal(transport.calls[1]!.timeoutMs, 1234);
});
