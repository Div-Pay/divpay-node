/** The states a payment link can be in. */
export type PaymentLinkStatus = 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'CANCELLED';

/**
 * The event types a webhook endpoint can subscribe to. New types may be added:
 * answer 200 to one you do not handle.
 */
export type WebhookEventName =
  | 'payment_link.paid'
  | 'payment_link.failed'
  | 'payment.completed'
  | 'payment.failed'
  | 'payment.pending'
  | 'payment.authorized'
  | 'payment.refunded'
  | 'payment.voided'
  | 'dispute.created'
  | 'dispute.updated'
  | 'dispute.closed'
  | 'terminal_payment.succeeded'
  | 'terminal_payment.declined'
  | 'terminal_payment.cancelled'
  | 'terminal_payment.expired'
  | 'terminal_payment.refunded'
  | 'terminal.unpaired'
  | 'webhook.test';

/** The body of `POST /payment-links`. */
export interface CreateCheckoutParams {
  /** Your order number. Comes back in the webhook and on the return. */
  external_reference: string;
  /**
   * Your own unique key for this payment. Required by this SDK: a retry with the
   * same key answers with the link it made the first time, so a timeout can never
   * leave two payable links for one order.
   */
  idempotency_key: string;
  /** Total to charge, in major units with at most 2 decimals (49.90). */
  amount: number;
  /** 3-letter code. DivPay defaults to USD. */
  currency?: string;
  /** Shown on the payment page as "For: ...". */
  title?: string;
  /** Where the payer goes after paying. https, no credentials, no #fragment. */
  return_url?: string;
  /** Where "Cancel" on the payment page goes. Same rules as return_url. */
  cancel_url?: string;
  /** How long the link can be paid. DivPay defaults to 1440 (24 h), maximum 43200. */
  expires_in_minutes?: number;
  /**
   * Your own notes for this order: up to 50 names, each a string (up to 500
   * characters), number, boolean or null; 4000 characters in all. Returned to
   * you on the link and in `payment_link.*` events.
   */
  metadata?: Record<string, string | number | boolean | null>;
  /**
   * A link many customers can pay (a fixed price, a donation). It does not
   * expire (leave out `expires_in_minutes`), stays `PENDING`, and sends one
   * `payment_link.paid` per payment, each with its own `payment_id`.
   */
  reusable?: boolean;
  /**
   * Keep the card for later charges you start yourself (a membership, a
   * subscription). Needs `recurring_terms`. The payment page then shows those
   * terms, offers card entry only (no Apple Pay or Google Pay) and takes no
   * tip. Once paid, charge the card again with `recharge(link.id, …)`.
   */
  save_card?: boolean;
  /**
   * Required with `save_card`: what the payer agrees to, in one or two
   * sentences (up to 500 characters). Shown above the pay button, for example
   * "$120.00 charged every month on the 25th until you cancel."
   */
  recurring_terms?: string;
  /**
   * Replace the card of a recurring agreement: the id of the paid `save_card`
   * link whose card this link replaces. The payer enters a new card on this
   * link. With `amount: 0` the card is checked and nothing is charged; with an
   * amount, that amount is charged to the new card. Once that succeeds,
   * `recharge(replaces_link_id, …)` charges the NEW card and the old one is
   * never charged again. Your agreement id (the replaced link) does not
   * change. `save_card` is implied and `recurring_terms` defaults to the
   * agreement's.
   */
  replaces_link_id?: string;
}

/** What DivPay shows of a saved card. A part the card processor did not give is null. */
export interface SavedCard {
  /** visa, mastercard, amex, discover, diners or jcb. */
  brand: string | null;
  last4: string | null;
  exp_month: number | null;
  /** Four digits, for example 2029. */
  exp_year: number | null;
}

/** A payment link, as `POST /payment-links` and `GET /payment-links/{id}` return it. */
export interface PaymentLink {
  id: string;
  /** Send the payer here. */
  pay_url: string;
  status: PaymentLinkStatus;
  external_reference: string;
  amount: number;
  currency: string;
  expires_at: string;
  paid_at: string | null;
  payment_id: string | null;
  /** The link was made with `save_card`. */
  save_card?: boolean;
  /**
   * A card is kept and `recharge` can charge it. False before the link is
   * paid, and again after the agreement was ended.
   */
  card_saved?: boolean;
  /**
   * The saved card, while `card_saved` is true. On a paid link that replaced
   * a card: the new card of the agreement in `replaces_link_id`.
   */
  card?: SavedCard | null;
  recurring_terms?: string | null;
  /** On a link that replaces a card: the agreement (the `save_card` link) it replaces the card of. */
  replaces_link_id?: string | null;
  return_url?: string | null;
  cancel_url?: string | null;
  title?: string | null;
  /** A QR code of pay_url, PNG as base64 with no `data:` prefix. */
  qr_png_base64?: string;
  /** The same QR code as inline SVG markup. */
  qr_svg?: string;
  /** Fields DivPay adds later arrive here untouched. */
  [key: string]: unknown;
}

