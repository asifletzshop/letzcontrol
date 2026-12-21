'use strict';
/**
 * What a BLOCKED website is served.
 *
 * Disabling a site used to delete its entry from sites-enabled, so every
 * request for the domain fell through to nginx's default server (root
 * /var/www/html) and the visitor read Ubuntu's stock Apache page - and over
 * https, where no server block matched at all, nginx answered from the FIRST
 * server on 443, which was ANOTHER site's vhost and certificate. On the live
 * box that meant a blocked domain showed the Apache "It works!" page over
 * http and rozanaBill's real site over https.
 *
 * A blocked site now keeps its vhost: same names, same ports, same
 * certificate, every path answered with a 403 notice. These tests pin the
 * four properties that fix, plus the placeholder page in /var/www/html, which
 * is what a request with NO vhost of its own still falls through to.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const config = require('../config');
const sites = require('../lib/sites');

/**
 * Render one site's vhost(s) inside a scratch nginx confDir and hand the
 * callback the real paths (nginxPaths reads config, so it must be called
 * while the override is in place).
 */
async function inConfDir(site, fn, nginxOver = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzblocked-'));
  const saved = { ...config.nginx };
  config.nginx = { ...config.nginx, confDir: dir, ...nginxOver };
  try {
    const paths = sites.nginxPaths(site);
    await sites.writeNginxVhost(site);
    return await fn({ dir, paths, site });
  } finally {
    config.nginx = saved;
  }
}

const read = (file) => fs.readFileSync(file, 'utf8');
const linkTo = (file) => fs.readlinkSync(file);

/* A blocked Node site - the shape dhubripgttcollege.in actually had on the
 * live box when this was reported (node backend, SSL on, no vhost left). */
const blockedSite = (over = {}) => ({
  id: 'site-1',
  domain: 'blocked.example',
  backend: 'node',
  appPort: 3210,
  docroot: '/var/www/blocked.example',
  ssl: true,
  www: true,
  enabled: false,
  status: 'active',
  ...over
});

/** Every ssl_certificate / ssl_certificate_key path in a config file. */
function certPaths(text) {
  return [...text.matchAll(/ssl_certificate(?:_key)?\s+(\S+);/g)].map((m) => m[1]);
}

