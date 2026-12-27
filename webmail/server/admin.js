import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  db,
  createDefaultFolders,
  getUserByEmail,
  getUserQuota,
  nowIso,
} from './db.js';
import {
  QUOTA_BYTES,
  MAX_UPLOAD_BYTES,
  DB_PATH,
  NODE_ENV,
  ROOT,
  smtpConfigured,
  SSO_SECRET,
  PANEL_ORIGIN,
} from './config.js';
import { createStarterContent } from './starter.js';
import { placeholderHash } from './provision.js';
import { setMailboxPassword, domainCarriesMail } from './domainadmin.js';
import { linkMailbox } from './mailAccounts.js';
import { deleteBlobIfUnreferenced, storageCategory } from './storage.js';
import { computeActiveIds } from './drive.js';
import { httpError, toId } from './errors.js';
import { logAudit } from './audit.js';
import { createSession } from './auth.js';
import {
  getWorkspaceSettings,
  updateWorkspaceSettings,
  normalizeDomains,
} from './settings.js';
import { emitAll } from './events.js';

export const adminRouter = express.Router();

export function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in to continue.' });
  /* SUPERADMIN ONLY - the control panel's handoff session. A mailbox
   * address never gets in, whatever its role column says: the control
   * panel admin is the only superadmin there is. */
  if (!req.user.superadmin) {
    return res.status(403).json({ error: 'Administrator access is required for this page.' });
  }
  next();
}

/* Superadmin belongs to the control panel alone: no mailbox address - no
 * domain - can be promoted into it from inside the webmail. */
const SUPERADMIN_ONLY = 'Workspace administration belongs to the control panel admin of this server.';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MIN_QUOTA_BYTES = 1 * 1024 * 1024; // 1 MB
const MAX_QUOTA_BYTES = 1024 * 1024 ** 3; // 1 TB
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const AVATAR_COLORS = ['#3454f5', '#0e9384', '#d9480f', '#7c3aed', '#c2255c', '#0b7285', '#5c7cfa', '#b45309'];

function colorForEmail(email) {
  let hash = 0;
  for (let i = 0; i < email.length; i += 1) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function cleanName(raw) {
  const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 60) {
    throw httpError(400, 'Name must be between 2 and 60 characters.');
  }
  return name;
}

function cleanEmail(raw) {
  const email = String(raw ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw httpError(400, 'Enter a valid email address.');
  }
  return email;
}

function cleanPassword(raw) {
  const password = String(raw ?? '');
  if (password.length < 8) throw httpError(400, 'Password must be at least 8 characters.');
  if (password.length > 72) throw httpError(400, 'Password is too long (maximum 72 characters).');
  return password;
}

function parseRole(raw) {
  if (raw === 'admin' || raw === 'member') return raw;
  throw httpError(400, 'Role must be either admin or member.');
}

function parseQuota(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < MIN_QUOTA_BYTES || n > MAX_QUOTA_BYTES) {
    throw httpError(400, 'Storage quota must be between 1 MB and 1024 GB.');
  }
  return n;
}

function shortBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function likePattern(term) {
  return `%${String(term).replace(/[\\%_]/g, '\\$&')}%`;
}

function readPaging(query, defaultLimit, maxLimit = 50) {
  const rawPage = Number.parseInt(String(query.page || '1'), 10);
  const rawLimit = Number.parseInt(String(query.limit || defaultLimit), 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) ? Math.min(maxLimit, Math.max(1, rawLimit)) : defaultLimit;
  return { page, limit };
}

/**
 * Per-owner Drive aggregates in one pass.
 * `used` counts every stored file (including Trash, like the user's quota),
 * while `shared` only counts links that are actually live right now.
 */
function driveStatsByOwner() {
  const rows = db
    .prepare('SELECT id, owner_id, parent_id, kind, size, trashed_at, share_token FROM drive_items')
    .all();
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.owner_id)) grouped.set(row.owner_id, []);
    grouped.get(row.owner_id).push(row);
  }
  const stats = new Map();
  for (const [ownerId, list] of grouped) {
    const active = computeActiveIds(list);
    let used = 0;
    let files = 0;
    let folders = 0;
    let trashed = 0;
    let shared = 0;
    for (const row of list) {
      if (row.kind === 'file') {
        files += 1;
        used += row.size;
        if (row.trashed_at) trashed += 1;
        if (row.share_token && active.has(row.id)) shared += 1;
      } else {
        folders += 1;
      }
    }
    stats.set(ownerId, { used, files, folders, trashed, shared });
  }
  return stats;
}

