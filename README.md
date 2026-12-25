# @divpay/node

The server-side library for DivPay checkout. Node 18 or newer, no runtime
dependencies: it uses the built-in `fetch` and `crypto`.

It covers the access token, payment links (create, read, deactivate),
payments (read, refund), events (list, read) and webhook verification.

Guides: https://div-pay.com/developers · API reference: https://pay.div-pay.com/api/docs

## Install

```bash
npm install github:Div-Pay/divpay-node#v0.4.0
```

It builds itself on install (TypeScript to `dist/`).

Call DivPay from your **server** only. The API key and the webhook secret belong
in configuration, never in a browser, an app, or your source.

## Quickstart

```ts
import express from 'express';
import { DivPayClient, parseWebhook } from '@divpay/node';

const divpay = new DivPayClient({
  baseUrl: 'https://pay.div-pay.com/api/v1',   // the same for test and live keys
  merchantId: process.env.DIVPAY_MERCHANT_ID!, // dp_mer_...
  apiKey: process.env.DIVPAY_API_KEY!,         // sk_test_... or sk_live_...
});

// 1. Create the checkout from the order on your server, then send the payer there.
app.post('/checkout', async (req, res) => {
  const order = await loadOrder(req.body.orderId);       // amount comes from your order
  const link = await divpay.createCheckout({
    external_reference: order.id,
    idempotency_key: `${order.id}-pay-1`,                // required; derive it from the order
    amount: order.total,
    currency: 'USD',
    return_url: 'https://shop.example.com/checkout/complete',
    cancel_url: 'https://shop.example.com/cart',
    expires_in_minutes: 60,
  });
  await saveLinkId(order.id, link.id);
  res.redirect(303, link.pay_url);                        // 2. the payer pays on DivPay's page
});

// 3. The webhook is the proof of payment.
app.post('/webhooks/divpay', express.raw({ type: 'application/json' }), async (req, res) => {
  let event;
  try {
    // Checks the DivPay-Signature header and refuses one older than 300 s (a replay).
    event = parseWebhook(req.body, req.headers, process.env.DIVPAY_WEBHOOK_SECRET!);
  } catch {
    return res.status(401).end();
  }
  if (await alreadyHandled(event.id)) return res.status(200).end(); // evt_..., same on every retry
  if (event.type === 'payment_link.paid') {
    const link = event.data.object;
    await markOrderPaid(link.external_reference, link.payment_id, link.amount, link.currency);
  }
  res.status(200).end();                                  // answer fast; do slow work after
});

// 4. Refund later, with the payment_id from the webhook.
await divpay.refund(paymentId, { amount: 10.0, idempotency_key: `${orderId}-refund-1` });
```

## Webhooks

Add an endpoint on **Settings → Developers** in the DivPay dashboard, pick its
events, and copy its secret (`whsec_…`). Every event arrives as:

```json
{
  "id": "evt_3f1c9a2e5b7d4e0a9c412d8f",
  "object": "event",
  "type": "payment_link.paid",
  "api_version": "2026-12-01",
  "created": 1764598329,
  "livemode": true,
  "merchant_id": "dp_mer_…",
  "data": { "object": { "object": "payment_link", "external_reference": "ORDER-1042", "…": "…" } }
}
```

### The webhook is the proof of payment, not the return URL

A payer arriving on your `return_url` proves nothing: anyone can open that URL
with those query parameters. Mark an order paid only from a verified webhook,
or from `getCheckout(id)` coming back `PAID`.

### Verify the raw body

Pass the body **exactly as it arrived**. With Express that means
`express.raw({ type: 'application/json' })`; `express.json()` parses the body
and the bytes no longer match. Then check that `external_reference`, `amount`
and `currency` are what your order expects.

### What the signature is

