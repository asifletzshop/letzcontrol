import express from 'express';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dnsPromises from 'node:dns/promises';
import multer from 'multer';
import nodemailer from 'nodemailer';
import contentDisposition from 'content-disposition';
import mime from 'mime-types';
import { db, getFolderByRole, getUserByEmail, nowIso, publicUser } from './db.js';
import { MAX_UPLOAD_BYTES, SMTP, smtpConfigured } from './config.js';
import { saveBlob, readBlob, blobPath, deleteBlobIfUnreferenced } from './storage.js';
import { httpError, toId, placeholders } from './errors.js';
import { emitUser } from './events.js';
import {
  stripHtml,
  textToHtml,
  previewText,
  parseAddressList,
  parseOneAddress,
  addressesToJson,
  parseJsonArray,
  formatAddress,
  uniqueByEmail,
  isEmail,
} from './mailUtils.js';

export const mailRouter = express.Router();

export { isLoopback };

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

/* A relay on this machine is our own Postfix, whose certificate is the
 * snakeoil one - self-signed and named for the hostname, so it can never
 * validate against 127.0.0.1. nodemailer verifies by default, rejects it,
 * and the connection dies at STARTTLS: every send failed with
 * "self-signed certificate" and the message stayed a draft. Both port 25
 * and port 587 fail identically, which is why this is about the peer and
 * not the port.
 *
 * Verifying a certificate proves nothing when the peer is this machine over
 * loopback - there is no network in between for anyone to occupy - so it is
 * skipped there and ONLY there. A relay on any other host keeps nodemailer's
 * default verification, because that is a real connection across a network
 * where the certificate is the only thing saying who answered. */
function isLoopback(host) {
  const h = String(host || '').trim().toLowerCase();
  if (h === 'localhost' || h === '::1' || h === '[::1]') return true;
  /* net.isIP first: a bare /^127\./ would also match a hostname such as
   * 127.0.0.1.example.com, which is a name on the public internet and must
   * be verified like any other. */
  if (net.isIPv4(h)) return Number(h.split('.')[0]) === 127;
  return false;
}

const transporter = smtpConfigured
  ? nodemailer.createTransport({
      host: SMTP.host,
      port: SMTP.port,
      secure: SMTP.secure,
      auth: SMTP.user ? { user: SMTP.user, pass: SMTP.pass } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
      ...(isLoopback(SMTP.host) ? { tls: { rejectUnauthorized: false } } : {}),
    })
  : null;

const SYSTEM_ROLES = ['inbox', 'sent', 'drafts', 'archive', 'spam', 'trash'];
const RESERVED_FOLDER_NAMES = new Set([
  'inbox',
  'sent',
  'drafts',
  'archive',
  'spam',
  'trash',
  'starred',
  'custom',
]);

function folderKey(folder) {
  return folder.role === 'custom' ? `custom:${folder.id}` : folder.role;
}

function resolveFolder(userId, key) {
  if (!key || typeof key !== 'string') return null;
  if (key.startsWith('custom:')) {
    const id = toId(key.slice(7));
    if (!id) return null;
    return (
      db
        .prepare("SELECT * FROM folders WHERE id = ? AND user_id = ? AND role = 'custom'")
        .get(id, userId) || null
    );
  }
  if (!SYSTEM_ROLES.includes(key)) return null;
  return getFolderByRole(userId, key) || null;
}

function attachmentPublic(row) {
  return {
    id: row.id,
    name: row.name,
    mime: row.mime,
    size: row.size,
    source: row.drive_item_id ? 'drive' : 'upload',
    driveItemId: row.drive_item_id || null,
  };
}

function labelsByMessageIds(ids) {
  const map = new Map();
  if (!ids || ids.length === 0) return map;
  const rows = db
    .prepare(
      `SELECT ml.message_id, l.id, l.name, l.color
         FROM message_labels ml JOIN labels l ON l.id = ml.label_id
        WHERE ml.message_id IN (${placeholders(ids.length)})
        ORDER BY l.name COLLATE NOCASE ASC`
    )
    .all(...ids);
  for (const row of rows) {
    if (!map.has(row.message_id)) map.set(row.message_id, []);
    map.get(row.message_id).push({ id: row.id, name: row.name, color: row.color });
  }
  return map;
}

function serializeListMessage(row, labels = []) {
  return {
    id: row.id,
    folderId: row.folder_id,
    from: { name: row.from_name, email: row.from_email },
    to: parseJsonArray(row.to_json),
    subject: row.subject,
    preview: row.preview,
    isRead: Boolean(row.is_read),
    isStarred: Boolean(row.is_starred),
    hasAttachments: Boolean(row.has_attachments),
    labels,
    scheduledAt: row.scheduled_at || null,
    isAutoReply: Boolean(row.is_auto_reply),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/* ---------------------------------------------------------------------------
 * Remote image proxy
 *
 * A webmail page is served over HTTPS - mail.rozanabill.info 301s http to
 * https - but a meaningful minority of emails embed their images over plain
 * http://: 1,539 of the 41,364 image references in this installation. The
 * browser auto-upgrades those, and where the origin has no TLS (most
 * marketing and bank senders have none) the image is blocked as mixed
 * content. The email renders perfectly for its sender and arrives imageless
 * here.
 *
 * Those references are rewritten to a same-origin endpoint that fetches the
 * original and returns it as an image. The browser then makes an https
 * request to its own origin and the mixed-content rule never applies. It
 * also sends OUR referer rather than the reader's, which is what gets past
 * referer-based hotlink protection.
 *
 * The URL comes from message content, so it is attacker-controlled: this is
 * an SSRF surface and is treated as one. Only http and https are allowed;
 * every address is resolved and checked BEFORE anything is dialled; and the
 * connection is pinned to the address that was checked rather than to a
 * second lookup, so DNS rebinding cannot swap it afterwards. Redirects are
 * followed by hand, each hop re-checked the same way.
 * ------------------------------------------------------------------------ */

const IMAGE_PROXY_TIMEOUT = 8000;
const IMAGE_PROXY_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_PROXY_MAX_REDIRECTS = 3;

/** An address this machine must never be asked to connect to. */
export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true; // this network, private, loopback
    if (a === 169 && b === 254) return true; // link-local - cloud metadata lives here
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
    if (a >= 224) return true; // multicast and reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const h = ip.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === '::' || h === '::1') return true;
    if (/^fe[89ab]/.test(h)) return true; // link-local
    if (/^f[cd]/.test(h)) return true; // unique local
    if (/^ff/.test(h)) return true; // multicast
    if (h.startsWith('::ffff:')) return isPrivateAddress(h.slice(7)); // v4-mapped
    return false;
  }
  return true; // not an address at all - refuse rather than guess
}

/**
 * Resolve a URL's host and prove every address it names is public.
 * Returns { url, addresses }, or null when it must not be fetched.
 */
export async function publicTarget(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;

  let addresses;
  if (net.isIP(url.hostname)) {
    if (isPrivateAddress(url.hostname)) return null;
    addresses = [{ address: url.hostname, family: net.isIPv6(url.hostname) ? 6 : 4 }];
  } else {
    try {
      addresses = await dnsPromises.lookup(url.hostname, { all: true });
    } catch {
      return null;
    }
    if (!addresses.length) return null;
    for (const a of addresses) if (isPrivateAddress(a.address)) return null;
  }
  return { url, addresses };
}

