import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import { SSO_SECRET } from './config.js';
import { db, createDefaultFolders, getUserByEmail, nowIso } from './db.js';
import { createStarterContent } from './starter.js';
import { linkMailbox, encryptPassword } from './mailAccounts.js';
import { updateEmailDrive } from './settings.js';
import { logAudit } from './audit.js';

/**
 * One address, one account.
 *
 * The control panel owns the ADDRESS - Postfix and Dovecot read the MySQL
 * row the panel writes - and this webmail owns the PERSON. Creating only
 * one of the two is how they drifted apart: an address with no account is
 * missing from Webmail administration until its owner signs in once, and an
 * account with no address can never be reached at all.
 *
 * So both are made together, from either side:
 *   - the panel's Mail section posts to the internal route at the bottom of
 *     this file after it writes the address;
 *   - this webmail's own "New user" form and domain panel call
 *     ensureWebmailUser directly.
 *
 * The sign-in credential for a mailbox-backed account is the MAILBOX
 * password, checked against Dovecot on every sign-in - so the stored hash
 * is a placeholder nobody knows, and a password changed in the control
 * panel takes effect at once instead of leaving an old hash working
 * forever. Only an account with NO mailbox (a webmail-only person on a
 * domain this server does not carry mail for) keeps a real hash of its own.
 */

const AVATAR_COLORS = ['#3454f5', '#0e9384', '#d9480f', '#7c3aed', '#c2255c', '#0b7285', '#5c7cfa', '#b45309'];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* Mailbox size bounds - the same 1 MB .. 1 TB the domain panel accepts, so
 * both routes into this setting agree about what a sane size is. */
const MIN_QUOTA_BYTES = 1024 ** 2;
const MAX_QUOTA_BYTES = 1024 ** 4;

