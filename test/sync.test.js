'use strict';
/**
 * What the boot-time vhost sync is allowed to touch.
 *
 * syncVhosts used to compare every site's vhost with the current template
 * and rewrite whatever differed - "bringing vhosts current". On the live box
 * that overwrote rozanaBill's hand-deployed STATIC marketing vhost (the site
 * record still said backend: node, appPort 3000) with a proxy to port 3000,
 * where nothing was listening: https://rozanabill.info served 502 from one
 * panel start to the next, until the deploy script's own backup copy was
 * found and restored.
 *
 * The sync now repairs STRUCTURE only - a missing vhost, a missing or wrong
 * symlink, a blocked site's notice - and never rewrites content that is
 * already on disk. These tests pin that, using a hand-written vhost in
 * place of the template's.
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

/** Scratch confDir for one test, then restore. */
async function inConfDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letzsync-'));
  const saved = { ...config.nginx };
  config.nginx = { ...config.nginx, confDir: dir };
  try {
    return await fn(dir);
  } finally {
    config.nginx = saved;
  }
}

/* The shape rozanabill.info actually has in the panel's database: a node
 * site whose vhost on disk is NOT a proxy at all, because an application's
 * own deploy script wrote it. */
const site = (over = {}) => ({
  id: 'site-1',
  domain: 'hand.example',
  backend: 'node',
  appPort: 3456,
  docroot: '/var/www/hand.example',
  ssl: false,
  www: true,
  enabled: true,
  status: 'active',
  ...over
});

const HAND = '# hand-deployed static vhost\n' +
  'server {\n    listen 80;\n    server_name hand.example;\n' +
  '    root /var/www/hand.example;\n}\n';

const read = (file) => fs.readFileSync(file, 'utf8');
const sync = (s) => sites.syncVhosts({ sites: [s], backends: { nginx: true } });

/** avail + enabled symlink in place, content = HAND. */
function placeRealVhost(p) {
  fs.mkdirSync(path.dirname(p.avail), { recursive: true });
  fs.writeFileSync(p.avail, HAND);
  fs.mkdirSync(path.dirname(p.enabled), { recursive: true });
  fs.symlinkSync(p.avail, p.enabled);
}

test('vhost content already on disk is never rewritten', async () => {
  await inConfDir(async () => {
    const s = site();
    const p = sites.nginxPaths(s);
    placeRealVhost(p);

    assert.equal(await sync(s), 0, 'structure is already correct: nothing to do');
    assert.equal(read(p.avail), HAND,
      'the file a deploy script (or an operator) wrote stays exactly as it was - ' +
      'rewriting it from the template is what took rozanabill.info down');
    assert.equal(fs.readlinkSync(p.enabled), p.avail);

    assert.equal(await sync(s), 0, 'a second start is still a no-op');
  });
});

test('a site with no vhost at all gets one', async () => {
  await inConfDir(async () => {
    const s = site();
    const p = sites.nginxPaths(s);

    assert.equal(await sync(s), 1);
    assert.match(read(p.avail), /proxy_pass http:\/\/127\.0\.0\.1:3456/,
      'only a MISSING vhost is written from the template');
    assert.equal(fs.readlinkSync(p.enabled), p.avail);
    assert.equal(await sync(s), 0, 'idempotent from then on');
  });
});

test('a wrong sites-enabled link is repointed without touching the content', async () => {
  await inConfDir(async () => {
    const s = site();
    const p = sites.nginxPaths(s);
    placeRealVhost(p);
    /* The site is enabled but the link still points at a notice file from a
     * toggle that never finished - the state the real box was left in. */
    fs.mkdirSync(path.dirname(p.blocked), { recursive: true });
    fs.writeFileSync(p.blocked, 'stale notice');
    fs.rmSync(p.enabled);
    fs.symlinkSync(p.blocked, p.enabled);

    assert.equal(await sync(s), 1);
    assert.equal(fs.readlinkSync(p.enabled), p.avail, 'the real vhost serves the site again');
    assert.equal(read(p.avail), HAND, 'repointing does not rewrite the vhost');
    assert.ok(!fs.existsSync(p.blocked), 'the stale notice is gone');
  });
});

test('a blocked site gets its notice while the real vhost is left alone', async () => {
  await inConfDir(async () => {
    const s = site({ enabled: false });
    const p = sites.nginxPaths(s);
    placeRealVhost(p);   // enabled link still active: blocked before notices existed

    assert.equal(await sync(s), 2, 'notice written + link repointed');
    assert.equal(fs.readlinkSync(p.enabled), p.blocked);
    assert.match(read(p.blocked), /This website has been blocked/);
    assert.equal(read(p.avail), HAND,
      'blocking a site must not rewrite its real vhost either');

    assert.equal(await sync(s), 0, 'a second start is a no-op');
  });
});

test('a regular file under the site name is never deleted', async () => {
  await inConfDir(async () => {
    const s = site();
    const p = sites.nginxPaths(s);
    fs.mkdirSync(path.dirname(p.avail), { recursive: true });
    fs.writeFileSync(p.avail, HAND);
    fs.mkdirSync(path.dirname(p.enabled), { recursive: true });
    fs.writeFileSync(p.enabled, '# somebody dropped a real file here\n');

    assert.equal(await sync(s), 0,
      'the panel only ever makes symlinks, so a file is not its to replace');
    assert.equal(read(p.enabled), '# somebody dropped a real file here\n',
      'the file survives the boot sync untouched');
  });
});
