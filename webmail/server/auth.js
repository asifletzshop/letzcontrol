import crypto from 'node:crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import { COOKIE_NAME, SESSION_DAYS, smtpConfigured, SSO_SECRET, SSO_EMAIL, PANEL_ORIGIN } from './config.js';
import { db, createDefaultFolders, getUserByEmail, getUserQuota, nowIso, publicUser } from './db.js';
import { createStarterContent } from './starter.js';
import { logAudit } from './audit.js';
import { getWorkspaceSettings, isAllowedDomain, isDriveAllowedFor, isSignupEnabled } from './settings.js';
import { verifyMailboxPassword, linkMailbox, encryptPassword } from './mailAccounts.js';
import { domainAdminOf, setMailboxPassword } from './domainadmin.js';
import { toId } from './errors.js';

export const authRouter = express.Router();

const AVATAR_COLORS = ['#3454f5', '#0e9384', '#d9480f', '#7c3aed', '#c2255c', '#0b7285', '#5c7cfa'];

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function cookieHeader(token, maxAgeSeconds) {
  const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

/** A session is either an ordinary one or - when it was handed over by the
 *  control panel's admin link (opts.superadmin) - a SUPERADMIN session: the
 *  webmail's full admin section and nothing else. The flag lives here, on
 *  the session, so no mailbox address ever holds superadmin power by
 *  logging in. */
export function createSession(res, userId, opts = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 24 * 3600 * 1000);
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now.toISOString());
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, superadmin, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(hashToken(token), userId, opts.superadmin ? 1 : 0, expires.toISOString(), now.toISOString());
  res.setHeader('Set-Cookie', cookieHeader(token, SESSION_DAYS * 24 * 3600));
}

export function destroySession(req, res) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  res.setHeader('Set-Cookie', cookieHeader('', 0));
}

export function attachUser(req, _res, next) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return next();
  const row = db
    .prepare(
      `SELECT u.*, s.superadmin AS session_superadmin FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL`
    )
    .get(hashToken(token), nowIso());
  if (row) req.user = { ...publicUser(row), superadmin: row.session_superadmin === 1 };
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in to continue.' });
  next();
}

export function mailSettingsFor(userRow) {
  return {
    signatureHtml: userRow.signature_html || '',
    autoReplyEnabled: Boolean(userRow.auto_reply_enabled),
    autoReplySubject: userRow.auto_reply_subject || '',
    autoReplyBody: userRow.auto_reply_body || '',
    undoSeconds: Number.isInteger(userRow.undo_seconds) ? userRow.undo_seconds : 5,
  };
}

function sessionPayload(user) {
  const workspace = getWorkspaceSettings();
  return {
    /* domainAdmin is the SCOPED panel: `admin@<domain>` runs that one
     * domain's mail panel; workspace admins ignore it and get the full
     * panel (role === 'admin' is checked first by the router).
     * driveAllowed comes from the same domain policy the Drive routes
     * enforce, so the UI and the server can never disagree.
     * superadmin exists only on a session handed over by the control
     * panel's admin link - never on a mailbox address itself. */
    user: {
      ...publicUser(user),
      domainAdmin: domainAdminOf(user.email),
      driveAllowed: isDriveAllowedFor(user.email),
      superadmin: Boolean(user.superadmin),
      panelOrigin: PANEL_ORIGIN || null,
    },
    mailMode: smtpConfigured ? 'smtp' : 'demo',
    quotaBytes: getUserQuota(user),
    settings: mailSettingsFor(user),
    workspace: {
      name: workspace.workspaceName,
      allowedDomains: workspace.allowedDomains,
      allowRegistration: workspace.allowRegistration,
    },
  };
}

authRouter.get('/settings', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ settings: mailSettingsFor(row) });
});

authRouter.patch('/settings', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const body = req.body || {};
  const updates = [];
  const params = [];
  if ('signatureHtml' in body) {
    const html = String(body.signatureHtml ?? '').slice(0, 20000);
    updates.push('signature_html = ?');
    params.push(html);
  }
  if ('autoReplyEnabled' in body) {
    updates.push('auto_reply_enabled = ?');
    params.push(body.autoReplyEnabled ? 1 : 0);
  }
  if ('autoReplySubject' in body) {
    updates.push('auto_reply_subject = ?');
    params.push(String(body.autoReplySubject ?? '').slice(0, 300));
  }
  if ('autoReplyBody' in body) {
    updates.push('auto_reply_body = ?');
    params.push(String(body.autoReplyBody ?? '').slice(0, 10000));
  }
  if ('undoSeconds' in body) {
    const n = Number(body.undoSeconds);
    if (!Number.isFinite(n) || n < 0 || n > 30) {
      return res.status(400).json({ error: 'Undo window must be between 0 and 30 seconds.' });
    }
    updates.push('undo_seconds = ?');
    params.push(Math.round(n));
  }
  if (updates.length > 0) {
    db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params, req.user.id);
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ settings: mailSettingsFor(row) });
});

