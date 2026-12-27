/* Self sign-up is per domain: a domain's own administrator opens it, and the
 * login page only offers "Create account" where it has been opened.
 *
 * These are the gates that decide whether an anonymous visitor can create an
 * account, so they are tested end to end against the real route rather than
 * against a copy of the logic.
 *
 * Run with: npm test
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test, before, after } from 'node:test';
import express from 'express';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'signup-test-'));
process.env.DATA_DIR = DATA_DIR;

const { setDomainSignup, isSignupEnabled, setSetting, getWorkspaceSettings } = await import('../server/settings.js');
const { attachUser, authRouter } = await import('../server/auth.js');

let srv;
let base;
let seq = 0;

before(async () => {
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

async function post(pathname, body) {
  const r = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

async function status(domain) {
  const r = await fetch(`${base}/signup-status?domain=${encodeURIComponent(domain)}`);
  return { status: r.status, body: await r.json() };
}

function account(prefix) {
  seq += 1;
  return {
    name: 'Test Person',
    email: `${prefix}${seq}@letzshop.co.in`,
    password: 'correct horse',
  };
}

test('a domain that has not opened sign-up refuses an account', async () => {
  const { status: code, body } = await post('/register', account('closed-'));
  assert.equal(code, 403, `expected 403, got ${code}`);
  assert.match(body.error, /not open for self sign-up/, body.error);
});

test('status says closed for a domain that has not opened, and for no domain at all', async () => {
  assert.equal((await status('letzshop.co.in')).body.enabled, false);
  /* An address that is not a domain - an IP, a bare hostname - is closed
   * rather than being treated as an open invitation. */
  assert.equal((await status('66.151.35.55')).body.enabled, false);
  assert.equal((await status('localhost')).body.enabled, false);
});

test('the domain administrator opens it, and the account then goes through', async () => {
  assert.equal(isSignupEnabled('letzshop.co.in'), false, 'starts closed');
  assert.equal(setDomainSignup('letzshop.co.in', true), true);
  assert.equal(isSignupEnabled('letzshop.co.in'), true);

  const { status: code, body } = await post('/register', account('open-'));
  assert.equal(code, 201, `expected 201, got ${code} ${JSON.stringify(body)}`);
  assert.ok(body.user?.email?.startsWith('open-'), 'signed in as the new account');

  /* Opening one domain must not open any other. */
  assert.equal(isSignupEnabled('rozanabill.info'), false);
});

test('closing it again stops the next account', async () => {
  setDomainSignup('letzshop.co.in', false);
  assert.equal(isSignupEnabled('letzshop.co.in'), false, 'removed from the map, not left as false');
  const { status: code } = await post('/register', account('reopened-'));
  assert.equal(code, 403);
});

test('status follows the domain setting', async () => {
  setDomainSignup('rozanabill.info', true);
  assert.equal((await status('rozanabill.info')).body.enabled, true);
  assert.equal((await status('rozanabill.info')).body.domain, 'rozanabill.info');
  setDomainSignup('rozanabill.info', false);
  assert.equal((await status('rozanabill.info')).body.enabled, false);
});

test('the workspace switch still closes everything, whatever a domain says', async () => {
  setDomainSignup('letzshop.co.in', true);
  setSetting('allowRegistration', false);
  try {
    const answer = await status('letzshop.co.in');
    assert.equal(answer.body.enabled, false, 'the workspace switch wins over the domain');
    const { status: code, body } = await post('/register', account('killed-'));
    assert.equal(code, 403);
    assert.match(body.error, /disabled for this workspace/, body.error);
  } finally {
    setSetting('allowRegistration', true);
    setDomainSignup('letzshop.co.in', false);
  }
});

test('the domain is taken from the address, not from anywhere else', async () => {
  /* The server must not trust a name the visitor supplies: whatever the
   * query says, the gate is the domain of the email being registered. */
  setDomainSignup('rozanabill.info', true);
  try {
    const asked = await fetch(
      `${base}/signup-status?domain=rozanabill.info`
    ).then((r) => r.json());
    assert.equal(asked.enabled, true, 'the named domain is open');

    /* Registering on a domain that is closed is refused even though the
     * status endpoint was asked about an open one. */
    const { status: code, body } = await post('/register', account('other-'));
    assert.equal(code, 403);
    assert.match(body.error, /letzshop\.co\.in/, 'names the domain that is actually closed');
  } finally {
    setDomainSignup('rozanabill.info', false);
  }
});
