import assert from 'node:assert/strict';
import test from 'node:test';
import { DivPayClient } from '../src/client';
import { DivPayError } from '../src/errors';
import { FakeTransport, linkReply, options, tokenReply } from './fake-transport';

const BASE = 'https://divpay.example.test/api/v1';

test('deactivateCheckout posts to /payment-links/{id}/deactivate', async () => {
  const transport = new FakeTransport([tokenReply(), linkReply({ status: 'CANCELLED' })]);
  const client = new DivPayClient(options(transport));
  const link = await client.deactivateCheckout('link 1/x');
  const call = transport.calls[1]!;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, `${BASE}/payment-links/link%201%2Fx/deactivate`);
  assert.equal(link.status, 'CANCELLED');
});

test('getPayment reads /payments/{id}', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    { status: 200, body: { id: 'payment-0001', order_id: 'ORDER-1042', payment_link_id: 'link-0001', amount: 49.9, currency: 'USD', status: 'APPROVED' } },
  ]);
  const client = new DivPayClient(options(transport));
  const payment = await client.getPayment('payment-0001');
  assert.equal(transport.calls[1]!.method, 'GET');
  assert.equal(transport.calls[1]!.url, `${BASE}/payments/payment-0001`);
  assert.equal(payment.order_id, 'ORDER-1042');
  assert.equal(payment.payment_link_id, 'link-0001');
});

test('listEvents sends the filters as a query', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    { status: 200, body: { object: 'list', data: [], has_more: false } },
    { status: 200, body: { object: 'list', data: [], has_more: false } },
  ]);
  const client = new DivPayClient(options(transport));
  await client.listEvents();
  assert.equal(transport.calls[1]!.url, `${BASE}/events`);
  const page = await client.listEvents({
    type: ['payment.refunded', 'dispute.created'],
    limit: 50,
    starting_after: 'evt_abc',
  });
  assert.equal(
    transport.calls[2]!.url,
    `${BASE}/events?type=payment.refunded%2Cdispute.created&limit=50&starting_after=evt_abc`,
  );
  assert.equal(page.has_more, false);
});

test('listEvents refuses a limit outside 1 to 100 and sends nothing', async () => {
  const transport = new FakeTransport([]);
  const client = new DivPayClient(options(transport));
  for (const limit of [0, 101, 1.5, Number.NaN]) {
    await assert.rejects(client.listEvents({ limit }), (e: unknown) => e instanceof DivPayError && e.code === 'invalid_request');
  }
  assert.equal(transport.calls.length, 0);
});

test('getEvent reads /events/{id}', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    { status: 200, body: { id: 'evt_abc', object: 'event', type: 'payment.completed', data: { object: {} } } },
  ]);
  const client = new DivPayClient(options(transport));
  const event = await client.getEvent('evt_abc');
  assert.equal(transport.calls[1]!.url, `${BASE}/events/evt_abc`);
  assert.equal(event.type, 'payment.completed');
});