`DivPay-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`,
keyed with the endpoint secret. Right after you roll the secret, a second `v1`
signed with the old one is added; a match with either is accepted. `t` is
signed with the body and set freshly on every delivery attempt, so
`parseWebhook` refuses a `t` more than 300 seconds from now: a captured
delivery cannot be replayed later.

### Ignore repeats by `event.id`

A delivery that does not get a 2xx within 10 seconds is retried, for about
three days. Every delivery of one event has the same `id` (`evt_…`), for every
event type. If you have handled it, answer 200 and stop.

### Which event for what

| You want to | Event | Find your order by |
|---|---|---|
| Grant what was bought | `payment_link.paid` | `data.object.external_reference`, `metadata` |
| See a refund (API or dashboard) | `payment.refunded` | `data.object.order_id` (your `external_reference`) or `payment_link_id`; `refunded_amount`, `refund_id` |
| See a chargeback | `dispute.created` / `.updated` / `.closed` | `data.object.payment_id`, then `getPayment(payment_id)` |

A link payment also sends `payment.completed` to an endpoint subscribed to it.
The two are separate events and may arrive in either order: handle one of
them. Answer 200 to any event type you do not handle; new ones may be added.

Missed something during an outage? `listEvents()` returns every event of the
last 30 days.

## API

### `new DivPayClient(options)`

| Option | Required | What it is |
|---|---|---|
| `baseUrl` | yes | `https://pay.div-pay.com/api/v1`, for test and live keys alike. **https only** |
| `merchantId` | yes | Sent as the `merchant-id` header |
| `apiKey` | yes | Exchanged for an access token |
| `timeoutMs` | no | Per-call timeout, default 30000 |
| `transport` | no | An `HttpTransport` of your own; the default uses `fetch` |

The client exchanges the API key at `POST /auth/token`, holds the token in
memory, asks for a new one about 60 s before `expires_in` runs out, and on a 401
asks for one more and retries the call once. Every call carries
`Authorization: Bearer …`, `merchant-id`, `Content-Type: application/json` and
`User-Agent: divpay-node/0.4.0`.

**`baseUrl` must be https.** The API key travels in the body of the token call,
so one `http://` typo would put it on the wire in clear text; the constructor
throws `invalid_base_url` instead. Plain http is accepted only for `localhost`,
`127.0.0.1` and `[::1]`, where there is no network to listen on.

**Redirects are never followed.** A 3xx answer becomes a `DivPayError` with
`code === 'unexpected_redirect'`, because following a 307 or 308 on the token
call would re-send your API key to whatever address the answer named. A transport
of your own must do the same.

**The key and the token do not print.** `apiKey` and the cached access token are
`#private` fields, and `console.log(client)`, `util.inspect(client)` and
`JSON.stringify(client)` all show `[redacted]` in their place. Only `baseUrl`,
`merchantId` and `timeoutMs` are shown as they are.

### `createCheckout(params) → PaymentLink`

`POST /payment-links`. Fields: `external_reference`, `idempotency_key`, `amount`
(required), and `currency`, `title`, `return_url`, `cancel_url`,
`expires_in_minutes`, `metadata`.

`amount` must be a finite number greater than 0 with at most 2 decimals, in major
units (`49.90`). `NaN`, `Infinity`, `0`, a negative number, a string and three
decimals are all refused with `code === 'invalid_amount'` before anything is
sent.

`idempotency_key` is **required**. The SDK will not make one up for you: a random
key is different on every retry, which is exactly when the key has to be the
same. Derive it from the order (`order-1042-pay-1`) and the retry after a timeout
answers with the link you already created instead of a second payable one.

### `getCheckout(id) → PaymentLink`

`GET /payment-links/{id}`. `status` is `PENDING`, `PAID`, `FAILED`, `EXPIRED` or
`CANCELLED`.

### `refund(paymentId, { amount?, idempotency_key }) → object`

`POST /payments/{id}/refund` with the `payment_id` from the webhook.
`idempotency_key` is required here too, so a retry cannot refund twice. The answer
is handed back as DivPay sent it.

