import assert from 'node:assert/strict';
import test from 'node:test';
import { DivPayClient } from '../src/client';
import { DivPayError } from '../src/errors';
import { FakeTransport, options, tokenReply } from './fake-transport';

const LINK = '5b0f6c1e-2a4d-4c7b-9f31-8d2e6a1c4b70';

test('createCheckout sends save_card and recurring_terms', async () => {
  const reply = {
    status: 201,
    body: { id: LINK, pay_url: 'https://pay.example.test/pay/x', status: 'PENDING', save_card: true },
  };
  const transport = new FakeTransport([tokenReply(), reply]);
  const client = new DivPayClient(options(transport));

  const link = await client.createCheckout({
    external_reference: 'membership-42',
    idempotency_key: 'membership-42-signup',
    amount: 120,
    save_card: true,
    recurring_terms: '$120.00 charged every month on the 25th until you cancel.',
  });

  assert.deepEqual(JSON.parse(transport.calls[1]!.body!), {
    external_reference: 'membership-42',
    idempotency_key: 'membership-42-signup',
    amount: 120,
    save_card: true,
    recurring_terms: '$120.00 charged every month on the 25th until you cancel.',
  });
  assert.equal(link.save_card, true);
});

test('recharge posts the charge to /payment-links/{id}/recharges', async () => {
  const paid = {
    status: 200,
    body: { status: 'paid', payment_id: 'payment-0002', amount: 120, currency: 'USD' },
  };
  const transport = new FakeTransport([tokenReply(), paid]);
  const client = new DivPayClient(options(transport));

  const result = await client.recharge(LINK, {
    amount: 120,
    idempotency_key: 'membership:42:2027-01-25',
    external_reference: 'membership-42-2027-01',
    metadata: { period: '2027-01' },
  });

  const call = transport.calls[1]!;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, `https://divpay.example.test/api/v1/payment-links/${LINK}/recharges`);
  assert.deepEqual(JSON.parse(call.body!), {
    amount: 120,
    idempotency_key: 'membership:42:2027-01-25',
    external_reference: 'membership-42-2027-01',
    metadata: { period: '2027-01' },
  });
  assert.deepEqual(result, paid.body);
});

test('a declined recharge is an answer, not an error, and says whether to try later', async () => {
  const declined = {
    status: 200,
    body: {
      status: 'declined',
      payment_id: 'payment-0003',
      amount: 120,
      currency: 'USD',
      message: 'Insufficient Funds',
      decline_code: 'insufficient_funds',
      retryable: true,
    },
  };
  const transport = new FakeTransport([tokenReply(), declined]);
  const client = new DivPayClient(options(transport));

  const result = await client.recharge(LINK, {
    amount: 120,
    idempotency_key: 'membership:42:2027-02-25',
    external_reference: 'membership-42-2027-02',
  });

  assert.equal(result.status, 'declined');
  if (result.status === 'declined') {
    assert.equal(result.decline_code, 'insufficient_funds');
    assert.equal(result.retryable, true);
  }
});

test('recharge refuses a missing or too short key, a bad amount and a missing reference, and sends nothing', async () => {
  const transport = new FakeTransport([]);
  const client = new DivPayClient(options(transport));
  const good = {
    amount: 120,
    idempotency_key: 'membership:42:2027-01-25',
    external_reference: 'membership-42-2027-01',
  };

  for (const bad of [
    { ...good, idempotency_key: undefined },
    { ...good, idempotency_key: 'short' },
    { ...good, amount: 0 },
    { ...good, amount: Number.NaN },
    { ...good, external_reference: '' },
  ]) {
    await assert.rejects(
      () => client.recharge(LINK, bad as never),
      (error: unknown) => error instanceof DivPayError && error.status === 0,
    );
  }
  await assert.rejects(() => client.recharge('', good), DivPayError);
  assert.equal(transport.calls.length, 0);
});

test('a link without a saved card answers 409 as a DivPayError', async () => {
  const refused = {
    status: 409,
    body: { statusCode: 409, message: 'The card of this payment link is no longer saved' },
  };
  const transport = new FakeTransport([tokenReply(), refused]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () =>
      client.recharge(LINK, {
        amount: 120,
        idempotency_key: 'membership:42:2027-03-25',
        external_reference: 'membership-42-2027-03',
      }),
    (error: unknown) => error instanceof DivPayError && error.status === 409,
  );
});

test('a link that replaces a card may charge nothing', async () => {
  const reply = {
    status: 201,
    body: { id: 'new-link', pay_url: 'https://pay.example.test/pay/y', status: 'PENDING', replaces_link_id: LINK },
  };
  const transport = new FakeTransport([tokenReply(), reply]);
  const client = new DivPayClient(options(transport));

  const link = await client.createCheckout({
    external_reference: 'membership-42-card-2',
    idempotency_key: 'membership-42-card-2',
    amount: 0,
    replaces_link_id: LINK,
  });

  assert.deepEqual(JSON.parse(transport.calls[1]!.body!), {
    external_reference: 'membership-42-card-2',
    idempotency_key: 'membership-42-card-2',
    amount: 0,
    replaces_link_id: LINK,
  });
  assert.equal(link.replaces_link_id, LINK);
});

test('an amount of 0 is still refused on any other link, and sends nothing', async () => {
  const transport = new FakeTransport([]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () =>
      client.createCheckout({
        external_reference: 'order-1',
        idempotency_key: 'order-1-pay-1',
        amount: 0,
        save_card: true,
        recurring_terms: 'Monthly.',
      }),
    (error: unknown) => error instanceof DivPayError && error.code === 'invalid_amount',
  );
  await assert.rejects(
    () =>
      client.createCheckout({
        external_reference: 'order-1',
        idempotency_key: 'order-1-pay-1',
        amount: -1,
        replaces_link_id: LINK,
      }),
    (error: unknown) => error instanceof DivPayError && error.code === 'invalid_amount',
  );
  assert.equal(transport.calls.length, 0);
});
