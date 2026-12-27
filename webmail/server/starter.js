import { db, getFolderByRole, nowIso } from './db.js';
import { saveBlob } from './storage.js';
import { escapeHtml, stripHtml, previewText } from './mailUtils.js';
import { QUOTA_BYTES } from './config.js';

/** "1 GB" / "512 MB" - the default storage, read from config rather than
 *  written into the copy, so changing the default cannot leave the welcome
 *  email promising a number nobody gets. */
function quotaLabel(bytes) {
  if (bytes >= 1024 ** 3) return `${+(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/**
 * Gives a brand-new account a friendly welcome email and a starter folder in Drive.
 */
export function createStarterContent(user) {
  const createdAt = nowIso();
  const firstName = String(user.name || 'there').split(' ')[0];
  const inbox = getFolderByRole(user.id, 'inbox');

  const html = `
  <div style="font-family:Inter,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c2333;line-height:1.65;font-size:15px;max-width:620px">
    <div style="display:inline-block;background:#3454f5;color:#ffffff;border-radius:10px;padding:6px 12px;font-weight:700;font-size:13px;letter-spacing:.02em">letz</div>
    <h1 style="font-size:26px;line-height:1.25;margin:22px 0 10px;letter-spacing:-.02em">Welcome to LetzMail, ${escapeHtml(firstName)} 👋</h1>
    <p style="margin:0 0 14px">Your inbox and your files now live in the same calm, tidy place. Here are three things worth trying first:</p>
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:separate;border-spacing:0 10px;margin:18px 0">
      <tr><td style="background:#f5f6fb;border-radius:14px;padding:16px 18px">
        <strong style="color:#2238b8">1. Write something.</strong> Hit <em>Compose</em>, send a note to a teammate, and find it in Sent right away. Messages to other <code>@letzmail.dev</code> members are delivered locally.
      </td></tr>
      <tr><td style="background:#f5f6fb;border-radius:14px;padding:16px 18px">
        <strong style="color:#2238b8">2. Attach from Drive.</strong> In the composer, choose <em>From Drive</em> to send a file without downloading it first.
      </td></tr>
      <tr><td style="background:#f5f6fb;border-radius:14px;padding:16px 18px">
        <strong style="color:#2238b8">3. Save attachments to Drive.</strong> Open any email with an attachment and use the cloud button to keep a copy in <em>My Drive</em>.
      </td></tr>
    </table>
    <p style="margin:0 0 14px">Your account includes <strong>${quotaLabel(QUOTA_BYTES)}</strong> of Drive storage, shared links for files, and drag-and-drop uploads.</p>
    <p style="margin:24px 0 0;color:#5b6478">Happy organising,<br><strong style="color:#1c2333">The LetzMail Team</strong></p>
  </div>`;

  const bodyText = stripHtml(html);
  db.prepare(
    `INSERT INTO messages
      (user_id, folder_id, from_name, from_email, to_json, cc_json, bcc_json, subject, preview, body_html, body_text, is_read, is_starred, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?, 1, 0, ?, ?)`
  ).run(
    user.id,
    inbox.id,
    'LetzMail Team',
    'hello@letzmail.dev',
    JSON.stringify([{ name: user.name, email: user.email }]),
    `Welcome to LetzMail, ${firstName} 👋`,
    previewText(bodyText),
    html,
    bodyText,
    createdAt,
    createdAt
  );

  // Starter folder in Drive.
  const folder = db
    .prepare(
      `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, created_at, updated_at)
       VALUES (?, NULL, 'Getting Started', 'folder', 'application/vnd.letz.folder', 0, ?, ?)`
    )
    .run(user.id, createdAt, createdAt);

  const guide = `# Welcome to LetzMail Drive

This folder is yours. A few ideas to get going:

- **Upload anything** — drag files from your computer straight into the browser window.
- **Stay organised** — create folders, rename things, and move files around with the ••• menu.
- **Find it fast** — use the search box or the Recent and Starred views.
- **Share a file** — open a file and choose *Share* to create a read-only link.
- **Send it by email** — choose *Send via email* on any file and it opens in the composer as an attachment.
- **Save attachments** — when reading an email, send any attachment to Drive with one click.

Your plan includes ${quotaLabel(QUOTA_BYTES)} of storage. Deleted files use space until you empty the Trash.

Enjoy!
`;
  const key = saveBlob(Buffer.from(guide, 'utf8'));
  db.prepare(
    `INSERT INTO drive_items
      (owner_id, parent_id, name, kind, mime, size, storage_key, created_at, updated_at)
     VALUES (?, ?, 'Welcome to LetzMail Drive.md', 'file', 'text/markdown', ?, ?, ?, ?)`
  ).run(user.id, folder.lastInsertRowid, Buffer.byteLength(guide), key, createdAt, createdAt);
}