test('a blocked site is served a 403 notice from its own vhost', async () => {
  await inConfDir(blockedSite(), async ({ paths }) => {
    assert.equal(linkTo(paths.enabled), paths.blocked,
      'the enabled name must point at the notice vhost - deleting it is what ' +
      'sent the request to nginx default server and the Apache placeholder');

    const notice = read(paths.blocked);
    assert.match(notice, /return 403 '/, 'every path is refused with 403');
    assert.match(notice, /This website has been blocked/, 'the message says what happened');
    assert.match(notice, /blocked\.example/, 'the vhost still answers for the domain');
    assert.match(notice, /default_type text\/html;/,
      'without it nginx serves return bodies as text/plain (verified against nginx 1.18)');
    assert.match(notice, /location \^~ \/\.well-known\/acme-challenge\//,
      'certbot must still be able to renew while the site is off');
    assert.doesNotMatch(notice, /proxy_pass/, 'nothing is forwarded to the app');
    assert.doesNotMatch(notice, /try_files/, 'no file of the site is served');
  });
});

test('the notice is one valid nginx single-quoted string', async () => {
  await inConfDir(blockedSite(), async ({ paths }) => {
    const line = read(paths.blocked).split('\n').find((l) => l.includes('return 403'));
    assert.ok(line, 'a return 403 line exists');
    assert.equal((line.match(/'/g) || []).length, 2,
      'exactly one opening and one closing quote - an apostrophe in the page ' +
      'would end the string here and fail nginx -t');

    const page = line.slice(line.indexOf("'") + 1, line.lastIndexOf("'"));
    assert.match(page, /^<!DOCTYPE html>/, 'the body is the whole page, on one line');
    assert.ok(!page.includes('\\'), 'no backslash needing an escape');
    assert.ok(!page.includes('$'), 'no $ - nginx would read it as a variable');
  });
});

test('the real vhost stays on disk while the site is blocked', async () => {
  await inConfDir(blockedSite(), async ({ paths }) => {
    const real = read(paths.avail);
    assert.match(real, /proxy_pass http:\/\/127\.0\.0\.1:3210/,
      're-enabling, the app-port migration and anything else reading the vhost ' +
      'off disk must still find the site configuration, not a notice');
    assert.doesNotMatch(real, /This website has been blocked/);
  });
});

test('re-enabling swaps the live vhost back and clears the notice file', async () => {
  const site = blockedSite();
  await inConfDir(site, async ({ paths }) => {
    await sites.writeNginxVhost({ ...site, enabled: true });
    assert.equal(linkTo(paths.enabled), paths.avail);
    assert.ok(!fs.existsSync(paths.blocked), 'no stale notice file is left behind');
    assert.match(read(paths.enabled), /proxy_pass http:\/\/127\.0\.0\.1:3210/);
  });
});

test('an enabled site is untouched by any of this', async () => {
  await inConfDir(blockedSite({ enabled: true }), async ({ paths }) => {
    assert.equal(linkTo(paths.enabled), paths.avail);
    assert.ok(!fs.existsSync(paths.blocked));
  });
});

test('https for a blocked domain answers with ITS OWN certificate, never another site', async () => {
  /* Point the snakeoil paths at scratch files: whether the test machine has
   * the distro's certificate must not change what is asserted here. */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzsnake-'));
  const snake = {
    cert: path.join(dir, 'snakeoil.pem'),
    key: path.join(dir, 'snakeoil.key')
  };
  fs.writeFileSync(snake.cert, 'cert');
  fs.writeFileSync(snake.key, 'key');

  await inConfDir(blockedSite(), async ({ paths }) => {
    const notice = read(paths.blocked);
    assert.match(notice, /listen 443 ssl http2;/,
      'without a 443 block of its own, an https request for a blocked domain ' +
      'falls through to the first server on 443 - on the live box that was ' +
      'rozanaBill serving real content under the wrong name');

    for (const cert of certPaths(notice)) {
      assert.ok(cert === snake.cert || cert === snake.key || cert.includes('/blocked.example/'),
        `the blocked vhost may only use its own certificate, not ${cert}`);
    }
    assert.ok(certPaths(notice).length >= 2, 'certificate and key are both set');
  }, { snakeoil: snake });
});

test('with no certificate to offer the notice is served on port 80 only', async () => {
  /* No letsencrypt material exists for this fake domain, and snakeoil is
   * switched off - the vhost must not invent a certificate path that is not
   * on disk, because nginx would then refuse to start at all. */
  await inConfDir(blockedSite(), async ({ paths }) => {
    const notice = read(paths.blocked);
    assert.doesNotMatch(notice, /listen 443/);
    assert.equal(certPaths(notice).length, 0);
    assert.match(notice, /return 403 '/, 'port 80 still carries the notice');
  }, { snakeoil: null });
});

test('the stock Apache placeholder in the document root is replaced', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzdefault-'));
  const stock = '<html><head><title>Apache2 Ubuntu Default Page</title></head>' +
    '<body>It works! Modified from the Debian original for Ubuntu. ' +
    'This is the default welcome page used to test the correct operation of ' +
    'the Apache2 server after installation on Ubuntu systems.</body></html>';
  fs.writeFileSync(path.join(dir, 'index.html'), stock);

  const written = await sites.ensureDefaultPage(dir);
  assert.deepEqual(written, ['index.html']);

  const page = read(path.join(dir, 'index.html'));
  assert.match(page, /No website configured here/);
  assert.match(page, /letzControl/);
  assert.doesNotMatch(page, /Apache2/, 'no Apache branding survives');
  assert.doesNotMatch(page, /It works!/);
});

test('the nginx placeholder is replaced too - but only when it is the distro one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzdefault-'));

  /* Nothing at all: only index.html is created - the nginx fallback page is
   * never invented, only ever replaced. */
  assert.deepEqual(await sites.ensureDefaultPage(dir), ['index.html']);
  assert.ok(!fs.existsSync(path.join(dir, 'index.nginx-debian.html')));

  /* The stock nginx page is a placeholder like the Apache one. */
  fs.writeFileSync(path.join(dir, 'index.nginx-debian.html'), '<h1>Welcome to nginx!</h1>');
  assert.deepEqual(await sites.ensureDefaultPage(dir), ['index.nginx-debian.html']);
  assert.doesNotMatch(read(path.join(dir, 'index.nginx-debian.html')), /Welcome to nginx!/);
});

test('an older version of our own placeholder is upgraded, not left behind', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzdefault-'));
  /* The first release of this page drew its icon as an emoji, which is a
   * tofu box without an emoji font. Such a file is neither the distro's
   * placeholder nor absent - it must still be replaced, or the box keeps
   * serving the old version forever. */
  const old = '<html><head><title>No website configured here</title></head>' +
    '<body><div>&#127760;</div><h1>No website configured here</h1>' +
    '<p class="brand">Served by letzControl</p></body></html>';
  fs.writeFileSync(path.join(dir, 'index.html'), old);

  assert.deepEqual(await sites.ensureDefaultPage(dir), ['index.html']);
  const page = read(path.join(dir, 'index.html'));
  assert.doesNotMatch(page, /&#127760;/, 'the old emoji icon is gone');
  assert.match(page, /<svg/, 'the SVG icon replaced it');
});

test('a page the operator wrote themselves is left alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzdefault-'));
  const own = '<html><body><h1>Our own coming-soon page</h1></body></html>';
  fs.writeFileSync(path.join(dir, 'index.html'), own);

  assert.deepEqual(await sites.ensureDefaultPage(dir), []);
  assert.equal(read(path.join(dir, 'index.html')), own, 'content nobody asked us to touch');
});
