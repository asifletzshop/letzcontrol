import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { BLOB_DIR } from './config.js';
import { db, createDefaultFolders, nowIso } from './db.js';
import { saveBlob } from './storage.js';
import { previewText, stripHtml, addressesToJson } from './mailUtils.js';
import { createStarterContent } from './starter.js';
import { buildPdfAssets } from './seed/pdf.js';
import { buildMediaAssets } from './seed/media.js';
import { buildEmailDefinitions } from './seed/emails.js';

const DAY = 24 * 60 * 60 * 1000;
const DEMO_PASSWORD = 'demo1234';

const DEMO_USERS = [
  { name: 'Alex Morgan', email: 'alex@letzmail.dev', color: '#3454f5', lastLoginDays: 0.1 },
  { name: 'Maya Chen', email: 'maya@letzmail.dev', color: '#d9480f', lastLoginDays: 1 },
  { name: 'Daniel Okafor', email: 'daniel@letzmail.dev', color: '#0e9384', lastLoginDays: 3 },
  { name: 'Priya Nair', email: 'priya@letzmail.dev', color: '#7c3aed', lastLoginDays: 0.3 },
  { name: 'Jordan Lee', email: 'jordan@letzmail.dev', color: '#c2255c', lastLoginDays: 12 },
  { name: 'Avery Quinn', email: 'admin@letzmail.dev', color: '#b45309', role: 'admin', lastLoginDays: 0.05 },
];

const DEMO_ADMIN = { email: 'admin@letzmail.dev', password: DEMO_PASSWORD };

function ago(now, days = 0, hours = 0, minutes = 0) {
  return new Date(now.getTime() - (days * DAY + hours * 3600000 + minutes * 60000)).toISOString();
}

