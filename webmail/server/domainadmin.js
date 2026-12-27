import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import path from 'node:path';
import express from 'express';
import mysql from 'mysql2/promise';
import { MAIL_DB } from './config.js';
import { db } from './db.js';
import { logAudit } from './audit.js';
import { httpError } from './errors.js';
import { domainDriveFor, updateDomainDrive, updateEmailDrive, clearEmailDrive, getEmailDriveMap, setEmailQuota, isSignupEnabled, setDomainSignup } from './settings.js';
import { encryptPassword } from './mailAccounts.js';
import { ensureWebmailUser } from './provision.js';

export const domainRouter = express.Router();

/**
 * The domain an address administers: the local-part `admin` of a real
 * domain (`admin@rozanabill.info` runs rozanabill.info). Workspace
 * administrators keep the full panel - this is the SCOPED panel for the
 * person who runs one website's mail.
 */
export function domainAdminOf(email) {
  const [local, domain] = String(email || '').toLowerCase().split('@');
  return local === 'admin' && domain ? domain : null;
}

export function requireDomainAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in to continue.' });
  const domain = domainAdminOf(req.user.email);
  if (!domain) {
    return res.status(403).json({ error: 'Only a domain administrator can manage this domain.' });
  }
  req.domainAdmin = domain;
  next();
}

/** The panel's own mail database - the same table Postfix/Dovecot read.
 *  Exported so the user form can tell whether a domain carries mail here
 *  before it creates an address for it (see server/provision). */
export async function withMailDb(fn) {
  if (!MAIL_DB.host || !MAIL_DB.user || !MAIL_DB.name) {
    throw httpError(500, 'The mail database is not configured (MAIL_DB_*).');
  }
  let c;
  try {
    c = await mysql.createConnection({
      host: MAIL_DB.host,
      port: MAIL_DB.port,
      user: MAIL_DB.user,
      password: MAIL_DB.password,
      database: MAIL_DB.name,
    });
    return await fn(c);
  } catch (e) {
    if (e && e.status) throw e;
    throw httpError(500, `Mail database error: ${String(e.message || e).slice(0, 200)}`);
  } finally {
    if (c) await c.end();
  }
}

/**
 * Does this server already carry mail for the domain?
 *
 * Postfix derives its local domains FROM the mailboxes table
 * (virtual_mailbox_domains = SELECT domain FROM mailboxes ...), so the first
 * row for a domain is what makes the domain ours - and inserting a row for a
 * domain nobody set up here (someone@gmail.com) would make this box claim it
 * and swallow that mail instead of relaying it out. So an address is only
 * created for a domain that already has one.
 *
 * A brand-new domain's FIRST address therefore comes from the control
 * panel's Mail section, which is where the domain is set up anyway; after
 * that, either side works. Returns false when the mail database is not
 * configured - the caller then makes a webmail-only account instead.
 */
export async function domainCarriesMail(domain) {
  const d = String(domain || '').toLowerCase();
  if (!d || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) return false;
  if (!MAIL_DB.host || !MAIL_DB.user || !MAIL_DB.name) return false;
  try {
    const rows = await withMailDb((c) =>
      c.query('SELECT 1 AS ok FROM mailboxes WHERE domain = ? LIMIT 1', [d])
    );
    return Array.isArray(rows?.[0]) && rows[0].length > 0;
  } catch {
    return false;
  }
}

/** SHA512-CRYPT - Dovecot's default scheme, produced the same way the
 * control panel does it, so either side can set an address's password. */
function hashMailboxPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(9).toString('hex').slice(0, 16);
    const child = execFile('openssl', ['passwd', '-6', '-salt', salt, '-stdin'], (err, stdout) => {
      if (err) return reject(err);
      if (!stdout.trim()) return reject(new Error('Password hashing failed'));
      resolve(stdout.trim());
    });
    child.on('error', reject);
    child.stdin.end(password);
  });
}

/* Same shape the control panel validates (lib/mail.js). */
const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/i;

/** Every mailbox of the domain, addresses only - never the hashes. */
domainRouter.get('/mailboxes', async (req, res) => {
  const usernames = await withMailDb((c) =>
    c.query('SELECT username FROM mailboxes WHERE domain = ? ORDER BY username', [req.domainAdmin])
      .then(([rows]) => rows.map((r) => r.username))
  );
  res.json({ domain: req.domainAdmin, mailboxes: usernames });
});

/**
 * Create a mailbox, or reset the password of one that exists - the same
 * upsert the control panel uses, so the two never disagree about an
 * address. The domain comes from the session, never from the body: a
 * domain administrator can only ever touch their own domain.
 *
 * The create form also offers Drive switches for THIS address: they are
 * saved as the address's own policy, which outranks the domain default -
 * an email created with Drive off stays off even if the domain default
 * is later turned on, and vice versa.
 */
