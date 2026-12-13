import type { HttpRequest, HttpResponse, HttpTransport } from '../src/transport';

export interface Reply {
  status: number;
  /** An object is JSON-encoded; a string is sent as it is. */
  body?: unknown;
}

/**
 * A transport that answers from a queue and records what it was asked.
 * No socket is ever opened, so no test can reach a real DivPay host.
 */
export class FakeTransport implements HttpTransport {
  readonly calls: HttpRequest[] = [];
  private readonly replies: Reply[];

  constructor(replies: Reply[]) {
    this.replies = [...replies];
  }

  async request(req: HttpRequest): Promise<HttpResponse> {
    this.calls.push(req);
    const reply = this.replies.shift();
    if (!reply) {
      throw new Error(`FakeTransport ran out of replies at ${req.method} ${req.url}`);
    }
    const body =
      reply.body === undefined
        ? ''
        : typeof reply.body === 'string'
          ? reply.body
          : JSON.stringify(reply.body);
    return { status: reply.status, body };
  }

  get remaining(): number {
    return this.replies.length;
  }
}

export const tokenReply = (expiresIn = 3600, accessToken = 'token-one'): Reply => ({
  status: 200,
  body: { access_token: accessToken, token_type: 'Bearer', expires_in: expiresIn },
});

export const linkReply = (over: Record<string, unknown> = {}): Reply => ({
  status: 201,
  body: {
    id: 'link-0001',
    pay_url: 'https://pay.example-divpay.test/pay/link-0001',
    status: 'PENDING',
    external_reference: 'ORDER-1042',
    amount: 49.9,
    currency: 'USD',
    expires_at: '2026-12-01T15:00:00.000Z',
    paid_at: null,
    payment_id: null,
    ...over,
  },
});

export const options = (transport: HttpTransport) => ({
  baseUrl: 'https://divpay.example.test/api/v1',
  merchantId: 'dp_mer_PLACEHOLDER',
  apiKey: 'sk_test_PLACEHOLDER',
  transport,
});
