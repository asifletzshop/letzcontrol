# LetzMail — Mail &amp; Drive

LetzMail is a complete, self-hosted webmail client with cloud storage built in — like Roundcube and Google Drive living under one roof. Your inbox and your files share the same calm workspace, the same search box energy, and the same demo account, so you can attach a file from Drive to an email or save an email attachment to Drive in one click.

It runs as a single Node.js server backed by SQLite and the local filesystem. Nothing external is required to try it: the database is seeded on first start with six demo users (one of them a workspace admin), a realistic mailbox and a populated Drive.

```
┌───────────────────────────────────────────────────────────┐
│  LetzMail top bar      [ Mail ] [ Drive ] [ Admin ]  Demo  AM  │
├───────────────┬───────────────────────────────────────────┤
│  Folders      │  Inbox · list · reader                    │
│  Compose      │  (reply, forward, search, bulk actions)   │
│  Storage      │                                           │
├───────────────┼───────────────────────────────────────────┤
│  My Drive     │  Grid / list · folders · preview          │
│  Recent/…     │  upload · share links · trash · quota     │
└───────────────┴───────────────────────────────────────────┘
```

## Quick start

Requires **Node.js 20.11+** (or 22 LTS) and npm.

```bash
npm install

# Option A — development (API on :3001 + Vite dev server with HMR on :5173)
npm run dev

# Option B — production build served by Express on :3001
npm run build
npm start
```

Open <http://localhost:3001> (or <http://localhost:5173> in dev mode). On first launch the server creates `data/letz.db`, stores file blobs in `data/blobs/`, and seeds the demo workspace automatically.

### Demo accounts

Every account uses the password **`demo1234`**.

| Name | Email | Role |
| --- | --- | --- |
| Alex Morgan (main demo) | `alex@letzmail.dev` | Member |
| Avery Quinn | `admin@letzmail.dev` | **Admin** |
| Maya Chen | `maya@letzmail.dev` | Member |
| Daniel Okafor | `daniel@letzmail.dev` | Member |
| Priya Nair | `priya@letzmail.dev` | Member |
| Jordan Lee | `jordan@letzmail.dev` | Member |

Alex is the main demo account; **Avery Quinn** (`admin@letzmail.dev`) opens the Admin panel from the shield tab in the top bar or the account menu. New accounts you register start as members — an admin can promote them.

The login screen has a **Use demo account** button that signs in as Alex and fills his mailbox with 20 realistic messages, 23 Drive items (including nested folders, images, a PDF, markdown, CSV and a shared file), and attachments to play with.

To wipe everything and start fresh:

```bash
npm run seed        # drops data/letz.db + blobs and re-seeds
```

New accounts you register yourself — or an admin creates for you — get a welcome email and a starter **Getting Started** folder in Drive.

## What you can do

### Mail (Roundcube-style)

- **Folders** — Inbox, Sent, Drafts, Archive, Trash, Starred, plus custom folders you can create and delete. Unread and total badges on every folder.
- **Message list** — unread/starred/attachment indicators, sender avatars, relative timestamps, pagination ("Load more"), filter by All / Unread / Starred / With attachments, and debounced server-side search.
- **Reader** — sanitised HTML bodies, quoted history, attachment cards with preview/download, save-to-Drive, and actions: reply, reply all, forward, star, mark unread, archive, trash, restore, move to folder, delete forever.
- **Composer** — rich-text editor (bold, italic, underline, strikethrough, lists, links, clear formatting) with safe paste handling, To / Cc / Bcc, client-side address validation, drag-free file attachment and **Attach from Drive**.
- **Drafts** — save manually or get prompted on close; reload a draft later in the composer and send it.
- **Bulk actions** — select any number of messages for read/unread, star, archive, trash, move, or permanent delete; "Empty Trash" lives in the Trash folder.
- **Polling & realtime** — the list and folder counts refresh in the background and over a Server-Sent Events stream (`/api/events`), so new mail, sends and Drive changes appear without a reload.
- **Mailboxes (IMAP & POP3)** — connect real IMAP or POP3 accounts from **Mailboxes** in the sidebar to sync their inbox into LetzMail. Credentials are encrypted at rest with AES-256-GCM using `LETZ_SECRET`.
- **Labels, contacts & autocomplete** — create colour-coded labels and apply them from the reader or bulk bar; manage saved contacts and get recent-correspondent suggestions while typing recipients.
- **Mail settings** — add a signature (appended to new mail, replies and forwards), enable a vacation auto-reply, and choose the undo window (off / 3 / 5 / 10 / 30 seconds).
- **Scheduled send & undo** — pick a future date/time with **Send later** (scheduled messages wait in Drafts and can be cancelled there), or take back a just-sent message from the undo toast.
- **Attachment previews** — preview images, PDFs, audio, video, text and HTML/SVG attachments in place. Active content (HTML, SVG, script/XML) is served with a sandboxing CSP and rendered inside a sandboxed iframe.
- **Global search** — press `Ctrl/Cmd + K` to search mail, Drive file names and contents, contacts and labels from anywhere, and jump straight to a result.
- **Browser notifications & unread badge** — optional desktop notifications for new mail and a live unread count on the Mail tab (and page title).
- **Keyboard shortcuts** — when no input or dialog is focused: `C` compose, `R` reply, `A` reply all, `F` forward, `E` archive, `Esc` close the reader/drawer; `Ctrl/Cmd + Enter` sends from the composer.

