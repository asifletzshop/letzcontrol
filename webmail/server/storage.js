import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BLOB_DIR } from './config.js';
import { db } from './db.js';

export function saveBlob(buffer) {
  const key = crypto.randomUUID();
  fs.writeFileSync(path.join(BLOB_DIR, key), buffer);
  return key;
}

export function blobPath(key) {
  // Keys are generated UUIDs, but guard against any unexpected value anyway.
  if (!key || !/^[a-zA-Z0-9-]+$/.test(key)) return null;
  return path.join(BLOB_DIR, key);
}

export function readBlob(key) {
  const p = blobPath(key);
  if (!p || !fs.existsSync(p)) return null;
  return fs.readFileSync(p);
}

export function deleteBlobIfUnreferenced(key) {
  if (!key) return;
  const attachments = db
    .prepare('SELECT COUNT(*) AS c FROM attachments WHERE storage_key = ?')
    .get(key).c;
  const drive = db
    .prepare('SELECT COUNT(*) AS c FROM drive_items WHERE storage_key = ?')
    .get(key).c;
  if (attachments === 0 && drive === 0) {
    const p = blobPath(key);
    if (p) {
      try {
        fs.unlinkSync(p);
      } catch {
        /* already gone */
      }
    }
  }
}

export function quotaUsed(ownerId) {
  return db
    .prepare(
      "SELECT COALESCE(SUM(size), 0) AS used FROM drive_items WHERE owner_id = ? AND kind = 'file'"
    )
    .get(ownerId).used;
}

export function storageCategory(mime, name = '') {
  const m = (mime || '').toLowerCase();
  const ext = name.toLowerCase().split('.').pop() || '';
  if (m.startsWith('image/')) return 'images';
  if (m.startsWith('video/') || m.startsWith('audio/')) return 'media';
  if (
    m === 'application/pdf' ||
    m.startsWith('text/') ||
    m.includes('word') ||
    m.includes('document') ||
    m.includes('sheet') ||
    m.includes('presentation') ||
    ['md', 'csv', 'json', 'txt', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext)
  ) {
    return 'documents';
  }
  return 'other';
}