/** GET an image, dialling the address that was already checked. */
export function requestImage(target) {
  return new Promise((resolve) => {
    const lib = target.url.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const req = lib.request(
      target.url,
      {
        method: 'GET',
        /* Connect to the address publicTarget() validated instead of letting
         * the socket resolve the name again: otherwise a second DNS answer
         * could point somewhere private after the check was made.
         *
         * Both callback shapes have to be honoured. Node 20+ enables
         * autoSelectFamily by default, which asks for `all: true` and expects
         * an ARRAY of {address, family}; answering with the single-address
         * form it used to want produced "ERR_INVALID_IP_ADDRESS: Invalid IP
         * address: undefined" and every proxy fetch failed. */
        lookup: (_host, opts, cb) => {
          const list = target.addresses.map((a) => ({ address: a.address, family: a.family }));
          if (opts && opts.all) return cb(null, list);
          return cb(null, list[0].address, list[0].family);
        },
        timeout: IMAGE_PROXY_TIMEOUT,
        headers: {
          'user-agent': 'LetzMail/1.0',
          accept: 'image/*,*/*;q=0.8',
          /* Identity only: a compressed body would have to be decoded before
           * its size could be checked, which is exactly the amplification a
           * size limit exists to prevent. */
          'accept-encoding': 'identity',
        },
      },
      (res) => done({ res })
    );
    req.setTimeout(IMAGE_PROXY_TIMEOUT, () => req.destroy(new Error('timed out')));
    req.on('error', (err) => done({ error: err }));
    req.end();
  });
}

/**
 * Read a response body with a hard ceiling. Returns null when it is larger
 * than the ceiling, so a hostile server cannot stream gigabytes at us.
 */
