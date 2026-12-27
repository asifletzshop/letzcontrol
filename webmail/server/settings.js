import { db } from './db.js';

export const DEFAULT_SETTINGS = {
  workspaceName: 'LetzMail Workspace',
  defaultQuotaBytes: null,
  allowedDomains: [],
  allowRegistration: true,
  undoSeconds: 5,
  securityNotifications: true,
};

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM workspace_settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return row.value;
  }
}

export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO workspace_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, JSON.stringify(value));
}

export function getWorkspaceSettings() {
  const row = db.prepare('SELECT key, value FROM workspace_settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const item of row) {
    try {
      out[item.key] = JSON.parse(item.value);
    } catch {
      out[item.key] = item.value;
    }
  }
  return out;
}

export function updateWorkspaceSettings(patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (key in DEFAULT_SETTINGS) setSetting(key, value);
  }
  return getWorkspaceSettings();
}

export function normalizeDomains(input) {
  const raw = Array.isArray(input) ? input : String(input || '').split(/[\s,;]+/);
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    const domain = String(value || '')
      .trim()
      .toLowerCase()
      .replace(/^@/, '')
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
    if (!domain) continue;
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
      const err = new Error(`“${value}” is not a valid domain name.`);
      err.status = 400;
      throw err;
    }
    if (!seen.has(domain)) {
      seen.add(domain);
      out.push(domain);
    }
  }
  return out;
}

export function isAllowedDomain(email) {
  const domain = String(email || '').split('@').pop().toLowerCase();
  if (!domain) return false;
  if (domain === 'letzmail.dev') return true;
  const settings = getWorkspaceSettings();
  return (settings.allowedDomains || []).includes(domain);
}

/* ---------------------------------------------------------------------------
 * Per-domain self sign-up.
 *
 * Each domain's own administrator decides whether people may create an
 * account on it - they are the one who has to deal with the accounts, and a
 * workspace-wide list of allowed domains was a second place to maintain the
 * same fact. Stored as a map of the domains that have said yes, so the
 * answer for a domain is a lookup rather than a scan, and a domain that has
 * not asked is simply absent.
 * ------------------------------------------------------------------------- */
const SIGNUP_KEY = 'domainSignup';

export function getDomainSignupMap() {
  const raw = getSetting(SIGNUP_KEY, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

/** Is self sign-up open for this domain? */
export function isSignupEnabled(domain) {
  const d = String(domain || '').trim().toLowerCase();
  if (!d) return false;
  return getDomainSignupMap()[d] === true;
}

/** Open or close self sign-up for one domain. Returns the new state. */
export function setDomainSignup(domain, enabled) {
  const d = String(domain || '').trim().toLowerCase();
  const map = getDomainSignupMap();
  if (enabled) map[d] = true;
  else delete map[d];
  setSetting(SIGNUP_KEY, map);
  return Boolean(map[d]);
}

/* ---------------------------------------------------------------------------
 * Per-domain Drive policy - the domain administrator's own settings.
 *
 * { [domain]: { driveAllowed: boolean, emailQuotaBytes: number } }
 *
 * driveAllowed  off = every address on the domain loses Drive (routes refuse,
 *               the tab hides); absent = on, so a domain with no policy
 *               behaves exactly as it always did.
 * emailQuotaBytes  THE email allotment, and Drive uses exactly this space -
 *               getUserQuota returns it for every address on the domain.
 * ------------------------------------------------------------------------- */
const DOMAIN_DRIVE_KEY = 'domainDrive';

export function getDomainDriveMap() {
  const raw = getSetting(DOMAIN_DRIVE_KEY, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export function domainDriveFor(domain) {
  return getDomainDriveMap()[String(domain || '').toLowerCase()] || null;
}

export function updateDomainDrive(domain, patch) {
  const map = getDomainDriveMap();
  const key = String(domain).toLowerCase();
  map[key] = { ...map[key], ...patch };
  setSetting(DOMAIN_DRIVE_KEY, map);
  return map[key];
}

/** Drive is on unless THIS ADDRESS's policy or its domain's says no. */
export function isDriveAllowedFor(email) {
  const addr = String(email || '').toLowerCase();
  const own = getEmailDriveMap()[addr];
  if (own && 'driveAllowed' in own) return own.driveAllowed !== false;
  const domain = addr.split('@')[1] || '';
  const s = domain && getDomainDriveMap()[domain];
  return !s || s.driveAllowed !== false;
}

/** The email allotment for an address: its OWN policy first (set when the
 *  mailbox was created), then the domain's, then null for the caller's
 *  existing fallbacks. */
export function domainQuotaForEmail(email) {
  const addr = String(email || '').toLowerCase();
  const own = Number(getEmailDriveMap()[addr]?.emailQuotaBytes);
  if (Number.isFinite(own) && own > 0) return own;
  const domain = addr.split('@')[1] || '';
  const s = domain && getDomainDriveMap()[domain];
  const q = s && Number(s.emailQuotaBytes);
  return Number.isFinite(q) && q > 0 ? q : null;
}

/* ---------------------------------------------------------------------------
 * Per-EMAIL policy - what the domain administrator chooses on the create
 * form: { [address]: { driveAllowed, emailQuotaBytes } }. More specific
 * than the domain policy: an address with its own setting keeps it even
 * when the domain's default later changes. Cleared when the mailbox is
 * deleted.
 * ------------------------------------------------------------------------- */
const EMAIL_DRIVE_KEY = 'emailDrive';

export function getEmailDriveMap() {
  const raw = getSetting(EMAIL_DRIVE_KEY, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export function emailDriveFor(address) {
  return getEmailDriveMap()[String(address || '').toLowerCase()] || null;
}

export function updateEmailDrive(address, patch) {
  const map = getEmailDriveMap();
  const key = String(address).toLowerCase();
  map[key] = { ...map[key], ...patch };
  setSetting(EMAIL_DRIVE_KEY, map);
  return map[key];
}

export function clearEmailDrive(address) {
  const map = getEmailDriveMap();
  const key = String(address).toLowerCase();
  if (!(key in map)) return;
  delete map[key];
  setSetting(EMAIL_DRIVE_KEY, map);
}

/**
 * Set - or, with null, clear - one address's own email space.
 *
 * Clearing takes the address back to its domain's default rather than
 * leaving a zero or stale number behind, and it leaves any Drive switch the
 * address has alone: wanting the domain's default space back says nothing
 * about whether Drive is on for this address. An entry with nothing left in
 * it is removed entirely, so the map holds no empty records.
 */
export function setEmailQuota(address, bytes) {
  const map = getEmailDriveMap();
  const key = String(address).toLowerCase();
  const entry = { ...(map[key] || {}) };
  if (bytes === null || bytes === undefined) delete entry.emailQuotaBytes;
  else entry.emailQuotaBytes = bytes;
  if (Object.keys(entry).length) map[key] = entry;
  else delete map[key];
  setSetting(EMAIL_DRIVE_KEY, map);
  return map[key] || null;
}
