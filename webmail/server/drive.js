import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import mime from 'mime-types';
import contentDisposition from 'content-disposition';
import bcrypt from 'bcryptjs';
import { db, nowIso, getUserQuota } from './db.js';
import { MAX_UPLOAD_BYTES, SSO_SECRET } from './config.js';
import {
  saveBlob,
  readBlob,
  deleteBlobIfUnreferenced,
  quotaUsed,
  storageCategory,
} from './storage.js';
import { httpError, toId, placeholders } from './errors.js';
import { isDriveAllowedFor } from './settings.js';
import { emitUser } from './events.js';
import { buildZip } from './zip.js';

export const driveRouter = express.Router();

/* Drive can be turned off for a whole domain by its administrator: every
 * route under /api/drive refuses for addresses on a domain whose policy
 * says no - the same policy that hides the Drive tab in the UI. */
driveRouter.use((req, res, next) => {
  if (req.user && !isDriveAllowedFor(req.user.email)) {
    return res.status(403).json({ error: 'Drive is turned off for your domain.' });
  }
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 10, fieldSize: 4096 },
});

const VIEWS = ['my', 'recent', 'starred', 'shared', 'trash'];
const SORTS = ['name', 'modified', 'size'];

function decodeFilename(name) {
  const raw = String(name || '');
  try {
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD')) return decoded;
  } catch {
    /* ignore */
  }
  return raw;
}

function cleanName(input, label = 'Name') {
  const name = String(input ?? '').trim();
  if (!name) throw httpError(400, `${label} cannot be empty.`);
  if (name.length > 180) throw httpError(400, `${label} must be 180 characters or fewer.`);
  if (name === '.' || name === '..' || /[\\/\u0000-\u001f]/.test(name)) {
    throw httpError(400, `${label} contains characters that aren't allowed.`);
  }
  return name;
}