**A full refund is asked for by leaving `amount` out of the object.** DivPay
reads a missing *or null* amount as "return everything", so if the `amount` key is
there at all — even as `null` or `undefined` — it must be a finite number greater
than 0 with at most 2 decimals. Anything else throws
`code === 'invalid_amount'` and nothing is sent:

```ts
await divpay.refund(paymentId, { amount: 10.0, idempotency_key: key }); // 10.00 back
await divpay.refund(paymentId, { idempotency_key: key });               // everything back
await divpay.refund(paymentId, { amount: total - paid, idempotency_key: key });
//                                       ^ NaN here throws instead of refunding it all
```

### Card terminals

For a point of sale that takes cards in person: your server sends the amount to
a DivPay terminal on the counter and gets the result back. The full guide, with
a web point of sale end to end, is at
[div-pay.com/developers/terminals](https://div-pay.com/developers/terminals/).

**Amounts on these calls are whole numbers of cents** (`2300` is $23.00), unlike
the payment-link calls above. A decimal throws `code === 'invalid_amount'` and
nothing is sent.

```ts
// Once per terminal: the 6 digits it shows after "Request code".
const terminal = await divpay.pairTerminal({ code: '515623', till_ref: 'Front till' });

// Each sale.
const charge = await divpay.createTerminalPayment({
  terminal_id: terminal.id,
  amount: 2000,                          // the order without tip, in cents
  reference: 'ORDER-1042',
  idempotency_key: 'order-1042-card-1',  // yours; the same on a retry
  tip: { prompt: true },                 // see below
});

// The result: by webhook (terminal_payment.succeeded, .declined, .cancelled,
// .expired), or wait for it here.
const done = await divpay.waitForTerminalPayment(charge.id);
if (done.status === 'succeeded') {
  // done.amount, done.amount_tip, done.amount_total, done.card.last4, done.card.auth_code
}
```

The tip is taken in one of three ways, per charge:

| You want | Send |
|---|---|
| No tip | leave `tip` out |
| Your own screen took the tip | `tip: { amount: 300 }` (cents; `0` is allowed) |
| The terminal asks the customer | `tip: { prompt: true }` |

Never both: the SDK throws `invalid_request` before sending.

| Method | Call |
|---|---|
| `pairTerminal({ code, till_ref, android_package? }) → Terminal` | `POST /terminals/pair` |
| `listTerminals() → { data: Terminal[] }` | `GET /terminals`; each has `online` |
| `updateTerminal(id, { android_package }) → Terminal` | `PATCH /terminals/{id}`; only for an Android app on the terminal |
| `unpairTerminal(id) → Terminal` | `DELETE /terminals/{id}` |
| `getTerminalRegistrationQr() → { payload, png_data_url }` | `GET /terminals/registration-qr`, for a brand-new terminal |
| `createTerminalPayment(params) → TerminalPayment` | `POST /terminal-payments`; `idempotency_key` travels as the `Idempotency-Key` header; `currency` defaults to `USD` |
| `getTerminalPayment(id) → TerminalPayment` | `GET /terminal-payments/{id}` |
| `waitForTerminalPayment(id, { timeoutMs = 180000, intervalMs = 1500 })` | Polls until `succeeded`, `declined`, `cancelled` or `expired`; throws `wait_timeout` and leaves the charge alone |
| `cancelTerminalPayment(id) → TerminalPayment` | `POST /terminal-payments/{id}/cancel`; 409 `not_cancellable` once the card is being read |
| `refundTerminalPayment(id, { amount?, idempotency_key }) → TerminalPayment` | `POST /terminal-payments/{id}/refund`; leave `amount` out for all that is left; `refund_type` for the order only or the tip only |

**Refund the order only, or the tip only.** `refund_type` chooses the part:

```ts
await divpay.refundTerminalPayment(id, { refund_type: 'tip_only', amount: 100, idempotency_key: 'r-1' });
await divpay.refundTerminalPayment(id, { refund_type: 'order_only', idempotency_key: 'r-2' }); // all of the order
await divpay.refundTerminalPayment(id, { refund_type: 'custom', amount: 700, tip_amount: 200, idempotency_key: 'r-3' });
```

`full` returns everything left; `custom` takes `amount` in all, `tip_amount` of
it from the tip. With no `refund_type` the amount is split between order and tip
in proportion. The charge that comes back says where it stands:
`amount_refunded`, `amount_tip_refunded` and `remaining: { order, tip }`. A part
the charge cannot give is a `DivPayError` with status 422 and
`code` `tip_over_refund`, `order_over_refund`, `invalid_tip_split`,
`nothing_to_refund` or `refund_amount_mismatch`; its `body` carries
`remaining_order` and `remaining_tip`.

Refusals from DivPay keep their `code` on the `DivPayError`: `terminal_offline`,
`terminal_busy`, `idempotency_conflict`, `currency_mismatch` and the rest. A
decline is not an error: it is a charge whose `status` is `declined`, with
`decline_reason` and, for the same card paying the same amount twice,
`decline_code: 'duplicate_charge'` (send again with `allow_duplicate: true` and a
new key once your cashier confirms).

### Memberships and subscriptions: save the card, charge it again

The first payment is an ordinary payment link that also keeps the card. You then charge that card yourself on each renewal date.

```ts
// 1. The first payment. The page shows your terms and takes a card only (no Apple Pay or Google Pay).
const link = await divpay.createCheckout({
  external_reference: 'membership-42',
  idempotency_key: 'membership-42-signup',
  amount: 120,
  save_card: true,
  recurring_terms: '$120.00 charged every month on the 25th until you cancel.',
});
// Send the member to link.pay_url. On payment_link.paid (or getCheckout) the link has
// card_saved: true and card: { brand, last4, exp_month, exp_year }. Keep link.id: it is the agreement.

// 2. Each renewal: one charge per membership per period.
const result = await divpay.recharge(link.id, {
  amount: 120,
  idempotency_key: 'membership:42:2027-01-25',
  external_reference: 'membership-42-2027-01',
  metadata: { period: '2027-01' },
});

if (result.status === 'paid') {
  // result.payment_id, result.amount, result.currency
} else if (result.status === 'declined') {
  // result.decline_code: insufficient_funds | expired_card | card_declined |
  //   lost_or_stolen | account_closed | invalid_card | processing_error
  // result.retryable: true = try again on a later day with a NEW key
  //                   false = ask the member for another card
} else {
  // 'processing': no answer from the card processor yet. Call recharge again with
  // the SAME idempotency_key until it is paid or declined. Never a new key.
}

// 3. The member cancels: the card is forgotten and can never be charged again.
await divpay.deactivateCheckout(link.id);
```

- The same `idempotency_key` always answers with what the first call did and never charges twice, also when two calls overlap. A retry on a later day is a new charge: give it a new key (`membership:42:2027-01-25:retry-1`).
- Each charge also arrives on your webhook as `payment.completed` or `payment.failed`, with `payment_link_id`, the `external_reference` and `metadata` of that charge, and on a failure `decline_code` and `retryable`. A refund or dispute of it carries its own `payment_id`.
- Card networks allow up to four more attempts within 16 days after a failed charge of a saved card; after that, ask for a new card.

**Changing the card.** When a card expired or was declined for good, make a link that names the agreement and send the member to its `pay_url`:

```ts
const update = await divpay.createCheckout({
  external_reference: 'membership-42-card-2',
  idempotency_key: 'membership-42-card-2',
  amount: 0,                    // 0 = check the new card, charge nothing
  replaces_link_id: link.id,    // the agreement
});
```

The page says "Update your card" and charges nothing. On `payment_link.paid` for this link (it carries `replaces_link_id` and the new `card`), keep charging the **same agreement**: `recharge(link.id, …)` now uses the new card and the old one is never charged again. Send an amount instead of 0 to charge an overdue payment on the new card at the same time.

### `deactivateCheckout(id) → PaymentLink`

`POST /payment-links/{id}/deactivate`. The link can no longer be paid. The way
to end a reusable link (`reusable: true` on create).

### `getPayment(paymentId) → Payment`

`GET /payments/{id}`. The payment as it stands now, refunds included.
`order_id` is the `external_reference` of its link, `payment_link_id` the link.

### `listEvents({ type?, limit?, starting_after? }) → EventList`

`GET /events`, newest first, 30 days back. `type` is one type or an array;
`limit` 1 to 100 (default 10). Page with `starting_after` (the last `id` of the
page before) while `has_more` is true.

### `getEvent(id) → WebhookEvent`

`GET /events/{id}`.

### `verifyWebhook(rawBody, signature, secret, toleranceSeconds = 300) → boolean`

`signature` is the `DivPay-Signature` header value, or the request's whole
headers object. True when one `v1` matches (constant-time compare) and `t` is
within `toleranceSeconds` of now; `0` or `null` turns the age check off (for a
recorded body in a test). Throws if you pass no secret. Also on the client as
`divpay.verifyWebhook(...)`.

### `parseWebhook(rawBody, signature, secret, toleranceSeconds = 300) → WebhookEvent`

`verifyWebhook`, then the parsed event, or a `DivPayError`:
`invalid_signature` (missing, wrong or too old: answer 401) or `invalid_json`
(signed, but not a DivPay event). Also on the client as
`divpay.parseWebhook(...)`.

### `DivPayError`

Every failure. `status` is the HTTP status DivPay answered with (400, 401, 403,
404, 429, 5xx), or `0` when nothing was sent: a timeout, a network fault, or a
call this SDK refused to make. `message` is the API's `message`; `code` and
`correlationId` carry DivPay's error code and the id to quote when you ask about
a failure. `isRetryable(error)` is true for a `0`, a 429 and a 5xx — retry those
with the **same** `idempotency_key`.

## Development

```bash
npm install
npm run build   # tsc -> dist/ (CommonJS + .d.ts)
npm test        # compiles src + test, then runs node:test against a fake transport
```

The tests never open a socket: they drive the client through a fake
`HttpTransport`.

## Try it in test mode

```bash
DIVPAY_MERCHANT_ID=dp_mer_... DIVPAY_API_KEY=sk_test_... node examples/test-checkout.js
```

It creates a link, prints its `pay_url`, and waits until you pay it with a
[test card](https://div-pay.com/developers/testing/).

## Changes

- **0.4.0**: recurring payments: `save_card` and `recurring_terms` on `createCheckout`, `recharge` with typed results and decline codes, the saved card on `PaymentLink`; `deactivateCheckout` ends a recurring agreement; `replaces_link_id` changes the card of one.
- **0.3.0**: card terminals: `pairTerminal`, `listTerminals`, `updateTerminal`,
  `unpairTerminal`, `getTerminalRegistrationQr`, `createTerminalPayment`,
  `getTerminalPayment`, `waitForTerminalPayment`, `cancelTerminalPayment`,
  `refundTerminalPayment`, and the `terminal_payment.*` and `terminal.unpaired`
  event types. A transport of your own now also sees `PATCH` and `DELETE`.
- **0.2.1**: installs from GitHub (builds on install).
- **0.2.0**: webhooks are checked with the `DivPay-Signature` header and
  return the event as `{ id, type, data: { object } }`; repeats are recognised by
  `event.id`. New: `deactivateCheckout`, `getPayment`, `listEvents`,
  `getEvent`, `reusable` on create. The `X-Signature`-only check of 0.1.0 is
  gone.
- **0.1.0**: first release.

## Licence

MIT