/** The body of `POST /payments/{id}/refund`. */
export interface RefundParams {
  /**
   * How much to return, in major units with at most 2 decimals.
   *
   * Leave the key out altogether for a full refund. Present but not a finite
   * number greater than 0 (`NaN`, `Infinity`, `null`, `0`) is refused with
   * `invalid_amount`, never sent as a full refund.
   */
  amount?: number;
  /** Required by this SDK, so a retry cannot refund twice. */
  idempotency_key: string;
}

/**
 * The answer to a refund, handed back as DivPay sent it.
 *
 * The developer guide does not fix the shape of this body, so this SDK does not
 * claim one: read the fields you need and treat the HTTP status as the verdict.
 */
export type RefundResult = Record<string, unknown>;

/** A payment link as it stood when an event about it was sent. */
export interface PaymentLinkObject {
  object: 'payment_link';
  id: string;
  pay_url?: string;
  external_reference: string;
  status: PaymentLinkStatus;
  amount: number;
  currency: string;
  attempt_count?: number;
  paid_at?: string | null;
  payment_id?: string | null;
  metadata?: Record<string, unknown> | null;
  /** On a `save_card` link: whether a card is kept, and what may be shown of it. */
  save_card?: boolean;
  card_saved?: boolean;
  card?: SavedCard | null;
  /** On a link that replaced a card: the agreement whose card it replaced. */
  replaces_link_id?: string;
  [key: string]: unknown;
}

/**
 * A payment, as `GET /payments/{id}` returns it and as payment events carry it.
 * `order_id` is the `external_reference` of the link it was paid on, and
 * `payment_link_id` that link's id.
 */
export interface Payment {
  object?: 'payment';
  id: string;
  order_id?: string;
  payment_link_id?: string | null;
  amount: number;
  currency: string;
  status: string;
  created_at?: string;
  failure_reason?: string | null;
  /**
   * On a later charge of a saved card (`recharge`): the `external_reference`
   * you sent with that charge.
   */
  external_reference?: string;
  /** On `payment.failed` of a later charge: why, for your code. */
  decline_code?: DeclineCode | null;
  /** On `payment.failed` of a later charge: whether a later attempt can succeed. */
  retryable?: boolean | null;
  /** On `payment.refunded`: how much this refund gave back. */
  refunded_amount?: number;
  /** On `payment.refunded`: the id of the refund record. */
  refund_id?: string;
  [key: string]: unknown;
}

/** Why a saved card was declined. Anything DivPay cannot place is `card_declined`. */
export type DeclineCode =
  | 'insufficient_funds'
  | 'expired_card'
  | 'card_declined'
  | 'lost_or_stolen'
  | 'account_closed'
  | 'invalid_card'
  | 'processing_error';

/** The body of `POST /payment-links/{id}/recharges`. */
export interface RechargeParams {
  /** How much to charge, in major units with at most 2 decimals (120.00). */
  amount: number;
  /**
   * Your own key for this ONE charge, 8 to 255 characters, for example
   * `membership:42:2027-01-25`. The same key always answers with what the
   * first request did and never charges twice, also when two requests overlap.
   * A retry on a later day is a new charge and needs a new key.
   */
  idempotency_key: string;
  /** Your reference for this charge (the period, the invoice). Comes back in its events. */
  external_reference: string;
  /** Your own notes for this charge, with the same limits as on a link. */
  metadata?: Record<string, string | number | boolean | null>;
}

interface RechargeMoney {
  payment_id: string;
  /** The amount of this charge, in major units. */
  amount: number;
  currency: string;
}

/** The card was charged. */
export interface RechargePaid extends RechargeMoney {
  status: 'paid';
}

/** The card was not charged. */
export interface RechargeDeclined extends RechargeMoney {
  status: 'declined';
  /** The reason in words, for a person. */
  message: string;
  decline_code: DeclineCode;
  /**
   * Whether charging this card again LATER (another day, a new
   * `idempotency_key`) can succeed. False: ask the customer for another card.
   */
  retryable: boolean;
}

/**
 * The card processor has not answered: the charge may still go through. Send
 * the SAME call with the SAME `idempotency_key` again until it answers `paid`
 * or `declined`. Never use a new key for it: that could charge twice.
 */
export interface RechargeProcessing extends RechargeMoney {
  status: 'processing';
}

