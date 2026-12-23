import assert from 'node:assert/strict';
import test from 'node:test';
import { DivPayClient } from '../src/client';
import { DivPayError } from '../src/errors';
import { FakeTransport, options, tokenReply, type Reply } from './fake-transport';

const BASE = 'https://divpay.example.test/api/v1';

const terminalReply = (over: Record<string, unknown> = {}): Reply => ({
  status: 200,
  body: {
    object: 'terminal',
    id: 'term-0001',
    till_ref: 'Front till',
    online: true,
    last_seen_at: '2026-12-23T10:00:00.000Z',
    paired_at: '2026-12-22T09:00:00.000Z',
    android_package: null,
    ...over,
  },
});

const chargeReply = (over: Record<string, unknown> = {}, status = 201): Reply => ({
  status,
  body: {
    object: 'terminal_payment',
    id: 'tp-0001',
    status: 'pending',
    terminal_id: 'term-0001',
    amount: 2000,
    amount_tip: null,
    amount_total: null,
    currency: 'USD',
    reference: 'ORDER-1042',
    ...over,
  },
});

async function refused(run: () => Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof DivPayError);
    assert.equal(error.status, 0);
    assert.equal(error.code, code);
    return true;
  });
}

test('pairTerminal posts the code and the till name', async () => {
  const transport = new FakeTransport([tokenReply(), terminalReply()]);
  const client = new DivPayClient(options(transport));

  const terminal = await client.pairTerminal({ code: ' 515623 ', till_ref: 'Front till' });

  const call = transport.calls[1]!;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, `${BASE}/terminals/pair`);
  assert.deepEqual(JSON.parse(call.body!), { code: '515623', till_ref: 'Front till' });
  assert.equal(terminal.id, 'term-0001');
});

test('pairTerminal refuses a code that is not 6 digits, and sends nothing', async () => {
  const transport = new FakeTransport([]);
  const client = new DivPayClient(options(transport));
  await refused(() => client.pairTerminal({ code: '12345', till_ref: 'x' }), 'invalid_request');
  await refused(() => client.pairTerminal({ code: 515623 as never, till_ref: 'x' }), 'invalid_request');
  assert.equal(transport.calls.length, 0);
});

test('listTerminals, updateTerminal, unpairTerminal and the registration QR use their own verbs', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    { status: 200, body: { object: 'list', data: [] } },
    terminalReply({ android_package: 'com.example.pos' }),
    terminalReply(),
    { status: 200, body: { object: 'terminal_registration_qr', payload: 'x', png_data_url: 'data:image/png;base64,AA' } },
  ]);
  const client = new DivPayClient(options(transport));

  await client.listTerminals();
  await client.updateTerminal('term-0001', { android_package: 'com.example.pos' });
  await client.unpairTerminal('term 0001');
  await client.getTerminalRegistrationQr();

  const [, list, update, unpair, qr] = transport.calls;
  assert.deepEqual([list!.method, list!.url], ['GET', `${BASE}/terminals`]);
  assert.deepEqual([update!.method, update!.url], ['PATCH', `${BASE}/terminals/term-0001`]);
  assert.deepEqual(JSON.parse(update!.body!), { android_package: 'com.example.pos' });
  assert.deepEqual([unpair!.method, unpair!.url], ['DELETE', `${BASE}/terminals/term%200001`]);
  assert.equal(unpair!.body, undefined);
  assert.deepEqual([qr!.method, qr!.url], ['GET', `${BASE}/terminals/registration-qr`]);
});

test('createTerminalPayment sends cents, the tip and the key as a header', async () => {
  const transport = new FakeTransport([tokenReply(), chargeReply()]);
  const client = new DivPayClient(options(transport));

  const charge = await client.createTerminalPayment({
    terminal_id: 'term-0001',
    amount: 2000,
    reference: 'ORDER-1042',
    idempotency_key: 'order-1042-card-1',
    tip: { amount: 300 },
  });

  const call = transport.calls[1]!;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, `${BASE}/terminal-payments`);
  assert.equal(call.headers['Idempotency-Key'], 'order-1042-card-1');
  assert.equal(call.headers['Authorization'], 'Bearer token-one');
  // The key travels in the header only, and USD is filled in.
  assert.deepEqual(JSON.parse(call.body!), {
    currency: 'USD',
    terminal_id: 'term-0001',
    amount: 2000,
    reference: 'ORDER-1042',
    tip: { amount: 300 },
  });
  assert.equal(charge.status, 'pending');
});

