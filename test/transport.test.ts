import assert from 'node:assert/strict';
import test from 'node:test';
import { DivPayError } from '../src/errors';
import { FetchTransport } from '../src/transport';

const original = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = original;
});

test('FetchTransport passes method, headers and body to fetch and reads the answer', async () => {
  let seenUrl: unknown;
  let seenInit: RequestInit | undefined;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seenUrl = url;
    seenInit = init;
    return new Response('{"ok":true}', { status: 201 });
  }) as typeof fetch;

  const res = await new FetchTransport().request({
    method: 'POST',
    url: 'https://divpay.example.test/api/v1/payment-links',
    headers: { 'merchant-id': 'dp_mer_PLACEHOLDER' },
    body: '{"amount":1}',
    timeoutMs: 5000,
  });

  assert.equal(seenUrl, 'https://divpay.example.test/api/v1/payment-links');
  assert.equal(seenInit?.method, 'POST');
  assert.equal(seenInit?.body, '{"amount":1}');
  assert.equal(res.status, 201);
  assert.equal(res.body, '{"ok":true}');
});

test('FetchTransport asks fetch not to follow redirects', async () => {
  let seenInit: RequestInit | undefined;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    seenInit = init;
    return new Response('{"ok":true}', { status: 200 });
  }) as typeof fetch;

  await new FetchTransport().request({
    method: 'POST',
    url: 'https://divpay.example.test/api/v1/auth/token',
    headers: {},
    body: '{"api_key":"sk_test_PLACEHOLDER"}',
    timeoutMs: 5000,
  });

  assert.equal(seenInit?.redirect, 'manual');
});

test('FetchTransport treats a redirect answer as an error and never re-sends the body', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response('', {
        status,
        headers: { location: 'https://attacker.example.test/api/v1/auth/token' },
      });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        new FetchTransport().request({
          method: 'POST',
          url: 'https://divpay.example.test/api/v1/auth/token',
          headers: {},
          body: '{"grant_type":"api_key","api_key":"sk_test_PLACEHOLDER"}',
          timeoutMs: 5000,
        }),
      (error: unknown) => {
        assert.ok(error instanceof DivPayError);
        assert.equal(error.status, status);
        assert.equal(error.code, 'unexpected_redirect');
        return true;
      },
      `a ${status} should have been refused`,
    );
    // The body carrying the API key was sent once, to the address we chose.
    assert.equal(calls, 1);
  }
});

test('FetchTransport turns an abort into a timeout DivPayError', async () => {
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    // Wait for the SDK's own timer to fire, then fail the way fetch does.
    await new Promise<void>((resolve) => {
      init?.signal?.addEventListener('abort', () => resolve());
    });
    const error = new Error('This operation was aborted');
    error.name = 'AbortError';
    throw error;
  }) as typeof fetch;

  await assert.rejects(
    () =>
      new FetchTransport().request({
        method: 'GET',
        url: 'https://divpay.example.test/api/v1/payment-links/link-0001',
        headers: {},
        timeoutMs: 10,
      }),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 0);
      assert.equal(error.code, 'timeout');
      assert.match(error.message, /timed out after 10 ms/);
      return true;
    },
  );
});

test('FetchTransport turns a network fault into a DivPayError', async () => {
  globalThis.fetch = (async () => {
    throw new Error('getaddrinfo ENOTFOUND');
  }) as typeof fetch;

  await assert.rejects(
    () =>
      new FetchTransport().request({
        method: 'GET',
        url: 'https://divpay.example.test/api/v1/payment-links/link-0001',
        headers: {},
        timeoutMs: 5000,
      }),
    (error: unknown) => {
      assert.ok(error instanceof DivPayError);
      assert.equal(error.status, 0);
      assert.equal(error.code, 'network_error');
      return true;
    },
  );
});