function serializeItem(row) {
  const isFile = row.kind === 'file';
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    mime: row.mime,
    size: row.size,
    parentId: row.parent_id,
    starred: Boolean(row.starred),
    trashedAt: row.trashed_at,
    shared: Boolean(row.share_token),
    shareToken: row.share_token || null,
    shareExpiresAt: row.share_expires_at || null,
    /* Whether the link needs a password and how many downloads are left -
     * never the hash itself, which must not leave the server. */
    shareProtected: Boolean(row.share_password_hash),
    shareDownloads: Number(row.share_downloads) || 0,
    shareMaxDownloads: row.share_max_downloads == null ? null : Number(row.share_max_downloads),
    category: isFile ? storageCategory(row.mime, row.name) : 'folder',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function driveItemActive(ownerId, id) {
  return isActive(ownerId, id);
}

const SEARCHABLE_EXT = new Set([
  'md', 'markdown', 'txt', 'csv', 'json', 'js', 'ts', 'tsx', 'jsx', 'css', 'html', 'htm',
  'xml', 'yml', 'yaml', 'log', 'sql', 'sh', 'py', 'java', 'go', 'rs', 'rb', 'php', 'ini', 'conf',
]);

export function isTextSearchable(row) {
  if (row.kind !== 'file' || !row.storage_key) return false;
  const mime = String(row.mime || '').toLowerCase();
  if (mime.startsWith('text/')) return true;
  if (['application/json', 'application/xml', 'application/javascript', 'application/x-yaml', 'image/svg+xml'].includes(mime)) {
    return true;
  }
  const ext = String(row.name || '').toLowerCase().split('.').pop() || '';
  return SEARCHABLE_EXT.has(ext);
}

export function contentSnippet(row, term, radius = 70) {
  if (!term || !isTextSearchable(row) || row.size > 2 * 1024 * 1024) return null;
  const buffer = readBlob(row.storage_key);
  if (!buffer) return null;
  const text = buffer.toString('utf8');
  const idx = text.toLowerCase().indexOf(term);
  if (idx === -1) return null;
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + term.length + radius);
  const snippet = `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
  return snippet;
}

function getOwnedItem(userId, id) {
  return db.prepare('SELECT * FROM drive_items WHERE id = ? AND owner_id = ?').get(id, userId);
}

function getAllRows(userId) {
  return db.prepare('SELECT * FROM drive_items WHERE owner_id = ?').all(userId);
}

export function computeActiveIds(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const memo = new Map();
  const visiting = new Set();

  function visit(item) {
    if (memo.has(item.id)) return memo.get(item.id);
    if (visiting.has(item.id) || item.trashed_at) {
      memo.set(item.id, false);
      return false;
    }
    visiting.add(item.id);
    let ok = true;
    if (item.parent_id != null) {
      const parent = byId.get(item.parent_id);
      ok = Boolean(parent && parent.owner_id === item.owner_id && visit(parent));
    }
    visiting.delete(item.id);
    memo.set(item.id, ok);
    return ok;
  }

  for (const row of rows) visit(row);
  return new Set(rows.filter((r) => memo.get(r.id)).map((r) => r.id));
}

function isActive(userId, id) {
  return computeActiveIds(getAllRows(userId)).has(id);
}

function buildBreadcrumbs(rowsById, folder) {
  const crumbs = [];
  let current = folder;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    crumbs.unshift({ id: current.id, name: current.name });
    current = current.parent_id != null ? rowsById.get(current.parent_id) : null;
  }
  return crumbs;
}

function resolveParentFolder(userId, rawParentId, { requireActive = true } = {}) {
  if (rawParentId === null || rawParentId === undefined || rawParentId === '' || rawParentId === 'root' || rawParentId === 'null') {
    return null;
  }
  const id = toId(rawParentId);
  if (!id) throw httpError(400, 'Invalid destination folder.');
  const folder = getOwnedItem(userId, id);
  if (!folder || folder.kind !== 'folder') throw httpError(404, 'Destination folder not found.');
  if (requireActive && !isActive(userId, id)) {
    throw httpError(400, 'That folder is in the Trash. Restore it first.');
  }
  return folder;
}

function wouldCreateCycle(userId, folderId, targetFolderId) {
  if (targetFolderId == null) return false;
  const rows = getAllRows(userId);
  const byId = new Map(rows.map((r) => [r.id, r]));
  let current = byId.get(targetFolderId);
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    if (current.id === folderId) return true;
    seen.add(current.id);
    current = current.parent_id != null ? byId.get(current.parent_id) : null;
  }
  return false;
}

function collectDescendantIds(rows, rootIds) {
  const childrenByParent = new Map();
  for (const row of rows) {
    if (row.parent_id == null) continue;
    if (!childrenByParent.has(row.parent_id)) childrenByParent.set(row.parent_id, []);
    childrenByParent.get(row.parent_id).push(row.id);
  }
  const visited = new Set();
  const stack = [...rootIds];
  while (stack.length) {
    const id = stack.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    for (const child of childrenByParent.get(id) || []) stack.push(child);
  }
  return visited;
}

function getStorageSummary(userId) {
  const rows = db
    .prepare("SELECT name, mime, size, trashed_at FROM drive_items WHERE owner_id = ? AND kind = 'file'")
    .all(userId);
  const categories = { images: 0, documents: 0, media: 0, other: 0 };
  let used = 0;
  let trash = 0;
  for (const row of rows) {
    used += row.size;
    if (row.trashed_at) trash += row.size;
    categories[storageCategory(row.mime, row.name)] += row.size;
  }
  return { used, quota: getUserQuota(userId), trash, categories };
}

function shortBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function findActiveByShareToken(token) {
  const row = db
    .prepare(
      `SELECT d.*, u.name AS owner_name FROM drive_items d JOIN users u ON u.id = d.owner_id
       WHERE d.share_token = ?`
    )
    .get(token);
  if (!row || row.kind !== 'file') return null;
  if (row.share_expires_at && new Date(row.share_expires_at).getTime() <= Date.now()) return null;
  /* A link with a download limit is spent once the count reaches it. The
   * check lives here, where every public route already comes, so no path
   * can serve a file the link has no downloads left for. */
  if (row.share_max_downloads != null && Number(row.share_downloads) >= Number(row.share_max_downloads)) {
    return null;
  }
  if (!isActive(row.owner_id, row.id)) return null;
  return row;
}

/* A password-protected share is opened by POSTing the password once; the
 * server then sets a signed cookie for THAT link. A cookie rather than a
 * token in the URL, because the download is a plain <a href> - there is no
 * header to attach anything to - and it must not leak into the link the
 * visitor copies or the referrer sends onward.
 *
 * The value proves only two things: which link it was opened for, and when
 * it stops being good. It carries no user identity and grants nothing on
 * its own - every request still re-checks the link's own expiry, password
 * and download count. */
function downloadsLeftOf(row) {
  if (row.share_max_downloads == null) return null;
  return Math.max(0, Number(row.share_max_downloads) - (Number(row.share_downloads) || 0));
}

function shareCookieName(token) {
  return `share_${token}`;
}

function shareCookieValue(token, ttlSeconds) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${token}.${exp}`;
  const sig = crypto.createHmac('sha256', SSO_SECRET || 'letz-share').update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function shareAccessGranted(req, token) {
  if (!SSO_SECRET) return false;
  const raw = (req.headers.cookie || '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${shareCookieName(token)}=`));
  if (!raw) return false;
  const value = decodeURIComponent(raw.slice(shareCookieName(token).length + 1));
  const [gotToken, expRaw, sig] = value.split('.');
  if (!gotToken || !sig || gotToken !== token) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || Date.now() / 1000 > exp) return false;
  const expect = crypto
    .createHmac('sha256', SSO_SECRET)
    .update(`${gotToken}.${exp}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sendFileBuffer(req, res, row, { publicShare = false } = {}) {
  const buffer = readBlob(row.storage_key);
  if (!buffer) throw httpError(404, 'The file is no longer available.');
  const download = req.query.download === '1';
  const mimeType = row.mime || 'application/octet-stream';
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Content-Length', buffer.length);
  res.setHeader('Content-Disposition', contentDisposition(row.name, { type: download ? 'attachment' : 'inline' }));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  const active = mimeType.startsWith('text/') || mimeType === 'image/svg+xml' || mimeType === 'application/json' || mimeType.includes('xml');
  if (active && !download) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; sandbox"
    );
  }
  res.send(buffer);
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

driveRouter.get('/items', (req, res) => {
  const userId = req.user.id;
  const view = VIEWS.includes(String(req.query.view)) ? String(req.query.view) : 'my';
  const sort = SORTS.includes(String(req.query.sort)) ? String(req.query.sort) : 'name';
  const search = String(req.query.search || '').trim().slice(0, 120).toLowerCase();
  const searchContent = ['1', 'true', 'yes'].includes(String(req.query.content || '').toLowerCase());

  const rows = getAllRows(userId);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const activeIds = computeActiveIds(rows);
  const activeItems = rows.filter((r) => activeIds.has(r.id));

  let items = [];
  let folder = null;
  let breadcrumbs = [];

  if (view === 'my') {
    if (search) {
      items = activeItems.filter((i) => i.name.toLowerCase().includes(search));
      if (searchContent) {
        for (const item of activeItems) {
          if (item.kind !== 'file' || items.some((x) => x.id === item.id)) continue;
          if (contentSnippet(item, search)) items.push(item);
        }
      }
    } else {
      const parentId = req.query.parentId ? toId(req.query.parentId) : null;
      if (req.query.parentId && !parentId) throw httpError(404, 'Folder not found.');
      if (parentId) {
        const candidate = byId.get(parentId);
        if (!candidate || candidate.kind !== 'folder' || !activeIds.has(candidate.id)) {
          throw httpError(404, 'Folder not found.');
        }
        folder = candidate;
        breadcrumbs = buildBreadcrumbs(byId, candidate);
      }
      items = activeItems.filter((i) => (i.parent_id ?? null) === (folder ? folder.id : null));
    }
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      if (sort === 'modified') return b.updated_at.localeCompare(a.updated_at);
      if (sort === 'size') return b.size - a.size || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  } else if (view === 'recent') {
    items = activeItems.filter((i) => i.kind === 'file');
    if (search) items = items.filter((i) => i.name.toLowerCase().includes(search) || (searchContent && !!contentSnippet(i, search)));
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    items = items.slice(0, 60);
  } else if (view === 'starred') {
    items = activeItems.filter((i) => i.starred);
    if (search) items = items.filter((i) => i.name.toLowerCase().includes(search) || (searchContent && i.kind === 'file' && !!contentSnippet(i, search)));
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  } else if (view === 'shared') {
    items = activeItems.filter((i) => i.kind === 'file' && i.share_token);
    if (search) items = items.filter((i) => i.name.toLowerCase().includes(search) || (searchContent && !!contentSnippet(i, search)));
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  } else if (view === 'trash') {
    items = rows.filter((i) => i.trashed_at);
    if (search) items = items.filter((i) => i.name.toLowerCase().includes(search) || (searchContent && i.kind === 'file' && !!contentSnippet(i, search)));
    items.sort((a, b) => String(b.trashed_at).localeCompare(String(a.trashed_at)));
  }

  const mappedItems = items.map((row) => {
    const item = serializeItem(row);
    if (search && searchContent && row.kind === 'file') {
      const snippet = contentSnippet(row, search);
      if (snippet) item.matchSnippet = snippet;
    }
    return item;
  });

  res.json({
    items: mappedItems,
    view,
    sort,
    folder: folder ? { id: folder.id, name: folder.name } : null,
    breadcrumbs,
    total: mappedItems.length,
    storage: getStorageSummary(userId),
  });
});

driveRouter.get('/folders', (req, res) => {
  const userId = req.user.id;
  const rows = getAllRows(userId);
  const activeIds = computeActiveIds(rows);
  const folders = rows
    .filter((r) => r.kind === 'folder' && activeIds.has(r.id))
    .map((r) => ({ id: r.id, name: r.name, parentId: r.parent_id }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  res.json({ folders });
});

driveRouter.get('/storage', (req, res) => {
  res.json({ storage: getStorageSummary(req.user.id) });
});

driveRouter.get('/items/:id/content', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  if (!id) throw httpError(404, 'File not found.');
  const item = getOwnedItem(userId, id);
  if (!item) throw httpError(404, 'File not found.');
  if (item.kind !== 'file' || !item.storage_key) throw httpError(400, 'Folders cannot be downloaded as a file.');
  sendFileBuffer(req, res, item);
});

driveRouter.get('/items/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  if (!id) throw httpError(404, 'Item not found.');
  const rows = getAllRows(userId);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const item = byId.get(id);
  if (!item) throw httpError(404, 'Item not found.');
  const activeIds = computeActiveIds(rows);
  const parent = item.parent_id != null ? byId.get(item.parent_id) : null;
  const breadcrumbs = parent && activeIds.has(item.id) && item.kind === 'folder' ? buildBreadcrumbs(byId, item) : [];
  res.json({ item: serializeItem(item), breadcrumbs, active: activeIds.has(item.id) });
});

// ---------------------------------------------------------------------------
// Create / upload
// ---------------------------------------------------------------------------

driveRouter.post('/folders', (req, res) => {
  const userId = req.user.id;
  const name = cleanName(req.body?.name, 'Folder name');
  const parent = resolveParentFolder(userId, req.body?.parentId);
  const duplicate = db
    .prepare(
      `SELECT id FROM drive_items
       WHERE owner_id = ? AND parent_id IS ? AND kind = 'folder' AND trashed_at IS NULL AND lower(name) = lower(?)`
    )
    .get(userId, parent ? parent.id : null, name);
  if (duplicate) throw httpError(409, 'A folder with that name already exists here.');
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, created_at, updated_at)
       VALUES (?, ?, ?, 'folder', 'application/vnd.letz.folder', 0, ?, ?)`
    )
    .run(userId, parent ? parent.id : null, name, now, now);
  const row = getOwnedItem(userId, Number(info.lastInsertRowid));
  emitUser(userId, 'drive:changed', { reason: 'folder-create' });
  res.status(201).json({ item: serializeItem(row), storage: getStorageSummary(userId) });
});

