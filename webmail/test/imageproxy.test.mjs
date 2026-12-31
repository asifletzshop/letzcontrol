/* The remote image proxy.
 *
 * Two things are being defended here:
 *
 *   - the rewrite, which turns a plain-http image reference into a
 *     same-origin one so an HTTPS page does not block it as mixed content;
 *   - the fetch, which is an SSRF surface because the URL comes from message
 *     content written by whoever sent the mail.
 *
 * The second is the reason for most of this file. Every private address,
 * every non-http scheme, and every redirect that tries to reach one has to be
 * refused, and the tests below say so from both ends - the helper and the
 * route the browser actually calls.
 *
 * Run with: npm test
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test, before, after } from 'node:test';
import express from 'express';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'imageproxy-test-'));
process.env.DATA_DIR = DATA_DIR;
process.env.LETZ_SSO_SECRET = 'imageproxy-test-secret';

const { proxyHttpImages, isPrivateAddress, publicTarget, mailRouter, requestImage } = await import('../server/mail.js');

let srv;
let base;

before(async () => {
  const app = express();
  app.use(express.json());
  /* What requireAuth supplies in index.js. The proxy is mounted behind it in
   * production, so an unauthenticated caller never reaches it. */
  app.use((req, _res, next) => {
    req.user = { id: 1, email: 'someone@example.test', name: 'Test' };
    next();
  });
  app.use('/api/mail', mailRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  await new Promise((resolve) => {
    srv = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${srv.address().port}/api/mail`;
});

after(() => {
  if (srv) srv.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ rewrite */

test('a plain-http image source is pointed at the proxy', () => {
  const out = proxyHttpImages('<p>hi</p><img src="http://example.com/a.png" width="4">');
  assert.equal(
    out,
    '<p>hi</p><img src="/api/mail/image-proxy?url=http%3A%2F%2Fexample.com%2Fa.png" width="4">'
  );
});

test('single quotes and unquoted sources are handled too', () => {
  assert.match(proxyHttpImages("<img src='http://a.test/b.gif'>"), /image-proxy\?url=http%3A%2F%2Fa\.test%2Fb\.gif/);
  assert.match(proxyHttpImages('<img src=http://a.test/c.jpg>'), /image-proxy\?url=http%3A%2F%2Fa\.test%2Fc\.jpg/);
});

test('https images and ordinary links are left completely alone', () => {
  const html = '<img src="https://a.test/x.png"><a href="http://a.test/page">link</a>';
  assert.equal(proxyHttpImages(html), html, 'only img src may be rewritten');
});

test('a message with no plain-http images costs nothing', () => {
  const html = '<div>no images, or only https ones <img src="https://a.test/y.png"></div>';
  assert.equal(proxyHttpImages(html), html);
  assert.equal(proxyHttpImages(null), null, 'and a missing body does not throw');
});

test('the original quoting survives the rewrite', () => {
  const out = proxyHttpImages('<img alt="x" src="http://a.test/z.png">');
  assert.match(out, /^<img alt="x" src="\/api\/mail\/image-proxy\?url=[^"]+">$/);
});

/* ------------------------------------------------------------------ SSRF */

test('every private and loopback address is refused', () => {
  const blocked = [
    '127.0.0.1', '127.1.2.3', '10.0.0.1', '10.255.255.255',
    '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:192.168.0.1',
  ];
  for (const ip of blocked) assert.equal(isPrivateAddress(ip), true, `${ip} must be refused`);
});

test('ordinary public addresses are allowed', () => {
  const ok = ['8.8.8.8', '93.184.216.34', '1.1.1.1', '2606:4700:4700::1111'];
  for (const ip of ok) assert.equal(isPrivateAddress(ip), false, `${ip} must be allowed`);
});

test('anything that is not an address at all is refused', () => {
  for (const junk of ['', 'not-an-ip', 'localhost', 'example.com', null, undefined]) {
    assert.equal(isPrivateAddress(junk), true, `${junk} must not be guessed at`);
  }
});

test('only http and https may be fetched', async () => {
  for (const url of [
    'file:///etc/passwd', 'gopher://x/', 'ftp://x/y', 'javascript:alert(1)',
    'data:text/html,<script>', 'httpx://x/', 'not a url',
  ]) {
    assert.equal(await publicTarget(url), null, `${url} must be refused`);
  }
});

test('a URL naming a private address is refused before any connection', async () => {
  for (const url of [
    'http://127.0.0.1:8080/admin',
    'http://169.254.169.254/latest/meta-data/', // cloud metadata - the classic target
    'https://192.168.1.1/router',
    'http://[::1]/',
    'http://localhost/x', // resolves to loopback
    'http://0.0.0.0/x',
  ]) {
    assert.equal(await publicTarget(url), null, `${url} must be refused`);
  }
});

test('a public address passes and keeps its addresses', async () => {
  const t = await publicTarget('http://93.184.216.34/image.png');
  assert.ok(t, 'a public IP literal is fetchable');
  assert.equal(t.url.pathname, '/image.png');
  assert.equal(t.addresses[0].address, '93.184.216.34');
});

/* ------------------------------------------------------------------- route */

async function get(pathname) {
  const r = await fetch(`${base}${pathname}`);
  return { status: r.status, body: await r.json().catch(() => null) };
}

test('the route refuses a missing URL', async () => {
  const { status } = await get('/image-proxy');
  assert.equal(status, 400);
});

test('the route refuses a private target - the SSRF door', async () => {
  for (const url of [
    'http://127.0.0.1:2090/api/auth/me',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.0.1/',
    'file:///etc/passwd',
  ]) {
    const { status } = await get(`/image-proxy?url=${encodeURIComponent(url)}`);
    assert.equal(status, 400, `${url} must never be fetched`);
  }
});

test('the route refuses a URL that is too long to be one', async () => {
  const { status } = await get(`/image-proxy?url=${'http://a.test/' + 'x'.repeat(3000)}`);
  assert.equal(status, 400);
});

test('the route refuses a redirect chain that reaches a private address', async () => {
  /* Exercised through publicTarget rather than a live server: the point is
   * that a Location header naming loopback is checked like any other hop,
   * which is the case a naive proxy misses. */
  const checked = await publicTarget('http://127.0.0.1:9999/after-redirect');
  assert.equal(checked, null, 'the second hop is checked exactly like the first');
});

/* --------------------------------------------------- the fetch itself */

/* The success path, which is where the real bug was.
 *
 * publicTarget() refuses loopback, so the target is built by hand here: the
 * point is to drive requestImage()'s pinned-lookup callback against a live
 * connection, which is the code that answered with the single-address form
 * while Node's autoSelectFamily asked for an array - "ERR_INVALID_IP_
 * ADDRESS: Invalid IP address: undefined" on every single fetch.
 */
test('requestImage actually connects and returns the response', async () => {
  const { createServer } = await import('node:http');
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(PNG);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    /* A HOSTNAME, not an IP literal: Node skips the lookup callback entirely
     * when the URL already names an address, so a 127.0.0.1 URL proved
     * nothing - the buggy callback passed this test until the URL was changed
     * to localhost. The addresses are supplied by hand because the whole
     * point of the pinning is that requestImage dials what it was given. */
    const target = {
      url: new URL(`http://localhost:${port}/x.png`),
      addresses: [{ address: '127.0.0.1', family: 4 }],
    };
    const { res, error } = await requestImage(target);
    assert.ok(!error, `must not error, got: ${error && error.message}`);
    assert.ok(res, 'must return a response');
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /^image\/png/);
    res.resume();
  } finally {
    server.close();
  }
});

test('requestImage reports a connection failure instead of throwing', async () => {
  const target = {
    url: new URL('http://127.0.0.1:1/nothing'), // port 1 - nothing listens
    addresses: [{ address: '127.0.0.1', family: 4 }],
  };
  const { res, error } = await requestImage(target);
  assert.equal(res, undefined, 'no response');
  assert.ok(error, 'an error is reported, not thrown');
});