### Drive (Google Drive-style)

- **Views** — My Drive, Recent, Starred, Shared, Trash, plus the folder tree in the sidebar.
- **Folders** — unlimited nesting, create folder, rename, move to another folder (or root), trash/restore, delete forever, empty trash. Deleting a folder removes its subtree.
- **Uploads** — use the Upload button or drag and drop files anywhere onto the page; files land in the folder you're currently viewing. Up to 10 files per batch with per-file progress, cancel-free background completion and a collapsible upload panel. Files are capped at 25 MB by default.
- **Views for files** — responsive card grid and compact list view with sorting by name, modified date or size; your last view and sort choices are remembered.
- **Preview** — in-app lightbox for images, PDFs, video, audio, markdown, plain text/code, CSV/JSON tables and more, with previous/next navigation, star, download and share.
- **Search** — debounced search across all of your files and folders, with a **Contents** toggle that also searches inside text, markdown, CSV, JSON and document files and shows matching snippets.
- **Lightweight documents** — create and edit plain-text/markdown documents right in Drive with the built-in editor; they are searchable and shareable like any other file.
- **Cleanup tools** — **Clean up** finds duplicate copies, large and old files, empty folders and Trash, so you can free space in a few clicks.
- **Duplicate & folder download** — duplicate any file from its menu, or download a whole folder as a ZIP archive.
- **Share links** — create a read-only public link for any file, set an optional expiry (1 day, 7 days, 30 days, a custom date/time, or never), copy it, open the public page, revoke it, or email it straight from the share dialog. Expired links stop working immediately.
- **Storage** — 1 GB quota by default with a live meter, a per-type breakdown (documents, images, video, audio, other), and a "Manage storage" dialog.
- **Trash** — items stay restorable until you delete them forever or empty the trash; blob storage is reference-counted so shared data is never deleted prematurely.

### Mail + Drive together

- **Attach from LetzMail Drive** in the composer opens a folder browser and attaches a Drive file by reference — no re-upload, and the recipient gets their own copy when the message is delivered locally.
- **Save to LetzMail Drive** on any email attachment copies it into My Drive (deduplicated by content).
- **Send via email** in Drive's ⋮ menu jumps to the composer with that file attached.

### Public share page

Anyone with a share link can open `/share/<token>` without an account to view the file (PDF, image, text preview) and download it. Links can be revoked at any time from the Share dialog. A seeded example is available at `/share/letz-roadmap-demo-2026` once the database is seeded.

### Admin panel

Administrators get a shield **Admin** tab in the top bar (and an entry in the account menu) that opens `/admin`. Members never see the tab and are redirected back to `/mail` if they open the URL directly.