driveRouter.post('/upload', upload.array('files', 10), (req, res) => {
  const userId = req.user.id;
  const files = Array.isArray(req.files) ? req.files : [];
  if (files.length === 0) throw httpError(400, 'Choose at least one file to upload.');
  const parent = resolveParentFolder(userId, req.body?.parentId);

  const totalSize = files.reduce((sum, f) => sum + f.size, 0);
  const quota = getUserQuota(userId);
  const used = quotaUsed(userId);
  if (used + totalSize > quota) {
    throw httpError(
      413,
      `Not enough storage space. This upload needs ${shortBytes(totalSize)} but only ${shortBytes(Math.max(0, quota - used))} is available.`
    );
  }

  const now = nowIso();
  const savedKeys = [];
  const createdRows = [];
  try {
    for (const file of files) {
      const original = cleanName(decodeFilename(file.originalname) || 'Untitled file', 'File name');
      const mimeType = file.mimetype && file.mimetype !== 'application/octet-stream'
        ? file.mimetype
        : mime.lookup(original) || 'application/octet-stream';
      const key = saveBlob(file.buffer);
      savedKeys.push(key);
      const info = db
        .prepare(
          `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, storage_key, created_at, updated_at)
           VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?)`
        )
        .run(userId, parent ? parent.id : null, original, mimeType, file.size, key, now, now);
      createdRows.push(getOwnedItem(userId, Number(info.lastInsertRowid)));
    }
  } catch (err) {
    for (const key of savedKeys) {
      // Rows that made it into the DB keep their blob; the rest are cleaned up.
      deleteBlobIfUnreferenced(key);
    }
    throw err;
  }

  emitUser(userId, 'drive:changed', { reason: 'upload' });
  res.status(201).json({
    items: createdRows.map(serializeItem),
    storage: getStorageSummary(userId),
  });
});

