/**
 * Makes one checkout in TEST mode and waits for it to be paid.
 *
 * Run from the divpay-node folder, with the key in your own terminal only
 * (never in a file, a chat or a commit):
 *
 *   PowerShell:
 *     $env:DIVPAY_MERCHANT_ID = 'dp_mer_...'
 *     $env:DIVPAY_API_KEY     = 'sk_test_...'
 *     node examples/test-checkout.js
 *
 * It prints a pay_url. Open it, pay with a test card (https://div-pay.com/developers/testing/), and watch the
 * browser go to the return address. The script then reads the link back and
 * says whether DivPay has it as PAID.
 */
const { DivPayClient } = require('../dist');

const baseUrl = process.env.DIVPAY_BASE_URL || 'https://pay.div-pay.com/api/v1';
const merchantId = process.env.DIVPAY_MERCHANT_ID;
const apiKey = process.env.DIVPAY_API_KEY;
const amount = Number(process.env.DIVPAY_AMOUNT || '1.00');
const returnUrl = process.env.DIVPAY_RETURN_URL || 'https://example.com/checkout/complete?shop=demo';
const cancelUrl = process.env.DIVPAY_CANCEL_URL || 'https://example.com/cart';

if (!merchantId || !apiKey) {
  console.error('Set DIVPAY_MERCHANT_ID and DIVPAY_API_KEY in this terminal first.');
  process.exit(1);
}
if (!apiKey.startsWith('sk_test_')) {
  console.error('This script is for test mode: use a key that starts with sk_test_.');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const divpay = new DivPayClient({ baseUrl, merchantId, apiKey });
  const reference = `SMOKE-${Date.now()}`;

  const link = await divpay.createCheckout({
    external_reference: reference,
    idempotency_key: `${reference}-pay-1`,
    amount,
    currency: 'USD',
    title: 'Checkout test',
    return_url: returnUrl,
    cancel_url: cancelUrl,
    expires_in_minutes: 30,
  });

  console.log(`Created link ${link.id} for ${link.amount} ${link.currency}`);
  console.log(`  return_url saved: ${link.return_url}`);
  console.log(`  cancel_url saved: ${link.cancel_url}`);
  console.log(`\nOpen this and pay with a test card (https://div-pay.com/developers/testing/):\n\n  ${link.pay_url}\n`);
  console.log('Waiting for payment (up to 15 minutes, Ctrl+C to stop)...');

  for (let i = 0; i < 180; i += 1) {
    await sleep(5000);
    const now = await divpay.getCheckout(link.id);
    if (now.status !== 'PENDING') {
      console.log(`\nDivPay says: ${now.status}`);
      if (now.status === 'PAID') {
        console.log(`  payment_id: ${now.payment_id}`);
        console.log(`  paid_at:    ${now.paid_at}`);
        console.log('\nThe browser should now be on:');
        console.log(`  ${returnUrl.split('?')[0]}  with link_id, external_reference=${reference}, status=paid, payment_id`);
      }
      return;
    }
  }
  console.log('\nStill PENDING after 15 minutes. Nothing was paid.');
})().catch((err) => {
  console.error(`Failed: ${err.status || ''} ${err.message}`);
  process.exit(1);
});
