export interface DivPayErrorInit {
  /** HTTP status of the answer, or 0 when the call never reached DivPay. */
  status: number;
  /** The `message` field of the error body, or a description of the local fault. */
  message: string;
  /** The `code` field of the error body when DivPay sent one. */
  code?: string;
  /** The `correlation_id` of the error body; quote it when you ask about a failure. */
  correlationId?: string;
  /** The parsed error body, or the raw text when it was not JSON. */
  body?: unknown;
}

/**
 * Every failure out of this SDK is a DivPayError, so one `catch` covers them all.
 *
 * `status` is the HTTP status DivPay answered with (400, 401, 403, 404, 429, 5xx),
 * or 0 when nothing was sent: a timeout, a network fault, or a call this SDK
 * refused to make (a missing `idempotency_key`, for instance).
 */
export class DivPayError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly correlationId?: string;
  readonly body?: unknown;

  constructor(init: DivPayErrorInit) {
    super(init.message);
    this.name = 'DivPayError';
    this.status = init.status;
    this.code = init.code;
    this.correlationId = init.correlationId;
    this.body = init.body;
    Object.setPrototypeOf(this, DivPayError.prototype);
  }
}

/** True when the fault is DivPay's and the same `idempotency_key` may be retried. */
export function isRetryable(error: unknown): boolean {
  return error instanceof DivPayError && (error.status === 0 || error.status === 429 || error.status >= 500);
}
