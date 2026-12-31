import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import express from 'express';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { db, getFolderByRole, nowIso, publicUser } from './db.js';
import { saveBlob } from './storage.js';
import { previewText, stripHtml, addressesToJson } from './mailUtils.js';
import { httpError, toId } from './errors.js';
import { logAudit } from './audit.js';
import { emitUser } from './events.js';

export const mailAccountsRouter = express.Router();

const CIPHER_KEY = crypto
  .createHash('sha256')
  .update(process.env.LETZ_SECRET || 'letz-local-mail-account-key')
  .digest();

export function encryptPassword(password) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CIPHER_KEY, iv);
  const enc = Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

function decryptPassword(payload) {
  const [ivB64, tagB64, dataB64] = String(payload).split('.');
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('Stored credentials could not be read.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', CIPHER_KEY, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

function publicAccount(row) {
  return {
    id: row.id,
    protocol: row.protocol,
    host: row.host,
    port: row.port,
    secure: Boolean(row.secure),
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    lastUid: row.last_uid,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

function addressList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((a) => ({ name: a?.name || '', email: String(a?.address || '').toLowerCase() }))
    .filter((a) => a.email);
}

function htmlFromParsed(parsed) {
  if (parsed.html) return String(parsed.html);
  const escaped = String(parsed.text || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '<br>');
  return escaped;
}

async function ingestParsedMessage(userId, account, parsed, externalId) {
  const exists = db
    .prepare('SELECT id FROM messages WHERE user_id = ? AND external_id = ?')
    .get(userId, externalId);
  if (exists) return false;
  /* rspamd marks spam with X-Spam: yes (its add_header action, score >= 6).
   * This sync reads INBOX only, so this is where spam is caught: filing it
   * into the account's Spam folder here. A dovecot-side folder move would
   * be invisible - the account's other folders live in this database, not
   * in the maildir - and the message would simply disappear from view.
   * headers is a Map in mailparser; tolerate a plain object too. */
  const rawSpam = parsed.headers instanceof Map
    ? parsed.headers.get('x-spam')
    : parsed.headers?.['x-spam'];
  const spamFlagged = (Array.isArray(rawSpam) ? rawSpam : rawSpam ? [rawSpam] : [])
    .some((v) => /^(yes|true)$/i.test(String(v).trim()));
  const inbox = (spamFlagged ? getFolderByRole(userId, 'spam') : null)
    || getFolderByRole(userId, 'inbox');
  if (!inbox) return false;
  const fromAddr = parsed.from?.value?.[0] || {};
  const fromName = fromAddr.name || String(fromAddr.address || 'Unknown sender').split('@')[0];
  const fromEmail = String(fromAddr.address || 'unknown@localhost').toLowerCase();
  const bodyHtml = htmlFromParsed(parsed);
  const bodyText = parsed.text || stripHtml(bodyHtml);
  const subject = String(parsed.subject || '(no subject)').slice(0, 400);
  const when = parsed.date && !Number.isNaN(new Date(parsed.date).getTime())
    ? new Date(parsed.date).toISOString()
    : nowIso();
  const info = db
    .prepare(
      `INSERT INTO messages
         (user_id, folder_id, from_name, from_email, to_json, cc_json, bcc_json, subject, preview,
          body_html, body_text, is_read, is_starred, created_at, updated_at, external_id)
       VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, 0, 0, ?, ?, ?)`
    )
    .run(
      userId,
      inbox.id,
      fromName,
      fromEmail,
      addressesToJson(addressList(parsed.to?.value)),
      addressesToJson(addressList(parsed.cc?.value)),
      subject,
      previewText(bodyText, 180),
      bodyHtml,
      bodyText,
      when,
      nowIso(),
      externalId
    );
  const messageId = Number(info.lastInsertRowid);
  for (const att of parsed.attachments || []) {
    if (!att?.content) continue;
    const buffer = Buffer.isBuffer(att.content) ? att.content : Buffer.from(att.content);
    const key = saveBlob(buffer);
    db.prepare(
      `INSERT INTO attachments (user_id, message_id, name, mime, size, storage_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      messageId,
      String(att.filename || 'attachment').slice(0, 200),
      att.contentType || 'application/octet-stream',
      buffer.length,
      key,
      nowIso()
    );
  }
  emitUser(userId, 'mail:new', { messageId, subject, from: fromName });
  return true;
}

// ---------------------------------------------------------------------------
// POP3 (small built-in client)
// ---------------------------------------------------------------------------

function pop3Session({ host, port, secure, username, password, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    socket.setTimeout(timeoutMs);
    let buffer = Buffer.alloc(0);
    let waiting = null;
    let multiline = false;
    let lines = [];
    let headerLine = '';
    let settled = false;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(result);
    };

    const tryResolve = () => {
      if (!waiting) return;
      if (multiline) {
        const text = buffer.toString('utf8');
        const idx = text.indexOf('\r\n.\r\n');
        if (idx === -1) return;
        const block = text.slice(0, idx);
        const rest = text.slice(idx + 5);
        buffer = Buffer.from(rest, 'utf8');
        const bodyLines = block.split('\r\n').map((line) => (line.startsWith('..') ? line.slice(1) : line));
        const w = waiting;
        waiting = null;
        multiline = false;
        w.resolve({ ok: true, lines: bodyLines });
        tryResolve();
      } else {
        const text = buffer.toString('utf8');
        const idx = text.indexOf('\r\n');
        if (idx === -1) return;
        const line = text.slice(0, idx);
        buffer = Buffer.from(text.slice(idx + 2), 'utf8');
        const w = waiting;
        waiting = null;
        w.resolve({ ok: /^\+OK/i.test(line), line });
        tryResolve();
      }
    };

    const send = (command, { multi = false } = {}) =>
      new Promise((res) => {
        waiting = { resolve: res };
        multiline = multi;
        socket.write(`${command}\r\n`);
        tryResolve();
      });

    socket.on('error', (err) => finish(err));
    socket.on('timeout', () => finish(new Error('POP3 connection timed out.')));
    socket.on('close', () => {
      if (!settled) finish(new Error('POP3 connection closed unexpectedly.'));
    });
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!headerLine) {
        const text = buffer.toString('utf8');
        const idx = text.indexOf('\r\n');
        if (idx !== -1) {
          headerLine = text.slice(0, idx);
          buffer = Buffer.from(text.slice(idx + 2), 'utf8');
          if (!/^\+OK/i.test(headerLine)) {
            finish(new Error(`POP3 server refused the connection: ${headerLine}`));
            return;
          }
          if (waiting) tryResolve();
        }
      } else {
        tryResolve();
      }
    };
    socket.on('data', onData);
    socket.on('connect', () => {
      const run = async () => {
        // greeting was consumed by the initial +OK check
        let r = await send(`USER ${username}`);
        if (!r.ok) throw new Error(`POP3 rejected the username.`);
        r = await send(`PASS ${password}`);
        if (!r.ok) throw new Error('POP3 authentication failed.');
        r = await send('UIDL', { multi: true });
        if (!r.ok) throw new Error('POP3 UIDL command failed.');
        const entries = [];
        for (const line of r.lines) {
          const match = line.match(/^(\d+)\s+(.+)$/);
          if (match) entries.push({ number: Number(match[1]), uid: match[2].trim() });
        }
        const messages = [];
        for (const entry of entries.slice(-50)) {
          const retr = await send(`RETR ${entry.number}`, { multi: true });
          if (retr.ok) messages.push({ uid: entry.uid, raw: retr.lines.join('\r\n') });
        }
        await send('QUIT');
        finish(null, { messages });
      };
      run().catch((err) => finish(err));
    });
  });
}

// ---------------------------------------------------------------------------
// Sync implementations
// ---------------------------------------------------------------------------

async function syncImap(account, password) {
  // A mailbox on this machine (127.0.0.1/localhost/::1) is reached over loopback,
  // where the only certificate in play is the mail server's own self-signed one —
  // accept it there so opportunistic STARTTLS succeeds. Connections to any other
  // host keep full certificate verification.
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(account.host);
  const client = new ImapFlow({
    host: account.host,
    port: account.port,
    secure: Boolean(account.secure),
    auth: { user: account.username, pass: password },
    logger: false,
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 30000,
    ...(loopback ? { tls: { rejectUnauthorized: false } } : {}),
  });
  let added = 0;
  let lastUid = account.last_uid || 0;
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const exists = client.mailbox && client.mailbox.exists ? client.mailbox.exists : 0;
      if (exists > 0) {
        const range = `${Math.max(1, lastUid + 1)}:*`;
        for await (const msg of client.fetch(range, { uid: true, source: true }, { uid: true })) {
          if (msg.uid <= lastUid) continue;
          if (!msg.source) continue;
          try {
            const parsed = await simpleParser(msg.source);
            const ok = await ingestParsedMessage(
              account.user_id,
              account,
              parsed,
              `imap:${account.id}:${msg.uid}`
            );
            if (ok) added += 1;
          } catch (err) {
            console.error('[imap] failed to parse message', err?.message || err);
          }
          if (msg.uid > lastUid) lastUid = msg.uid;
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();
  } catch (err) {
    try {
      await client.close();
    } catch {
      /* ignore */
    }
    throw err;
  }
  return { added, lastUid };
}

async function syncPop3(account, password) {
  const result = await pop3Session({
    host: account.host,
    port: account.port,
    secure: Boolean(account.secure),
    username: account.username,
    password,
  });
  let added = 0;
  for (const msg of result.messages) {
    try {
      const parsed = await simpleParser(msg.raw);
      const ok = await ingestParsedMessage(
        account.user_id,
        account,
        parsed,
        `pop3:${account.id}:${msg.uid}`
      );
      if (ok) added += 1;
    } catch (err) {
      console.error('[pop3] failed to parse message', err?.message || err);
    }
  }
  return { added, lastUid: account.last_uid || 0 };
}

export async function syncAccount(account, { user } = {}) {
  const started = Date.now();
  try {
    const password = decryptPassword(account.password_enc);
    const result = account.protocol === 'imap'
      ? await syncImap(account, password)
      : await syncPop3(account, password);
    db.prepare(
      `UPDATE mail_accounts SET last_uid = ?, last_sync_at = ?, last_error = NULL WHERE id = ?`
    ).run(result.lastUid, nowIso(), account.id);
    return { ok: true, added: result.added, durationMs: Date.now() - started };
  } catch (err) {
    const message = String(err?.message || 'Sync failed.').slice(0, 300);
    db.prepare('UPDATE mail_accounts SET last_sync_at = ?, last_error = ? WHERE id = ?').run(
      nowIso(),
      message,
      account.id
    );
    if (user) logAudit({ actor: user, action: 'mail.sync.error', target: account.email, detail: message });
    return { ok: false, added: 0, error: message, durationMs: Date.now() - started };
  }
}

// Periodic background sync for every configured mailbox (servers with accounts only).
let syncBusy = false;
export function startMailSyncWorker(intervalMs = 60000) {
  const timer = setInterval(async () => {
    if (syncBusy) return;
    const rows = db.prepare('SELECT * FROM mail_accounts').all();
    if (rows.length === 0) return;
    syncBusy = true;
    try {
      for (const row of rows) {
        const last = row.last_sync_at ? new Date(row.last_sync_at).getTime() : 0;
        if (Date.now() - last < intervalMs) continue;
        await syncAccount(row);
      }
    } finally {
      syncBusy = false;
    }
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

/**
 * Check a mailbox password against this server's own Dovecot over IMAP.
 *
 * This is what lets ANY address created in the control panel sign in to
 * LetzMail with its mailbox password - the same check Roundcube makes - so a
 * new mailbox works in this webmail the moment it exists, with no account
 * to create here first. Loopback only, hence the accepted self-signed
 * certificate (same reasoning as syncImap).
 */
export async function verifyMailboxPassword(email, password) {
  const client = new ImapFlow({
    host: '127.0.0.1',
    port: 143,
    secure: false,
    auth: { user: email, pass: password },
    logger: false,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 8000,
    tls: { rejectUnauthorized: false },
  });
  try {
    await client.connect();
    await client.logout();
    return true;
  } catch {
    return false;
  } finally {
    try {
      await client.close();
    } catch {
      /* already logged out */
    }
  }
}

/**
 * Ensure this address is linked as one of the user's mailboxes, storing the
 * password that just proved good. An existing link is REFRESHED: a mailbox
 * password changed in the control panel must never leave LetzMail syncing with
 * the old one.
 */
export function linkMailbox({ userId, email, password }) {
  const existing = db
    .prepare('SELECT id FROM mail_accounts WHERE user_id = ? AND email = ?')
    .get(userId, email);
  if (existing) {
    db.prepare('UPDATE mail_accounts SET password_enc = ?, last_error = NULL WHERE id = ?').run(
      encryptPassword(password),
      existing.id
    );
    return existing.id;
  }
  const info = db
    .prepare(
      `INSERT INTO mail_accounts (user_id, protocol, host, port, secure, username, password_enc, email, display_name, created_at)
       VALUES (?, 'imap', '127.0.0.1', 143, 0, ?, ?, ?, '', ?)`
    )
    .run(userId, email, encryptPassword(password), email, nowIso());
  return Number(info.lastInsertRowid);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

mailAccountsRouter.get('/', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM mail_accounts WHERE user_id = ? ORDER BY id ASC')
    .all(req.user.id);
  res.json({ accounts: rows.map(publicAccount) });
});

mailAccountsRouter.post('/', async (req, res) => {
  const body = req.body || {};
  const protocol = String(body.protocol || '').toLowerCase();
  if (protocol !== 'imap' && protocol !== 'pop3') {
    throw httpError(400, 'Choose either IMAP or POP3.');
  }
  const host = String(body.host || '').trim().slice(0, 200);
  if (!host || !/^[a-zA-Z0-9.-]+$/.test(host)) throw httpError(400, 'Enter a valid mail server hostname.');
  const port = body.port ? Number(body.port) : protocol === 'imap' ? (body.secure ? 993 : 143) : (body.secure ? 995 : 110);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw httpError(400, 'Enter a valid port.');
  const secure = body.secure === undefined ? true : Boolean(body.secure);
  const username = String(body.username || '').trim().slice(0, 254);
  const password = String(body.password || '');
  if (!username) throw httpError(400, 'Enter the mailbox username.');
  if (!password) throw httpError(400, 'Enter the mailbox password or app password.');
  const emailRaw = String(body.email || username).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailRaw)) throw httpError(400, 'Enter a valid email address for this mailbox.');
  const displayName = String(body.displayName || '').trim().slice(0, 80);
  const info = db
    .prepare(
      `INSERT INTO mail_accounts (user_id, protocol, host, port, secure, username, password_enc, email, display_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.user.id,
      protocol,
      host,
      port,
      secure ? 1 : 0,
      username,
      encryptPassword(password),
      emailRaw,
      displayName,
      nowIso()
    );
  const row = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(info.lastInsertRowid);
  logAudit({
    actor: req.user,
    action: 'mail.account.add',
    target: `${protocol.toUpperCase()} ${host} (${emailRaw})`,
  });
  const initial = await syncAccount(row, { user: req.user });
  const fresh = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(row.id);
  res.status(201).json({ account: publicAccount(fresh), sync: initial });
});

mailAccountsRouter.post('/:id/sync', async (req, res) => {
  const id = toId(req.params.id);
  const row = id
    ? db.prepare('SELECT * FROM mail_accounts WHERE id = ? AND user_id = ?').get(id, req.user.id)
    : null;
  if (!row) throw httpError(404, 'Mail account not found.');
  const sync = await syncAccount(row, { user: req.user });
  const fresh = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(row.id);
  res.json({ account: publicAccount(fresh), sync });
});

mailAccountsRouter.delete('/:id', (req, res) => {
  const id = toId(req.params.id);
  const row = id
    ? db.prepare('SELECT * FROM mail_accounts WHERE id = ? AND user_id = ?').get(id, req.user.id)
    : null;
  if (!row) throw httpError(404, 'Mail account not found.');
  db.prepare('DELETE FROM mail_accounts WHERE id = ? AND user_id = ?').run(id, req.user.id);
  logAudit({
    actor: req.user,
    action: 'mail.account.remove',
    target: `${row.protocol.toUpperCase()} ${row.host} (${row.email})`,
  });
  res.json({ ok: true });
});

export function listPublicAccounts(userId) {
  return db
    .prepare('SELECT * FROM mail_accounts WHERE user_id = ? ORDER BY id ASC')
    .all(userId)
    .map(publicAccount);
}