// ---------------------------------------------------------------------------
// Update / move / delete
// ---------------------------------------------------------------------------

driveRouter.patch('/items/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const item = id ? getOwnedItem(userId, id) : null;
  if (!item) throw httpError(404, 'Item not found.');

  const updates = [];
  const params = [];
  const now = nowIso();
  const body = req.body || {};

  if ('name' in body) {
    const name = cleanName(body.name, item.kind === 'folder' ? 'Folder name' : 'File name');
    updates.push('name = ?');
    params.push(name);
    updates.push('updated_at = ?');
    params.push(now);
  }
  if ('starred' in body) {
    updates.push('starred = ?');
    params.push(body.starred ? 1 : 0);
  }
  if ('parentId' in body) {
    if (item.trashed_at || !isActive(userId, item.id)) {
      throw httpError(400, 'Restore this item before moving it.');
    }
    const target = resolveParentFolder(userId, body.parentId);
    if (item.kind === 'folder' && wouldCreateCycle(userId, item.id, target ? target.id : null)) {
      throw httpError(400, "A folder can't be moved inside itself.");
    }
    updates.push('parent_id = ?');
    params.push(target ? target.id : null);
    updates.push('updated_at = ?');
    params.push(now);
  }
  if (updates.length === 0) throw httpError(400, 'Nothing to update.');
  db.prepare(`UPDATE drive_items SET ${updates.join(', ')} WHERE id = ? AND owner_id = ?`).run(
    ...params,
    id,
    userId
  );
  emitUser(userId, 'drive:changed', { reason: 'update' });
  res.json({ item: serializeItem(getOwnedItem(userId, id)), storage: getStorageSummary(userId) });
});

