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
  /** On `payment.refunded`: how much this refund gave back. */
  refunded_amount?: number;
  /** On `payment.refunded`: the id of the refund record. */
  refund_id?: string;
  [key: string]: unknown;
}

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
export type EventObject = PaymentLinkObject | (Payment & { object: 'payment' }) | DisputeObject;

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