domainRouter.post('/mailboxes', async (req, res) => {
  const body = req.body || {};
  const local = String(body.local || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!LOCAL_RE.test(local)) {
    throw httpError(400, 'Local part must be a-z, 0-9, . _ - (max 64, no leading/trailing dot).');
  }
  if (password.length < 8) throw httpError(400, 'Password must be at least 8 characters.');
  const username = `${local}@${req.domainAdmin}`;
  await setMailboxPassword(username, password);

  /* One address, one account: the address alone would leave this person
   * missing from Webmail administration until their first sign-in, so the
   * account is made here too, at the same moment. */
  await ensureWebmailUser({ email: username, password });

  const policy = {};
  if ('driveAllowed' in body) policy.driveAllowed = body.driveAllowed !== false;
  if ('emailQuotaMB' in body && body.emailQuotaMB !== null && body.emailQuotaMB !== '') {
    const mb = Number(body.emailQuotaMB);
    if (!Number.isFinite(mb) || mb < 1 || mb > 1024 * 1024) {
      throw httpError(400, 'Email space must be between 1 MB and 1 TB.');
    }
    policy.emailQuotaBytes = Math.round(mb * 1024 * 1024);
  }
  if (Object.keys(policy).length) updateEmailDrive(username, policy);

  logAudit({
    actor: req.user,
    action: 'domain.mailbox.set',
    target: username,
    detail: `Domain administrator of ${req.domainAdmin}`,
  });
  res.status(201).json({ ok: true, address: username });
});

/** The people of the domain - accounts that signed in with an address on
 * it. Read-only: roles and suspensions stay with the master panel. */