async function readCapped(res) {
  const chunks = [];
  let total = 0;
  for await (const chunk of res) {
    total += chunk.length;
    if (total > IMAGE_PROXY_MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

mailRouter.get('/image-proxy', async (req, res) => {
  const raw = String(req.query.url || '');
  if (!raw || raw.length > 2048) throw httpError(400, 'No image URL given.');

  let target = await publicTarget(raw);
  if (!target) throw httpError(400, 'That address cannot be fetched.');

  let up = null;
  for (let hop = 0; hop <= IMAGE_PROXY_MAX_REDIRECTS; hop++) {
    const result = await requestImage(target);
    if (result.error || !result.res) throw httpError(502, 'The image could not be fetched.');
    up = result.res;

    const status = up.statusCode || 0;
    if (status >= 300 && status < 400 && up.headers.location) {
      up.resume(); // drain it before starting the next hop
      let next;
      try {
        next = new URL(up.headers.location, target.url);
      } catch {
        throw httpError(502, 'That redirect could not be followed.');
      }
      const checked = await publicTarget(next.href);
      if (!checked) throw httpError(400, 'That redirect points somewhere that cannot be fetched.');
      target = checked;
      up = null;
      continue;
    }
    break;
  }
  if (!up) throw httpError(502, 'The image could not be fetched.');

  const status = up.statusCode || 0;
  const type = String(up.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (status !== 200) {
    up.resume();
    throw httpError(502, `The image server answered ${status}.`);
  }
  /* Only images. Without this the endpoint is an open relay for anything at
   * all, which turns a convenience into a way to pull arbitrary content
   * through this origin. */
  if (!type.startsWith('image/')) {
    up.resume();
    throw httpError(502, 'That address is not an image.');
  }

  const body = await readCapped(up);
  if (!body) throw httpError(502, 'That image is too large.');

  res.status(200);
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  /* The bytes came from a stranger's server; nothing on this page should be
   * able to treat them as anything but an image. */
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('Content-Length', String(body.length));
  res.end(body);
});

/**
 * Point plain-http images at the proxy.
 *
 * Only `src` is touched: an `href` to an http:// page is an ordinary link
 * and must keep working. The quote group is optional so unquoted sources are
 * handled too, and it is back-referenced so the original quoting survives.
 */
export function proxyHttpImages(html) {
  if (typeof html !== 'string' || html.indexOf('http://') === -1) return html;
  return html.replace(
    /(\ssrc\s*=\s*)(["']?)http:\/\/([^"'>\s]*)\2/gi,
    (_m, prefix, quote, url) =>
      `${prefix}${quote}/api/mail/image-proxy?url=${encodeURIComponent(`http://${url}`)}${quote}`
  );
}

function serializeFullMessage(row) {
  const attachments = db
    .prepare('SELECT * FROM attachments WHERE message_id = ? ORDER BY id ASC')
    .all(row.id)
    .map(attachmentPublic);
  const labels = labelsByMessageIds([row.id]).get(row.id) || [];
  return {
    ...serializeListMessage(row, labels),
    cc: parseJsonArray(row.cc_json),
    bcc: parseJsonArray(row.bcc_json),
    /* Rewritten on the way out rather than in the database: the proxy is a
     * serving concern, and storing it would mean a migration over 5,649
     * messages to change a URL that only matters when this page is read over
     * https. */
    bodyHtml: proxyHttpImages(row.body_html),
    bodyText: row.body_text,
    folder: { id: row.folder_id, name: row.folder_name, role: row.folder_role },
    attachments,
  };
}

function getFullMessage(userId, id) {
  return db
    .prepare(
      `SELECT m.*, f.name AS folder_name, f.role AS folder_role,
         EXISTS(SELECT 1 FROM attachments a WHERE a.message_id = m.id) AS has_attachments
       FROM messages m JOIN folders f ON f.id = m.folder_id
       WHERE m.id = ? AND m.user_id = ?`
    )
    .get(id, userId);
}

function parseDraftAddresses(input) {
  const { valid, invalid } = parseAddressList(input);
  return [...valid, ...invalid.map((raw) => ({ name: '', email: raw, invalid: true }))];
}

function parseRecipientFields(body) {
  const fields = {};
  const invalidAll = [];
  for (const field of ['to', 'cc', 'bcc']) {
    const { valid, invalid } = parseAddressList(body?.[field]);
    fields[field] = valid;
    invalidAll.push(...invalid);
  }
  if (invalidAll.length > 0) {
    throw httpError(400, `Invalid email address: ${invalidAll[0]}`);
  }
  return fields;
}

function loadComposeAttachments(userId, ids, draftId = null) {
  if (!Array.isArray(ids)) return [];
  const cleanIds = [...new Set(ids.map(toId).filter(Boolean))];
  if (cleanIds.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT * FROM attachments WHERE user_id = ? AND id IN (${placeholders(cleanIds.length)})`
    )
    .all(userId, ...cleanIds);
  if (rows.length !== cleanIds.length) {
    throw httpError(400, 'One or more attachments could not be found.');
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = cleanIds.map((id) => byId.get(id));
  for (const row of ordered) {
    if (row.message_id != null && row.message_id !== draftId) {
      throw httpError(400, 'One or more attachments are no longer available.');
    }
  }
  return ordered;
}

function deleteAttachmentsAndCleanup(rows) {
  for (const row of rows) {
    db.prepare('DELETE FROM attachments WHERE id = ?').run(row.id);
  }
  for (const row of rows) deleteBlobIfUnreferenced(row.storage_key);
}

function purgeMessages(userId, ids) {
  const clean = [...new Set(ids.map(toId).filter(Boolean))];
  if (clean.length === 0) return 0;
  const keys = db
    .prepare(
      `SELECT DISTINCT storage_key FROM attachments WHERE message_id IN (${placeholders(clean.length)})`
    )
    .all(...clean)
    .map((r) => r.storage_key);
  const info = db
    .prepare(`DELETE FROM messages WHERE user_id = ? AND id IN (${placeholders(clean.length)})`)
    .run(userId, ...clean);
  for (const key of keys) deleteBlobIfUnreferenced(key);
  return info.changes;
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

mailRouter.get('/folders', (req, res) => {
  const userId = req.user.id;
  const folders = db
    .prepare('SELECT * FROM folders WHERE user_id = ? ORDER BY position ASC, id ASC')
    .all(userId);
  const counts = db
    .prepare(
      `SELECT folder_id,
              COUNT(*) AS total,
              SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread
       FROM messages WHERE user_id = ? GROUP BY folder_id`
    )
    .all(userId);
  const countMap = new Map(counts.map((c) => [c.folder_id, c]));
  const starred = db
    .prepare(
      `SELECT COUNT(*) AS c FROM messages m JOIN folders f ON f.id = m.folder_id
       WHERE m.user_id = ? AND m.is_starred = 1 AND f.role NOT IN ('trash', 'spam', 'drafts')`
    )
    .get(userId).c;

  const result = folders.map((f) => {
    const c = countMap.get(f.id) || { total: 0, unread: 0 };
    return {
      id: f.id,
      key: folderKey(f),
      name: f.name,
      role: f.role,
      total: c.total,
      unread: c.unread || 0,
    };
  });
  const unreadTotal = result
    .filter((f) => ['inbox', 'spam', 'custom'].includes(f.role))
    .reduce((sum, f) => sum + f.unread, 0);

  res.json({
    folders: result,
    starredCount: starred,
    unreadTotal,
    mailMode: smtpConfigured ? 'smtp' : 'demo',
  });
});

mailRouter.post('/folders', (req, res) => {
  const userId = req.user.id;
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 32) {
    throw httpError(400, 'Folder name must be between 1 and 32 characters.');
  }
  if (RESERVED_FOLDER_NAMES.has(name.toLowerCase())) {
    throw httpError(400, 'That name is reserved. Pick a different folder name.');
  }
  const existing = db
    .prepare('SELECT id FROM folders WHERE user_id = ? AND lower(name) = lower(?)')
    .get(userId, name);
  if (existing) throw httpError(409, 'A folder with that name already exists.');
  const maxPos = db
    .prepare('SELECT COALESCE(MAX(position), 5) AS p FROM folders WHERE user_id = ?')
    .get(userId).p;
  const info = db
    .prepare('INSERT INTO folders (user_id, name, role, position, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, name, 'custom', maxPos + 1, nowIso());
  emitUser(userId, 'mail:changed', { reason: 'folders' });
  res.status(201).json({
    id: Number(info.lastInsertRowid),
    key: `custom:${info.lastInsertRowid}`,
    name,
    role: 'custom',
    total: 0,
    unread: 0,
  });
});

mailRouter.delete('/folders/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  if (!id) throw httpError(404, 'Folder not found.');
  const folder = db
    .prepare("SELECT * FROM folders WHERE id = ? AND user_id = ? AND role = 'custom'")
    .get(id, userId);
  if (!folder) throw httpError(404, 'Folder not found.');
  const inbox = getFolderByRole(userId, 'inbox');
  const tx = db.transaction(() => {
    db.prepare('UPDATE messages SET folder_id = ?, updated_at = ? WHERE user_id = ? AND folder_id = ?').run(
      inbox.id,
      nowIso(),
      userId,
      id
    );
    db.prepare('DELETE FROM folders WHERE id = ?').run(id);
  });
  tx();
  emitUser(userId, 'mail:changed', { reason: 'folders' });
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

mailRouter.get('/messages', (req, res) => {
  const userId = req.user.id;
  const folderKeyParam = String(req.query.folder || 'inbox');
  const filter = ['all', 'unread', 'starred', 'attachments'].includes(String(req.query.filter))
    ? String(req.query.filter)
    : 'all';
  const search = String(req.query.search || '').trim().slice(0, 120);
  const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit || '30'), 10) || 30));

  const conditions = ['m.user_id = ?'];
  const params = [userId];
  let join = 'JOIN folders f ON f.id = m.folder_id';

  if (folderKeyParam === 'starred') {
    conditions.push("m.is_starred = 1", "f.role NOT IN ('trash', 'spam', 'drafts')");
  } else if (folderKeyParam === 'label') {
    // Label view spans every folder. The label condition is added below.
  } else {
    const folder = resolveFolder(userId, folderKeyParam);
    if (!folder) throw httpError(404, 'Folder not found.');
    conditions.push('m.folder_id = ?');
    params.push(folder.id);
  }

  if (filter === 'unread') conditions.push('m.is_read = 0');
  if (filter === 'starred') conditions.push('m.is_starred = 1');
  if (filter === 'attachments') {
    conditions.push('EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)');
  }
  const labelId = toId(req.query.label);
  if (labelId) {
    conditions.push('EXISTS (SELECT 1 FROM message_labels ml WHERE ml.message_id = m.id AND ml.label_id = ?)');
    params.push(labelId);
  }
  if (search) {
    conditions.push(
      "(lower(m.subject) LIKE lower(?) OR lower(m.from_name) LIKE lower(?) OR lower(m.from_email) LIKE lower(?) OR lower(m.body_text) LIKE lower(?) OR lower(m.to_json) LIKE lower(?))"
    );
    const like = `%${search}%`;
    params.push(like, like, like, like, like);
  }

  const where = conditions.join(' AND ');
  const total = db
    .prepare(`SELECT COUNT(*) AS c FROM messages m ${join} WHERE ${where}`)
    .get(...params).c;
  const rows = db
    .prepare(
      `SELECT m.id, m.folder_id, m.from_name, m.from_email, m.to_json, m.subject, m.preview,
              m.is_read, m.is_starred, m.is_auto_reply, m.scheduled_at, m.created_at, m.updated_at,
              EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id) AS has_attachments
       FROM messages m ${join}
       WHERE ${where}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, (page - 1) * limit);
  const labelMap = labelsByMessageIds(rows.map((r) => r.id));

  res.json({
    items: rows.map((row) => serializeListMessage(row, labelMap.get(row.id) || [])),
    total,
    page,
    limit,
    hasMore: page * limit < total,
  });
});

mailRouter.post('/messages/bulk', (req, res) => {
  const userId = req.user.id;
  const action = String(req.body?.action || '');
  const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(toId).filter(Boolean))] : [];
  if (ids.length === 0) throw httpError(400, 'No messages selected.');
  if (ids.length > 500) throw httpError(400, 'Too many messages selected at once.');
  const now = nowIso();
  const inClause = placeholders(ids.length);

  let affected = 0;
  let pendingPurge = [];
  const tx = db.transaction(() => {
    if (action === 'read' || action === 'unread') {
      affected = db
        .prepare(
          `UPDATE messages SET is_read = ?, updated_at = ? WHERE user_id = ? AND id IN (${inClause})`
        )
        .run(action === 'read' ? 1 : 0, now, userId, ...ids).changes;
      return;
    }
    if (action === 'star' || action === 'unstar') {
      affected = db
        .prepare(
          `UPDATE messages SET is_starred = ?, updated_at = ? WHERE user_id = ? AND id IN (${inClause})`
        )
        .run(action === 'star' ? 1 : 0, now, userId, ...ids).changes;
      return;
    }
    if (action === 'trash' || action === 'archive' || action === 'restore') {
      const targetRole = action === 'trash' ? 'trash' : action === 'archive' ? 'archive' : 'inbox';
      const target = getFolderByRole(userId, targetRole);
      affected = db
        .prepare(
          `UPDATE messages SET folder_id = ?, updated_at = ? WHERE user_id = ? AND id IN (${inClause}) AND folder_id != ?`
        )
        .run(target.id, now, userId, ...ids, target.id).changes;
      return;
    }
    if (action === 'label' || action === 'unlabel') {
      const labelId = toId(req.body?.labelId);
      const label = labelId
        ? db.prepare('SELECT * FROM labels WHERE id = ? AND user_id = ?').get(labelId, userId)
        : null;
      if (!label) throw httpError(400, 'Choose a valid label.');
      const owned = db
        .prepare(`SELECT id FROM messages WHERE user_id = ? AND id IN (${inClause})`)
        .all(userId, ...ids)
        .map((r) => r.id);
      if (action === 'label') {
        const ins = db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?, ?)');
        for (const mid of owned) ins.run(mid, label.id);
      } else {
        const del = db.prepare('DELETE FROM message_labels WHERE message_id = ? AND label_id = ?');
        for (const mid of owned) del.run(mid, label.id);
      }
      affected = owned.length;
      return;
    }
    if (action === 'move') {
      const folderId = toId(req.body?.folderId);
      const target = folderId
        ? db.prepare('SELECT * FROM folders WHERE id = ? AND user_id = ?').get(folderId, userId)
        : null;
      if (!target) throw httpError(400, 'Choose a valid destination folder.');
      if (target.role === 'drafts') throw httpError(400, 'Messages cannot be moved into Drafts.');
      affected = db
        .prepare(
          `UPDATE messages SET folder_id = ?, updated_at = ? WHERE user_id = ? AND id IN (${inClause}) AND folder_id != ?`
        )
        .run(target.id, now, userId, ...ids, target.id).changes;
      return;
    }
    if (action === 'delete') {
      const trash = getFolderByRole(userId, 'trash');
      const rows = db
        .prepare(
          `SELECT id FROM messages WHERE user_id = ? AND id IN (${inClause}) AND folder_id = ?`
        )
        .all(userId, ...ids, trash.id);
      const trashIds = rows.map((r) => r.id);
      // purgeMessages manages its own statement; run after this transaction commits below.
      affected = trashIds.length;
      pendingPurge = trashIds;
      return;
    }
    throw httpError(400, 'Unknown action.');
  });

  tx();
  if (pendingPurge.length > 0) purgeMessages(userId, pendingPurge);
  emitUser(userId, 'mail:changed', { reason: `bulk:${action}` });

  res.json({ ok: true, affected });
});

mailRouter.post('/trash/empty', (req, res) => {
  const userId = req.user.id;
  const trash = getFolderByRole(userId, 'trash');
  const ids = db
    .prepare('SELECT id FROM messages WHERE user_id = ? AND folder_id = ?')
    .all(userId, trash.id)
    .map((r) => r.id);
  const removed = purgeMessages(userId, ids);
  emitUser(userId, 'mail:changed', { reason: 'empty-trash' });
  res.json({ ok: true, removed });
});

mailRouter.get('/messages/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  if (!id) throw httpError(404, 'Message not found.');
  const row = getFullMessage(userId, id);
  if (!row) throw httpError(404, 'Message not found.');
  const wasUnread = !row.is_read;
  if (wasUnread) {
    db.prepare('UPDATE messages SET is_read = 1 WHERE id = ? AND user_id = ?').run(id, userId);
    row.is_read = 1;
  }
  res.json({ message: serializeFullMessage(row), wasUnread });
});

