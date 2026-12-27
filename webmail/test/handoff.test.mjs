/* The two handoffs and the per-address email space.
 *
 *   - a ticket naming an address signs in THAT address, and never as
 *     superadmin - the panel must not be able to mint a superadmin session
 *     by appending a segment, and the address is base64url because the
 *     payload is split on "." and an address is full of them;
 *   - GET /logout ends this browser's session, which is what the panel's
 *     toolbar button hands off to when it must open the webmail signed out;
 *   - setEmailQuota sets an address's own space and clears it back to the
 *     domain default without disturbing its Drive switch.
 *
 * Run with: npm test
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert';
import { test, before, after } from 'node:test';
import express from 'express';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-test-'));
process.env.DATA_DIR = DATA_DIR;
process.env.LETZ_SSO_SECRET = 'handoff-test-secret';
process.env.LETZ_SSO_EMAIL = 'panel@letzshop.co.in';

const { db } = await import('../server/db.js');
const { setEmailQuota, getEmailDriveMap } = await import('../server/settings.js');
const { attachUser, authRouter } = await import('../server/auth.js');

const SECRET = process.env.LETZ_SSO_SECRET;
let srv;
let base;

before(async () => {
  for (const email of ['panel@letzshop.co.in', 'asif@letzshop.co.in']) {
    db.prepare(
      'INSERT INTO users (email, name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(email, 'Test User', 'placeholder', '#3454f5', new Date().toISOString());
  }
  const app = express();
  app.use(express.json());
  app.use(attachUser);
  app.use('/api/auth', authRouter);
  await new Promise((resolve) => {
    srv = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${srv.address().port}/api/auth`;
});

after(() => {
  if (srv) srv.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

/** Exactly how lib/mail.js signs a handoff. */
function ticket(payload) {
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function actAsTicket(address) {
  const payload = `${Math.floor(Date.now() / 1000) + 60}.${crypto.randomBytes(8).toString('hex')}.user:${Buffer.from(address).toString('base64url')}`;
  return ticket(payload);
}

async function follow(url) {
  const r = await fetch(url, { redirect: 'manual' });
  const cookie = (r.headers.getSetCookie?.() || [r.headers.get('set-cookie')]).filter(Boolean);
  return { status: r.status, location: r.headers.get('location'), cookie };
}

test('a ticket naming an address signs in that address, not the configured one', async () => {
  const { status, location, cookie } = await follow(
    `${base}/sso?ticket=${encodeURIComponent(actAsTicket('asif@letzshop.co.in'))}`
  );
  assert.equal(status, 302, `expected a redirect, got ${status}`);
  assert.equal(location, '/mail', 'lands on the inbox, not the admin section');

  const jar = cookie.map((c) => c.split(';')[0]).join('; ');
  const me = await fetch(`${base}/me`, { headers: { cookie: jar } }).then((r) => r.json());
  assert.equal(me.user?.email, 'asif@letzshop.co.in', 'signed in as the named mailbox');
  assert.equal(me.user?.superadmin, false, 'naming an address never grants superadmin');
});

test('the configured address still gets signed in by a plain ticket', async () => {
  const payload = `${Math.floor(Date.now() / 1000) + 60}.${crypto.randomBytes(8).toString('hex')}`;
  const { status, cookie } = await follow(`${base}/sso?ticket=${encodeURIComponent(ticket(payload))}`);
  assert.equal(status, 302);
  const jar = cookie.map((c) => c.split(';')[0]).join('; ');
  const me = await fetch(`${base}/me`, { headers: { cookie: jar } }).then((r) => r.json());
  assert.equal(me.user?.email, process.env.LETZ_SSO_EMAIL, 'falls back to the configured address');
});

test('a malformed or non-email target is refused', async () => {
  const exp = Math.floor(Date.now() / 1000) + 60;
  for (const target of ['user:not-base64url!!', 'user:'.concat(Buffer.from('nope').toString('base64url')), 'someone-else']) {
    const payload = `${exp}.${crypto.randomBytes(8).toString('hex')}.${target}`;
    const { status, location } = await follow(`${base}/sso?ticket=${encodeURIComponent(ticket(payload))}`);
    assert.equal(status, 302, `refused for ${target}`);
    assert.equal(location, '/', `lands on the login page for ${target}`);
  }
});

test('a ticket is single use', async () => {
  const url = `${base}/sso?ticket=${encodeURIComponent(actAsTicket('asif@letzshop.co.in'))}`;
  const first = await follow(url);
  assert.equal(first.status, 302);
  const second = await follow(url);
  assert.equal(second.location, '/', 'the spent ticket signs nobody in');
});

test('GET /logout ends this browser session', async () => {
  const { cookie } = await follow(
    `${base}/sso?ticket=${encodeURIComponent(actAsTicket('asif@letzshop.co.in'))}`
  );
  const jar = cookie.map((c) => c.split(';')[0]).join('; ');

  const before = await fetch(`${base}/me`, { headers: { cookie: jar } }).then((r) => r.status);
  assert.equal(before, 200, 'signed in before logout');

  const out = await fetch(`${base}/logout`, { headers: { cookie: jar }, redirect: 'manual' });
  assert.equal(out.status, 302, 'a browser can follow it');
  assert.equal(out.headers.get('location'), '/', 'and lands on the login page');

  const after = await fetch(`${base}/me`, { headers: { cookie: jar } }).then((r) => r.status);
  assert.equal(after, 401, 'the session is gone');
});

test('setEmailQuota sets a size, then clears it back to the domain default', async () => {
  const addr = 'asif@letzshop.co.in';

  const set = setEmailQuota(addr, 512 * 1024 * 1024);
  assert.equal(set.emailQuotaBytes, 512 * 1024 * 1024, 'stored the size');
  assert.equal(getEmailDriveMap()[addr].emailQuotaBytes, 512 * 1024 * 1024, 'readable back');

  /* Clearing must not leave a zero behind - a zero would read as "no
   * override" only by accident, and an empty record would linger. */
  const cleared = setEmailQuota(addr, null);
  assert.equal(cleared, null, 'no own policy left');
  assert.equal(addr in getEmailDriveMap(), false, 'the record is removed, not emptied');
});

test('clearing the space leaves the address\'s Drive switch alone', async () => {
  const addr = 'admin@letzshop.co.in';
  setEmailQuota(addr, 1024 * 1024 * 1024);
  /* Set the Drive switch through the same merge the create form uses, then
   * take the space away: the two are separate decisions. */
  const { updateEmailDrive } = await import('../server/settings.js');
  updateEmailDrive(addr, { driveAllowed: false });

  setEmailQuota(addr, null);
  const entry = getEmailDriveMap()[addr];
  assert.ok(entry, 'the entry survives because the Drive switch is still in it');
  assert.equal(entry.driveAllowed, false, 'Drive stays off');
  assert.equal('emailQuotaBytes' in entry, false, 'only the space was removed');
});