const EMPTY_DRIVE_STATS = { used: 0, files: 0, folders: 0, trashed: 0, shared: 0 };

const ADMIN_USER_SELECT = `
  SELECT u.*,
    (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count,
    (SELECT COUNT(*) FROM messages m
       JOIN folders f ON f.id = m.folder_id
      WHERE m.user_id = u.id AND m.is_read = 0 AND f.role = 'inbox') AS unread_count
  FROM users u
`;

function toAdminUser(row, driveStats) {
  const stats = driveStats.get(row.id) || EMPTY_DRIVE_STATS;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    avatarColor: row.avatar_color,
    role: row.role === 'admin' ? 'admin' : 'member',
    disabledAt: row.disabled_at || null,
    quotaBytes: row.quota_bytes ?? null,
    effectiveQuota: getUserQuota(row),
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at,
    messageCount: row.message_count ?? 0,
    unreadCount: row.unread_count ?? 0,
    driveUsed: stats.used,
    driveFiles: stats.files,
    sharedCount: stats.shared,
  };
}

function getAdminUserById(id) {
  const row = db.prepare(`${ADMIN_USER_SELECT} WHERE u.id = ?`).get(id);
  if (!row) return null;
  return toAdminUser(row, driveStatsByOwner());
}

function requireUserRow(rawId) {
  const id = toId(rawId);
  if (!id) throw httpError(404, 'User not found.');
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!row) throw httpError(404, 'User not found.');
  return row;
}

function otherActiveAdminExists(targetId) {
  const row = db
    .prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND disabled_at IS NULL AND id != ?")
    .get(targetId);
  return row.c > 0;
}

function toAuditEntry(row) {
  return {
    id: row.id,
    actorId: row.actor_id ?? null,
    actorName: row.actor_name,
    actorEmail: row.actor_email,
    action: row.action,
    target: row.target,
    detail: row.detail,
    createdAt: row.created_at,
  };
}

function userCounts() {
  return db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN disabled_at IS NULL THEN 1 ELSE 0 END), 0) AS active,
              COALESCE(SUM(CASE WHEN disabled_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS suspended,
              COALESCE(SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END), 0) AS admins
         FROM users`
    )
    .get();
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

adminRouter.get('/overview', (_req, res) => {
  const users = userCounts();
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const messages = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread,
              COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS recent
         FROM messages`
    )
    .get(since);

  const driveStats = driveStatsByOwner();
  const drive = { used: 0, files: 0, folders: 0, trashed: 0, shared: 0, quotaTotal: 0 };
  const storageByUser = db
    .prepare('SELECT id, name, email, avatar_color, role, quota_bytes FROM users')
    .all()
    .map((row) => {
      const stats = driveStats.get(row.id) || EMPTY_DRIVE_STATS;
      const quota = getUserQuota(row);
      drive.quotaTotal += quota;
      return {
        id: row.id,
        name: row.name,
        email: row.email,
        avatarColor: row.avatar_color,
        role: row.role === 'admin' ? 'admin' : 'member',
        used: stats.used,
        quota,
        files: stats.files,
        shared: stats.shared,
      };
    });
  for (const stats of driveStats.values()) {
    drive.used += stats.used;
    drive.files += stats.files;
    drive.folders += stats.folders;
    drive.trashed += stats.trashed;
    drive.shared += stats.shared;
  }
  storageByUser.sort((a, b) => b.used - a.used || a.name.localeCompare(b.name));

  const recentUsers = db
    .prepare(
      `SELECT id, name, email, avatar_color, role, created_at, disabled_at, last_login_at
         FROM users ORDER BY created_at DESC, id DESC LIMIT 5`
    )
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      avatarColor: row.avatar_color,
      role: row.role === 'admin' ? 'admin' : 'member',
      createdAt: row.created_at,
      disabledAt: row.disabled_at || null,
      lastLoginAt: row.last_login_at || null,
    }));

  const recentActivity = db
    .prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 6')
    .all()
    .map(toAuditEntry);

  let dbSize = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      dbSize += fs.statSync(`${DB_PATH}${suffix}`).size;
    } catch {
      /* file may not exist yet */
    }
  }
  let appVersion = '1.0.0';
  try {
    appVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || appVersion;
  } catch {
    /* keep fallback */
  }

  res.json({
    stats: {
      users: { total: users.total, active: users.active, suspended: users.suspended, admins: users.admins },
      messages: { total: messages.total, unread: messages.unread, recent: messages.recent },
      drive,
    },
    storageByUser,
    recentUsers,
    recentActivity,
    system: {
      mailMode: smtpConfigured ? 'smtp' : 'demo',
      quotaDefault: QUOTA_BYTES,
      maxUpload: MAX_UPLOAD_BYTES,
      dbSize,
      uptimeSeconds: Math.round(process.uptime()),
      node: process.version,
      env: NODE_ENV,
      appVersion,
      serverTime: nowIso(),
    },
    generatedAt: nowIso(),
  });
});

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

