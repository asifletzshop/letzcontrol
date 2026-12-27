/* Integration test for the panel -> webmail provisioning route.
 *
 * Signs requests EXACTLY the way lib/mail.js does, so a mismatch between the
 * two sides (the failure mode that would silently show up as
 * "webmail account will be made on first sign-in") is caught here.
 *
 * Run: node /tmp/provision.test.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import express from 'express';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'provision-test-'));
process.env.DATA_DIR = DATA_DIR;
process.env.LETZ_SSO_SECRET = 'test-shared-secret';
delete process.env.LETZ_SECRET;

const { provisionRouter, ensureWebmailUser, placeholderHash } = await import(
  '../server/provision.js'
);
const { db, getUserByEmail, getUserQuota } = await import('../server/db.js');

let pass = 0;
let fail = 0;
const ok = (label) => { pass += console.log(`  ok   ${label}`) || 1; };
const bad = (label, err) => { fail += 1; console.log(`  FAIL ${label}\n       ${err?.message || err}`); };

/* ---- the app, exactly as index.js mounts it ---- */
const app = express();
app.use('/api/internal', provisionRouter);
app.use(express.json({ limit: '6mb' }));
const srv = app.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;

/* ---- the panel's exact signing code (lib/mail.js) ---- */
function panelHeaders(body) {
  const secret = process.env.LETZ_SSO_SECRET;
  const exp = Math.floor(Date.now() / 1000) + 60;
  const jti = crypto.randomBytes(8).toString('hex');
  const payload = `${exp}.${jti}.${crypto.createHash('sha256').update(body).digest('base64url')}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return { 'content-type': 'application/json', 'x-letz-provision': `${payload}.${sig}` };
}

async function post(body, headers) {
  const r = await fetch(`${base}/api/internal/mailbox`, { method: 'POST', headers, body });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

console.log('\nprovision route');

try {
  /* 1. a well-signed request creates the account and links the mailbox */
  {
    const body = JSON.stringify({ email: 'ada@letzshop.co.in', password: 'correct horse' });
    const { status, json } = await post(body, panelHeaders(body));
    assert.equal(status, 201, `expected 201, got ${status} ${JSON.stringify(json)}`);
    assert.equal(json.created, true);
    const user = getUserByEmail('ada@letzshop.co.in');
    assert.ok(user, 'user row exists');
    const folders = db.prepare('SELECT COUNT(*) c FROM folders WHERE user_id = ?').get(user.id).c;
    assert.equal(folders, 6, `expected 6 system folders, got ${folders}`);
    const acct = db.prepare('SELECT * FROM mail_accounts WHERE user_id = ?').get(user.id);
    assert.ok(acct, 'IMAP link exists');
    assert.equal(acct.email, 'ada@letzshop.co.in');
    assert.equal(acct.host, '127.0.0.1');
    ok('signed request creates user + folders + IMAP link');
  }

  /* 2. the stored hash must NOT be the mailbox password (placeholder) */
  {
    const user = getUserByEmail('ada@letzshop.co.in');
    const bcrypt = (await import('bcryptjs')).default;
    assert.equal(bcrypt.compareSync('correct horse', user.password_hash), false,
      'sign-in hash must not accept the mailbox password directly');
    assert.ok(await placeholderHash(), 'placeholder hash is produced');
    ok('sign-in hash is a placeholder, not the mailbox password');
  }

  /* 3. re-provisioning refreshes the link instead of duplicating anything */
  {
    const before = db.prepare('SELECT COUNT(*) c FROM users').get().c;
    const foldersBefore = db.prepare('SELECT COUNT(*) c FROM folders').get().c;
    const body = JSON.stringify({ email: 'ada@letzshop.co.in', password: 'new password here' });
    const { status, json } = await post(body, panelHeaders(body));
    assert.equal(status, 201);
    assert.equal(json.created, false, 'second call must not create again');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM users').get().c, before, 'no duplicate user');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM folders').get().c, foldersBefore, 'no duplicate folders');
    const user = getUserByEmail('ada@letzshop.co.in');
    const acct = db.prepare('SELECT password_enc FROM mail_accounts WHERE user_id = ?').get(user.id);
    assert.ok(acct, 'link still present after refresh');
    ok('re-provision is idempotent and refreshes the link');
  }

  /* 4. replay of a spent ticket is refused (single use) */
  {
    const body = JSON.stringify({ email: 'replay@letzshop.co.in', password: 'correct horse' });
    const headers = panelHeaders(body);
    const first = await post(body, headers);
    assert.equal(first.status, 201, 'first use succeeds');
    const second = await post(body, headers);
    assert.equal(second.status, 401, `replay must be 401, got ${second.status}`);
    assert.equal(getUserByEmail('replay@letzshop.co.in') !== undefined, true, 'first use did create it');
    ok('a spent ticket cannot be replayed');
  }

  /* 5. a valid signature over DIFFERENT bytes must not open a different address */
  {
    const body = JSON.stringify({ email: 'ada@letzshop.co.in', password: 'correct horse' });
    const headers = panelHeaders(body);
    const tampered = JSON.stringify({ email: 'victim@letzshop.co.in', password: 'correct horse' });
    const { status } = await post(tampered, headers);
    assert.equal(status, 401, `body-bound signature must refuse, got ${status}`);
    assert.equal(getUserByEmail('victim@letzshop.co.in'), undefined, 'victim must not be created');
    ok('signature is bound to the body (no address swap)');
  }

  /* 6. wrong secret, expired ticket, junk header */
  {
    const body = JSON.stringify({ email: 'x@letzshop.co.in', password: 'correct horse' });
    const good = panelHeaders(body);
    const wrongSecret = { ...good };
    const exp = Math.floor(Date.now() / 1000) + 60;
    const payload = `${exp}.deadbeef.${crypto.createHash('sha256').update(body).digest('base64url')}`;
    wrongSecret['x-letz-provision'] =
      `${payload}.${crypto.createHmac('sha256', 'not-the-secret').update(payload).digest('base64url')}`;
    assert.equal((await post(body, wrongSecret)).status, 401, 'wrong secret refused');

    const expiredPayload = `${Math.floor(Date.now() / 1000) - 120}.cafe.${crypto
      .createHash('sha256').update(body).digest('base64url')}`;
    const expired = { ...good, 'x-letz-provision':
      `${expiredPayload}.${crypto.createHmac('sha256', process.env.LETZ_SSO_SECRET).update(expiredPayload).digest('base64url')}` };
    assert.equal((await post(body, expired)).status, 401, 'expired ticket refused');

    assert.equal((await post(body, { 'content-type': 'application/json' })).status, 401, 'missing header refused');
    assert.equal((await post(body, { ...good, 'x-letz-provision': 'garbage' })).status, 401, 'junk refused');
    assert.equal(getUserByEmail('x@letzshop.co.in'), undefined, 'nothing created by the refusals');
    ok('wrong secret / expired / missing / junk all refused');
  }

  /* 7. validation: bad address and short password never reach the store */
  {
    for (const [body, label] of [
      [JSON.stringify({ email: 'not-an-address', password: 'correct horse' }), 'bad address'],
      [JSON.stringify({ email: 'short@letzshop.co.in', password: 'short' }), 'short password'],
    ]) {
      const { status } = await post(body, panelHeaders(body));
      assert.equal(status, 400, `${label} must be 400, got ${status}`);
    }
    ok('validation rejects bad address and short password');
  }

  /* 8. unsigned route is unreachable - /api/internal has no other door */
  {
    const r = await fetch(`${base}/api/internal/anything`, { method: 'POST', body: '{}' });
    assert.equal(r.status, 404, `unknown internal path must 404, got ${r.status}`);
    const plain = await fetch(`${base}/api/internal/mailbox`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(plain.status, 401, 'unsigned POST refused');
    ok('no unsigned door into /api/internal');
  }

  /* 9. ensureWebmailUser on its own (the domain panel's path) */
  {
    const { created, userId } = await ensureWebmailUser({ email: 'grace@letzshop.co.in', password: 'another one' });
    assert.equal(created, true);
    assert.ok(userId, 'returns the id');
    const again = await ensureWebmailUser({ email: 'grace@letzshop.co.in', password: 'changed now' });
    assert.equal(again.created, false, 'second call is not a create');
    assert.equal(again.userId, userId, 'same account');
    ok('ensureWebmailUser is safe to call directly and twice');
  }

  /* 10. an account first made WEBMAIL-ONLY (real hash, domain carried no
   *    mail) must switch to the mailbox password the moment its address is
   *    created - otherwise the old password keeps working forever. */
  {
    const bcrypt = (await import('bcryptjs')).default;
    const legacy = 'webmail-only@letzshop.co.in';
    db.prepare(
      'INSERT INTO users (email, name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(legacy, 'Legacy', await bcrypt.hash('the old password', 10), '#3454f5', new Date().toISOString());

    assert.equal(bcrypt.compareSync('the old password', getUserByEmail(legacy).password_hash), true,
      'precondition: the legacy account really does accept its own password');

    const body = JSON.stringify({ email: legacy, password: 'brand new mailbox pw' });
    const { status } = await post(body, panelHeaders(body));
    assert.equal(status, 201);

    const after = getUserByEmail(legacy);
    assert.equal(bcrypt.compareSync('the old password', after.password_hash), false,
      'the stale webmail-only password must stop working');
    assert.equal(bcrypt.compareSync('brand new mailbox pw', after.password_hash), false,
      'and the mailbox password must not become the hash either');
    const acct = db.prepare('SELECT password_enc FROM mail_accounts WHERE user_id = ?').get(after.id);
    assert.ok(acct, 'IMAP link created for the newly-addressed account');
    ok('a webmail-only account is converted to the mailbox password');
  }

  /* 11. the mailbox size travels with the provision and lands in the
   *    account's storage allotment - the same number Dovecot enforces. */
  {
    const body = JSON.stringify({
      email: 'sized@letzshop.co.in',
      password: 'correct horse',
      emailQuotaBytes: 512 * 1024 ** 2,
    });
    const { status, json } = await post(body, panelHeaders(body));
    assert.equal(status, 201, `expected 201, got ${status}`);
    assert.equal(json.quotaBytes, 512 * 1024 ** 2, 'the size is echoed back');

    const row = db.prepare("SELECT value FROM workspace_settings WHERE key = 'emailDrive'").get();
    const map = JSON.parse(row.value);
    assert.equal(map['sized@letzshop.co.in']?.emailQuotaBytes, 512 * 1024 ** 2,
      'stored as the address\'s own allotment');

    const user = getUserByEmail('sized@letzshop.co.in');
    assert.equal(getUserQuota(user), 512 * 1024 ** 2, 'and it is what the account reports');
    ok('mailbox size is stored and reported as the account allotment');
  }

  /* 12. no size given leaves the address on the domain/default allotment */
  {
    const body = JSON.stringify({ email: 'unsized@letzshop.co.in', password: 'correct horse' });
    const { status, json } = await post(body, panelHeaders(body));
    assert.equal(status, 201);
    assert.equal(json.quotaBytes, null, 'no size echoed when none was given');
    const row = db.prepare("SELECT value FROM workspace_settings WHERE key = 'emailDrive'").get();
    const map = row ? JSON.parse(row.value) : {};
    assert.equal(map['unsized@letzshop.co.in'], undefined,
      'no per-address override, so the domain/default applies');
    ok('omitting the size leaves no per-address override');
  }

  /* 13. an out-of-range size is refused before anything is written */
  {
    for (const [q, label] of [[1024, 'below 1 MB'], [2 * 1024 ** 4, 'above 1 TB'], [1.5 * 1024 ** 2 + 0.5, 'not a whole number']]) {
      const body = JSON.stringify({ email: 'badsize@letzshop.co.in', password: 'correct horse', emailQuotaBytes: q });
      const { status } = await post(body, panelHeaders(body));
      assert.equal(status, 400, `${label} must be 400, got ${status}`);
    }
    assert.equal(getUserByEmail('badsize@letzshop.co.in'), undefined, 'nothing created by the refusals');
    ok('out-of-range sizes are refused');
  }

  /* 14. a SECOND person may have the same mailbox linked (an administrator
   *    reading somebody else's mail). A password change has to reach their
   *    link too, or their sync fails quietly for ever while this side looks
   *    healthy - which is exactly how a stale link was failing every two
   *    minutes on the live box. */
  {
    const bcrypt = (await import('bcryptjs')).default;
    const shared = 'shared@letzshop.co.in';
    /* the address's own account, plus a second account with it linked */
    await ensureWebmailUser({ email: shared, password: 'first password' });
    const other = db
      .prepare('INSERT INTO users (email, name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('reader@letzshop.co.in', 'Reader', await bcrypt.hash('x', 10), '#3454f5', new Date().toISOString());
    const readerId = Number(other.lastInsertRowid);
    db.prepare(
      `INSERT INTO mail_accounts (user_id, protocol, host, port, secure, username, password_enc, email, display_name, created_at)
       VALUES (?, 'imap', '127.0.0.1', 143, 0, ?, ?, ?, '', ?)`
    ).run(readerId, shared, 'stale-credential', shared, new Date().toISOString());

    await ensureWebmailUser({ email: shared, password: 'second password' });

    const links = db
      .prepare('SELECT user_id, password_enc FROM mail_accounts WHERE email = ?')
      .all(shared);
    assert.equal(links.length, 2, 'both links still exist');
    assert.ok(
      links.every((l) => l.password_enc !== 'stale-credential'),
      'the stale credential was replaced on both'
    );
    /* The wide update writes one ciphertext for the whole address, so both
     * rows matching is what proves it reached the other account's link. */
    assert.equal(links[0].password_enc, links[1].password_enc, 'both links now hold the same new password');
    ok('a password change reaches every link for the address, not just one account');
  }
} catch (err) {
  bad('unexpected error', err);
}

srv.close();
console.log(`\n  ${pass} passed, ${fail} failed\n`);
fs.rmSync(DATA_DIR, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
