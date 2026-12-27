import fs from 'node:fs';
import Database from 'better-sqlite3';
import { DATA_DIR, BLOB_DIR, DB_PATH, QUOTA_BYTES } from './config.js';

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BLOB_DIR, { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar_color TEXT NOT NULL DEFAULT '#3454f5',
    role TEXT NOT NULL DEFAULT 'member',
    disabled_at TEXT,
    quota_bytes INTEGER,
    last_login_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'custom',
    position INTEGER NOT NULL DEFAULT 100,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_system_role
    ON folders(user_id, role) WHERE role != 'custom';

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    from_name TEXT NOT NULL,
    from_email TEXT NOT NULL,
    to_json TEXT NOT NULL DEFAULT '[]',
    cc_json TEXT NOT NULL DEFAULT '[]',
    bcc_json TEXT NOT NULL DEFAULT '[]',
    subject TEXT NOT NULL DEFAULT '',
    preview TEXT NOT NULL DEFAULT '',
    body_html TEXT NOT NULL DEFAULT '',
    body_text TEXT NOT NULL DEFAULT '',
    is_read INTEGER NOT NULL DEFAULT 0,
    is_starred INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_user_folder
    ON messages(user_id, folder_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    drive_item_id INTEGER,
    name TEXT NOT NULL,
    mime TEXT NOT NULL DEFAULT 'application/octet-stream',
    size INTEGER NOT NULL DEFAULT 0,
    storage_key TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);

  CREATE TABLE IF NOT EXISTS drive_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id INTEGER REFERENCES drive_items(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('folder', 'file')),
    mime TEXT NOT NULL DEFAULT 'application/octet-stream',
    size INTEGER NOT NULL DEFAULT 0,
    storage_key TEXT,
    starred INTEGER NOT NULL DEFAULT 0,
    trashed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    share_token TEXT UNIQUE
  );
  CREATE INDEX IF NOT EXISTS idx_drive_owner_parent
    ON drive_items(owner_id, parent_id);

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER,
    actor_name TEXT NOT NULL DEFAULT '',
    actor_email TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(id DESC);

  CREATE TABLE IF NOT EXISTS labels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#3454f5',
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_labels_user_name ON labels(user_id, lower(name));

  CREATE TABLE IF NOT EXISTS message_labels (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (message_id, label_id)
  );

  CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL COLLATE NOCASE,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_user_email ON contacts(user_id, email COLLATE NOCASE);

  CREATE TABLE IF NOT EXISTS mail_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    protocol TEXT NOT NULL CHECK (protocol IN ('imap', 'pop3')),
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    secure INTEGER NOT NULL DEFAULT 1,
    username TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    last_uid INTEGER NOT NULL DEFAULT 0,
    last_sync_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workspace_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auto_reply_log (
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_sent_at TEXT NOT NULL,
    PRIMARY KEY (sender_id, recipient_id)
  );
`);

// --- Lightweight migrations for databases created before a column existed ----
function ensureUserColumn(column, definition) {
  const columns = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE users ADD COLUMN ${definition}`);
}

ensureUserColumn('role', "role TEXT NOT NULL DEFAULT 'member'");
ensureUserColumn('disabled_at', 'disabled_at TEXT');
ensureUserColumn('quota_bytes', 'quota_bytes INTEGER');
ensureUserColumn('last_login_at', 'last_login_at TEXT');
ensureUserColumn('signature_html', "signature_html TEXT NOT NULL DEFAULT ''");
ensureUserColumn('auto_reply_enabled', 'auto_reply_enabled INTEGER NOT NULL DEFAULT 0');
ensureUserColumn('auto_reply_subject', "auto_reply_subject TEXT NOT NULL DEFAULT ''");
ensureUserColumn('auto_reply_body', "auto_reply_body TEXT NOT NULL DEFAULT ''");
ensureUserColumn('undo_seconds', 'undo_seconds INTEGER NOT NULL DEFAULT 5');

function ensureTableColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
}
ensureTableColumn('drive_items', 'share_expires_at', 'share_expires_at TEXT');
/* Share links used to be a bare bearer token: whoever held the URL held
 * the file, forever. These three add the two things that were missing -
 * a password, and a number of times the link may be used - alongside the
 * expiry that already existed. */
