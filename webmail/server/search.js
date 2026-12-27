import express from 'express';
import { db } from './db.js';
import { emitUser } from './events.js';
import { isEmail } from './mailUtils.js';
import { readBlob } from './storage.js';
import { isDriveAllowedFor } from './settings.js';

export const searchRouter = express.Router();

// Global search across mail, Drive (names + text contents), and contacts.
searchRouter.get('/', (req, res) => {
  const userId = req.user.id;
  const q = String(req.query.q || '').trim().slice(0, 120);
  if (!q) {
    res.json({ query: '', mail: [], drive: [], contacts: [], labels: [] });
    return;
  }
  const lower = q.toLowerCase();
  const like = `%${q.replace(/[%_]/g, '\\$&')}%`;

  const mail = db
    .prepare(
      `SELECT m.id, m.subject, m.preview, m.from_name, m.from_email, m.created_at, f.role AS folder_role,
              f.name AS folder_name
         FROM messages m JOIN folders f ON f.id = m.folder_id
        WHERE m.user_id = ?
          AND (lower(m.subject) LIKE lower(?) ESCAPE '\\'
               OR lower(m.preview) LIKE lower(?) ESCAPE '\\'
               OR lower(m.from_name) LIKE lower(?) ESCAPE '\\'
               OR lower(m.from_email) LIKE lower(?) ESCAPE '\\'
               OR lower(m.body_text) LIKE lower(?) ESCAPE '\\')
        ORDER BY m.created_at DESC LIMIT 12`
    )
    .all(userId, like, like, like, like, like)
    .map((row) => ({
      id: row.id,
      subject: row.subject,
      preview: row.preview,
      from: { name: row.from_name, email: row.from_email },
      folderName: row.folder_name,
      folderRole: row.folder_role,
      createdAt: row.created_at,
      type: 'mail',
    }));

  /* Drive results follow the domain's Drive policy: a domain with Drive
   * turned off contributes no drive hits (and no content scan of its
   * files) to the global search. */
  const driveOn = isDriveAllowedFor(req.user.email);
  const driveRows = driveOn
    ? db
        .prepare(
          `SELECT * FROM drive_items
            WHERE owner_id = ? AND trashed_at IS NULL AND lower(name) LIKE lower(?) ESCAPE '\\'
            ORDER BY updated_at DESC LIMIT 20`
        )
        .all(userId, like)
    : [];
  const drive = driveRows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    mime: row.mime,
    size: row.size,
    parentId: row.parent_id,
    updatedAt: row.updated_at,
    matchSnippet: null,
    type: 'drive',
  }));

  // Content search inside text-like active files.
  const files = driveOn
    ? db
        .prepare(
          `SELECT * FROM drive_items
            WHERE owner_id = ? AND kind = 'file' AND trashed_at IS NULL
              AND (lower(mime) LIKE 'text/%' OR lower(mime) IN ('application/json','application/xml','image/svg+xml')
                   OR lower(name) LIKE '%.md' OR lower(name) LIKE '%.txt' OR lower(name) LIKE '%.csv'
                   OR lower(name) LIKE '%.json' OR lower(name) LIKE '%.log')
            ORDER BY updated_at DESC LIMIT 120`
        )
        .all(userId)
    : [];
  if (driveOn && drive.length < 20) {
    const seen = new Set(drive.map((d) => d.id));
    for (const row of files) {
      if (seen.has(row.id)) continue;
      if (row.size > 2 * 1024 * 1024 || !row.storage_key) continue;
      const buffer = readBlob(row.storage_key);
      if (!buffer) continue;
      const text = buffer.toString('utf8');
      const idx = text.toLowerCase().indexOf(lower);
      if (idx === -1) continue;
      const start = Math.max(0, idx - 60);
      const end = Math.min(text.length, idx + lower.length + 60);
      drive.push({
        id: row.id,
        name: row.name,
        kind: row.kind,
        mime: row.mime,
        size: row.size,
        parentId: row.parent_id,
        updatedAt: row.updated_at,
        matchSnippet: `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`,
        type: 'drive',
      });
      if (drive.length >= 20) break;
    }
  }

  const contacts = db
    .prepare(
      `SELECT id, name, email FROM contacts
        WHERE user_id = ? AND (lower(name) LIKE lower(?) ESCAPE '\\' OR lower(email) LIKE lower(?) ESCAPE '\\')
        ORDER BY name COLLATE NOCASE ASC LIMIT 8`
    )
    .all(userId, like, like)
    .map((row) => ({ ...row, type: 'contact' }));

  const labels = db
    .prepare(
      `SELECT id, name, color FROM labels
        WHERE user_id = ? AND lower(name) LIKE lower(?) ESCAPE '\\'
        ORDER BY name COLLATE NOCASE ASC LIMIT 8`
    )
    .all(userId, like)
    .map((row) => ({ ...row, type: 'label' }));

  res.json({ query: q, mail, drive, contacts, labels });
});

// Small endpoint used by global search's "save contact" affordance.
searchRouter.post('/contacts', (req, res) => {
  const userId = req.user.id;
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!isEmail(email)) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const existing = db.prepare('SELECT id FROM contacts WHERE user_id = ? AND email = ? COLLATE NOCASE').get(userId, email);
  if (existing) {
    res.json({ contact: { id: existing.id, name, email } });
    return;
  }
  const now = new Date().toISOString();
  const info = db
    .prepare('INSERT INTO contacts (user_id, name, email, note, created_at, updated_at) VALUES (?, ?, ?, \'\', ?, ?)')
    .run(userId, name, email, now, now);
  emitUser(userId, 'mail:changed', { reason: 'contacts' });
  res.status(201).json({ contact: { id: Number(info.lastInsertRowid), name, email } });
});