// Simple in-memory brute-force guard for the login endpoint.
const attempts = new Map();

/**
 * Change the password of one of THIS user's linked mailboxes from Mail
 * settings. The current password is proven against the live IMAP server
 * first (the truth, not a stored copy), then the new one is written to
 * the mail server's own table - so Roundcube and every other client see
 * it at once - and to the encrypted copy LetzMail syncs with, so syncing
 * keeps working. Only mailboxes on THIS server can be changed here; an
 * externally linked one keeps its provider's password.
 */
authRouter.post('/mailbox-password', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Please sign in to continue.' });
  const current = String(req.body?.currentPassword || '');
  const password = String(req.body?.password || '');
  if (password.length < 8 || password.length > 72) {
    return res.status(400).json({ error: 'Password must be between 8 and 72 characters.' });
  }
  if (!current) return res.status(400).json({ error: 'Enter your current password.' });
  const wanted = toId(req.body?.accountId);
  const accounts = db
    .prepare('SELECT id, email, host FROM mail_accounts WHERE user_id = ? ORDER BY created_at')
    .all(req.user.id);
  const local = accounts.filter((a) => a.host === '127.0.0.1' || a.host === 'localhost');
  if (!accounts.length) {
    return res
      .status(404)
      .json({ error: 'No mailbox is linked to this account yet - connect one under Import mail first.' });
  }
  if (!local.length) {
    return res
      .status(400)
      .json({ error: 'The linked mailbox lives on another server - change its password with that provider.' });
  }
  const account =
    (wanted && local.find((a) => a.id === wanted)) ||
    local.find((a) => a.email === req.user.email) ||
    (local.length === 1 ? local[0] : null);
  if (!account) {
    return res.status(400).json({ error: 'Choose which mailbox to change.' });
  }
  const ok = await verifyMailboxPassword(account.email, current);
  if (!ok) {
    return res.status(400).json({ error: 'The current password is not correct.' });
  }
  await setMailboxPassword(account.email, password);
  db
    .prepare('UPDATE mail_accounts SET password_enc = ?, last_error = NULL WHERE id = ?')
    .run(encryptPassword(password), account.id);
  logAudit({ actor: req.user, action: 'auth.mailbox_password.changed', target: account.email });
  res.json({ ok: true, address: account.email });
});
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 10 * 60 * 1000;

function attemptKey(req, email) {
  return `${req.ip || 'local'}:${String(email || '').toLowerCase()}`;
}

function isLocked(key) {
  const entry = attempts.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    attempts.delete(key);
    return false;
  }
  return entry.count >= MAX_ATTEMPTS;
}

function recordFailure(key) {
  const entry = attempts.get(key);
  if (!entry || Date.now() > entry.resetAt) {
    attempts.set(key, { count: 1, resetAt: Date.now() + WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

authRouter.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  /* The superadmin flag is a property of the SESSION, so it travels from
   * attachUser's lookup rather than from the users table. */
  res.json(sessionPayload({ ...row, superadmin: req.user.superadmin }));
});

authRouter.post('/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) {
    return res.status(400).json({ error: 'Enter your email and password.' });
  }
  const key = attemptKey(req, email);
  if (isLocked(key)) {
    return res.status(429).json({ error: 'Too many sign-in attempts. Please wait a few minutes.' });
  }
  let row = getUserByEmail(email);
  let ok = row ? await bcrypt.compare(password, row.password_hash) : false;

  /* An address created in the control panel has no LetzMail password of its
   * own. When the local check does not pass, ask this server's Dovecot
   * (IMAP on loopback) whether the caller is the mailbox owner - the same
   * check Roundcube makes. A pass provisions the LetzMail account on the spot
   * and links (or refreshes) the mailbox, so its mail starts syncing in. */
  if (!ok) {
    const owner = await verifyMailboxPassword(email, password);
    if (owner) {
      if (!row) {
        const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
        const name =
          email
            .split('@')[0]
            .replace(/[._-]+/g, ' ')
            .replace(/\b\w/g, (c) => c.toUpperCase())
            .slice(0, 60) || email;
        /* They never sign in with a local password (their mailbox password
         * is the credential), so the hash is a random placeholder that * nobody knows. */
        const placeholder = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
        try {
          const info = db
            .prepare(
              'INSERT INTO users (email, name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)'
            )
            .run(email, name, placeholder, color, nowIso());
          row = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
          createDefaultFolders(row.id);
          createStarterContent(row);
          logAudit({
            actor: row,
            action: 'auth.register.mailbox',
            target: email,
            detail: 'Created from a control-panel mailbox sign-in',
          });
        } catch (err) {
          if (!String(err?.message || '').includes('UNIQUE')) throw err;
          row = getUserByEmail(email); // lost a race: use the account that won
        }
      }
      if (row) {
        linkMailbox({ userId: row.id, email, password });
        ok = true;
      }
    }
  }

  if (!row || !ok) {
    recordFailure(key);
    logAudit({
      actor: { id: null, name: 'Failed sign-in', email: '' },
      action: 'auth.login.failed',
      target: email,
      detail: `IP ${req.ip || 'local'}`,
    });
    return res.status(401).json({ error: 'Incorrect email or password.' });
  }
  if (row.disabled_at) {
    return res.status(403).json({
      error: 'This account has been suspended. Contact an administrator if you think this is a mistake.',
    });
  }
  attempts.delete(key);
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), row.id);
  createSession(res, row.id);
  logAudit({ actor: row, action: 'auth.login', target: row.email });
  res.json(sessionPayload(row));
});