mailRouter.post('/messages/:id/read', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  if (!id) throw httpError(404, 'Message not found.');
  const read = Boolean(req.body?.read);
  const info = db
    .prepare('UPDATE messages SET is_read = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(read ? 1 : 0, nowIso(), id, userId);
  if (info.changes === 0) throw httpError(404, 'Message not found.');
  emitUser(userId, 'mail:changed', { reason: 'read' });
  res.json({ ok: true, isRead: read });
});

mailRouter.post('/messages/:id/star', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  if (!id) throw httpError(404, 'Message not found.');
  const starred = Boolean(req.body?.starred);
  const info = db
    .prepare('UPDATE messages SET is_starred = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(starred ? 1 : 0, nowIso(), id, userId);
  if (info.changes === 0) throw httpError(404, 'Message not found.');
  emitUser(userId, 'mail:changed', { reason: 'star' });
  res.json({ ok: true, isStarred: starred });
});

mailRouter.post('/messages/:id/move', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const folderId = toId(req.body?.folderId);
  if (!id) throw httpError(404, 'Message not found.');
  const target = folderId
    ? db.prepare('SELECT * FROM folders WHERE id = ? AND user_id = ?').get(folderId, userId)
    : null;
  if (!target) throw httpError(400, 'Choose a valid destination folder.');
  if (target.role === 'drafts') throw httpError(400, 'Messages cannot be moved into Drafts.');
  const info = db
    .prepare('UPDATE messages SET folder_id = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(target.id, nowIso(), id, userId);
  if (info.changes === 0) throw httpError(404, 'Message not found.');
  emitUser(userId, 'mail:changed', { reason: 'move' });
  res.json({ ok: true, folder: { id: target.id, key: folderKey(target), name: target.name, role: target.role } });
});

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

function serializeLabel(row) {
  return { id: row.id, name: row.name, color: row.color, createdAt: row.created_at };
}

mailRouter.get('/labels', (req, res) => {
  const rows = db
    .prepare(
      `SELECT l.*, COUNT(ml.message_id) AS message_count
         FROM labels l LEFT JOIN message_labels ml ON ml.label_id = l.id
        WHERE l.user_id = ? GROUP BY l.id ORDER BY l.name COLLATE NOCASE ASC`
    )
    .all(req.user.id);
  res.json({
    labels: rows.map((row) => ({ ...serializeLabel(row), messageCount: row.message_count || 0 })),
  });
});

mailRouter.post('/labels', (req, res) => {
  const userId = req.user.id;
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 32) throw httpError(400, 'Label name must be between 1 and 32 characters.');
  const color = /^#[0-9a-fA-F]{6}$/.test(String(req.body?.color || ''))
    ? String(req.body.color)
    : '#3454f5';
  const existing = db
    .prepare('SELECT id FROM labels WHERE user_id = ? AND lower(name) = lower(?)')
    .get(userId, name);
  if (existing) throw httpError(409, 'A label with that name already exists.');
  const info = db
    .prepare('INSERT INTO labels (user_id, name, color, created_at) VALUES (?, ?, ?, ?)')
    .run(userId, name, color, nowIso());
  const row = db.prepare('SELECT * FROM labels WHERE id = ?').get(info.lastInsertRowid);
  emitUser(userId, 'mail:changed', { reason: 'labels' });
  res.status(201).json({ label: serializeLabel(row) });
});