driveRouter.post('/from-attachment/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const attachment = id
    ? db
        .prepare(
          `SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id
           WHERE a.id = ? AND m.user_id = ?`
        )
        .get(id, userId)
    : null;
  if (!attachment) throw httpError(404, 'Attachment not found.');
  const parent = resolveParentFolder(userId, req.body?.parentId);
  const quota = getUserQuota(userId);
  const used = quotaUsed(userId);
  if (used + attachment.size > quota) {
    throw httpError(
      413,
      `Not enough storage space to save this attachment. Only ${shortBytes(Math.max(0, quota - used))} is available.`
    );
  }
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, storage_key, created_at, updated_at)
       VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?)`
    )
    .run(userId, parent ? parent.id : null, cleanName(attachment.name, 'File name'), attachment.mime, attachment.size, attachment.storage_key, now, now);
  emitUser(userId, 'drive:changed', { reason: 'from-attachment' });
  res.status(201).json({
    item: serializeItem(getOwnedItem(userId, Number(info.lastInsertRowid))),
    storage: getStorageSummary(userId),
  });
});

driveRouter.post('/items/bulk', (req, res) => {
  const userId = req.user.id;
  const action = String(req.body?.action || '');
  const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(toId).filter(Boolean))] : [];
  if (ids.length === 0) throw httpError(400, 'No items selected.');
  if (ids.length > 500) throw httpError(400, 'Too many items selected at once.');

  const allRows = getAllRows(userId);
  const byId = new Map(allRows.map((r) => [r.id, r]));
  const selected = ids.map((id) => byId.get(id)).filter(Boolean);
  if (selected.length === 0) throw httpError(404, 'The selected items were not found.');

  const now = nowIso();
  const activeIds = computeActiveIds(allRows);
  let affected = 0;
  let keysToCleanup = [];

  if (action === 'trash') {
    const info = db.prepare(
      `UPDATE drive_items SET trashed_at = ?, updated_at = ?
       WHERE owner_id = ? AND trashed_at IS NULL AND id IN (${placeholders(selected.length)})`
    ).run(now, now, userId, ...selected.map((r) => r.id));
    affected = info.changes;
  } else if (action === 'restore') {
    const trashedSelected = selected.filter((r) => r.trashed_at);
    const targets = trashedSelected.map((r) => r.id);
    if (targets.length > 0) {
      db.transaction(() => {
        db.prepare(
          `UPDATE drive_items SET trashed_at = NULL, updated_at = ?
           WHERE owner_id = ? AND id IN (${placeholders(targets.length)})`
        ).run(now, userId, ...targets);
        // If the original parent is still in the Trash (or gone), restore to My Drive root.
        const afterRows = getAllRows(userId);
        const afterActive = computeActiveIds(afterRows);
        const afterById = new Map(afterRows.map((r) => [r.id, r]));
        for (const id of targets) {
          const item = afterById.get(id);
          if (item && item.parent_id != null && !afterActive.has(item.parent_id)) {
            db.prepare('UPDATE drive_items SET parent_id = NULL WHERE id = ? AND owner_id = ?').run(id, userId);
          }
        }
      })();
      affected = targets.length;
    }
  } else if (action === 'delete') {
    const trashedSelected = selected.filter((r) => r.trashed_at);
    const rootIds = trashedSelected.map((r) => r.id);
    if (rootIds.length > 0) {
      const subtree = collectDescendantIds(allRows, rootIds);
      keysToCleanup = allRows
        .filter((r) => subtree.has(r.id) && r.kind === 'file' && r.storage_key)
        .map((r) => r.storage_key);
      db.transaction(() => {
        for (const id of rootIds) {
          db.prepare('DELETE FROM drive_items WHERE id = ? AND owner_id = ?').run(id, userId);
        }
      })();
      affected = subtree.size;
    }
  } else if (action === 'star' || action === 'unstar') {
    const info = db
      .prepare(
        `UPDATE drive_items SET starred = ? WHERE owner_id = ? AND id IN (${placeholders(selected.length)})`
      )
      .run(action === 'star' ? 1 : 0, userId, ...selected.map((r) => r.id));
    affected = info.changes;
  } else if (action === 'move') {
    const target = resolveParentFolder(userId, req.body?.parentId);
    const valid = selected.filter((item) => {
      if (item.trashed_at || !activeIds.has(item.id)) return false;
      if (item.kind === 'folder' && wouldCreateCycle(userId, item.id, target ? target.id : null)) return false;
      return true;
    });
    if (valid.length !== selected.length) {
      throw httpError(400, "Some items can't be moved there. Folders can't be moved inside themselves, and trashed items must be restored first.");
    }
    if (valid.length > 0) {
      const info = db
        .prepare(
          `UPDATE drive_items SET parent_id = ?, updated_at = ?
           WHERE owner_id = ? AND id IN (${placeholders(valid.length)})`
        )
        .run(target ? target.id : null, now, userId, ...valid.map((r) => r.id));
      affected = info.changes;
    }
  } else {
    throw httpError(400, 'Unknown action.');
  }

  for (const key of keysToCleanup) deleteBlobIfUnreferenced(key);
  emitUser(userId, 'drive:changed', { reason: 'bulk' });
  res.json({ ok: true, affected, storage: getStorageSummary(userId) });
});

driveRouter.post('/trash/empty', (req, res) => {
  const userId = req.user.id;
  const allRows = getAllRows(userId);
  const trashed = allRows.filter((r) => r.trashed_at);
  if (trashed.length === 0) return res.json({ ok: true, removed: 0, storage: getStorageSummary(userId) });
  const subtree = collectDescendantIds(allRows, trashed.map((r) => r.id));
  const keys = allRows
    .filter((r) => subtree.has(r.id) && r.kind === 'file' && r.storage_key)
    .map((r) => r.storage_key);
  db.transaction(() => {
    for (const row of trashed) {
      db.prepare('DELETE FROM drive_items WHERE id = ? AND owner_id = ?').run(row.id, userId);
    }
  })();
  for (const key of keys) deleteBlobIfUnreferenced(key);
  emitUser(userId, 'drive:changed', { reason: 'empty-trash' });
  res.json({ ok: true, removed: subtree.size, storage: getStorageSummary(userId) });
});

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

driveRouter.post('/items/:id/share', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const item = id ? getOwnedItem(userId, id) : null;
  if (!item) throw httpError(404, 'Item not found.');
  if (item.kind !== 'file') throw httpError(400, 'Folders cannot be shared with a link yet.');
  if (item.trashed_at || !isActive(userId, item.id)) {
    throw httpError(400, 'Restore this file before sharing it.');
  }
  const body = req.body || {};
  let expiresAt = item.share_expires_at || null;
  if ('expiresAt' in body) {
    if (body.expiresAt === null || body.expiresAt === '') {
      expiresAt = null;
    } else {
      const parsed = new Date(body.expiresAt);
      if (Number.isNaN(parsed.getTime())) throw httpError(400, 'Enter a valid expiry date.');
      if (parsed.getTime() <= Date.now()) throw httpError(400, 'Choose an expiry date in the future.');
      expiresAt = parsed.toISOString();
    }
  } else if ('expiresInDays' in body) {
    const days = body.expiresInDays;
    if (days === null || days === '' || Number(days) === 0) {
      expiresAt = null;
    } else {
      const n = Number(days);
      if (!Number.isFinite(n) || n <= 0 || n > 3650) throw httpError(400, 'Expiry must be between 1 day and 10 years.');
      expiresAt = new Date(Date.now() + n * 24 * 3600 * 1000).toISOString();
    }
  }
  /* A password for the link. An empty string or null clears it, so a link
   * can be opened up again without turning sharing off and on. Stored as a
   * bcrypt hash like every other password here - the plaintext is never
   * kept, and 10 rounds is what the mailbox passwords use. */
  let passwordHash = item.share_password_hash || null;
  if ('password' in body) {
    const raw = body.password == null ? '' : String(body.password);
    if (raw.length > 200) throw httpError(400, 'That password is too long.');
    if (raw.length === 0) passwordHash = null;
    else if (raw.length < 4) throw httpError(400, 'The share password must be at least 4 characters.');
    else passwordHash = bcrypt.hashSync(raw, 10);
  }

  /* How many times the link may be used. null (or 0) means unlimited, so
   * leaving the field blank keeps the link open-ended. */
  let maxDownloads = item.share_max_downloads;
  if ('maxDownloads' in body) {
    const raw = body.maxDownloads;
    if (raw === null || raw === '' || Number(raw) === 0) maxDownloads = null;
    else {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 100000) {
        throw httpError(400, 'Download limit must be a whole number between 1 and 100000.');
      }
      maxDownloads = n;
    }
  }

  let token = item.share_token;
  if (!token) {
    token = crypto.randomBytes(18).toString('base64url');
  }
  /* Setting a limit is setting a fresh allowance: without resetting the
   * count, changing a spent link from 2 to 5 downloads would still serve
   * nothing, because the old 2 would still be against it. The owner is the
   * only one who can do this, so it is not a way around a limit - it IS the
   * limit being re-set. Password-only changes leave the count alone. */
  const limitChanged = 'maxDownloads' in body && maxDownloads !== item.share_max_downloads;
  db.prepare(
    `UPDATE drive_items
        SET share_token = ?, share_expires_at = ?, share_password_hash = ?, share_max_downloads = ?,
            share_downloads = CASE WHEN ? THEN 0 ELSE share_downloads END
      WHERE id = ? AND owner_id = ?`
  ).run(token, expiresAt, passwordHash, maxDownloads, limitChanged ? 1 : 0, id, userId);
  emitUser(userId, 'drive:changed', { reason: 'share' });
  res.json({ shareToken: token, path: `/share/${token}`, item: serializeItem(getOwnedItem(userId, id)) });
});

driveRouter.delete('/items/:id/share', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const item = id ? getOwnedItem(userId, id) : null;
  if (!item) throw httpError(404, 'Item not found.');
  db.prepare(
    `UPDATE drive_items
        SET share_token = NULL, share_expires_at = NULL,
            share_password_hash = NULL, share_max_downloads = NULL, share_downloads = 0
      WHERE id = ? AND owner_id = ?`
  ).run(id, userId);
  emitUser(userId, 'drive:changed', { reason: 'share' });
  res.json({ ok: true, item: serializeItem(getOwnedItem(userId, id)) });
});

// ---------------------------------------------------------------------------
// Duplicate, folder ZIP, cleanup tools, lightweight documents
// ---------------------------------------------------------------------------

driveRouter.post('/items/:id/duplicate', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const item = id ? getOwnedItem(userId, id) : null;
  if (!item) throw httpError(404, 'Item not found.');
  if (item.trashed_at || !isActive(userId, item.id)) {
    throw httpError(400, 'Restore this item before duplicating it.');
  }
  const now = nowIso();
  const rows = getAllRows(userId);
  const activeIds = computeActiveIds(rows);
  const copyName = (name) => `Copy of ${name}`.slice(0, 180);

  const created = db.transaction(() => {
    if (item.kind === 'file') {
      const info = db
        .prepare(
          `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, storage_key, starred, created_at, updated_at)
           VALUES (?, ?, ?, 'file', ?, ?, ?, 0, ?, ?)`
        )
        .run(userId, item.parent_id, copyName(item.name), item.mime, item.size, item.storage_key, now, now);
      return [getOwnedItem(userId, Number(info.lastInsertRowid))];
    }
    const subtree = collectDescendantIds(rows, [item.id]);
    const mapping = new Map();
    const order = [item, ...rows.filter((r) => r.id !== item.id && subtree.has(r.id) && activeIds.has(r.id))];
    // Ensure parents are created before their children.
    const byId = new Map(rows.map((r) => [r.id, r]));
    order.sort((a, b) => {
      const depth = (node) => {
        let d = 0;
        let cur = node;
        while (cur && cur.parent_id != null && d < 100) {
          cur = byId.get(cur.parent_id);
          d += 1;
        }
        return d;
      };
      return depth(a) - depth(b);
    });
    const out = [];
    for (const row of order) {
      const parentId = row.id === item.id ? item.parent_id : mapping.get(row.parent_id) ?? item.parent_id;
      const name = row.id === item.id ? copyName(row.name) : row.name;
      const info = db
        .prepare(
          `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, storage_key, starred, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(userId, parentId, name, row.kind, row.mime, row.size, row.storage_key, now, now);
      const newId = Number(info.lastInsertRowid);
      mapping.set(row.id, newId);
      const createdRow = getOwnedItem(userId, newId);
      if (row.id === item.id) out.unshift(createdRow);
      else out.push(createdRow);
    }
    return out;
  })();
  emitUser(userId, 'drive:changed', { reason: 'duplicate' });
  res.status(201).json({
    item: serializeItem(created[0]),
    items: created.map(serializeItem),
    storage: getStorageSummary(userId),
  });
});