/**
 * Is self sign-up open for the domain this page is being served from?
 *
 * The login page asks before offering "Create account": offering it and then
 * refusing is worse than not offering it at all. The domain comes from the
 * name the browser is on - mail.<domain> and <domain>/webmail both name the
 * same domain - so it is not something a visitor gets to choose, and a name
 * that is not a domain at all is simply closed.
 *
 * No session: this is read before anybody has signed in.
 */
authRouter.get('/signup-status', (req, res) => {
  const asked = String(req.query.domain || '').trim().toLowerCase();
  const host = String(req.headers.host || '').split(':')[0].toLowerCase();
  const candidate = asked || host.replace(/^mail\./, '');
  const valid = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(candidate);
  const domain = valid ? candidate : null;
  res.json({
    domain,
    enabled: Boolean(domain) && isSignupEnabled(domain) && getWorkspaceSettings().allowRegistration,
  });
});

authRouter.post('/register', async (req, res) => {
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (name.length < 2 || name.length > 60) {
    return res.status(400).json({ error: 'Please enter your name (2–60 characters).' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }
  if (password.length > 72) {
    return res.status(400).json({ error: 'Password is too long (maximum 72 characters).' });
  }
  if (getUserByEmail(email)) {
    return res.status(409).json({ error: 'An account with that email already exists.' });
  }
  const workspace = getWorkspaceSettings();
  if (!workspace.allowRegistration) {
    return res.status(403).json({ error: 'New sign-ups are disabled for this workspace. Ask an administrator for an invite.' });
  }
  /* Self sign-up is per domain, and the domain's own administrator is the
   * one who opens it - they are the one who has to deal with the accounts
   * that arrive. A workspace-wide list of allowed domains was a second
   * place to keep the same fact, which is why there is no longer one. */
  const signupDomain = email.split('@')[1];
  if (!isSignupEnabled(signupDomain)) {
    return res.status(403).json({
      error: `Accounts on ${signupDomain} are not open for self sign-up. Ask that domain's administrator to enable it.`,
    });
  }
  if (workspace.allowedDomains?.length && !isAllowedDomain(email)) {
    return res.status(403).json({
      error: 'Use an email address on this workspace’s allowed domains.',
    });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  let userId;
  try {
    const info = db
      .prepare(
        'INSERT INTO users (email, name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(email, name, passwordHash, color, nowIso());
    userId = Number(info.lastInsertRowid);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      return res.status(409).json({ error: 'An account with that email already exists.' });
    }
    throw err;
  }

  createDefaultFolders(userId);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  createStarterContent(user);
  createSession(res, userId);
  logAudit({ actor: user, action: 'auth.register', target: user.email });
  res.status(201).json(sessionPayload(user));
});

authRouter.post('/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

/* Signed out on arrival.
 *
 * The control panel's toolbar has a Webmail button that must open the
 * webmail WITHOUT dropping the visitor into whoever this browser already
 * is. Only the webmail can drop its own cookie - the panel cannot set a
 * cookie for another origin - so the panel hands off to this instead.
 *
 * A GET, because that is what a browser follows from a redirect; the POST
 * above stays for the app's own Sign out, which reports the result. The
 * worst a GET logout can be made to do is log someone out: it changes no
 * data and deletes nothing but the session this browser already holds.
 */
authRouter.get('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/');
});

/* ------------------------------------------------------------------ */
/* Single sign-on from the control panel                               */
/* ------------------------------------------------------------------ */

/** Tickets already spent, kept past their expiry so one ticket can sign in
 * exactly once. Single process, so memory is enough. */
const ssoSpent = new Map();

/** The control panel redirects here with a signed one-minute ticket: the
 * panel has already proved who the visitor is, so no password is asked
 * again - the ticket signs in SSO_EMAIL. An optional `.admin` segment in
 * the signed payload asks to land on the admin section instead of the
 * inbox, and carries the PANEL'S OWN ORIGIN (base64url) so the admin view
 * can frame the exact address the admin opened the panel from. Anything
 * invalid lands on the normal login page, where any control-panel mailbox
 * can sign in with its own mailbox password. Returns { target,
 * panelOrigin } or null when the ticket is not acceptable. */
function ssoTicketTarget(ticket) {
  if (!SSO_SECRET || typeof ticket !== 'string' || ticket.length > 600) return null;
  const dot = ticket.lastIndexOf('.');
  if (dot < 2) return null;
  const payload = ticket.slice(0, dot);
  const sig = ticket.slice(dot + 1);
  const expect = crypto.createHmac('sha256', SSO_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const [expRaw, jti, target = '', originPart = ''] = payload.split('.');
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || !jti || Date.now() > exp * 1000) return null;
  /* Three shapes: nothing at all (the configured address), `admin` (that
   * address's admin section), or `user:<base64url email>` - the panel naming
   * the specific mailbox whose webmail to open. The email is base64url
   * because the payload is split on "." and an address is full of them. */
  let actAs = null;
  if (target.startsWith('user:')) {
    let decoded = '';
    try {
      decoded = Buffer.from(target.slice(5), 'base64url').toString('utf8');
    } catch {
      return null;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(decoded) || decoded.length > 254) return null;
    actAs = decoded;
  } else if (target !== '' && target !== 'admin') {
    return null;
  }
  let panelOrigin = null;
  if (originPart) {
    try {
      const decoded = Buffer.from(originPart, 'base64url').toString('utf8');
      if (/^https?:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/.test(decoded)) panelOrigin = decoded;
    } catch {
      /* a malformed origin simply falls back to the configured default */
    }
  }
  const now = Date.now();
  for (const [key, until] of ssoSpent) if (until < now) ssoSpent.delete(key);
  if (ssoSpent.has(jti)) return null;
  ssoSpent.set(jti, exp * 1000 + 60000);
  return { target, actAs, panelOrigin };
}

authRouter.get('/sso', (req, res) => {
  if (!SSO_SECRET || !SSO_EMAIL) {
    return res.status(404).json({ error: 'Single sign-on is not configured.' });
  }
  const ticket = ssoTicketTarget(String(req.query.ticket || ''));
  if (ticket === null) return res.redirect('/');
  /* Which address to sign in: the one the panel named for this handoff, or
   * the configured one for an ordinary or admin handoff. A named address is
   * only ever a mailbox the panel already authorized for its own caller -
   * the ticket is signed with the shared secret, which nothing else has. */
  const email = ticket.actAs || SSO_EMAIL;
  const row = getUserByEmail(email);
  if (!row || row.disabled_at) return res.redirect('/');
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), row.id);
  /* The admin handoff (target 'admin') is the ONLY way a superadmin
   * session comes to exist: the ticket is signed with the control panel's
   * secret and the panel only offers it to its own administrators. An
   * ordinary webmail handoff - or any direct login - never gets it, and
   * neither does naming an address to act as. */
  createSession(res, row.id, { superadmin: ticket.target === 'admin' });
  /* The panel's own origin rides along in a readable cookie, so the admin
   * view frames exactly the address this handoff came from - the public
   * IP, a tunnel's localhost, a hostname - with the session that already
   * lives there. */
  if (ticket.panelOrigin) {
    const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
    res.append(
      'Set-Cookie',
      `letz_panel_origin=${encodeURIComponent(ticket.panelOrigin)}; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 24 * 3600}${secure}`
    );
  }
  logAudit({
    actor: row,
    action: 'auth.sso',
    target: row.email,
    detail:
      ticket.target === 'admin'
        ? `Superadmin handoff by the control panel${ticket.panelOrigin ? ` (${ticket.panelOrigin})` : ''}`
        : ticket.actAs
          ? `Opened for ${ticket.actAs} by the control panel`
          : 'Signed in by the control panel',
  });
  /* `embed=1` keeps the request inside the control panel's frame: the
   * admin view then renders only its own sections, because the panel's
   * menu is already around it. */
  const embed = req.query.embed === '1' ? '?embed=1' : '';
  res.redirect(ticket.target === 'admin' ? `/admin${embed}` : '/mail');
});