- **Overview** — workspace totals (people, messages, Drive usage against allocated quota, delivery mode), storage usage against quota for every person, newest accounts, recent activity, and system facts (transport, default quota, max upload, database size, uptime).
- **People** — search by name or email, filter by role or status, and page through accounts. From the row menu you can:
  - **Add a teammate** with a member or admin role, a temporary password (there's a generator), and either the workspace default quota or a custom storage limit (0.001–1024 GB).
  - **Edit details** — name, email, role and storage quota.
  - **Promote or demote** between member and admin.
  - **Reset a password** — signs the account out of every active session (when you reset your own password, your current session stays signed in).
  - **Suspend or reactivate** — suspension signs the account out immediately and blocks sign-in until reactivated. Mail and files stay intact.
  - **Delete an account** — permanently removes the user's mailbox, Drive files and public links.
- **Workspace** — name your workspace, configure custom email domains, control sign-up and allowed sign-up domains, set the default storage quota, choose the default undo window, and toggle security notifications.
- **Security dashboard** — active sessions (with the option to sign out everyone else), failed sign-ins over the last 24 hours, suspended accounts, share links expiring within 7 days, recent sign-ins, mail activity, and cleanup of expired sessions.
- **Shared links** — every live public link in the workspace with its owner and last update. Copy it, open the public page, or **revoke** it so it stops working immediately for everyone (the file stays in its owner's Drive).
- **Activity** — an audit log of sign-ins, registrations, and every admin action (account created/updated/deleted, role change, password reset, suspend/reactivate, revoked link), filterable to admin changes or sign-ins, with "load older entries".

Safety rails: admins can't suspend, delete, demote or change the role of their own account, and the last active administrator can't be demoted, suspended or deleted. New accounts created by an admin appear in the table straight away with a welcome email and starter Drive folder.

### Accounts

- Register with name, email and password (minimum 8 characters, hashed with bcrypt); sessions are HTTP-only, SameSite=Lax cookies valid for 30 days.
- The login screen is split-screen on desktop, has a compact layout on mobile, and includes a password visibility toggle.
- Protected routes redirect to `/login` and return you to the page you wanted after signing in. Suspended accounts are rejected at sign-in and their existing sessions are invalidated.
- **Dark mode** — the moon/sun button in the top bar switches the whole app (mail, Drive, admin, settings dialogs and public share pages) between light and dark themes; the choice is remembered in your browser.

## Configuration

Copy `.env.example` to `.env` and adjust as needed. All variables are optional.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3001` | HTTP port for the API/Express server. |
| `DATA_DIR` | `./data` | Folder for `letz.db` and `blobs/`. |
| `DRIVE_QUOTA_BYTES` | `1073741824` (1 GB) | Per-user Drive quota in bytes. |
| `MAX_UPLOAD_BYTES` | `26214400` (25 MB) | Maximum size of a single uploaded file or email attachment. |
| `SMTP_HOST` | — | Hostname of an SMTP server. When empty, LetzMail runs in **demo** mail mode. |
| `SMTP_PORT` | `587` | SMTP port. |
| `SMTP_SECURE` | `false` | `true` for implicit TLS (usually port 465). |
| `SMTP_USER` / `SMTP_PASS` | — | SMTP credentials, if your server needs them. |
| `MAIL_FROM` | user's address | Default `From` address for outbound mail. |
| `COOKIE_SECURE` | `false` | Set to `true` when serving over HTTPS. |
| `LETZ_SECRET` | development fallback | Secret used to derive the AES-256-GCM key that encrypts stored mailbox credentials. Set a long random value if you connect IMAP/POP3 mailboxes. |
| `NODE_ENV` | `development` | `production` adds a strict Content-Security-Policy and long-lived asset caching. |

### How mail delivery works

- **Local delivery** — any recipient on a domain hosted by a LetzMail account (for example `maya@letzmail.dev`, or any new address you register) receives the message straight into their LetzMail inbox, with attachments. This works with or without SMTP.
- **External recipients** — require SMTP. In the default **demo mode**, sending to an outside address still saves the message to Sent and shows a clear warning that SMTP is not configured and the external recipient was not delivered. In the top bar a **Demo** badge tells you which mode you're in.
- When SMTP *is* configured, external recipients are delivered through Nodemailer, and local recipients still get their copy in their LetzMail inbox. Failures are reported without losing the saved Sent copy.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the API server (watch mode) and Vite dev server together. |
| `npm run dev:server` / `npm run dev:client` | Run either half separately. |
| `npm run build` | Type-checks with `tsc --noEmit` and builds the frontend to `dist/`. |
| `npm start` | Serves `dist/` and the API from Express with `NODE_ENV=production`. |
| `npm run seed` | Resets `data/` and re-creates the demo workspace. |
| `npm run typecheck` | TypeScript check only. |

## Project structure

```
letzmail/
├─ server/
│  ├─ index.js        Express app, static hosting, error handling, CSP
│  ├─ config.js       Environment + defaults
│  ├─ db.js           SQLite schema and helpers (better-sqlite3, WAL)
│  ├─ auth.js         Register / login / logout / me + session middleware
│  ├─ admin.js        Admin API: overview, users, shared links, audit log
│  ├─ audit.js        Audit log writer
│  ├─ mail.js         Folders, messages, drafts, sending, bulk actions, attachments, labels, contacts, scheduling
│  ├─ mailAccounts.js IMAP/POP3 mailbox connections, encrypted credentials, inbox sync
│  ├─ drive.js        Items, folders, uploads, bulk actions, share links (with expiry), cleanup, documents, public API
│  ├─ search.js       Global search across mail, Drive contents, contacts and labels
│  ├─ events.js       Server-Sent Events hub (/api/events)
│  ├─ settings.js     Workspace settings storage
│  ├─ storage.js      Blob store with reference counting and cleanup
│  ├─ zip.js          Folder download as ZIP
│  ├─ auth.js         Register / login / logout / me, mail settings + session middleware
│  ├─ mailUtils.js    Address parsing, HTML sanitising helpers, previews
│  ├─ starter.js      Welcome email + starter Drive folder for new accounts
│  ├─ seed.js / seed/ Deterministic demo data, PDF and SVG generators
├─ src/
│  ├─ pages/          LoginPage, MailPage, DrivePage, AdminPage, SharePage
│  ├─ components/     AppShell, Modal, Menu, Toast, ConfirmDialog, …
│  │  ├─ mail/        FolderSidebar, MessageList, MessageReader, ComposeModal, DrivePickerModal,
│  │  │               MailSettingsModal, MailAccountsModal, LabelsModal, ContactsModal
│  │  ├─ drive/       DriveSidebar, DriveItems, UploadPanel, MoveModal, ShareModal,
│  │  │               StorageModal, PreviewModal, DocumentEditorModal, CleanupModal
│  │  └─ admin/       UserFormModal, ResetPasswordModal, ActivityFeed, WorkspacePanel, SecurityPanel, helpers
│  ├─ context/        AuthContext
│  ├─ lib/            API client, types, realtime (SSE), theme, hooks, formatting/sanitising utilities
│  └─ styles/         Hand-written CSS (tokens, shell, components, auth, mail, compose, drive, admin, features, theme)
├─ data/              SQLite database + blobs (created at runtime)
└─ dist/              Production build output
```

### API overview

All routes are JSON under `/api`. Everything except `/api/health`, `/api/auth/*` and `/api/public/share/*` requires a session cookie; `/api/admin/*` additionally requires an admin role (members receive `403`).

- **Auth**: `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET/PATCH /api/auth/settings` (signature, auto-reply, undo window)
- **Mail**: `GET/POST /api/mail/folders`, `DELETE /api/mail/folders/:id`, `GET /api/mail/messages`, `GET /api/mail/messages/:id`, `POST /api/mail/messages/:id/read`, `POST /api/mail/messages/:id/star`, `POST /api/mail/messages/:id/move`, `POST /api/mail/messages/bulk`, `POST /api/mail/trash/empty`, `GET/POST/PATCH/DELETE /api/mail/labels[…]`, `POST /api/mail/messages/:id/labels`, `GET/POST/PATCH/DELETE /api/mail/contacts[…]`, `GET /api/mail/contacts/suggest`, `GET /api/mail/scheduled`, `DELETE /api/mail/scheduled/:id`, `POST /api/mail/drafts`, `POST /api/mail/schedule`, `POST /api/mail/send` (supports `scheduledAt` and `undoSeconds`), `POST /api/mail/attachments` (multipart), `POST /api/mail/attachments/from-drive`, `POST /api/mail/attachments/clone`, `DELETE /api/mail/attachments/:id`, `GET /api/mail/attachments/:id/download` (`?inline=1` for previews)
- **Mailboxes**: `GET/POST /api/mail/accounts`, `POST /api/mail/accounts/:id/sync`, `DELETE /api/mail/accounts/:id`
- **Drive**: `GET /api/drive/items` (`?search=&content=1` for content search), `GET /api/drive/items/:id`, `GET /api/drive/items/:id/content`, `GET /api/drive/items/:id/zip`, `POST /api/drive/items/:id/duplicate`, `GET /api/drive/folders`, `GET /api/drive/storage`, `GET /api/drive/cleanup`, `POST /api/drive/documents`, `PATCH /api/drive/documents/:id`, `POST /api/drive/folders`, `POST /api/drive/upload` (multipart), `PATCH /api/drive/items/:id` (rename / star / move / trash), `POST /api/drive/items/bulk` (`trash`, `restore`, `delete`, `star`, `unstar`, `move`), `POST /api/drive/trash/empty`, `POST /api/drive/items/:id/share` (accepts `expiresAt` / `expiresInDays`), `DELETE /api/drive/items/:id/share`, `POST /api/drive/from-attachment/:id`
- **Search & realtime**: `GET /api/search?q=`, `POST /api/search/contacts`, `GET /api/events` (SSE stream)
- **Admin** (requires an admin session): `GET /api/admin/overview`, `GET/POST /api/admin/users`, `PATCH/DELETE /api/admin/users/:id`, `GET /api/admin/shares`, `DELETE /api/admin/shares/:id`, `GET/PATCH /api/admin/workspace`, `GET /api/admin/security`, `POST /api/admin/security/revoke-other-sessions`, `POST /api/admin/security/cleanup-expired-sessions`, `GET /api/admin/audit?category=admin|auth&page=&limit=`
- **Public**: `GET /api/public/share/:token`, `GET /api/public/share/:token/content` (`?download=1` forces a download); both return 404 once the link is revoked or expired.

## Security notes

- Passwords are hashed with bcrypt; session tokens are random 32-byte values stored in an HTTP-only cookie.
- All SQL uses prepared statements.
- Email HTML is sanitised with DOMPurify on render; inline styles are filtered; rich-text pastes are sanitised before insertion. Markdown previews are rendered with `marked` and sanitised with DOMPurify.
- Uploads are limited by count and size; filenames are generated server-side for blobs, and file bytes are served with explicit content types and `Content-Disposition`.
- Share tokens are unguessable, can be given an expiry, and can be revoked by their owner or an administrator; public pages only expose a shared item's metadata and content, and return 404 once a link has expired or been revoked.
- Active attachment previews (HTML, SVG, XML, script/text types) are served with a sandboxing Content-Security-Policy and rendered inside a sandboxed iframe; images, PDFs, audio, video and plain text preview directly.
- Connected mailbox passwords are encrypted at rest with AES-256-GCM (key derived from `LETZ_SECRET`) and are never returned to the browser.
- Admin routes enforce a server-side role check (`requireAdmin`) on every request; admins can't lock themselves out, and the last active admin is protected. Suspending an account or resetting its password revokes its sessions. Admin actions are recorded in the audit log.
- In production the SPA is served with a strict Content-Security-Policy (`script-src 'self'`, `object-src 'none'`, etc.).
- Before exposing LetzMail to the internet, set `COOKIE_SECURE=true` behind HTTPS, configure SMTP credentials you trust, and review `MAIL_FROM`.

## Good to know / limitations

- LetzMail is designed as a self-contained demo and small-team app: SQLite + local disk on one Node process. It can connect to external IMAP/POP3 mailboxes and poll them into your local inbox, but it is not a full mail server — there is no public MX/SMTP inbound listener and no DAV/IMAP server for other clients to connect to.
- Mail between LetzMail accounts is delivered locally; mail from the outside world arrives through connected IMAP/POP3 mailboxes. Outbound external delivery depends on the SMTP relay you configure.
- There is no self-service password reset or 2FA; an administrator can reset passwords from the Admin panel.
- Data lives in `data/` — back up that folder (or point `DATA_DIR` elsewhere) to keep your workspace.
- Tested in current Chromium-based browsers and Firefox; layout is responsive down to 360 px-wide phones.
