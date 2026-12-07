import { createServer, type RequestListener } from 'node:http';
import { expect, test } from 'vitest';
import { cdpStatus, startCdp } from '../src/server/cdp';

async function fixture(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected local TCP address');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('detects and reuses an existing local browser without launching Edge', async () => {
  const local = await fixture((request, response) => {
    expect(request.url).toBe('/json/version');
    response.end(
      JSON.stringify({
        webSocketDebuggerUrl: `ws://${request.headers.host}/devtools/browser/test-id`,
      }),
    );
  });
  try {
    await expect(cdpStatus(local.origin)).resolves.toMatchObject({ ready: true });
    await expect(Promise.all([startCdp(local.origin), startCdp(local.origin)])).resolves.toEqual([
      { ready: true, message: 'เชื่อมต่อเบราว์เซอร์แล้ว' },
      { ready: true, message: 'เชื่อมต่อเบราว์เซอร์แล้ว' },
    ]);
  } finally {
    await local.close();
  }
});

test('rejects a nonlocal debugger URL and does not follow discovery redirects', async () => {
  const external = await fixture((_request, response) => {
    response.end(
      JSON.stringify({
        webSocketDebuggerUrl: 'ws://example.com:9222/devtools/browser/test-id',
      }),
    );
  });
  let redirected = 0;
  const redirect = await fixture((request, response) => {
    if (request.url === '/json/version') {
      response.writeHead(302, { location: '/debugger' }).end();
    } else {
      redirected++;
      response.end(
        JSON.stringify({
          webSocketDebuggerUrl: `ws://${request.headers.host}/devtools/browser/test-id`,
        }),
      );
    }
  });
  try {
    await expect(cdpStatus(external.origin)).resolves.toMatchObject({ ready: false });
    await expect(cdpStatus(redirect.origin)).resolves.toMatchObject({ ready: false });
    expect(redirected).toBe(0);
  } finally {
    await Promise.all([external.close(), redirect.close()]);
  }
});

test('rejects nonlocal and malformed configurations before trying to start Edge', async () => {
  for (const endpoint of [
    'http://example.com:9222',
    'http://localhost.example.com:9222',
    'http://localhost@192.0.2.1:9222',
    'http://user:pass@127.0.0.1:9222',
    'ws://127.0.0.1:9222/devtools/browser/test-id',
    'http://127.0.0.1:9222/proxy',
  ]) {
    await expect(cdpStatus(endpoint)).resolves.toMatchObject({
      ready: false,
      message: expect.stringContaining('CDP_URL'),
    });
    await expect(startCdp(endpoint)).resolves.toMatchObject({
      ready: false,
      message: expect.stringContaining('CDP_URL'),
    });
  }
});