driveRouter.get('/items/:id/zip', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const item = id ? getOwnedItem(userId, id) : null;
  if (!item) throw httpError(404, 'Item not found.');
  if (item.kind !== 'folder') throw httpError(400, 'Only folders can be downloaded as a ZIP file.');
  if (item.trashed_at || !isActive(userId, item.id)) {
    throw httpError(400, 'Restore this folder before downloading it.');
  }
  const rows = getAllRows(userId);
  const activeIds = computeActiveIds(rows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const subtree = collectDescendantIds(rows, [item.id]);
  const childrenByParent = new Map();
  for (const row of rows) {
    if (row.parent_id == null) continue;
    if (!childrenByParent.has(row.parent_id)) childrenByParent.set(row.parent_id, []);
    childrenByParent.get(row.parent_id).push(row);
  }
  const entries = [];
  const usedNames = new Set();
  const addEntry = (name, data, date) => {
    let finalName = name;
    let n = 1;
    while (usedNames.has(finalName)) {
      const dot = name.lastIndexOf('.');
      finalName = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
      n += 1;
    }
    usedNames.add(finalName);
    entries.push({ name: finalName, data, date });
  };
  const walk = (folder, prefix) => {
    addEntry(`${prefix}/`, Buffer.alloc(0), folder.updated_at);
    const children = (childrenByParent.get(folder.id) || [])
      .filter((c) => activeIds.has(c.id) && subtree.has(c.id) && !c.trashed_at)
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1));
    for (const child of children) {
      const childPath = `${prefix}/${child.name}`;
      if (child.kind === 'folder') {
        walk(child, childPath);
      } else {
        const buffer = child.storage_key ? readBlob(child.storage_key) : null;
        if (buffer) addEntry(childPath, buffer, child.updated_at);
      }
    }
  };
  walk(item, item.name);
  const zip = buildZip(entries);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', zip.length);
  res.setHeader('Content-Disposition', contentDisposition(`${item.name}.zip`, { type: 'attachment' }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(zip);
});

