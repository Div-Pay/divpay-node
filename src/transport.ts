import { DivPayError } from './errors';

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  /** JSON text, or undefined when the call has no body. */
  body?: string;
  timeoutMs: number;
}

export interface HttpResponse {
  status: number;
  /** The answer body as text; this SDK parses the JSON itself. */
  body: string;
}

/**
 * The one seam between this SDK and the network. Pass your own in tests, or to
 * put the calls through a proxy or your own retry policy.
 *
 * A transport of your own must not follow redirects: the token call's body holds
 * your API key, and a 307 or 308 would re-send it to another address.
 */
export interface HttpTransport {
  request(req: HttpRequest): Promise<HttpResponse>;
}

/** The default transport: the `fetch` built into Node 18 and newer. */
export class FetchTransport implements HttpTransport {
  async request(req: HttpRequest): Promise<HttpResponse> {
    if (typeof fetch !== 'function') {
      throw new DivPayError({
        status: 0,
        code: 'no_fetch',
        message:
          'No global fetch found. Use Node 18 or newer, or construct the client with your own transport.',
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs);
    try {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: controller.signal,
        // Never follow a redirect. A 307 or 308 on the token call would re-send
        // the body, which carries the API key, to whatever address the answer
        // named. A redirect is a misconfiguration, so it is an error here.
        redirect: 'manual',
      });
      if (res.status >= 300 && res.status < 400) {
        throw new DivPayError({
          status: res.status,
          code: 'unexpected_redirect',
          message:
            `DivPay answered ${res.status} with a redirect. This SDK does not follow redirects, ` +
            'because that would re-send your API key to another address. Check baseUrl.',
        });
      }
      return { status: res.status, body: await res.text() };
    } catch (cause) {
      if (cause instanceof DivPayError) throw cause;
      if (controller.signal.aborted) {
        throw new DivPayError({
          status: 0,
          code: 'timeout',
          message: `The DivPay call timed out after ${req.timeoutMs} ms.`,
        });
      }
      throw new DivPayError({
        status: 0,
        code: 'network_error',
        message: `The DivPay call could not be sent: ${describe(cause)}`,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}