ensureTableColumn('drive_items', 'share_password_hash', 'share_password_hash TEXT');
ensureTableColumn('drive_items', 'share_max_downloads', 'share_max_downloads INTEGER');
ensureTableColumn('drive_items', 'share_downloads', 'share_downloads INTEGER NOT NULL DEFAULT 0');
ensureTableColumn('messages', 'is_auto_reply', 'is_auto_reply INTEGER NOT NULL DEFAULT 0');
ensureTableColumn('messages', 'scheduled_at', 'scheduled_at TEXT');
ensureTableColumn('messages', 'external_id', 'external_id TEXT');
/* The superadmin flag lives on the SESSION, never on the user: only a
 * ticket from the control panel can set it (see auth.js SSO), so no email
 * address - domain admin or otherwise - ever holds it by itself. */
ensureTableColumn('sessions', 'superadmin', 'superadmin INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_scheduled ON messages(scheduled_at)');
db.exec(
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_external ON messages(user_id, external_id) WHERE external_id IS NOT NULL'
);

// The old "no administrator yet → promote the first account" net is gone
// ON PURPOSE: the admin panel is reached through the control panel's
// superadmin handoff (auth.js SSO), and workspace administration must
// never belong to a mailbox address - a domain admin or otherwise.
// Promotion from inside the webmail is refused (admin.js), so no
// boot-time back door may quietly recreate a role admin on restart.

export const SYSTEM_FOLDERS = [
  { role: 'inbox', name: 'Inbox', position: 0 },
  { role: 'sent', name: 'Sent', position: 1 },
  { role: 'drafts', name: 'Drafts', position: 2 },
  { role: 'archive', name: 'Archive', position: 3 },
  { role: 'spam', name: 'Spam', position: 4 },
  { role: 'trash', name: 'Trash', position: 5 },
];

export function nowIso() {
  return new Date().toISOString();
}

export function createDefaultFolders(userId) {
  const insert = db.prepare(
    'INSERT INTO folders (user_id, name, role, position, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  const tx = db.transaction(() => {
    for (const f of SYSTEM_FOLDERS) {
      insert.run(userId, f.name, f.role, f.position, nowIso());
    }
  });
  tx();
  return getUserFolders(userId);
}

export function getUserFolders(userId) {
  return db
    .prepare(
      `SELECT * FROM folders WHERE user_id = ?
       ORDER BY CASE role WHEN 'custom' THEN 1 ELSE 0 END, position ASC, id ASC`
    )
    .all(userId);
}

export function getFolderByRole(userId, role) {
  return db.prepare('SELECT * FROM folders WHERE user_id = ? AND role = ?').get(userId, role);
}

export function getUserByEmail(email) {
  return db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(email);
}

/** The storage quota for a user: their domain's email allotment first (the
 *  domain administrator's setting - Drive uses exactly the space the email
 *  is allotted), then their admin-set override, then the default. */
export function getUserQuota(userOrId) {
  const row =
    typeof userOrId === 'number' || typeof userOrId === 'bigint'
      ? db.prepare('SELECT quota_bytes, email FROM users WHERE id = ?').get(Number(userOrId))
      : userOrId;
  try {
    const addr = String(row?.email || '').toLowerCase();
    if (addr) {
      const ownRow = db.prepare("SELECT value FROM workspace_settings WHERE key = 'emailDrive'").get();
      if (ownRow) {
        const own = JSON.parse(ownRow.value)[addr];
        const ownQuota = own && Number(own.emailQuotaBytes);
        if (Number.isFinite(ownQuota) && ownQuota > 0) return ownQuota;
      }
    }
    const dom = db.prepare("SELECT value FROM workspace_settings WHERE key = 'domainDrive'").get();
    if (dom) {
      const map = JSON.parse(dom.value);
      const domain = String(row?.email || '').split('@')[1] || '';
      const s = domain && map[domain];
      const q = s && Number(s.emailQuotaBytes);
      if (Number.isFinite(q) && q > 0) return q;
    }
  } catch {
    /* no domain policy yet - fall through */
  }
  const custom = row?.quota_bytes;
  if (Number.isFinite(custom) && custom > 0) return custom;
  try {
    const setting = db.prepare("SELECT value FROM workspace_settings WHERE key = 'defaultQuotaBytes'").get();
    if (setting) {
      const parsed = JSON.parse(setting.value);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  } catch {
    /* workspace_settings may not exist yet on very old databases */
  }
  return QUOTA_BYTES;
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarColor: row.avatar_color,
    role: row.role === 'admin' ? 'admin' : 'member',
  };
}