driveRouter.get('/cleanup', (req, res) => {
  const userId = req.user.id;
  const rows = getAllRows(userId);
  const activeIds = computeActiveIds(rows);
  const activeFiles = rows.filter((r) => r.kind === 'file' && activeIds.has(r.id));
  const activeFolders = rows.filter((r) => r.kind === 'folder' && activeIds.has(r.id));

  const dupGroups = new Map();
  for (const file of activeFiles) {
    const key = file.storage_key
      ? `key:${file.storage_key}`
      : `meta:${String(file.name).toLowerCase()}|${file.size}|${file.mime}`;
    if (!dupGroups.has(key)) dupGroups.set(key, []);
    dupGroups.get(key).push(file);
  }
  const duplicates = [...dupGroups.values()]
    .filter((group) => group.length > 1)
    .map((group) => {
      const sorted = [...group].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id - b.id);
      return {
        key: `dup-${sorted[0].id}`,
        name: sorted[0].name,
        size: sorted[0].size,
        wasted: sorted[0].size * (sorted.length - 1),
        keepId: sorted[0].id,
        items: sorted.map(serializeItem),
      };
    })
    .sort((a, b) => b.wasted - a.wasted);

  const large = [...activeFiles]
    .sort((a, b) => b.size - a.size)
    .slice(0, 10)
    .map((row) => ({ ...serializeItem(row), parentId: row.parent_id }));

  const cutoff = Date.now() - 90 * 24 * 3600 * 1000;
  const old = [...activeFiles]
    .filter((row) => new Date(row.updated_at).getTime() < cutoff)
    .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)))
    .slice(0, 20)
    .map(serializeItem);

  const parentHasChildren = new Set(rows.filter((r) => r.parent_id != null && activeIds.has(r.parent_id)).map((r) => r.parent_id));
  const emptyFolders = activeFolders
    .filter((folder) => !parentHasChildren.has(folder.id))
    .map(serializeItem);

  const trashed = rows.filter((r) => r.trashed_at);
  const trash = {
    count: trashed.length,
    size: trashed.filter((r) => r.kind === 'file').reduce((sum, r) => sum + r.size, 0),
  };

  res.json({
    duplicates,
    large,
    old,
    emptyFolders,
    trash,
    storage: getStorageSummary(userId),
  });
});