function resetContent() {
  const tables = ['attachments', 'messages', 'folders', 'drive_items', 'sessions', 'audit_log', 'users'];
  db.pragma('foreign_keys = OFF');
  try {
    for (const table of tables) db.prepare(`DELETE FROM ${table}`).run();
    try {
      db.prepare(`DELETE FROM sqlite_sequence WHERE name IN (${tables.map(() => '?').join(',')})`).run(...tables);
    } catch {
      /* sqlite_sequence may not exist on a fresh database */
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
  if (fs.existsSync(BLOB_DIR)) {
    for (const entry of fs.readdirSync(BLOB_DIR)) {
      fs.rmSync(path.join(BLOB_DIR, entry), { recursive: true, force: true });
    }
  }
  fs.mkdirSync(BLOB_DIR, { recursive: true });
}

function insertUser(name, email, color, passwordHash, createdAt, { role = 'member', lastLoginAt = null } = {}) {
  const info = db
    .prepare(
      `INSERT INTO users (email, name, password_hash, avatar_color, role, last_login_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(email, name, passwordHash, color, role, lastLoginAt, createdAt);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
}

export async function seedDatabase({ reset = false } = {}) {
  if (reset) {
    resetContent();
  } else if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0) {
    return { skipped: true };
  }

  const now = new Date();
  const nowStr = now.toISOString();
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  const [pdfs, media] = await Promise.all([buildPdfAssets(now), Promise.resolve()]).then(async ([pdfsResult]) => [
    pdfsResult,
    buildMediaAssets({ monthName: pdfsResult.monthName, year: now.getFullYear() }),
  ]);

  // --- Users -----------------------------------------------------------------
  const users = {};
  const signupTime = ago(now, 90);
  for (const u of DEMO_USERS) {
    const lastLoginAt = u.lastLoginDays != null ? ago(now, u.lastLoginDays) : null;
    const row = insertUser(u.name, u.email, u.color, passwordHash, signupTime, {
      role: u.role || 'member',
      lastLoginAt,
    });
    users[u.email] = row;
    createDefaultFolders(row.id);
  }
  const alex = users['alex@letzmail.dev'];
  const admin = users[DEMO_ADMIN.email];
  for (const u of DEMO_USERS.slice(1)) {
    createStarterContent(users[u.email]);
  }

  // --- Activity log history -----------------------------------------------------
  function auditAt(actor, action, target, detail, createdAt) {
    db.prepare(
      `INSERT INTO audit_log (actor_id, actor_name, actor_email, action, target, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(actor.id, actor.name, actor.email, action, target, detail, createdAt);
  }
  for (const u of DEMO_USERS) {
    const row = users[u.email];
    auditAt(row, 'auth.register', row.email, '', signupTime);
  }
  const recentLogins = [...DEMO_USERS]
    .filter((u) => u.lastLoginDays != null)
    .sort((a, b) => a.lastLoginDays - b.lastLoginDays)
    .slice(0, 4);
  for (const u of recentLogins) {
    const row = users[u.email];
    auditAt(row, 'auth.login', row.email, '', ago(now, u.lastLoginDays));
  }

  // --- Folders for Alex --------------------------------------------------------
  const folders = {};
  for (const f of db.prepare('SELECT * FROM folders WHERE user_id = ?').all(alex.id)) {
    folders[f.role] = f;
  }

  // --- Drive for Alex ----------------------------------------------------------
  let driveCount = 0;
  function addFolder(name, parentId, { starred = 0, createdAt = nowStr, updatedAt = nowStr, trashedAt = null } = {}) {
    const info = db
      .prepare(
        `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, starred, trashed_at, created_at, updated_at)
         VALUES (?, ?, ?, 'folder', 'application/vnd.letz.folder', 0, ?, ?, ?, ?)`
      )
      .run(alex.id, parentId, name, starred, trashedAt, createdAt, updatedAt);
    driveCount += 1;
    return Number(info.lastInsertRowid);
  }

  function addFile(asset, parentId, { name, starred = 0, trashedAt = null, createdAt = nowStr, updatedAt = nowStr, shareToken = null } = {}) {
    const fileName = name || asset.name;
    const key = saveBlob(asset.buffer);
    const info = db
      .prepare(
        `INSERT INTO drive_items (owner_id, parent_id, name, kind, mime, size, storage_key, starred, trashed_at, created_at, updated_at, share_token)
         VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(alex.id, parentId, fileName, asset.mime, asset.buffer.length, key, starred, trashedAt, createdAt, updatedAt, shareToken);
    driveCount += 1;
    return Number(info.lastInsertRowid);
  }

  // Root folders
  const productDesign = addFolder('Product Design', null, {
    createdAt: ago(now, 30),
    updatedAt: ago(now, 0, 4),
  });
  const finance = addFolder('Finance', null, {
    createdAt: ago(now, 30),
    updatedAt: ago(now, 1, 4),
  });
  const teamOffsite = addFolder('Team Offsite', null, {
    createdAt: ago(now, 16),
    updatedAt: ago(now, 7),
  });
  const launchFolder = addFolder('Launch 2026', null, {
    createdAt: ago(now, 9),
    updatedAt: ago(now, 1, 2),
  });

  // Product Design
  addFile(media.brandPalette, null, {
    name: 'Brand palette.svg',
    createdAt: ago(now, 26),
    updatedAt: ago(now, 10),
  });
  addFile(pdfs.brandGuidelines, productDesign, {
    name: 'LetzMail 2.0 — Brand Guidelines.pdf',
    createdAt: ago(now, 21),
    updatedAt: ago(now, 3),
  });
  addFile(media.launchHero, productDesign, {
    name: 'Launch hero.svg',
    starred: 1,
    createdAt: ago(now, 6),
    updatedAt: ago(now, 0, 18),
  });
  addFile(media.designTokensJson, productDesign, {
    name: 'Design tokens.json',
    createdAt: ago(now, 12),
    updatedAt: ago(now, 5),
  });
  const research = addFolder('Research', productDesign, {
    createdAt: ago(now, 20),
    updatedAt: ago(now, 2, 2),
  });
  addFile(media.interviewNotes, research, {
    name: 'Customer interview notes.md',
    createdAt: ago(now, 4),
    updatedAt: ago(now, 2, 2),
  });
  addFile(media.surveyCsv, research, {
    name: 'Survey results.csv',
    createdAt: ago(now, 5),
    updatedAt: ago(now, 3),
  });
  addFile(media.moodboard, research, {
    name: 'Moodboard.svg',
    createdAt: ago(now, 8),
    updatedAt: ago(now, 4),
  });

  // Finance
  const invoices = addFolder('Invoices', finance, {
    createdAt: ago(now, 25),
    updatedAt: ago(now, 1, 4),
  });
  addFile(pdfs.lumenInvoice1042, invoices, {
    name: 'Lumen Studio — Invoice 1042.pdf',
    createdAt: ago(now, 1, 4),
    updatedAt: ago(now, 1, 4),
  });
  addFile(pdfs.kiteInvoice1088, invoices, {
    name: 'Kite Analytics — Invoice 1088.pdf',
    createdAt: ago(now, 2, 2),
    updatedAt: ago(now, 2, 2),
  });
  addFile(pdfs.expensePolicy, finance, {
    name: 'Expense policy.pdf',
    createdAt: ago(now, 18),
    updatedAt: ago(now, 12),
  });
  addFile(media.budgetCsv, finance, {
    name: 'Budget.csv',
    createdAt: ago(now, 11),
    updatedAt: ago(now, 6),
  });

  // Team Offsite
  addFile(pdfs.lakeHouseItinerary, teamOffsite, {
    name: 'Lake house itinerary.pdf',
    starred: 1,
    createdAt: ago(now, 12),
    updatedAt: ago(now, 7),
  });
  addFile(media.lakeMap, teamOffsite, {
    name: 'Lake house map.svg',
    createdAt: ago(now, 11),
    updatedAt: ago(now, 8),
  });
  addFile(media.packingList, teamOffsite, {
    name: 'Packing list.md',
    createdAt: ago(now, 10),
    updatedAt: ago(now, 9),
  });

  // Launch 2026
  addFile(media.launchChecklist, launchFolder, {
    name: 'Launch checklist.md',
    createdAt: ago(now, 9),
    updatedAt: ago(now, 1, 2),
  });

  // Root files
  addFile(pdfs.q4Roadmap, null, {
    name: 'Q4 roadmap.pdf',
    starred: 1,
    shareToken: 'letz-roadmap-demo-2026',
    createdAt: ago(now, 7),
    updatedAt: ago(now, 0, 1),
  });

  // Trash (still counts toward storage)
  addFile(media.oldLogos, null, {
    name: 'Old logo concepts.svg',
    trashedAt: ago(now, 6),
    createdAt: ago(now, 22),
    updatedAt: ago(now, 11),
  });

  // --- Emails for Alex ---------------------------------------------------------
  const emailDefs = buildEmailDefinitions({ now, pdfs, media });
  let messageCount = 0;
  let attachmentCount = 0;
  for (const def of emailDefs) {
    const folder = folders[def.folder];
    const bodyText = stripHtml(def.html);
    const created = def.createdAt || nowStr;
    const info = db
      .prepare(
        `INSERT INTO messages
           (user_id, folder_id, from_name, from_email, to_json, cc_json, bcc_json, subject, preview,
            body_html, body_text, is_read, is_starred, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        alex.id,
        folder.id,
        def.from.name,
        def.from.email,
        addressesToJson(def.to || []),
        addressesToJson(def.cc || []),
        addressesToJson(def.bcc || []),
        def.subject,
        previewText(bodyText, 180),
        def.html,
        bodyText,
        def.isRead ? 1 : 0,
        def.isStarred ? 1 : 0,
        created,
        created
      );
    const messageId = Number(info.lastInsertRowid);
    messageCount += 1;
    for (const att of def.attachments || []) {
      const key = saveBlob(att.buffer);
      db.prepare(
        `INSERT INTO attachments (user_id, message_id, name, mime, size, storage_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(alex.id, messageId, att.name, att.mime, att.buffer.length, key, created);
      attachmentCount += 1;
    }
  }

  return {
    skipped: false,
    users: DEMO_USERS.length,
    messages: messageCount,
    driveItems: driveCount,
    attachments: attachmentCount,
    password: DEMO_PASSWORD,
    admin: DEMO_ADMIN,
    adminName: admin.name,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const reset = process.argv.includes('--reset');
  const result = await seedDatabase({ reset });
  if (result.skipped) {
    console.log('Database already has users. Run "npm run seed" to reset and reseed the demo content.');
  } else {
    console.log(
      `Seeded ${result.users} users, ${result.messages} emails for Alex, ${result.driveItems} Drive items and ${result.attachments} email attachments.`
    );
    console.log('Demo login:   alex@letzmail.dev / demo1234');
    console.log(`Admin login:  ${result.admin.email} / ${result.admin.password}`);
  }
  db.close();
}
