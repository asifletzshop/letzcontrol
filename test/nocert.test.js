'use strict';
/**
 * What a site WITHOUT a certificate is served over HTTPS - and what a
 * hostname with no vhost at all is served.
 *
 * A brand-new site has no certificate yet, so its vhost had no 443 block,
 * and an https request for it matched no server_name: nginx answered from
 * the FIRST server block on 443, which belongs to another site. Verified on
 * the live box - a freshly created site served rozanaBill's homepage under
 * its own name. The same hole covered unknown hostnames, which fell through
 * to that first block too.
 *
 * Two answers are pinned here: a site gets a 443 block of its own on the
 * best certificate available (real one if on disk, distro snakeoil
 * otherwise), and the panel writes a default_server on 443 for names that
 * have no vhost at all - but only while nothing else already owns that
 * role, because two default servers make nginx refuse to start.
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

/** Scratch confDir with the given snakeoil paths (or none), then restore. */
async function withConfDir(nginxOver, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzhttps-'));
  const saved = { ...config.nginx };
  config.nginx = { ...config.nginx, confDir: dir, ...nginxOver };
  try {
    return await fn({ dir, paths: {
      avail: path.join(dir, 'sites-available'),
      enabled: path.join(dir, 'sites-enabled')
    } });
  } finally {
    config.nginx = saved;
  }
}

/** Two scratch files standing in for the distro's self-signed pair. */
function fakeSnakeoil() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzsnake-'));
  const snake = { cert: path.join(dir, 'snakeoil.pem'), key: path.join(dir, 'snakeoil.key') };
  fs.writeFileSync(snake.cert, 'cert');
  fs.writeFileSync(snake.key, 'key');
  return snake;
}

async function renderSite(site, nginxOver) {
  return withConfDir(nginxOver, async ({ paths }) => {
    await sites.writeNginxVhost(site);
    return fs.readFileSync(path.join(paths.avail, `${site.domain}.conf`), 'utf8');
  });
}

/* A freshly created Node site: no certificate on disk, ssl false. */
const newSite = (over = {}) => ({
  id: 'site-new',
  domain: 'fresh.example',
  backend: 'node',
  appPort: 3456,
  docroot: '/var/www/fresh.example',
  ssl: false,
  www: true,
  enabled: true,
  status: 'active',
  ...over
});

test('a site without a certificate gets a 443 block of its own', async () => {
  const snake = fakeSnakeoil();
  const text = await renderSite(newSite(), { snakeoil: snake });

  const blocks = text.split(/(?=^server \{)/m).filter((b) => b.includes('server {'));
  const https = blocks.find((b) => b.includes('listen 443'));
  assert.ok(https, 'the site answers https itself instead of falling through to the first server on 443');
  assert.equal((text.match(/listen 443/g) || []).length, 1, 'exactly one 443 block');
  assert.match(https, new RegExp(`ssl_certificate\\s+${snake.cert.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(https, /proxy_pass http:\/\/127\.0\.0\.1:3456/,
    'the 443 block serves THIS site, not a placeholder for another');
  assert.doesNotMatch(text, /default_server/,
    'a site must never claim default_server - that belongs to the catch-all');
});

test('with no certificate anywhere the vhost stays on port 80 only', async () => {
  /* No letsencrypt material for this fake domain and no snakeoil on the
   * box: a 443 block pointing at files that do not exist would stop nginx
   * starting at all, so none is written. */
  const text = await renderSite(newSite(), { snakeoil: null });
  assert.doesNotMatch(text, /listen 443/);
  assert.match(text, /listen 80;/, 'port 80 still serves the site');
});

test('the catch-all HTTPS default is written, idempotently', async () => {
  const snake = fakeSnakeoil();
  await withConfDir({ snakeoil: snake }, async ({ paths }) => {
    const avail = path.join(paths.avail, 'letzcontrol-ssl-default.conf');
    const enabled = path.join(paths.enabled, 'letzcontrol-ssl-default.conf');

    assert.equal(await sites.ensureHttpsDefault(), true, 'first run changes something');
    const conf = fs.readFileSync(avail, 'utf8');
    assert.match(conf, /listen 443 ssl default_server;/);
    assert.match(conf, new RegExp(`ssl_certificate\\s+${snake.cert.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(conf, /root \/var\/www\/html;/, 'it serves the neutral placeholder');
    assert.equal(fs.readlinkSync(enabled), avail, 'and is enabled');

    assert.equal(await sites.ensureHttpsDefault(), false, 'a second run has nothing to do');
  });
});

test('the catch-all is withdrawn when there is no certificate to answer with', async () => {
  await withConfDir({ snakeoil: null }, async ({ paths }) => {
    const avail = path.join(paths.avail, 'letzcontrol-ssl-default.conf');
    const enabled = path.join(paths.enabled, 'letzcontrol-ssl-default.conf');

    assert.equal(await sites.ensureHttpsDefault(), false);
    assert.ok(!fs.existsSync(avail), 'no vhost pointing at a certificate that is not there');
    assert.ok(!fs.existsSync(enabled));
  });
});

test('a default_server somebody else already owns is left alone', async () => {
  const snake = fakeSnakeoil();
  await withConfDir({ snakeoil: snake }, async ({ paths }) => {
    /* An operator's own catch-all on 443: two default servers make nginx
     * refuse the whole configuration, so the panel must not add one. */
    fs.mkdirSync(paths.enabled, { recursive: true });
    fs.writeFileSync(path.join(paths.enabled, 'hand-written.conf'),
      'server {\n    listen 443 ssl default_server;\n    server_name _;\n}\n');

    await sites.ensureHttpsDefault();
    assert.ok(!fs.existsSync(path.join(paths.avail, 'letzcontrol-ssl-default.conf')),
      'the panel stays out of the way rather than breaking nginx -t');
  });
});

test('a commented-out default_server is not a conflict', async () => {
  const snake = fakeSnakeoil();
  await withConfDir({ snakeoil: snake }, async ({ paths }) => {
    /* Exactly what the distro ships in sites-enabled/default: the 443 line
     * is present but commented out, so nginx never loads it. Matching
     * inside that comment made the panel withdraw its own catch-all on
     * every start, and the https fall-through hole stayed open. */
    fs.mkdirSync(paths.enabled, { recursive: true });
    fs.writeFileSync(path.join(paths.enabled, 'default'),
      'server {\n    listen 80 default_server;\n' +
      '    # listen 443 ssl default_server;\n' +
      '    server_name _;\n    root /var/www/html;\n}\n');

    assert.equal(await sites.ensureHttpsDefault(), true, 'the panel still owns 443');
    assert.ok(fs.existsSync(path.join(paths.avail, 'letzcontrol-ssl-default.conf')));
  });
});