mailRouter.patch('/labels/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const row = id ? db.prepare('SELECT * FROM labels WHERE id = ? AND user_id = ?').get(id, userId) : null;
  if (!row) throw httpError(404, 'Label not found.');
  const name = 'name' in (req.body || {}) ? String(req.body.name || '').trim().replace(/\s+/g, ' ') : row.name;
  if (name.length < 1 || name.length > 32) throw httpError(400, 'Label name must be between 1 and 32 characters.');
  const color = /^#[0-9a-fA-F]{6}$/.test(String(req.body?.color || '')) ? String(req.body.color) : row.color;
  try {
    db.prepare('UPDATE labels SET name = ?, color = ? WHERE id = ? AND user_id = ?').run(name, color, id, userId);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) throw httpError(409, 'A label with that name already exists.');
    throw err;
  }
  emitUser(userId, 'mail:changed', { reason: 'labels' });
  res.json({ label: serializeLabel(db.prepare('SELECT * FROM labels WHERE id = ?').get(id)) });
});

mailRouter.delete('/labels/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const row = id ? db.prepare('SELECT * FROM labels WHERE id = ? AND user_id = ?').get(id, userId) : null;
  if (!row) throw httpError(404, 'Label not found.');
  db.prepare('DELETE FROM labels WHERE id = ? AND user_id = ?').run(id, userId);
  emitUser(userId, 'mail:changed', { reason: 'labels' });
  res.json({ ok: true });
});

mailRouter.post('/messages/:id/labels', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const message = id
    ? db
        .prepare(
          `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id
           WHERE m.id = ? AND m.user_id = ?`
        )
        .get(id, userId)
    : null;
  if (!message) throw httpError(404, 'Message not found.');
  const requested = Array.isArray(req.body?.labelIds) ? req.body.labelIds : [];
  const ids = [...new Set(requested.map(toId).filter(Boolean))];
  const valid = ids.length
    ? db
        .prepare(`SELECT id FROM labels WHERE user_id = ? AND id IN (${placeholders(ids.length)})`)
        .all(userId, ...ids)
        .map((r) => r.id)
    : [];
  db.transaction(() => {
    db.prepare('DELETE FROM message_labels WHERE message_id = ?').run(id);
    const ins = db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?, ?)');
    for (const labelId of valid) ins.run(id, labelId);
  })();
  emitUser(userId, 'mail:changed', { reason: 'labels' });
  res.json({ labels: labelsByMessageIds([id]).get(id) || [] });
});

// ---------------------------------------------------------------------------
// Contacts & autocomplete
// ---------------------------------------------------------------------------

mailRouter.get('/contacts', (req, res) => {
  const userId = req.user.id;
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 120);
  const rows = db
    .prepare('SELECT * FROM contacts WHERE user_id = ? ORDER BY name COLLATE NOCASE ASC, email ASC')
    .all(userId)
    .map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      note: row.note,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  const contacts = q
    ? rows.filter((c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q))
    : rows;
  res.json({ contacts });
});

mailRouter.get('/contacts/suggest', (req, res) => {
  const userId = req.user.id;
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 120);
  const contacts = db
    .prepare('SELECT id, name, email FROM contacts WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200')
    .all(userId);
  // Add recent correspondents not yet saved as contacts.
  const sentRows = db
    .prepare(
      `SELECT DISTINCT from_name AS name, from_email AS email, MAX(created_at) AS seen
         FROM messages WHERE user_id = ? AND from_email != ''
        GROUP BY lower(from_email) ORDER BY seen DESC LIMIT 150`
    )
    .all(userId);
  const toRows = db
    .prepare(
      `SELECT to_json FROM messages WHERE user_id = ? AND folder_id IN
         (SELECT id FROM folders WHERE user_id = ? AND role IN ('sent','drafts'))`
    )
    .all(userId, userId);
  const recentMap = new Map();
  for (const row of sentRows) {
    const key = String(row.email || '').toLowerCase();
    if (!key) continue;
    recentMap.set(key, { id: null, name: row.name || '', email: row.email, recent: true });
  }
  for (const row of toRows) {
    for (const addr of parseJsonArray(row.to_json)) {
      const key = String(addr.email || '').toLowerCase();
      if (!key || recentMap.has(key)) continue;
      recentMap.set(key, { id: null, name: addr.name || '', email: addr.email, recent: true });
    }
  }
  const contactKeys = new Set(contacts.map((c) => c.email.toLowerCase()));
  const merged = [
    ...contacts.map((c) => ({ ...c, recent: false })),
    ...[...recentMap.values()].filter((r) => !contactKeys.has(r.email.toLowerCase())),
  ];
  const filtered = q
    ? merged.filter((c) => c.email.toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q))
    : merged;
  res.json({ suggestions: filtered.slice(0, 8) });
});

mailRouter.post('/contacts', (req, res) => {
  const userId = req.user.id;
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!isEmail(email) || email.length > 254) throw httpError(400, 'Enter a valid email address.');
  const note = String(req.body?.note || '').trim().slice(0, 500);
  const existing = db.prepare('SELECT id FROM contacts WHERE user_id = ? AND email = ? COLLATE NOCASE').get(userId, email);
  if (existing) throw httpError(409, 'That contact already exists.');
  const now = nowIso();
  const info = db
    .prepare('INSERT INTO contacts (user_id, name, email, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, name, email, note, now, now);
  const row = db.prepare('SELECT * FROM contacts WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ contact: { id: row.id, name: row.name, email: row.email, note: row.note, createdAt: row.created_at, updatedAt: row.updated_at } });
});

mailRouter.patch('/contacts/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const row = id ? db.prepare('SELECT * FROM contacts WHERE id = ? AND user_id = ?').get(id, userId) : null;
  if (!row) throw httpError(404, 'Contact not found.');
  const name = 'name' in (req.body || {}) ? String(req.body.name || '').trim().slice(0, 80) : row.name;
  const email = 'email' in (req.body || {}) ? String(req.body.email || '').trim().toLowerCase() : row.email;
  if (!isEmail(email) || email.length > 254) throw httpError(400, 'Enter a valid email address.');
  const note = 'note' in (req.body || {}) ? String(req.body.note || '').trim().slice(0, 500) : row.note;
  try {
    db.prepare('UPDATE contacts SET name = ?, email = ?, note = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
      name, email, note, nowIso(), id, userId
    );
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) throw httpError(409, 'That contact already exists.');
    throw err;
  }
  const fresh = db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
  res.json({ contact: { id: fresh.id, name: fresh.name, email: fresh.email, note: fresh.note, createdAt: fresh.created_at, updatedAt: fresh.updated_at } });
});