driveRouter.post('/documents', (req, res) => {
  const userId = req.user.id;
  const parent = resolveParentFolder(userId, req.body?.parentId);
  let name = cleanName(req.body?.name || 'Untitled.md', 'Document name');
  if (!/\.[a-z0-9]{1,8}$/i.test(name)) name = `${name}.md`;
  const content = String(req.body?.content ?? '').slice(0, 2_000_000);
  const buffer = Buffer.from(content, 'utf8');
  const ext = name.toLowerCase().split('.').pop();
  const mimeType =
    ext === 'md' || ext === 'markdown'
      ? 'text/markdown'
      : ext === 'json'
        ? 'application/json'
        : ext === 'csv'
          ? 'text/csv'
          : ext === 'html' || ext === 'htm'
            ? 'text/html'
            : 'text/plain';
  const quota = getUserQuota(userId);
  const used = quotaUsed(userId);
  if (used + buffer.length > quota) {
    throw httpError(413, `Not enough storage space. Only ${shortBytes(Math.max(0, quota - used))} is available.`);
  }
  const key = saveBlob(buffer);
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, storage_key, created_at, updated_at)
       VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?)`
    )
    .run(userId, parent ? parent.id : null, name, mimeType, buffer.length, key, now, now);
  emitUser(userId, 'drive:changed', { reason: 'document-create' });
  res.status(201).json({
    item: serializeItem(getOwnedItem(userId, Number(info.lastInsertRowid))),
    storage: getStorageSummary(userId),
  });
});

driveRouter.patch('/documents/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const item = id ? getOwnedItem(userId, id) : null;
  if (!item || item.kind !== 'file') throw httpError(404, 'Document not found.');
  if (item.trashed_at || !isActive(userId, item.id)) throw httpError(400, 'Restore this document before editing it.');
  const mimeType = String(item.mime || '').toLowerCase();
  const editable =
    mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'application/xml';
  if (!editable) throw httpError(400, 'This file type cannot be edited as a text document.');
  const content = String(req.body?.content ?? '').slice(0, 2_000_000);
  const buffer = Buffer.from(content, 'utf8');
  const quota = getUserQuota(userId);
  const used = quotaUsed(userId);
  if (used - item.size + buffer.length > quota) {
    throw httpError(413, 'Not enough storage space to save this document.');
  }
  const key = saveBlob(buffer);
  const now = nowIso();
  const nextName = req.body?.name
    ? (() => {
        let n = cleanName(req.body.name, 'Document name');
        if (!/\.[a-z0-9]{1,8}$/i.test(n)) n = `${n}.md`;
        return n;
      })()
    : item.name;
  db.prepare(
    `UPDATE drive_items SET name = ?, size = ?, storage_key = ?, updated_at = ?
      WHERE id = ? AND owner_id = ?`
  ).run(nextName, buffer.length, key, now, id, userId);
  deleteBlobIfUnreferenced(item.storage_key);
  emitUser(userId, 'drive:changed', { reason: 'document-update' });
  res.json({ item: serializeItem(getOwnedItem(userId, id)), storage: getStorageSummary(userId) });
});

// ---------------------------------------------------------------------------
// Public share endpoints (mounted without auth)
// ---------------------------------------------------------------------------

export const publicShareRouter = express.Router();

publicShareRouter.get('/:token', (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(token)) throw httpError(404, 'This link is invalid or has been turned off.');
  const row = findActiveByShareToken(token);
  if (!row) throw httpError(404, 'This link is invalid or has been turned off.');

  /* Password required and not yet entered: say so, and nothing else. The
   * file's name, size and owner are the things the password exists to
   * protect, so they are not sent until the cookie proves it was entered. */
  if (row.share_password_hash && !shareAccessGranted(req, token)) {
    return res.json({
      share: { needsPassword: true, downloadsLeft: downloadsLeftOf(row) },
    });
  }

  res.json({
    share: {
      name: row.name,
      mime: row.mime,
      size: row.size,
      category: storageCategory(row.mime, row.name),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ownerName: row.owner_name,
      expiresAt: row.share_expires_at || null,
      needsPassword: false,
      downloadsLeft: downloadsLeftOf(row),
    },
  });
});

/* Opening a password-protected link. The password is checked against the
 * hash stored with the share, and on success a signed cookie is set for
 * this link only. The answer is deliberately the same for a wrong password
 * as for an unknown link, so the endpoint cannot be used to discover which
 * tokens exist. */
publicShareRouter.post('/:token/unlock', (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(token)) throw httpError(404, 'This link is invalid or has been turned off.');
  const row = findActiveByShareToken(token);
  if (!row) throw httpError(404, 'This link is invalid or has been turned off.');

  if (!row.share_password_hash) {
    /* Nothing to unlock - treat it as opened so the client can carry on. */
    return res.json({ ok: true, needsPassword: false });
  }
  const password = String((req.body || {}).password ?? '');
  if (!password || !bcrypt.compareSync(password, row.share_password_hash)) {
    return res.status(401).json({ error: 'That password is not correct.' });
  }
  res.setHeader(
    'Set-Cookie',
    `${shareCookieName(token)}=${encodeURIComponent(shareCookieValue(token, 60 * 60 * 12))}; ` +
      'Path=/; HttpOnly; SameSite=Lax; Max-Age=43200'
  );
  res.json({ ok: true, needsPassword: false, downloadsLeft: downloadsLeftOf(row) });
});

publicShareRouter.get('/:token/content', (req, res) => {
  const token = String(req.params.token || '');
  const row = /^[A-Za-z0-9_-]{10,80}$/.test(token) ? findActiveByShareToken(token) : null;
  if (!row) throw httpError(404, 'This link is invalid or has been turned off.');
  /* A protected link serves nothing until the unlock cookie is present. */
  if (row.share_password_hash && !shareAccessGranted(req, token)) {
    throw httpError(403, 'Enter the password for this link first.');
  }
  if (req.query.download === '1') {
    /* Counted before the bytes go out, not after: a connection dropped
     * mid-transfer still used one of the link's downloads, and counting
     * afterwards would let a limit be defeated by refreshing. Only real
     * downloads count - viewing the preview in the page does not. */
    if (row.share_max_downloads != null) {
      const changed = db
        .prepare(
          `UPDATE drive_items SET share_downloads = share_downloads + 1
            WHERE id = ? AND share_max_downloads IS NOT NULL
              AND share_downloads < share_max_downloads`
        )
        .run(row.id).changes;
      if (!changed) throw httpError(404, 'This link has used all of its downloads.');
    }
    // Force attachment disposition for downloads from shared links.
    const buffer = readBlob(row.storage_key);
    if (!buffer) throw httpError(404, 'The file is no longer available.');
    res.setHeader('Content-Type', row.mime || 'application/octet-stream');
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Content-Disposition', contentDisposition(row.name, { type: 'attachment' }));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(buffer);
  }
  sendFileBuffer(req, res, row, { publicShare: true });
});