test('createTerminalPayment passes a tip prompt, another currency and the other fields through', async () => {
  const transport = new FakeTransport([tokenReply(), chargeReply()]);
  const client = new DivPayClient(options(transport));

  await client.createTerminalPayment({
    terminal_id: 'term-0001',
    amount: 2000,
    currency: 'CAD',
    reference: 'ORDER-1042',
    idempotency_key: 'k',
    tip: { prompt: true },
    receipt: 'partner',
    expires_in: 60,
    allow_duplicate: true,
    metadata: { table: '4' },
  });

  assert.deepEqual(JSON.parse(transport.calls[1]!.body!), {
    currency: 'CAD',
    terminal_id: 'term-0001',
    amount: 2000,
    reference: 'ORDER-1042',
    tip: { prompt: true },
    receipt: 'partner',
    expires_in: 60,
    allow_duplicate: true,
    metadata: { table: '4' },
  });
});

test('createTerminalPayment refuses what could not be right, and sends nothing', async () => {
  const transport = new FakeTransport([]);
  const client = new DivPayClient(options(transport));
  const ok = { terminal_id: 't', amount: 2000, reference: 'r', idempotency_key: 'k' };

  await refused(
    () => client.createTerminalPayment({ ...ok, idempotency_key: '' }),
    'missing_idempotency_key',
  );
  // Dollars sent by mistake.
  await refused(() => client.createTerminalPayment({ ...ok, amount: 20.5 }), 'invalid_amount');
  await refused(() => client.createTerminalPayment({ ...ok, amount: 0 }), 'invalid_amount');
  await refused(() => client.createTerminalPayment({ ...ok, amount: NaN }), 'invalid_amount');
  await refused(
    () => client.createTerminalPayment({ ...ok, tip: { amount: 3.5 } }),
    'invalid_amount',
  );
  await refused(
    () => client.createTerminalPayment({ ...ok, tip: { amount: 300, prompt: true } }),
    'invalid_request',
  );
  assert.equal(transport.calls.length, 0);
});

test('a zero tip amount is allowed: "my screen asked and the customer gave none"', async () => {
  const transport = new FakeTransport([tokenReply(), chargeReply()]);
  const client = new DivPayClient(options(transport));
  await client.createTerminalPayment({
    terminal_id: 't',
    amount: 2000,
    reference: 'r',
    idempotency_key: 'k',
    tip: { amount: 0 },
  });
  assert.deepEqual(JSON.parse(transport.calls[1]!.body!).tip, { amount: 0 });
});

test('getTerminalPayment and cancelTerminalPayment address the charge', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    chargeReply({ status: 'accepted' }, 200),
    chargeReply({ status: 'cancelled', cancelled_by: 'partner' }, 200),
  ]);
  const client = new DivPayClient(options(transport));

  assert.equal((await client.getTerminalPayment('tp-0001')).status, 'accepted');
  assert.equal((await client.cancelTerminalPayment('tp-0001')).cancelled_by, 'partner');

  assert.deepEqual(
    [transport.calls[1]!.method, transport.calls[1]!.url],
    ['GET', `${BASE}/terminal-payments/tp-0001`],
  );
  assert.deepEqual(
    [transport.calls[2]!.method, transport.calls[2]!.url],
    ['POST', `${BASE}/terminal-payments/tp-0001/cancel`],
  );
});

test('a refusal from DivPay keeps its code, such as terminal_busy', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    { status: 409, body: { code: 'terminal_busy', message: 'The terminal already has a payment in progress.' } },
  ]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () =>
      client.createTerminalPayment({
        terminal_id: 't',
        amount: 2000,
        reference: 'r',
        idempotency_key: 'k',
      }),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'terminal_busy');
      return true;
    },
  );
});

test('waitForTerminalPayment asks until the charge has ended', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    chargeReply({ status: 'accepted' }, 200),
    chargeReply({ status: 'card_reading' }, 200),
    chargeReply({ status: 'succeeded', amount_total: 2300, amount_tip: 300 }, 200),
  ]);
  const client = new DivPayClient(options(transport));

  const done = await client.waitForTerminalPayment('tp-0001', { intervalMs: 250, timeoutMs: 5000 });

  assert.equal(done.status, 'succeeded');
  assert.equal(done.amount_total, 2300);
  assert.equal(transport.calls.length, 4);
});