/* ------------------------- the panel's domain list ---------------------- */

/* Cached so the People list can be filtered without a round trip on every
 * keystroke, and so a slow or absent panel does not stall the page: an
 * administrator still sees their people, just without the domain dropdown
 * filled in. 60 seconds is long enough to feel instant and short enough
 * that a new domain shows up without a reload. */
let domainsCache = { at: 0, list: null };

/**
 * Every domain the control panel manages, fetched over loopback.
 *
 * The webmail cannot ask the browser for this: the panel is a different
 * origin, so a browser request would be CORS-blocked before it started.
 * It asks the panel directly instead - server to server, no browser in the
 * way - and signs the request with the shared secret so a stranger cannot
 * read the panel's site list.
 */
async function panelDomains() {
  const now = Date.now();
  if (domainsCache.list && now - domainsCache.at < 60000) return domainsCache.list;
  if (!PANEL_ORIGIN || !SSO_SECRET) return domainsCache.list || [];

  try {
    const ts = Math.floor(now / 1000);
    const sig = crypto.createHmac('sha256', SSO_SECRET).update(`${ts}.domains`).digest('base64url');
    const res = await fetch(`${PANEL_ORIGIN}/api/internal/domains`, {
      headers: { 'x-letz-domains': `${ts}.${sig}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return domainsCache.list || [];
    const body = await res.json();
    const list = Array.isArray(body.domains) ? body.domains.filter((d) => typeof d === 'string') : [];
    domainsCache = { at: now, list };
    return list;
  } catch {
    /* panel not answering - keep whatever we last had, or nothing */
    return domainsCache.list || [];
  }
}

/* The People list, filtered by search / role / status / domain. */
adminRouter.get('/users', async (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 120);
  const role = ['admin', 'member'].includes(String(req.query.role)) ? String(req.query.role) : '';
  const status = ['active', 'suspended'].includes(String(req.query.status)) ? String(req.query.status) : '';
  /* Filter to one domain - the People list is paginated, so this has to be
   * applied to the query, not to the page that came back: filtering one
   * page of ten would hide people on the next one and claim the domain was
   * nearly empty. */
  const domain = String(req.query.domain || '').trim().toLowerCase().slice(0, 253);
  const { page: requestedPage, limit } = readPaging(req.query, 10);

  const where = [];
  const params = [];
  if (search) {
    where.push("(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')");
    const pattern = likePattern(search);
    params.push(pattern, pattern);
  }
  if (role) {
    where.push('u.role = ?');
    params.push(role);
  }
  if (status === 'active') where.push('u.disabled_at IS NULL');
  if (status === 'suspended') where.push('u.disabled_at IS NOT NULL');
  if (domain) {
    /* The address's domain, taken from the address itself - there is no
     * separate domain column to compare against, and the LIKE form would
     * match sub@notexample.com against example.com. */
    where.push("substr(u.email, instr(u.email, '@') + 1) = ?");
    params.push(domain);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = db.prepare(`SELECT COUNT(*) AS c FROM users u ${whereSql}`).get(...params).c;
  const lastPage = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(requestedPage, lastPage);
  const rows = db
    .prepare(
      `${ADMIN_USER_SELECT} ${whereSql}
       ORDER BY (u.role = 'admin') DESC, u.created_at DESC, u.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, (page - 1) * limit);
  const driveStats = driveStatsByOwner();

  res.json({
    users: rows.map((row) => toAdminUser(row, driveStats)),
    total,
    page,
    limit,
    hasMore: page * limit < total,
    counts: userCounts(),
    defaultQuota: QUOTA_BYTES,
    /* The panel's domains, for the dropdown that filters by them. Sent with
     * the people rather than as its own call so the two always agree. */
    domains: await panelDomains(),
  });
});

adminRouter.post('/users', async (req, res) => {
  const body = req.body || {};
  const name = cleanName(body.name);
  const email = cleanEmail(body.email);
  const password = cleanPassword(body.password);
  const role = parseRole(body.role ?? 'member');
  if (role === 'admin') throw httpError(403, SUPERADMIN_ONLY);
  const quotaBytes = parseQuota(body.quotaBytes ?? null);

  if (getUserByEmail(email)) throw httpError(409, 'An account with that email already exists.');

  /* ONE address, ONE account: when this server already carries mail for
   * the domain, "New user" creates the address alongside the person, so the
   * result is somebody who can actually be reached rather than a
   * Drive-only account. The domain has to carry mail already - see
   * domainCarriesMail for why the first address of a new domain belongs to
   * the control panel instead. */
  const [, userDomain] = email.split('@');
  const mailbox = await domainCarriesMail(userDomain);
  let mailboxAddress = null;
  if (mailbox) {
    await setMailboxPassword(email, password);
    mailboxAddress = email;
  }

  /* With a mailbox, sign-in is the mailbox password checked against
   * Dovecot, so the stored hash is a placeholder nobody knows - a password
   * changed in the control panel then takes effect at once instead of
   * leaving this hash working forever. Without one there is no Dovecot
   * identity to fall back to, so this account keeps a real hash. */
  const passwordHash = mailbox ? await placeholderHash() : await bcrypt.hash(password, 10);
  let userId;
  try {
    const info = db
      .prepare(
        `INSERT INTO users (email, name, password_hash, avatar_color, role, quota_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(email, name, passwordHash, colorForEmail(email), role, quotaBytes, nowIso());
    userId = Number(info.lastInsertRowid);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      throw httpError(409, 'An account with that email already exists.');
    }
    throw err;
  }

  createDefaultFolders(userId);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  createStarterContent(row);
  /* Link it so the sync worker starts pulling mail straight away - without
   * this the account would sit empty until the first sign-in. */
  if (mailboxAddress) linkMailbox({ userId, email: mailboxAddress, password });

  logAudit({
    actor: req.user,
    action: 'admin.user.create',
    target: `${name} (${email})`,
    detail: `Role: ${role === 'admin' ? 'Admin' : 'Member'}${
      quotaBytes ? ` · Storage quota: ${shortBytes(quotaBytes)}` : ''
    }${mailboxAddress ? ` · Mailbox ${mailboxAddress}` : ` · No mailbox (${userDomain} carries no mail here)`}`,
  });

  res.status(201).json({ user: getAdminUserById(userId), defaultQuota: QUOTA_BYTES, mailbox: mailboxAddress });
});

adminRouter.patch('/users/:id', async (req, res) => {
  const target = requireUserRow(req.params.id);
  const body = req.body || {};
  const isSelf = target.id === req.user.id;

  const updates = [];
  const params = [];
  const events = [];
  const now = nowIso();

  let nextName = target.name;
  let nextEmail = target.email;
  let nextRole = target.role === 'admin' ? 'admin' : 'member';
  let nextDisabled = Boolean(target.disabled_at);
  let passwordChanged = false;
  let sessionsRevoked = false;

  if ('name' in body) {
    const name = cleanName(body.name);
    if (name !== target.name) {
      updates.push('name = ?');
      params.push(name);
      nextName = name;
      events.push({ action: 'admin.user.update', detail: `Name: ${target.name} → ${name}` });
    }
  }

  if ('email' in body) {
    const email = cleanEmail(body.email);
    if (email !== target.email.toLowerCase()) {
      const existing = getUserByEmail(email);
      if (existing && existing.id !== target.id) {
        throw httpError(409, 'An account with that email already exists.');
      }
      updates.push('email = ?');
      params.push(email);
      nextEmail = email;
      events.push({ action: 'admin.user.update', detail: `Email: ${target.email} → ${email}` });
    }
  }

  if ('role' in body) {
    const role = parseRole(body.role);
    if (role === 'admin') throw httpError(403, SUPERADMIN_ONLY);
    if (role !== nextRole) {
      if (isSelf && role !== 'admin') {
        throw httpError(400, "You can't change your own administrator role.");
      }
      if (nextRole === 'admin' && !target.disabled_at && role !== 'admin' && !otherActiveAdminExists(target.id)) {
        throw httpError(400, 'At least one active administrator is required.');
      }
      updates.push('role = ?');
      params.push(role);
      events.push({ action: 'admin.user.role', detail: `Role: ${nextRole === 'admin' ? 'Admin' : 'Member'} → ${role === 'admin' ? 'Admin' : 'Member'}` });
      nextRole = role;
    }
  }

  if ('disabled' in body) {
    const disabled = Boolean(body.disabled);
    if (disabled && isSelf) throw httpError(400, "You can't suspend your own account.");
    if (disabled !== Boolean(target.disabled_at)) {
      if (disabled && nextRole === 'admin' && !otherActiveAdminExists(target.id)) {
        throw httpError(400, 'At least one active administrator is required.');
      }
      updates.push('disabled_at = ?');
      params.push(disabled ? now : null);
      nextDisabled = disabled;
      if (disabled) sessionsRevoked = true;
      events.push({
        action: disabled ? 'admin.user.suspend' : 'admin.user.activate',
        detail: disabled ? 'Signed out of all active sessions.' : 'Account can sign in again.',
      });
    }
  }

  if ('quotaBytes' in body) {
    const quota = parseQuota(body.quotaBytes);
    const previous = target.quota_bytes ?? null;
    if (quota !== previous) {
      updates.push('quota_bytes = ?');
      params.push(quota);
      const label = (value) => (value ? shortBytes(value) : `Default (${shortBytes(QUOTA_BYTES)})`);
      events.push({ action: 'admin.user.update', detail: `Storage quota: ${label(previous)} → ${label(quota)}` });
    }
  }

  if ('password' in body && body.password !== null && body.password !== undefined && body.password !== '') {
    const password = cleanPassword(body.password);
    const passwordHash = await bcrypt.hash(password, 10);
    updates.push('password_hash = ?');
    params.push(passwordHash);
    passwordChanged = true;
    sessionsRevoked = true;
    events.push({ action: 'admin.user.password', detail: 'Password reset · existing sessions signed out.' });
  }

  if (updates.length > 0) {
    db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params, target.id);
    if (sessionsRevoked) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
      // An admin changing their own password stays signed in on this device
      // - keeping the superadmin flag this session already carries.
      if (passwordChanged && isSelf) createSession(res, target.id, { superadmin: Boolean(req.user.superadmin) });
    }
    const label = `${nextName} (${nextEmail})`;
    for (const event of events) {
      logAudit({ actor: req.user, action: event.action, target: label, detail: event.detail });
    }
  }

  res.json({
    user: getAdminUserById(target.id),
    defaultQuota: QUOTA_BYTES,
    sessionsRevoked: sessionsRevoked && !(passwordChanged && isSelf),
  });
});

adminRouter.delete('/users/:id', (req, res) => {
  const target = requireUserRow(req.params.id);
  if (target.id === req.user.id) {
    throw httpError(400, "You can't delete your own account from the admin panel.");
  }
  if (target.role === 'admin' && !target.disabled_at && !otherActiveAdminExists(target.id)) {
    throw httpError(400, 'At least one active administrator is required.');
  }

  const keys = new Set();
  for (const row of db
    .prepare('SELECT storage_key FROM drive_items WHERE owner_id = ? AND storage_key IS NOT NULL')
    .all(target.id)) {
    keys.add(row.storage_key);
  }
  for (const row of db
    .prepare('SELECT storage_key FROM attachments WHERE user_id = ? AND storage_key IS NOT NULL')
    .all(target.id)) {
    keys.add(row.storage_key);
  }

  const messageCount = db.prepare('SELECT COUNT(*) AS c FROM messages WHERE user_id = ?').get(target.id).c;
  const driveRows = db
    .prepare("SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS used FROM drive_items WHERE owner_id = ? AND kind = 'file'")
    .get(target.id);

  db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
  for (const key of keys) deleteBlobIfUnreferenced(key);

  logAudit({
    actor: req.user,
    action: 'admin.user.delete',
    target: `${target.name} (${target.email})`,
    detail: `Removed ${messageCount} ${messageCount === 1 ? 'message' : 'messages'} and ${driveRows.files} Drive ${
      driveRows.files === 1 ? 'file' : 'files'
    } (${shortBytes(driveRows.used)}).`,
  });

  res.json({ ok: true, id: target.id });
});

// ---------------------------------------------------------------------------
// Shared links
// ---------------------------------------------------------------------------

adminRouter.get('/shares', (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 120).toLowerCase();
  const rows = db
    .prepare(
      `SELECT d.*, u.name AS owner_name, u.email AS owner_email, u.avatar_color AS owner_color
         FROM drive_items d
         JOIN users u ON u.id = d.owner_id
        WHERE d.kind = 'file' AND d.share_token IS NOT NULL
        ORDER BY d.updated_at DESC, d.id DESC`
    )
    .all();

  // Only links that currently resolve publicly are listed.
  const activeByOwner = new Map();
  const allDriveRows = db
    .prepare('SELECT id, owner_id, parent_id, kind, size, trashed_at, share_token FROM drive_items')
    .all();
  const grouped = new Map();
  for (const row of allDriveRows) {
    if (!grouped.has(row.owner_id)) grouped.set(row.owner_id, []);
    grouped.get(row.owner_id).push(row);
  }
  for (const [ownerId, list] of grouped) activeByOwner.set(ownerId, computeActiveIds(list));

  const items = rows
    .filter((row) => activeByOwner.get(row.owner_id)?.has(row.id))
    .filter((row) => !row.share_expires_at || new Date(row.share_expires_at).getTime() > Date.now())
    .map((row) => ({
      id: row.id,
      name: row.name,
      mime: row.mime,
      size: row.size,
      category: storageCategory(row.mime, row.name),
      token: row.share_token,
      path: `/share/${row.share_token}`,
      owner: {
        id: row.owner_id,
        name: row.owner_name,
        email: row.owner_email,
        avatarColor: row.owner_color,
      },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.share_expires_at || null,
    }))
    .filter((item) => {
      if (!search) return true;
      return (
        item.name.toLowerCase().includes(search) ||
        item.owner.name.toLowerCase().includes(search) ||
        item.owner.email.toLowerCase().includes(search)
      );
    });

  res.json({ items, total: items.length });
});

adminRouter.delete('/shares/:id', (req, res) => {
  const id = toId(req.params.id);
  const row = id
    ? db
        .prepare(
          `SELECT d.*, u.name AS owner_name, u.email AS owner_email
             FROM drive_items d
             JOIN users u ON u.id = d.owner_id
            WHERE d.id = ? AND d.kind = 'file' AND d.share_token IS NOT NULL`
        )
        .get(id)
    : null;
  if (!row) throw httpError(404, 'Share link not found. It may have already been revoked.');

  db.prepare('UPDATE drive_items SET share_token = NULL, share_expires_at = NULL WHERE id = ?').run(row.id);
  logAudit({
    actor: req.user,
    action: 'admin.share.revoke',
    target: `“${row.name}”`,
    detail: `Owner: ${row.owner_name} (${row.owner_email})`,
  });
  res.json({ ok: true, id: row.id });
});

// ---------------------------------------------------------------------------
// Workspace settings
// ---------------------------------------------------------------------------

adminRouter.get('/workspace', (_req, res) => {
  const settings = getWorkspaceSettings();
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const domainCounts = db
    .prepare(
      `SELECT lower(substr(email, instr(email, '@') + 1)) AS domain, COUNT(*) AS c
         FROM users GROUP BY lower(substr(email, instr(email, '@') + 1))`
    )
    .all();
  res.json({
    settings: {
      ...settings,
      defaultQuotaBytes: settings.defaultQuotaBytes ?? null,
    },
    effectiveDefaultQuota: getUserQuota({ quota_bytes: null }),
    systemDefaultQuota: QUOTA_BYTES,
    userCount,
    domainCounts,
  });
});

adminRouter.patch('/workspace', (req, res) => {
  const body = req.body || {};
  const patch = {};
  const changes = [];
  if ('workspaceName' in body) {
    const name = String(body.workspaceName ?? '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 60) throw httpError(400, 'Workspace name must be between 2 and 60 characters.');
    patch.workspaceName = name;
    changes.push(`Name: ${name}`);
  }
  if ('defaultQuotaBytes' in body) {
    if (body.defaultQuotaBytes === null || body.defaultQuotaBytes === '' || body.defaultQuotaBytes === undefined) {
      patch.defaultQuotaBytes = null;
      changes.push('Default quota: system default');
    } else {
      const n = Number(body.defaultQuotaBytes);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < MIN_QUOTA_BYTES || n > MAX_QUOTA_BYTES) {
        throw httpError(400, 'Default quota must be between 1 MB and 1024 GB.');
      }
      patch.defaultQuotaBytes = n;
      changes.push(`Default quota: ${shortBytes(n)}`);
    }
  }
  if ('allowRegistration' in body) {
    patch.allowRegistration = Boolean(body.allowRegistration);
    changes.push(`Self sign-up ${patch.allowRegistration ? 'enabled' : 'disabled'}`);
  }
  if ('undoSeconds' in body) {
    const n = Number(body.undoSeconds);
    if (!Number.isFinite(n) || n < 0 || n > 30) throw httpError(400, 'Undo window must be between 0 and 30 seconds.');
    patch.undoSeconds = Math.round(n);
    changes.push(`Undo window: ${patch.undoSeconds}s`);
  }
  if ('allowedDomains' in body) {
    patch.allowedDomains = normalizeDomains(body.allowedDomains);
    changes.push(`Registration domains: ${patch.allowedDomains.join(', ') || 'any'}`);
  }
  if ('securityNotifications' in body) {
    patch.securityNotifications = Boolean(body.securityNotifications);
    changes.push(`Security alerts ${patch.securityNotifications ? 'on' : 'off'}`);
  }
  if (Object.keys(patch).length === 0) throw httpError(400, 'Nothing to update.');
  const settings = updateWorkspaceSettings(patch);
  logAudit({
    actor: req.user,
    action: 'admin.workspace.update',
    target: settings.workspaceName,
    detail: changes.join(' · ').slice(0, 500),
  });
  emitAll('workspace:changed', { workspaceName: settings.workspaceName });
  res.json({ settings });
});

// ---------------------------------------------------------------------------
// Security dashboard
// ---------------------------------------------------------------------------

adminRouter.get('/security', (_req, res) => {
  const now = nowIso();
  const sessions = db
    .prepare(
      `SELECT s.user_id, s.created_at, s.expires_at, u.name, u.email, u.avatar_color, u.role
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.expires_at > ?
        ORDER BY s.created_at DESC`
    )
    .all(now);
  const sessionsByUser = new Map();
  for (const s of sessions) {
    if (!sessionsByUser.has(s.user_id)) sessionsByUser.set(s.user_id, { ...s, sessions: 0 });
    sessionsByUser.get(s.user_id).sessions += 1;
  }
  const activeSessions = [...sessionsByUser.values()].map((s) => ({
    userId: s.user_id,
    name: s.name,
    email: s.email,
    avatarColor: s.avatar_color,
    role: s.role === 'admin' ? 'admin' : 'member',
    sessions: s.sessions,
    latestCreatedAt: s.created_at,
    expiresAt: s.expires_at,
  }));
  const recentLogins = db
    .prepare("SELECT * FROM audit_log WHERE action IN ('auth.login','auth.register','auth.login.failed') ORDER BY id DESC LIMIT 25")
    .all()
    .map(toAuditEntry);
  const failedWindow = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const failed24h = db
    .prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'auth.login.failed' AND created_at >= ?")
    .get(failedWindow).c;
  const adminActions = db
    .prepare("SELECT * FROM audit_log WHERE action LIKE 'admin.%' OR action LIKE 'mail.%' ORDER BY id DESC LIMIT 25")
    .all()
    .map(toAuditEntry);
  const suspended = db
    .prepare('SELECT id, name, email, disabled_at, role FROM users WHERE disabled_at IS NOT NULL ORDER BY disabled_at DESC')
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role === 'admin' ? 'admin' : 'member',
      disabledAt: row.disabled_at,
    }));
  const expiringShares = db
    .prepare(
      `SELECT d.id, d.name, d.share_token, d.share_expires_at, u.name AS owner_name, u.email AS owner_email
         FROM drive_items d JOIN users u ON u.id = d.owner_id
        WHERE d.share_token IS NOT NULL AND d.share_expires_at IS NOT NULL
          AND d.share_expires_at > ? AND d.share_expires_at <= ?
        ORDER BY d.share_expires_at ASC LIMIT 20`
    )
    .all(now, new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString())
    .map((row) => ({
      id: row.id,
      name: row.name,
      token: row.share_token,
      path: `/share/${row.share_token}`,
      expiresAt: row.share_expires_at,
      ownerName: row.owner_name,
      ownerEmail: row.owner_email,
    }));
  const totalSessions = sessions.length;
  const mailAccounts = db.prepare('SELECT COUNT(*) AS c FROM mail_accounts').get().c;
  const labelsCount = db.prepare('SELECT COUNT(*) AS c FROM labels').get().c;
  res.json({
    summary: {
      activeSessions: totalSessions,
      activeUsers: activeSessions.length,
      failedLogins24h: failed24h,
      suspendedUsers: suspended.length,
      expiringShares: expiringShares.length,
      mailAccounts,
      labelsCount,
      generatedAt: now,
    },
    activeSessions,
    recentLogins,
    adminActions,
    suspended,
    expiringShares,
  });
});

adminRouter.post('/security/revoke-other-sessions', (req, res) => {
  const info = db.prepare('DELETE FROM sessions WHERE user_id != ?').run(req.user.id);
  logAudit({
    actor: req.user,
    action: 'admin.security.revoke_sessions',
    target: 'All other accounts',
    detail: `Signed out ${info.changes} session${info.changes === 1 ? '' : 's'}.`,
  });
  res.json({ ok: true, revoked: info.changes });
});

adminRouter.post('/security/cleanup-expired-sessions', (req, res) => {
  const info = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso());
  logAudit({
    actor: req.user,
    action: 'admin.security.cleanup_sessions',
    target: 'Expired sessions',
    detail: `Removed ${info.changes} expired session${info.changes === 1 ? '' : 's'}.`,
  });
  res.json({ ok: true, removed: info.changes });
});

// ---------------------------------------------------------------------------
// Activity log
// ---------------------------------------------------------------------------

adminRouter.get('/audit', (req, res) => {
  const category = ['admin', 'auth'].includes(String(req.query.category)) ? String(req.query.category) : '';
  const { page: requestedPage, limit } = readPaging(req.query, 20, 50);

  const whereSql = category ? 'WHERE action LIKE ?' : '';
  const params = category ? [`${category}.%`] : [];

  const total = db.prepare(`SELECT COUNT(*) AS c FROM audit_log ${whereSql}`).get(...params).c;
  const lastPage = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(requestedPage, lastPage);
  const rows = db
    .prepare(`SELECT * FROM audit_log ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, (page - 1) * limit);

  res.json({
    items: rows.map(toAuditEntry),
    total,
    page,
    limit,
    hasMore: page * limit < total,
  });
});
