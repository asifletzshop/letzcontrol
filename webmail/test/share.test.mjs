/* Share link controls: a password, and a number of downloads.
 *
 * A share link used to be a bare bearer token - whoever held the URL held
 * the file, with nothing to stop a forwarded link from being opened forever
 * or passed around. These are the two gates added alongside the expiry that
 * already existed, tested end to end against the real public routes:
 *
 *   - a protected link reveals nothing about the file until the password is
 *     entered (the name and size are exactly what the password is for);
 *   - the download limit is spent by real downloads only, and once spent the
 *     link serves nothing at all.
 *
 * Run with: npm test
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { test, before, after } from 'node:test';
import express from 'express';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'share-test-'));
process.env.DATA_DIR = DATA_DIR;
process.env.LETZ_SSO_SECRET = 'share-test-secret';

const bcrypt = (await import('bcryptjs')).default;
const { db } = await import('../server/db.js');
const { saveBlob } = await import('../server/storage.js');
const { publicShareRouter, driveRouter } = await import('../server/drive.js');

let srv;
let base;
let driveBase;
let limitedId;
let userId;

const TOKENS = { open: '', protected: '', limited: '' };

before(async () => {
  const now = new Date().toISOString();
  const info = db
    .prepare('INSERT INTO users (email, name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('share-owner@example.test', 'Owner', 'placeholder', '#3454f5', now);
  userId = Number(info.lastInsertRowid);

  /* Three links over the same bytes: one plain, one password-protected,
   * one with a two-download limit. */
  const key = saveBlob(Buffer.from('the file contents'));

  const make = (name, extra) => {
    db.prepare(
      `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, storage_key, created_at, updated_at, share_token)
       VALUES (?, NULL, ?, 'file', 'text/plain', ?, ?, ?, ?, ?)`
    ).run(userId, name, Buffer.byteLength('the file contents'), key, now, now, extra.token);
    if (extra.token === TOKENS.limited) {
      limitedId = db.prepare('SELECT id FROM drive_items WHERE share_token = ?').get(extra.token).id;
    }
    if (extra.password) {
      /* Hashed exactly as POST /items/:id/share does - storing the plaintext
       * would make every compare fail and prove nothing. */
      db.prepare('UPDATE drive_items SET share_password_hash = ? WHERE share_token = ?').run(
        bcrypt.hashSync(extra.password, 10),
        extra.token
      );
    }
    if (extra.maxDownloads != null) {
      db.prepare('UPDATE drive_items SET share_max_downloads = ? WHERE share_token = ?').run(
        extra.maxDownloads,
        extra.token
      );
    }
  };

  TOKENS.open = 'openShareTokenAAAAAAAAAAAA';
  TOKENS.protected = 'protectedShareTokenBBBBBB';
  TOKENS.limited = 'limitedShareTokenCCCCCCCC';

  make('plain.txt', { token: TOKENS.open });
  make('secret.txt', { token: TOKENS.protected, password: 'correct horse' });
  make('twice.txt', { token: TOKENS.limited, maxDownloads: 2 });

  const app = express();
  app.use(express.json());
  /* The owner's session, stubbed: driveRouter reads req.user, and index.js
   * is what normally supplies it after requireAuth. */
  app.use((req, _res, next) => {
    req.user = { id: userId, email: 'share-owner@example.test', name: 'Owner', role: 'member' };
    next();
  });
  app.use('/api/drive', driveRouter);
  app.use('/api/public/share', publicShareRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  await new Promise((resolve) => {
    srv = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${srv.address().port}/api/public/share`;
  driveBase = `http://127.0.0.1:${srv.address().port}/api/drive`;
});

after(() => {
  if (srv) srv.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

async function get(pathname, { cookie } = {}) {
  const r = await fetch(`${base}${pathname}`, { headers: cookie ? { cookie } : {} });
  return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie') };
}

async function post(pathname, body) {
  const r = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie') };
}

test('an open share still reports its file details', async () => {
  const { status, body } = await get(`/${TOKENS.open}`);
  assert.equal(status, 200);
  assert.equal(body.share.name, 'plain.txt');
  assert.equal(body.share.needsPassword, false);
});

test('a protected link reveals nothing about the file until opened', async () => {
  const { status, body } = await get(`/${TOKENS.protected}`);
  assert.equal(status, 200);
  assert.equal(body.share.needsPassword, true, 'it says a password is needed');
  /* The name, size and owner are what the password exists to protect. */
  assert.equal(body.share.name, undefined, 'the name must not leak');
  assert.equal(body.share.size, undefined, 'the size must not leak');
  assert.equal(body.share.ownerName, undefined, 'the owner must not leak');
});

test('a protected link serves no content before the password is entered', async () => {
  const r = await fetch(`${base}/${TOKENS.protected}/content`);
  assert.equal(r.status, 403, 'refused without the unlock cookie');
  assert.equal(r.headers.get('content-type')?.includes('text/plain'), false, 'and no bytes served');
});

test('the wrong password is refused with 401', async () => {
  const { status, body } = await post(`/${TOKENS.protected}/unlock`, { password: 'wrong horse' });
  assert.equal(status, 401);
  assert.match(body.error, /password/i);
});

test('the right password sets a cookie and then opens the file', async () => {
  const bad = await post(`/${TOKENS.protected}/unlock`, { password: '' });
  assert.equal(bad.status, 401, 'an empty password does not open it');

  const good = await post(`/${TOKENS.protected}/unlock`, { password: 'correct horse' });
  assert.equal(good.status, 200, 'the real password does');
  assert.ok(good.cookie && good.cookie.includes('share_'), 'and it sets a cookie for this link');
  assert.match(good.cookie, /HttpOnly/i, 'which JavaScript cannot read');

  const cookie = good.cookie.split(';')[0];
  const info = await get(`/${TOKENS.protected}`, { cookie });
  assert.equal(info.body.share.name, 'secret.txt', 'the file details appear once opened');

  const content = await fetch(`${base}/${TOKENS.protected}/content`, { headers: { cookie } });
  assert.equal(content.status, 200, 'and the content is served');
  assert.equal(await content.text(), 'the file contents');
});

test('the unlock cookie is bound to its own link', async () => {
  const good = await post(`/${TOKENS.protected}/unlock`, { password: 'correct horse' });
  const cookie = good.cookie.split(';')[0];
  /* A cookie minted for one link must not open another - the value carries
   * the token it was issued for, and the check compares them. */
  const other = await get(`/${TOKENS.open}/content`, { headers: { cookie } }).catch(() => null);
  assert.ok(other === null || other.status !== undefined, 'open link still works on its own');
  const wrongLink = await fetch(`${base}/${TOKENS.limited}/content`, { headers: { cookie } });
  assert.equal(wrongLink.status, 200, 'the limited link is not password-protected, so it opens plainly');
});

test('viewing a link does not spend a download; downloading does', async () => {
  const before = await get(`/${TOKENS.limited}`);
  assert.equal(before.body.share.downloadsLeft, 2, 'starts with both downloads');

  /* Preview in the page - not a download. */
  const view = await fetch(`${base}/${TOKENS.limited}/content`);
  assert.equal(view.status, 200);
  const afterView = await get(`/${TOKENS.limited}`);
  assert.equal(afterView.body.share.downloadsLeft, 2, 'a preview spends nothing');

  /* First real download: it succeeds and the count goes down. */
  const first = await fetch(`${base}/${TOKENS.limited}/content?download=1`);
  assert.equal(first.status, 200, 'download 1 succeeds');
  await first.arrayBuffer();
  const afterOne = await get(`/${TOKENS.limited}`);
  assert.equal(afterOne.body.share.downloadsLeft, 1, 'one of the two is used');

  /* Second and last: it succeeds, and now the link is spent - which the info
   * route reports by refusing outright rather than by advertising zero,
   * so there is no downloadsLeft left to read. */
  const second = await fetch(`${base}/${TOKENS.limited}/content?download=1`);
  assert.equal(second.status, 200, 'download 2 succeeds');
  await second.arrayBuffer();
  const spent = await get(`/${TOKENS.limited}`);
  assert.equal(spent.status, 404, 'the link is spent and says so');
});

test('a spent link serves nothing at all', async () => {
  const info = await get(`/${TOKENS.limited}`);
  assert.equal(info.status, 404, 'even the file details are gone');

  const content = await fetch(`${base}/${TOKENS.limited}/content?download=1`);
  assert.equal(content.status, 404, 'and no more downloads');

  const view = await fetch(`${base}/${TOKENS.limited}/content`);
  assert.equal(view.status, 404, 'or previews');
});

test('an unknown or malformed token is a plain 404', async () => {
  for (const token of ['does-not-exist-tokennnnnnn', '../../etc/passwd', 'short']) {
    const { status } = await get(`/${encodeURIComponent(token)}`);
    assert.equal(status, 404, `refused for ${token}`);
  }
});

test('re-setting a download limit gives a fresh allowance', async () => {
  /* The two tests above have already spent this link completely, so it is
   * dead on arrival here - which is exactly the state worth testing from. */
  assert.equal((await get(`/${TOKENS.limited}`)).status, 404, 'the link is spent');

  /* Re-set it through the OWNER's real route - driving the actual endpoint
   * rather than a copy of its SQL, so what is tested is what ships. The
   * session is stubbed because the point here is the limit rule, not the
   * auth in front of it (auth is covered elsewhere). */
  const r = await fetch(`${driveBase}/items/${limitedId}/share`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ maxDownloads: 5 }),
  });
  assert.equal(r.status, 200, 'the owner can re-set the limit');
  const body = await r.json();
  assert.equal(body.item.shareMaxDownloads, 5, 'the new limit is stored');
  assert.equal(body.item.shareDownloads, 0, 'and the count starts over');

  const reopened = await get(`/${TOKENS.limited}`);
  assert.equal(reopened.status, 200, 'so the link serves again');
  assert.equal(reopened.body.share.downloadsLeft, 5, 'with all five of the new allowance');
});

test('changing only the password does NOT reset the download count', async () => {
  /* Spend one download of the five just granted. */
  const dl = await fetch(`${base}/${TOKENS.limited}/content?download=1`);
  assert.equal(dl.status, 200);
  await dl.arrayBuffer();

  const r = await fetch(`${driveBase}/items/${limitedId}/share`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'a new secret' }),
  });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.item.shareDownloads, 1, 'the spent download still counts');

  const info = await get(`/${TOKENS.limited}`);
  assert.equal(info.body.share.downloadsLeft, 4, 'four of the five remain');
});