export type RechargeResult = RechargePaid | RechargeDeclined | RechargeProcessing;

/** A chargeback. Look its payment up with `getPayment(payment_id)`. */
export interface DisputeObject {
  object: 'dispute';
  id: string;
  status: string;
  amount: number;
  currency: string;
  reason?: string | null;
  payment_id: string | null;
  opened_at: string;
  closed_at: string | null;
  [key: string]: unknown;
}

/** What `data.object` of an event can be. Its `object` field says which. */
export type EventObject =
  | PaymentLinkObject
  | (Payment & { object: 'payment' })
  | DisputeObject
  | TerminalPayment
  | Terminal;

// --- card terminals --------------------------------------------------------

/** A card terminal paired to one of your tills. */
export interface Terminal {
  object: 'terminal';
  /** The `terminal_id` of every charge you send to it. */
  id: string;
  /** Your own name for the till, as you gave it when pairing. */
  till_ref: string;
  /** Whether the terminal asked for work in the last minute and a half. */
  online: boolean;
  last_seen_at: string | null;
  paired_at: string;
  /** The Android app on the terminal that may start charges there; null when none may. */
  android_package: string | null;
  [key: string]: unknown;
}

/** The answer of `listTerminals`. */
export interface TerminalList {
  object: 'list';
  data: Terminal[];
}

/** The body of `POST /terminals/pair`. */
export interface PairTerminalParams {
  /** The 6 digits the terminal shows after "Request code", as a string. */
  code: string;
  /** Your own name for the till, at most 100 characters ("Front till"). */
  till_ref: string;
  /** Only for a point of sale that runs on the terminal itself: its Android application id. */
  android_package?: string | null;
}

/** The answer of `getTerminalRegistrationQr`. */
export interface TerminalRegistrationQr {
  object: 'terminal_registration_qr';
  environment: string;
  /** What the QR encodes. */
  payload: string;
  /** The QR as a `data:image/png;base64,…` address, ready for an `<img>`. */
  png_data_url: string;
  [key: string]: unknown;
}

/**
 * Where a terminal charge stands.
 *
 * `pending`: sent, not on the terminal's screen yet. `accepted`: the terminal
 * shows it. `card_reading`: the card is being read; too late to cancel.
 * Then one of the four ends: `succeeded`, `declined`, `cancelled`, `expired`.
 */
export type TerminalPaymentStatus =
  | 'pending'
  | 'accepted'
  | 'card_reading'
  | 'succeeded'
  | 'declined'
  | 'cancelled'
  | 'expired';

/**
 * How the tip is taken. Leave `tip` out of a charge for no tip at all.
 *
 * - `{ amount: 300 }`: your own screen already took a $3.00 tip. The terminal
 *   charges amount + tip and shows both lines; it asks the customer nothing.
 * - `{ prompt: true }`: the terminal asks the customer, with the choices the
 *   merchant set on it, and reports what was chosen in `amount_tip`.
 *
 * Never both.
 */
export interface TerminalTip {
  /** The tip your system took, in cents. */
  amount?: number;
  /** Ask the customer on the terminal. */
  prompt?: boolean;
}

/** The body of `POST /terminal-payments`. Amounts are whole numbers of cents. */
export interface CreateTerminalPaymentParams {
  /** The `id` of a paired terminal. */
  terminal_id: string;
  /** The order's amount without tip, in cents: 2000 is $20.00. */
  amount: number;
  /** Your own id for the order, at most 100 characters. Comes back on the charge and in events. */
  reference: string;
  /**
   * Your own unique key for this charge. A retry with the same key answers
   * with the same charge; the same key with different fields is refused (409).
   */
  idempotency_key: string;
  /** 3-letter code. This SDK sends USD when you leave it out; it must be the terminal's currency. */
  currency?: string;
  /** Shown to the customer on the terminal, at most 200 characters. */
  description?: string;
  /** See {@link TerminalTip}. Leave out for no tip. */
  tip?: TerminalTip;
  /**
   * Charge even though the same card paid the same amount moments ago. Leave
   * it out, and send it only after a decline with `decline_code:
   * "duplicate_charge"` that your cashier confirmed.
   */
  allow_duplicate?: boolean;
  /**
   * `device` (default): the terminal offers the customer a receipt.
   * `partner`: it offers none, because your own system gives the receipt.
   */
  receipt?: 'device' | 'partner';
  /** How long the customer has to present a card, in seconds: 30 to 300, default 120. */
  expires_in?: number;
  /** Your own notes: up to 20 names with string values, 500 characters in all. */
  metadata?: Record<string, string>;
}