function colorForEmail(email) {
  let hash = 0;
  for (let i = 0; i < email.length; i += 1) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/** "ada.lovelace" -> "Ada Lovelace" - the same shape the sign-in path uses. */
function nameFromEmail(email) {
  return (
    email
      .split('@')[0]
      .replace(/[._-]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .slice(0, 60) || email
  );
}

/**
 * A hash that matches no password anybody can type.
 *
 * Used whenever the address has a mailbox: sign-in then falls through to
 * Dovecot, which holds the real password, so the mailbox password stays the
 * single source of truth no matter which side changes it.
 */
export async function placeholderHash() {
  return bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
}

/**
 * Give an address its webmail account: the People entry, the folders, the
 * first-run content and the IMAP link the sync worker needs.
 *
 * `password` is ALWAYS the mailbox password - every caller here has just
 * written it to the mail server - so the sign-in hash is a placeholder and
 * Dovecot stays the authority. That also repairs the one case where the two
 * sides had drifted: an account first made webmail-only (with a real hash,
 * because its domain carried no mail yet) has that hash replaced here the
 * moment its address is created, so there is never a second password that
 * outlives a change on the panel side.
 *
 * Returns { created, userId }.
 */
export async function ensureWebmailUser({ email, password, name }) {
  let row = getUserByEmail(email);
  let created = false;

  if (!row) {
    const hash = await placeholderHash();
    const displayName = String(name || '').trim() || nameFromEmail(email);
    try {
      const info = db
        .prepare(
          'INSERT INTO users (email, name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run(email, displayName, hash, colorForEmail(email), nowIso());
      const userId = Number(info.lastInsertRowid);
      createDefaultFolders(userId);
      row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      createStarterContent(row);
      created = true;
    } catch (err) {
      if (!String(err?.message || '').includes('UNIQUE')) throw err;
      row = getUserByEmail(email); // lost a race: use the account that won
    }
  } else if (password) {
    /* Already an account: make sure it signs in with the mailbox password
     * and nothing else. Idempotent - a placeholder hash is written back as
     * another placeholder - so a repeat call costs one bcrypt and changes
     * no behaviour. */
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await placeholderHash(), row.id);
  }

  if (row && password) {
    linkMailbox({ userId: row.id, email, password });
    /* Every link for this address, not just this account's. Somebody else
     * may have the same mailbox linked - an administrator reading another
     * person's mail - and a password changed in the panel has to reach
     * theirs too, or their sync fails quietly for ever while everything
     * here looks healthy. */
    db.prepare('UPDATE mail_accounts SET password_enc = ?, last_error = NULL WHERE email = ?').run(
      encryptPassword(password),
      email
    );
  }
  return { created, userId: row?.id ?? null };
}

/* --------------------------------------------------------------------------
 * The internal route the control panel calls.
 *
 * Not a session: the panel has no login here and must not get one. It signs
 * the RAW BODY with the shared secret (the same one the SSO tickets use) and
 * sends it in X-Letz-Provision as `<exp>.<jti>.<sha256(body)>.<hmac>` - one
 * minute of life, single use, body bound, so a captured header cannot be
 * replayed against a different address. The password travels over loopback
 * only; nothing is exposed on the network.
 * ------------------------------------------------------------------------ */

export const provisionRouter = express.Router();

const spentTickets = new Map();

function ticketAccepted(header, raw) {
  if (!SSO_SECRET || typeof header !== 'string' || header.length > 600) return false;
  const dot = header.lastIndexOf('.');
  if (dot < 2) return false;
  const payload = header.slice(0, dot);
  const sig = header.slice(dot + 1);
  const expect = crypto.createHmac('sha256', SSO_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  const [expRaw, jti, bodyHash] = payload.split('.');
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || !jti || !bodyHash || Date.now() > exp * 1000) return false;
  if (bodyHash !== crypto.createHash('sha256').update(raw).digest('base64url')) return false;
  const now = Date.now();
  for (const [key, until] of spentTickets) if (until < now) spentTickets.delete(key);
  if (spentTickets.has(jti)) return false;
  spentTickets.set(jti, exp * 1000 + 60000);
  return true;
}

/* Mounted BEFORE express.json() in index.js: this route signs the raw bytes,
 * so it has to see them before anything parses them away. */
provisionRouter.post(
  '/mailbox',
  express.raw({ type: 'application/json', limit: '64kb' }),
  async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!ticketAccepted(req.get('x-letz-provision'), raw)) {
      return res.status(401).json({ error: 'Not accepted.' });
    }
    let body;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid request body.' });
    }

    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const name = String(body.name || '').trim();
    if (!EMAIL_RE.test(email) || email.length > 254) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }
    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({ error: 'Password must be between 8 and 72 characters.' });
    }

    /* The mailbox size the panel set for this address, in bytes.
     *
     * Dovecot enforces it against the mail itself; this stores the SAME
     * number as the account's storage allotment so what the panel says the
     * size is and what the webmail shows and enforces on Drive agree. When
     * it is absent the address keeps the domain (or workspace) allotment
     * instead - which is what "unlimited mailbox" should do: no cap on the
     * mail, and Drive left on its normal default. */
    let quotaBytes = null;
    if (body.emailQuotaBytes !== undefined && body.emailQuotaBytes !== null) {
      const q = Number(body.emailQuotaBytes);
      if (!Number.isInteger(q) || q < MIN_QUOTA_BYTES || q > MAX_QUOTA_BYTES) {
        return res.status(400).json({ error: 'Mailbox size must be between 1 MB and 1 TB.' });
      }
      quotaBytes = q;
    }

    try {
      const { created } = await ensureWebmailUser({ email, password, name });
      if (quotaBytes) updateEmailDrive(email, { emailQuotaBytes: quotaBytes });
      logAudit({
        actor: { id: null, name: 'Control panel', email: '' },
        action: created ? 'provision.mailbox' : 'provision.mailbox.refresh',
        target: email,
        detail:
          `${created ? 'Account created for a control-panel address' : 'Link refreshed for a control-panel address'}` +
          (quotaBytes ? ` · size ${Math.round(quotaBytes / 1024 ** 2)} MB` : ''),
      });
      res.status(201).json({ ok: true, address: email, created, quotaBytes });
    } catch (err) {
      console.error('[provision] failed:', err?.message || err);
      res.status(500).json({ error: 'The webmail could not store that account.' });
    }
  },
);

/* Anything else under /api/internal is not ours - answer here rather than
 * falling through to express.json() with a body it cannot read. */
provisionRouter.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
