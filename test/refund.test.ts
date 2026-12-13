import assert from 'node:assert/strict';
import test from 'node:test';
import { DivPayClient } from '../src/client';
import { DivPayError } from '../src/errors';
import { FakeTransport, options, tokenReply } from './fake-transport';

const refundReply = {
  status: 200,
  body: {
    payment: { id: 'refund-0001', amount: 10, currency: 'USD', status: 'APPROVED' },
    original_payment: { id: 'payment-0001', amount: 49.9, currency: 'USD', status: 'REFUNDED' },
  },
};

test('refund posts amount and idempotency_key to /payments/{id}/refund', async () => {
  const transport = new FakeTransport([tokenReply(), refundReply]);
  const client = new DivPayClient(options(transport));

  const result = await client.refund('payment-0001', {
    amount: 10,
    idempotency_key: 'order-1042-refund-1',
  });

  const call = transport.calls[1]!;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'https://divpay.example.test/api/v1/payments/payment-0001/refund');
  assert.equal(call.headers['Authorization'], 'Bearer token-one');
  assert.equal(call.headers['merchant-id'], 'dp_mer_PLACEHOLDER');
  assert.deepEqual(JSON.parse(call.body!), {
    idempotency_key: 'order-1042-refund-1',
    amount: 10,
  });
  assert.deepEqual(result, refundReply.body);
});

test('refund with no amount asks for a full refund', async () => {
  const transport = new FakeTransport([tokenReply(), refundReply]);
  const client = new DivPayClient(options(transport));

  await client.refund('payment-0001', { idempotency_key: 'order-1042-refund-1' });

  assert.deepEqual(JSON.parse(transport.calls[1]!.body!), {
    idempotency_key: 'order-1042-refund-1',
  });
});

test('refund refuses a missing idempotency_key and sends nothing', async () => {
  const transport = new FakeTransport([]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () => client.refund('payment-0001', {} as never),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 0);
      assert.equal(error.code, 'missing_idempotency_key');
      return true;
    },
  );
  assert.equal(transport.calls.length, 0);
});

test('refund refuses every amount that is not a real one, and sends nothing', async () => {
  // A present-but-nonsense amount must never become a full refund: JSON.stringify
  // writes NaN and Infinity as null, and DivPay reads a null amount as "all".
  const bad: unknown[] = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    null,
    undefined,
    '10',
    '',
    0,
    -0,
    -5,
    10.001,
    0.005,
    1e-7,
    {},
    [],
    true,
  ];

  for (const amount of bad) {
    const transport = new FakeTransport([]);
    const client = new DivPayClient(options(transport));
    await assert.rejects(
      () =>
        client.refund('payment-0001', {
          amount: amount as never,
          idempotency_key: 'order-1042-refund-1',
        }),
      (error: unknown) => {
        assert.ok(error instanceof DivPayError, `${String(amount)} was accepted`);
        assert.equal(error.status, 0);
        assert.equal(error.code, 'invalid_amount');
        return true;
      },
      `amount ${String(amount)} should have been refused`,
    );
    // Nothing was sent: not even the token call.
    assert.equal(transport.calls.length, 0);
  }
});

test('refund accepts amounts with 0, 1 or 2 decimals', async () => {
  for (const amount of [10, 0.01, 49.9, 49.99, 1.5, 123456.78]) {
    const transport = new FakeTransport([tokenReply(), refundReply]);
    const client = new DivPayClient(options(transport));
    await client.refund('payment-0001', { amount, idempotency_key: 'order-1042-refund-1' });
    assert.deepEqual(JSON.parse(transport.calls[1]!.body!), {
      idempotency_key: 'order-1042-refund-1',
      amount,
    });
  }
});

test('refund refuses an empty payment id', async () => {
  const client = new DivPayClient(options(new FakeTransport([])));
  await assert.rejects(
    () => client.refund('', { idempotency_key: 'order-1042-refund-1' }),
    /paymentId is required/,
  );
});

test('refund surfaces a 404 as a DivPayError', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    { status: 404, body: { statusCode: 404, message: 'Payment not found' } },
  ]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () => client.refund('payment-nope', { idempotency_key: 'order-1042-refund-1' }),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 404);
      assert.equal(error.message, 'Payment not found');
      return true;
    },
  );
});

test('refund refreshes once and retries on a 401', async () => {
  const transport = new FakeTransport([
    tokenReply(3600, 'token-one'),
    { status: 401, body: { statusCode: 401, message: 'Token expired' } },
    tokenReply(3600, 'token-two'),
    refundReply,
  ]);
  const client = new DivPayClient(options(transport));

  await client.refund('payment-0001', { idempotency_key: 'order-1042-refund-1' });

  assert.equal(transport.calls.length, 4);
  // The retry must carry the same body, so the key cannot refund twice.
  assert.deepEqual(JSON.parse(transport.calls[3]!.body!), {
    idempotency_key: 'order-1042-refund-1',
  });
});
