import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });

export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
export const BLOB_DIR = path.join(DATA_DIR, 'blobs');
export const DB_PATH = path.join(DATA_DIR, 'letz.db');
export const PORT = Number(process.env.PORT || 3001);
/* The default storage per person when the workspace has not set its own.
 * 1 GB - see getUserQuota, which falls back here last. */
export const QUOTA_BYTES = Number(process.env.DRIVE_QUOTA_BYTES || 1 * 1024 ** 3);
export const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 25 * 1024 * 1024);
export const NODE_ENV = process.env.NODE_ENV || 'development';

export const SMTP = {
  host: process.env.SMTP_HOST || '',
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_SECURE === 'true',
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  from: process.env.MAIL_FROM || '',
};

export const smtpConfigured = Boolean(SMTP.host);

export const COOKIE_NAME = 'letz_session';
export const SESSION_DAYS = 30;

/* Single sign-on from the control panel (both optional - empty = off).
 * LETZ_SSO_SECRET is shared with the panel's WEBMAIL_SSO_SECRET: the panel
 * signs one-minute tickets with it and redirects an admin here; a valid
 * ticket signs in LETZ_SSO_EMAIL without asking for a password. */
export const SSO_SECRET = process.env.LETZ_SSO_SECRET || '';
export const SSO_EMAIL = (process.env.LETZ_SSO_EMAIL || '').trim().toLowerCase();

/* The control panel's mail database (Postfix and Dovecot read the same
 * MySQL). Domain administrators create and reset mailboxes for THEIR OWN
 * domain through it - the exact table the panel writes when it creates an
 * address, so either side can manage the same mailboxes. Empty = the
 * domain panel cannot write mailboxes. */
export const MAIL_DB = {
  host: process.env.MAIL_DB_HOST || '',
  port: Number(process.env.MAIL_DB_PORT || 3306),
  user: process.env.MAIL_DB_USER || '',
  password: process.env.MAIL_DB_PASSWORD || '',
  name: process.env.MAIL_DB_NAME || '',
};

/* The control panel's own origin - what the superadmin's webmail view
 * frames full-screen (it looks and behaves exactly like the panel, menu
 * included, and the panel session rides along on the shared host). Empty
 * = the client derives http://<host>:2087 from the current page. */
export const PANEL_ORIGIN = process.env.PANEL_ORIGIN || '';

/* The webmail's canonical hostname (e.g. webmail.example.com): opening
 * it by IP answers with a redirect here, so links, cookies and the
 * panel's frames all live on one origin. Empty = off (IP keeps working). */
export const CANONICAL_HOST = process.env.WEBMAIL_CANONICAL_HOST || '';