/** The card a terminal charge was paid with. No full number is ever returned. */
export interface TerminalCard {
  brand: string | null;
  last4: string | null;
  /** How the card was read, for example `ContactlessChip` or `ContactChip`. */
  entry_mode: string | null;
  auth_code: string | null;
  application_name: string | null;
  aid: string | null;
  account_type: string | null;
  [key: string]: unknown;
}

/** A charge sent to a terminal. Amounts are whole numbers of cents. */
export interface TerminalPayment {
  object: 'terminal_payment';
  id: string;
  status: TerminalPaymentStatus;
  terminal_id: string;
  /** The order's amount without tip. */
  amount: number;
  /** The tip: the one you sent, or the one the customer chose. Null until known. */
  amount_tip: number | null;
  /** amount + tip, once the charge has succeeded; null before. */
  amount_total: number | null;
  currency: string;
  reference: string;
  description: string | null;
  tip: { prompt: boolean; amount: number | null };
  receipt_mode: 'device' | 'partner';
  metadata: Record<string, string> | null;
  /** When the charge stops waiting for a card. */
  expires_at: string;
  /** The DivPay payment behind a succeeded charge. */
  payment_id: string | null;
  card: TerminalCard | null;
  /** Why it was declined, in words for a cashier. */
  decline_reason: string | null;
  /** `duplicate_charge` when the same card just paid the same amount; null otherwise. */
  decline_code: string | null;
  allow_duplicate: boolean;
  /** Who cancelled it: your API call (`partner`) or someone at the terminal (`device`). */
  cancelled_by: 'partner' | 'device' | null;
  /**
   * `api`: sent through this API. `device_app`: started by your app on the
   * terminal. `device`: typed on the terminal's own keypad (a direct sale).
   */
  initiated_from: 'api' | 'device_app' | 'device';
  /** How much has been returned so far, in cents. */
  amount_refunded: number;
  /** How much of `amount_refunded` was tip. */
  amount_tip_refunded?: number;
  /** What can still be returned of the order and of the tip, in cents. */
  remaining?: { order: number; tip: number };
  refunds: { amount: number; amount_tip?: number; reversal: string; created_at: string }[];
  created_at: string;
  completed_at: string | null;
  [key: string]: unknown;
}

/**
 * Which part of a terminal charge a refund returns.
 *
 * - `full`: everything that is left, order and tip.
 * - `order_only`: from the order; the tip stays with the staff.
 * - `tip_only`: from the tip; the order stays paid.
 * - `custom`: `amount` in all, of which `tip_amount` is tip.
 */
export type TerminalRefundType = 'full' | 'order_only' | 'tip_only' | 'custom';

/** The body of `POST /terminal-payments/{id}/refund`. */
export interface RefundTerminalPaymentParams {
  /**
   * How much to return, in cents. Leave the key out for all that is left: of
   * the whole charge, or of the part `refund_type` names.
   */
  amount?: number;
  /** Which part to return. Leave it out and the amount is split between order and tip in proportion. */
  refund_type?: TerminalRefundType;
  /** For `custom`: how much of `amount` is tip, in cents. */
  tip_amount?: number;
  /** Required, so a retry cannot refund twice. */
  idempotency_key: string;
}

/** How long and how often `waitForTerminalPayment` asks. */
export interface WaitForTerminalPaymentOptions {
  /** Give up after this long. Default 180000 (3 minutes). */
  timeoutMs?: number;
  /** Ask this often. Default 1500, at least 250. */
  intervalMs?: number;
}

/** A verified webhook event, or one read back with `getEvent` / `listEvents`. */
export interface WebhookEvent<T = EventObject> {
  /** `evt_…`. The same on every delivery of this event: ignore a repeat by it. */
  id: string;
  object: 'event';
  type: WebhookEventName | (string & {});
  api_version: string;
  /** When it happened, in unix seconds. */
  created: number;
  /** False in test mode. */
  livemode: boolean;
  merchant_id: string;
  data: { object: T };
  [key: string]: unknown;
}

/** A page of `GET /events`, newest first. */
export interface EventList {
  object: 'list';
  data: WebhookEvent[];
  /** More, older events follow: ask again with `starting_after` = the last id. */
  has_more: boolean;
}

/** Filters for `listEvents`. */
export interface ListEventsParams {
  /** One type, or several. */
  type?: WebhookEventName | WebhookEventName[];
  /** 1 to 100, default 10. */
  limit?: number;
  /** The last `evt_` id of the page before. */
  starting_after?: string;
}

/** The answer to `POST /auth/token`. */
export interface TokenResponse {
  access_token: string;
  token_type: string;
  /** Lifetime in seconds. */
  expires_in: number;
  [key: string]: unknown;
}