mailRouter.delete('/contacts/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const row = id ? db.prepare('SELECT id FROM contacts WHERE id = ? AND user_id = ?').get(id, userId) : null;
  if (!row) throw httpError(404, 'Contact not found.');
  db.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ?').run(id, userId);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

mailRouter.post('/attachments', upload.single('file'), (req, res) => {
  if (!req.file) throw httpError(400, 'Choose a file to attach.');
  const userId = req.user.id;
  const name = String(req.file.originalname || 'attachment').slice(0, 200);
  const mimeType = req.file.mimetype || mime.lookup(name) || 'application/octet-stream';
  const key = saveBlob(req.file.buffer);
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO attachments (user_id, message_id, name, mime, size, storage_key, created_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?)`
    )
    .run(userId, name, mimeType, req.file.size, key, now);
  const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ attachment: attachmentPublic(row) });
});

mailRouter.post('/attachments/from-drive', (req, res) => {
  const userId = req.user.id;
  const ids = Array.isArray(req.body?.driveItemIds)
    ? [...new Set(req.body.driveItemIds.map(toId).filter(Boolean))]
    : [];
  if (ids.length === 0) throw httpError(400, 'No Drive files selected.');
  if (ids.length > 20) throw httpError(400, 'You can attach up to 20 Drive files at once.');
  const rows = db
    .prepare(`SELECT * FROM drive_items WHERE owner_id = ? AND id IN (${placeholders(ids.length)})`)
    .all(userId, ...ids);
  if (rows.length !== ids.length) throw httpError(400, 'One or more Drive files could not be found.');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const created = [];
  const now = nowIso();
  const tx = db.transaction(() => {
    for (const id of ids) {
      const item = byId.get(id);
      if (item.kind !== 'file' || !item.storage_key) {
        throw httpError(400, `"${item.name}" is a folder and cannot be attached.`);
      }
      const info = db
        .prepare(
          `INSERT INTO attachments (user_id, message_id, drive_item_id, name, mime, size, storage_key, created_at)
           VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`
        )
        .run(userId, item.id, item.name, item.mime, item.size, item.storage_key, now);
      created.push(db.prepare('SELECT * FROM attachments WHERE id = ?').get(info.lastInsertRowid));
    }
  });
  tx();
  res.status(201).json({ attachments: created.map(attachmentPublic) });
});

mailRouter.post('/attachments/clone', (req, res) => {
  const userId = req.user.id;
  const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(toId).filter(Boolean))] : [];
  if (ids.length === 0) throw httpError(400, 'No attachments selected.');
  const rows = db
    .prepare(
      `SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id
       WHERE a.user_id = ? AND m.user_id = ? AND a.id IN (${placeholders(ids.length)})`
    )
    .all(userId, userId, ...ids);
  if (rows.length !== ids.length) throw httpError(400, 'One or more attachments could not be found.');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const now = nowIso();
  const created = [];
  for (const id of ids) {
    const src = byId.get(id);
    const info = db
      .prepare(
        `INSERT INTO attachments (user_id, message_id, drive_item_id, name, mime, size, storage_key, created_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`
      )
      .run(userId, src.drive_item_id, src.name, src.mime, src.size, src.storage_key, now);
    created.push(db.prepare('SELECT * FROM attachments WHERE id = ?').get(info.lastInsertRowid));
  }
  res.status(201).json({ attachments: created.map(attachmentPublic) });
});

mailRouter.delete('/attachments/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  if (!id) throw httpError(404, 'Attachment not found.');
  const row = db.prepare('SELECT * FROM attachments WHERE id = ? AND user_id = ?').get(id, userId);
  if (!row) throw httpError(404, 'Attachment not found.');
  if (row.message_id != null) {
    const message = db
      .prepare(
        `SELECT m.id, f.role FROM messages m JOIN folders f ON f.id = m.folder_id
         WHERE m.id = ? AND m.user_id = ?`
      )
      .get(row.message_id, userId);
    if (!message || message.role !== 'drafts') {
      throw httpError(400, 'Attachments on sent or received messages cannot be removed.');
    }
  }
  deleteAttachmentsAndCleanup([row]);
  res.json({ ok: true });
});

mailRouter.get('/attachments/:id/download', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  if (!id) throw httpError(404, 'Attachment not found.');
  const row = db
    .prepare(
      `SELECT a.* FROM attachments a
       LEFT JOIN messages m ON m.id = a.message_id
       WHERE a.id = ? AND a.user_id = ? AND (a.message_id IS NULL OR m.user_id = ?)`
    )
    .get(id, userId, userId);
  if (!row) throw httpError(404, 'Attachment not found.');
  const buffer = readBlob(row.storage_key);
  if (!buffer) throw httpError(404, 'The file for this attachment is no longer available.');
  const inline = req.query.inline === '1';
  res.setHeader('Content-Type', row.mime || 'application/octet-stream');
  res.setHeader('Content-Length', buffer.length);
  res.setHeader('Content-Disposition', contentDisposition(row.name, { type: inline ? 'inline' : 'attachment' }));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  // Active content (HTML, SVG, XML, text) is sandboxed so an attachment can
  // never run scripts in the LetzMail origin when previewed inline.
  const active =
    inline &&
    (/^(text\/|image\/svg\+xml|application\/(javascript|xhtml\+xml|xml|json))/i.test(row.mime || '') ||
      /\.(html?|svg|xhtml|xml|js|mjs)$/i.test(row.name || ''));
  if (active) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; sandbox"
    );
  }
  res.send(buffer);
});

// ---------------------------------------------------------------------------
// Drafts & sending
// ---------------------------------------------------------------------------

function saveDraftCore(user, body, { scheduledAt = null, emit = true } = {}) {
  const userId = user.id;
  const now = nowIso();
  const draftFolder = getFolderByRole(userId, 'drafts');
  const subjectInput = String(body?.subject ?? '').trim().slice(0, 400);
  const subject = subjectInput || '(no subject)';
  const html = String(body?.html ?? '').slice(0, 2_000_000);
  const text = stripHtml(html);
  const preview = previewText(text, 180) || 'Draft';
  const to = parseDraftAddresses(body?.to);
  const cc = parseDraftAddresses(body?.cc);
  const bcc = parseDraftAddresses(body?.bcc);

  let draftId = null;
  const wasUpdate = body?.id != null && body?.id !== '';
  if (wasUpdate) {
    draftId = toId(body.id);
    const existing = draftId
      ? db
          .prepare(
            `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id
             WHERE m.id = ? AND m.user_id = ? AND f.role = 'drafts'`
          )
          .get(draftId, userId)
      : null;
    if (!existing) throw httpError(404, 'Draft not found.');
  }

  const incoming = loadComposeAttachments(userId, body?.attachments, draftId);
  const incomingIds = new Set(incoming.map((a) => a.id));
  let removedAttachments = [];

  const tx = db.transaction(() => {
    if (draftId) {
      db.prepare(
        `UPDATE messages SET from_name = ?, from_email = ?, to_json = ?, cc_json = ?, bcc_json = ?,
           subject = ?, preview = ?, body_html = ?, body_text = ?, is_read = 1, created_at = ?, updated_at = ?,
           scheduled_at = ?
         WHERE id = ? AND user_id = ?`
      ).run(
        user.name,
        user.email,
        addressesToJson(to),
        addressesToJson(cc),
        addressesToJson(bcc),
        subject,
        preview,
        html,
        text,
        now,
        now,
        scheduledAt,
        draftId,
        userId
      );
      const existingAttachments = db
        .prepare('SELECT * FROM attachments WHERE message_id = ? AND user_id = ?')
        .all(draftId, userId);
      removedAttachments = existingAttachments.filter((a) => !incomingIds.has(a.id));
      for (const row of removedAttachments) {
        db.prepare('DELETE FROM attachments WHERE id = ?').run(row.id);
      }
    } else {
      const info = db
        .prepare(
          `INSERT INTO messages
             (user_id, folder_id, from_name, from_email, to_json, cc_json, bcc_json, subject, preview,
              body_html, body_text, is_read, is_starred, created_at, updated_at, scheduled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`
        )
        .run(
          userId,
          draftFolder.id,
          user.name,
          user.email,
          addressesToJson(to),
          addressesToJson(cc),
          addressesToJson(bcc),
          subject,
          preview,
          html,
          text,
          now,
          now,
          scheduledAt
        );
      draftId = Number(info.lastInsertRowid);
    }
    for (const att of incoming) {
      if (att.message_id == null) {
        db.prepare('UPDATE attachments SET message_id = ? WHERE id = ? AND user_id = ?').run(
          draftId,
          att.id,
          userId
        );
      }
    }
  });
  tx();
  for (const row of removedAttachments) deleteBlobIfUnreferenced(row.storage_key);
  if (emit) emitUser(userId, 'mail:changed', { reason: scheduledAt ? 'scheduled' : 'draft' });

  const row = getFullMessage(userId, draftId);
  return { message: serializeFullMessage(row), created: !wasUpdate, draftId };
}

mailRouter.post('/drafts', (req, res) => {
  const result = saveDraftCore(req.user, req.body || {}, { scheduledAt: null });
  res.status(result.created ? 201 : 200).json({ message: result.message });
});

mailRouter.post('/schedule', (req, res) => {
  const raw = req.body?.scheduledAt;
  const when = raw ? new Date(raw) : null;
  if (!when || Number.isNaN(when.getTime())) throw httpError(400, 'Choose a valid date and time to send.');
  if (when.getTime() > Date.now() + 366 * 24 * 3600 * 1000) {
    throw httpError(400, 'Scheduled sends must be within the next year.');
  }
  const iso = when.toISOString();
  const result = saveDraftCore(req.user, req.body || {}, { scheduledAt: iso });
  res.status(201).json({
    ok: true,
    scheduled: true,
    message: result.message,
    messageId: result.draftId,
    sendAt: iso,
  });
});

mailRouter.get('/scheduled', (req, res) => {
  const userId = req.user.id;
  const rows = db
    .prepare(
      `SELECT m.id, m.folder_id, m.from_name, m.from_email, m.to_json, m.subject, m.preview,
              m.is_read, m.is_starred, m.is_auto_reply, m.scheduled_at, m.created_at, m.updated_at,
              EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id) AS has_attachments
         FROM messages m JOIN folders f ON f.id = m.folder_id
        WHERE m.user_id = ? AND f.role = 'drafts' AND m.scheduled_at IS NOT NULL
        ORDER BY m.scheduled_at ASC`
    )
    .all(userId);
  const labelMap = labelsByMessageIds(rows.map((r) => r.id));
  res.json({ items: rows.map((row) => serializeListMessage(row, labelMap.get(row.id) || [])) });
});

mailRouter.delete('/scheduled/:id', (req, res) => {
  const userId = req.user.id;
  const id = toId(req.params.id);
  const row = id
    ? db
        .prepare(
          `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id
           WHERE m.id = ? AND m.user_id = ? AND f.role = 'drafts' AND m.scheduled_at IS NOT NULL`
        )
        .get(id, userId)
    : null;
  if (!row) throw httpError(404, 'Scheduled message not found.');
  db.prepare('UPDATE messages SET scheduled_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?').run(
    nowIso(),
    id,
    userId
  );
  emitUser(userId, 'mail:changed', { reason: 'scheduled-cancel' });
  res.json({ ok: true, id });
});

function createAutoReply(recipientAccount, senderUser, originalSubject, now) {
  if (!recipientAccount.auto_reply_enabled) return null;
  if (recipientAccount.id === senderUser.id) return null;
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const recent = db
    .prepare('SELECT last_sent_at FROM auto_reply_log WHERE sender_id = ? AND recipient_id = ?')
    .get(senderUser.id, recipientAccount.id);
  if (recent && recent.last_sent_at >= since) return null;
  const inbox = getFolderByRole(senderUser.id, 'inbox');
  if (!inbox) return null;
  const subject =
    String(recipientAccount.auto_reply_subject || '').trim().slice(0, 300) ||
    `Auto: ${originalSubject || '(no subject)'}`;
  const bodyText =
    String(recipientAccount.auto_reply_body || '').trim().slice(0, 10000) ||
    `Hi, I'm currently away and will get back to you as soon as I can. — ${recipientAccount.name}`;
  const html = textToHtml(bodyText);
  const info = db
    .prepare(
      `INSERT INTO messages
         (user_id, folder_id, from_name, from_email, to_json, cc_json, bcc_json, subject, preview,
          body_html, body_text, is_read, is_starred, is_auto_reply, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?, 0, 0, 1, ?, ?)`
    )
    .run(
      senderUser.id,
      inbox.id,
      recipientAccount.name,
      recipientAccount.email,
      addressesToJson([{ name: senderUser.name, email: senderUser.email }]),
      subject,
      previewText(bodyText, 180),
      html,
      bodyText,
      now,
      now
    );
  db.prepare(
    `INSERT INTO auto_reply_log (sender_id, recipient_id, last_sent_at) VALUES (?, ?, ?)
     ON CONFLICT(sender_id, recipient_id) DO UPDATE SET last_sent_at = excluded.last_sent_at`
  ).run(senderUser.id, recipientAccount.id, now);
  return { messageId: Number(info.lastInsertRowid), from: recipientAccount.name, subject };
}

async function performSendNow(user, body, { allowAutoReply = true } = {}) {
  const userId = user.id;
  const now = nowIso();
  const { to, cc, bcc } = parseRecipientFields(body);
  const recipients = uniqueByEmail(to, cc, bcc);
  if (recipients.length === 0) throw httpError(400, 'Add at least one recipient.');

  const subject = String(body?.subject ?? '').trim().slice(0, 400) || '(no subject)';
  const htmlInput = String(body?.html ?? '').slice(0, 2_000_000);
  const textInput = String(body?.text ?? '').slice(0, 1_000_000);
  const bodyHtml = htmlInput.trim() ? htmlInput : textToHtml(textInput);
  const bodyText = stripHtml(bodyHtml) || textInput;
  const preview = previewText(bodyText, 180);

  let draftId = null;
  let draftRow = null;
  if (body?.draftId != null && body?.draftId !== '') {
    draftId = toId(body.draftId);
    draftRow = draftId ? getFullMessage(userId, draftId) : null;
    if (!draftRow || draftRow.folder_role !== 'drafts') {
      throw httpError(404, 'The draft you are sending no longer exists.');
    }
  }

  const incoming = loadComposeAttachments(userId, body?.attachments, draftId);
  const incomingIds = new Set(incoming.map((a) => a.id));
  const staleDraftAttachments = draftRow
    ? db
        .prepare('SELECT * FROM attachments WHERE message_id = ? AND user_id = ?')
        .all(draftRow.id, userId)
        .filter((a) => !incomingIds.has(a.id))
    : [];

  const sentFolder = getFolderByRole(userId, 'sent');
  const localRecipients = recipients
    .map((addr) => ({ addr, account: getUserByEmail(addr.email) }))
    .filter((r) => Boolean(r.account));
  const externalRecipients = recipients
    .map((addr) => ({ addr, account: getUserByEmail(addr.email) }))
    .filter((r) => !r.account);

  let warning = null;
  if (externalRecipients.length > 0) {
    if (!smtpConfigured || !transporter) {
      warning = `SMTP is not configured, so ${externalRecipients.length === 1 ? 'the external recipient was' : `${externalRecipients.length} external recipients were`} not delivered. The message is saved in Sent.`;
    } else {
      try {
        const fromParsed = parseOneAddress(SMTP.from || user.email);
        const fromAddress = fromParsed.email || user.email;
        const mail = {
          from: { name: user.name, address: fromAddress },
          to: externalRecipients.map((r) => formatAddress(r.addr)).join(', '),
          subject,
          html: bodyHtml,
          text: bodyText || ' ',
          attachments: incoming.map((att) => ({
            filename: att.name,
            path: blobPath(att.storage_key),
            contentType: att.mime,
          })),
        };
        if (fromAddress !== user.email) mail.replyTo = { name: user.name, address: user.email };
        await transporter.sendMail(mail);
      } catch (err) {
        console.error('[mail] SMTP send failed:', err?.message || err);
        throw httpError(
          502,
          'The mail server could not send this message. Your draft is still here — please try again.'
        );
      }
    }
  }

  const autoReplies = [];
  const deliveredRecipients = [];
  const result = db.transaction(() => {
    const sentInfo = db
      .prepare(
        `INSERT INTO messages
           (user_id, folder_id, from_name, from_email, to_json, cc_json, bcc_json, subject, preview,
            body_html, body_text, is_read, is_starred, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`
      )
      .run(
        userId,
        sentFolder.id,
        user.name,
        user.email,
        addressesToJson(to),
        addressesToJson(cc),
        addressesToJson(bcc),
        subject,
        preview,
        bodyHtml,
        bodyText,
        now,
        now
      );
    const sentId = Number(sentInfo.lastInsertRowid);

    for (const att of incoming) {
      db.prepare('UPDATE attachments SET message_id = ? WHERE id = ? AND user_id = ?').run(
        sentId,
        att.id,
        userId
      );
    }

    let deliveredLocal = 0;
    for (const { account } of localRecipients) {
      if (!account) continue;
      const inbox = getFolderByRole(account.id, 'inbox');
      const inboxInfo = db
        .prepare(
          `INSERT INTO messages
             (user_id, folder_id, from_name, from_email, to_json, cc_json, bcc_json, subject, preview,
              body_html, body_text, is_read, is_starred, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, 0, 0, ?, ?)`
        )
        .run(
          account.id,
          inbox.id,
          user.name,
          user.email,
          addressesToJson(to),
          addressesToJson(cc),
          subject,
          preview,
          bodyHtml,
          bodyText,
          now,
          now
        );
      const inboxId = Number(inboxInfo.lastInsertRowid);
      for (const att of incoming) {
        db.prepare(
          `INSERT INTO attachments (user_id, message_id, drive_item_id, name, mime, size, storage_key, created_at)
           VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`
        ).run(account.id, inboxId, att.name, att.mime, att.size, att.storage_key, now);
      }
      deliveredRecipients.push({ id: account.id, messageId: inboxId });
      deliveredLocal += 1;
      if (allowAutoReply) {
        const auto = createAutoReply(account, user, subject, now);
        if (auto) autoReplies.push(auto);
      }
    }

    if (draftId) {
      db.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?').run(draftId, userId);
    }

    return { sentId, deliveredLocal };
  })();

  for (const row of staleDraftAttachments) deleteBlobIfUnreferenced(row.storage_key);

  emitUser(userId, 'mail:changed', { reason: 'sent' });
  for (const rec of deliveredRecipients) {
    emitUser(rec.id, 'mail:new', { messageId: rec.messageId, subject, from: user.name, folder: 'inbox' });
  }
  for (const auto of autoReplies) {
    emitUser(userId, 'mail:new', { messageId: auto.messageId, subject: auto.subject, from: auto.from, folder: 'inbox' });
  }

  return {
    ok: true,
    messageId: result.sentId,
    deliveredLocal: result.deliveredLocal,
    warning,
    mailMode: smtpConfigured ? 'smtp' : 'demo',
  };
}

mailRouter.post('/send', async (req, res) => {
  const body = req.body || {};
  const scheduledRaw = body.scheduledAt;
  if (scheduledRaw) {
    const when = new Date(scheduledRaw);
    if (Number.isNaN(when.getTime())) throw httpError(400, 'Choose a valid date and time to send.');
    if (when.getTime() > Date.now() + 1000) {
      const iso = when.toISOString();
      const saved = saveDraftCore(req.user, body, { scheduledAt: iso });
      res.status(201).json({
        ok: true,
        scheduled: true,
        messageId: saved.draftId,
        sendAt: iso,
        deliveredLocal: 0,
        warning: null,
        mailMode: smtpConfigured ? 'smtp' : 'demo',
        message: saved.message,
      });
      return;
    }
  }
  const undoSeconds = Math.max(0, Math.min(30, Math.round(Number(body.undoSeconds) || 0)));
  if (undoSeconds > 0) {
    const sendAt = new Date(Date.now() + undoSeconds * 1000).toISOString();
    const saved = saveDraftCore(req.user, body, { scheduledAt: sendAt });
    res.status(201).json({
      ok: true,
      scheduled: true,
      undoSeconds,
      messageId: saved.draftId,
      sendAt,
      deliveredLocal: 0,
      warning: null,
      mailMode: smtpConfigured ? 'smtp' : 'demo',
      message: saved.message,
    });
    return;
  }
  const result = await performSendNow(req.user, body);
  res.status(201).json(result);
});

let scheduledBusy = false;
export async function processScheduledMessages() {
  if (scheduledBusy) return;
  scheduledBusy = true;
  try {
    const now = nowIso();
    const due = db
      .prepare(
        `SELECT m.* FROM messages m JOIN folders f ON f.id = m.folder_id
          WHERE f.role = 'drafts' AND m.scheduled_at IS NOT NULL AND m.scheduled_at <= ?
          ORDER BY m.scheduled_at ASC LIMIT 20`
      )
      .all(now);
    for (const row of due) {
      const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
      if (!userRow || userRow.disabled_at) {
        db.prepare('UPDATE messages SET scheduled_at = NULL WHERE id = ?').run(row.id);
        continue;
      }
      const attIds = db
        .prepare('SELECT id FROM attachments WHERE message_id = ? AND user_id = ? ORDER BY id ASC')
        .all(row.id, row.user_id)
        .map((a) => a.id);
      try {
        await performSendNow(
          publicUser(userRow) && { ...publicUser(userRow), ...userRow, id: userRow.id },
          {
            to: parseJsonArray(row.to_json),
            cc: parseJsonArray(row.cc_json),
            bcc: parseJsonArray(row.bcc_json),
            subject: row.subject === '(no subject)' ? '' : row.subject,
            html: row.body_html,
            text: row.body_text,
            attachments: attIds,
            draftId: row.id,
          }
        );
      } catch (err) {
        console.error('[scheduled] send failed:', err?.message || err);
        db.prepare('UPDATE messages SET scheduled_at = NULL, updated_at = ? WHERE id = ?').run(nowIso(), row.id);
        emitUser(userRow.id, 'mail:send-error', {
          messageId: row.id,
          subject: row.subject,
          error: String(err?.message || 'Scheduled send failed.'),
        });
      }
    }
  } finally {
    scheduledBusy = false;
  }
}