domainRouter.get('/people', (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, name, email, avatar_color, role, disabled_at FROM users
       WHERE substr(email, instr(email, '@') + 1) = ? ORDER BY email`
    )
    .all(req.domainAdmin);
  res.json({
    domain: req.domainAdmin,
    people: rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      avatarColor: r.avatar_color,
      role: r.role,
      disabled: !!r.disabled_at,
    })),
  });
});

/**
 * Set (or reset) a mailbox password in the mail server's own table - the
 * same upsert the control panel and the domain panel use, so Dovecot,
 * Roundcube and every other client see the new password at once.
 */
export async function setMailboxPassword(username, password) {
  const [local, domain] = String(username || '').toLowerCase().split('@');
  const domainOk = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain || '');
  if (!LOCAL_RE.test(local || '') || !domainOk) {
    throw httpError(400, 'Not a valid mailbox address.');
  }
  const hash = await hashMailboxPassword(password);
  const address = `${local}@${domain}`;
  await withMailDb((c) =>
    c.query(
      'INSERT INTO mailboxes (username, domain, password) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE password = VALUES(password)',
      [address, domain, hash]
    )
  );
  /* Keep every LetzMail sync credential for this address on the new password:
   * whoever has it linked keeps syncing without re-entering anything. */
  db.prepare('UPDATE mail_accounts SET password_enc = ?, last_error = NULL WHERE email = ?').run(
    encryptPassword(password),
    address
  );
  return address;
}

/* ------------------------------------------------------------------ */
/* Mailbox lifecycle - create was here first; edit is the same upsert  */
/* (POST with an existing address resets its password), delete below.  */
/* ------------------------------------------------------------------ */

domainRouter.delete('/mailboxes/:address', async (req, res) => {
  const address = String(req.params.address || '').toLowerCase();
  const [local, domain] = address.split('@');
  if (!LOCAL_RE.test(local || '') || domain !== req.domainAdmin) {
    throw httpError(400, 'That is not a mailbox on this domain.');
  }
  const found = await withMailDb((c) =>
    c
      .query('SELECT username FROM mailboxes WHERE username = ? AND domain = ?', [address, req.domainAdmin])
      .then(([rows]) => (rows.length ? rows[0].username : null))
  );
  if (!found) throw httpError(404, 'Mailbox not found.');
  await withMailDb((c) =>
    c.query('DELETE FROM mailboxes WHERE username = ? AND domain = ?', [address, req.domainAdmin])
  );
  /* Remove its Maildir as the control panel does - both path parts were
   * regex-validated above, so the path is constructed, never taken raw. */
  const dir = path.join('/var/vmail', req.domainAdmin, local);
  await new Promise((resolve) => execFile('rm', ['-rf', dir], () => resolve()));
  /* Its own Drive policy (if the create form set one) goes with it. */
  clearEmailDrive(address);
  logAudit({
    actor: req.user,
    action: 'domain.mailbox.delete',
    target: address,
    detail: `Domain administrator of ${req.domainAdmin}`,
  });
  res.json({ ok: true, removed: address });
});

/* ------------------------------------------------------------------ */
/* Drive policy + Drive data of the domain                             */
/* ------------------------------------------------------------------ */

function drivePolicy(domain) {
  const s = domainDriveFor(domain) || {};
  const quota = Number(s.emailQuotaBytes);
  return {
    driveAllowed: s.driveAllowed !== false,
    emailQuotaBytes: Number.isFinite(quota) && quota > 0 ? quota : null,
  };
}

domainRouter.get('/settings', (req, res) => {
  res.json({
    domain: req.domainAdmin,
    signupEnabled: isSignupEnabled(req.domainAdmin),
    ...drivePolicy(req.domainAdmin),
  });
});

/** The domain administrator's own switches: whether people may create an
 * account on this domain, and the Drive policy - allow/don't allow, and the
 * email allotment - which is EXACTLY the Drive space every address on the
 * domain gets (getUserQuota reads the same setting).
 *
 * Self sign-up is the domain's alone: `domainAdminOf` derives the domain from
 * the signed-in address, so there is no body field naming which domain to
 * open - an administrator can only ever open their own. */
domainRouter.put('/settings', (req, res) => {
  const body = req.body || {};
  const patch = {};
  if ('driveAllowed' in body) patch.driveAllowed = body.driveAllowed !== false;
  if ('emailQuotaMB' in body && body.emailQuotaMB !== null && body.emailQuotaMB !== '') {
    const mb = Number(body.emailQuotaMB);
    if (!Number.isFinite(mb) || mb < 1 || mb > 1024 * 1024) {
      throw httpError(400, 'Email space must be between 1 MB and 1 TB.');
    }
    patch.emailQuotaBytes = Math.round(mb * 1024 * 1024);
  }
  if (Object.keys(patch).length) updateDomainDrive(req.domainAdmin, patch);

  let signup;
  if ('signupEnabled' in body) {
    signup = setDomainSignup(req.domainAdmin, body.signupEnabled !== false);
  }

  if (!Object.keys(patch).length && signup === undefined) throw httpError(400, 'Nothing to update.');
  logAudit({
    actor: req.user,
    action: signup === undefined ? 'domain.drive.set' : 'domain.signup.set',
    target: req.domainAdmin,
    detail: signup === undefined ? JSON.stringify(patch) : `Self sign-up ${signup ? 'enabled' : 'disabled'}`,
  });
  res.json({
    domain: req.domainAdmin,
    signupEnabled: isSignupEnabled(req.domainAdmin),
    ...drivePolicy(req.domainAdmin),
  });
});

/**
 * Change one address's own email space - the number the create form sets
 * and the Drive table shows as "(own)".
 *
 * This is the per-address override that outranks the domain default in
 * PUT /settings, so it can also be taken away again: a null size sends the
 * address back to the domain default instead of leaving a stale number
 * behind. The domain comes from the signed-in address, never from the URL
 * beyond the address being edited - a domain administrator can only ever
 * reach their own domain's people.
 */
domainRouter.put('/mailboxes/:address/policy', (req, res) => {
  const address = String(req.params.address || '').toLowerCase();
  const [local, domain] = address.split('@');
  if (!LOCAL_RE.test(local || '') || domain !== req.domainAdmin) {
    throw httpError(400, 'That is not a mailbox on this domain.');
  }
  const raw = (req.body || {}).emailQuotaMB;
  let bytes = null;
  if (raw !== null && raw !== undefined && raw !== '') {
    const mb = Number(raw);
    if (!Number.isFinite(mb) || mb < 1 || mb > 1024 * 1024) {
      throw httpError(400, 'Email space must be between 1 MB and 1 TB.');
    }
    bytes = Math.round(mb * 1024 * 1024);
  }
  const policy = setEmailQuota(address, bytes);
  logAudit({
    actor: req.user,
    action: 'domain.emailspace.set',
    target: address,
    detail: bytes ? `${Math.round(bytes / 1024 / 1024)} MB` : 'back to the domain default',
  });
  res.json({ address, policy });
});

/** How much Drive space each of the domain's people uses - the domain's
 * drive data and nothing else. */
domainRouter.get('/drive', (req, res) => {
  const people = db
    .prepare(`SELECT id, email FROM users WHERE substr(email, instr(email, '@') + 1) = ? ORDER BY email`)
    .all(req.domainAdmin);
  const usage = new Map();
  const ids = people.map((p) => p.id);
  if (ids.length) {
    const holes = ids.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT owner_id, SUM(size) AS used FROM drive_items
         WHERE owner_id IN (${holes}) AND trashed_at IS NULL AND kind = 'file'
         GROUP BY owner_id`
      )
      .all(...ids);
    for (const row of rows) usage.set(row.owner_id, Number(row.used) || 0);
  }
  res.json({
    domain: req.domainAdmin,
    ...drivePolicy(req.domainAdmin),
    users: people.map((p) => {
      const own = getEmailDriveMap()[p.email.toLowerCase()] || null;
      return {
        email: p.email,
        usedBytes: usage.get(p.id) || 0,
        /* The address's OWN policy from the create form, when it has one -
         * it outranks the domain default shown above. */
        policy: own
          ? {
              driveAllowed: own.driveAllowed !== false,
              emailQuotaBytes: Number(own.emailQuotaBytes) > 0 ? Number(own.emailQuotaBytes) : null,
            }
          : null,
      };
    }),
  });
});