test('waitForTerminalPayment gives up with wait_timeout and leaves the charge alone', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    chargeReply({ status: 'accepted' }, 200),
    chargeReply({ status: 'accepted' }, 200),
    chargeReply({ status: 'accepted' }, 200),
  ]);
  const client = new DivPayClient(options(transport));

  await assert.rejects(
    () => client.waitForTerminalPayment('tp-0001', { intervalMs: 250, timeoutMs: 400 }),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.code, 'wait_timeout');
      return true;
    },
  );
  // Only reads were made: nothing was cancelled on the caller's behalf.
  assert.ok(transport.calls.slice(1).every((c) => c.method === 'GET'));
});

test('refundTerminalPayment sends cents and the key as a header; no amount means all that is left', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    chargeReply({ status: 'succeeded', amount_refunded: 500 }, 200),
    chargeReply({ status: 'succeeded', amount_refunded: 2300 }, 200),
  ]);
  const client = new DivPayClient(options(transport));

  await client.refundTerminalPayment('tp-0001', { amount: 500, idempotency_key: 'r-1' });
  await client.refundTerminalPayment('tp-0001', { idempotency_key: 'r-2' });

  const [, part, rest] = transport.calls;
  assert.equal(part!.url, `${BASE}/terminal-payments/tp-0001/refund`);
  assert.equal(part!.headers['Idempotency-Key'], 'r-1');
  assert.deepEqual(JSON.parse(part!.body!), { amount: 500 });
  assert.equal(rest!.headers['Idempotency-Key'], 'r-2');
  assert.deepEqual(JSON.parse(rest!.body!), {});
});

test('refundTerminalPayment names the part to return', async () => {
  const transport = new FakeTransport([
    tokenReply(),
    chargeReply({ status: 'succeeded' }, 200),
    chargeReply({ status: 'succeeded' }, 200),
    chargeReply({ status: 'succeeded' }, 200),
  ]);
  const client = new DivPayClient(options(transport));

  await client.refundTerminalPayment('tp-0001', { refund_type: 'tip_only', amount: 100, idempotency_key: 'r-1' });
  await client.refundTerminalPayment('tp-0001', { refund_type: 'order_only', idempotency_key: 'r-2' });
  await client.refundTerminalPayment('tp-0001', {
    refund_type: 'custom',
    amount: 700,
    tip_amount: 0,
    idempotency_key: 'r-3',
  });

  assert.deepEqual(JSON.parse(transport.calls[1]!.body!), { amount: 100, refund_type: 'tip_only' });
  assert.deepEqual(JSON.parse(transport.calls[2]!.body!), { refund_type: 'order_only' });
  assert.deepEqual(JSON.parse(transport.calls[3]!.body!), {
    amount: 700,
    refund_type: 'custom',
    tip_amount: 0,
  });
});

test('refundTerminalPayment refuses a part that could not be right, and a refusal from DivPay says what is left', async () => {
  const none = new FakeTransport([]);
  const offline = new DivPayClient(options(none));
  await refused(
    () => offline.refundTerminalPayment('tp-0001', { refund_type: 'half' as never, idempotency_key: 'k' }),
    'invalid_request',
  );
  await refused(
    () => offline.refundTerminalPayment('tp-0001', { refund_type: 'custom', tip_amount: 100, idempotency_key: 'k' }),
    'invalid_request',
  );
  await refused(
    () => offline.refundTerminalPayment('tp-0001', { amount: 500, tip_amount: 1.5, idempotency_key: 'k' }),
    'invalid_amount',
  );
  assert.equal(none.calls.length, 0);

  const transport = new FakeTransport([
    tokenReply(),
    {
      status: 422,
      body: { code: 'tip_over_refund', message: 'Only 200 of tip is left.', remaining_order: 2000, remaining_tip: 200 },
    },
  ]);
  const client = new DivPayClient(options(transport));
  await assert.rejects(
    () => client.refundTerminalPayment('tp-0001', { refund_type: 'tip_only', amount: 300, idempotency_key: 'k' }),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 422);
      assert.equal(error.code, 'tip_over_refund');
      assert.equal((error.body as { remaining_tip: number }).remaining_tip, 200);
      return true;
    },
  );
});

test('refundTerminalPayment refuses a missing key and an amount that is not cents', async () => {
  const transport = new FakeTransport([]);
  const client = new DivPayClient(options(transport));
  await refused(() => client.refundTerminalPayment('tp-0001', {} as never), 'missing_idempotency_key');
  await refused(
    () => client.refundTerminalPayment('tp-0001', { amount: 5.25, idempotency_key: 'k' }),
    'invalid_amount',
  );
  // Present but undefined is not "everything": it is a mistake.
  await refused(
    () => client.refundTerminalPayment('tp-0001', { amount: undefined, idempotency_key: 'k' }),
    'invalid_amount',
  );
  assert.equal(transport.calls.length, 0);
});
