import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE_ENV, PORT, ROOT, MAX_UPLOAD_BYTES, smtpConfigured, PANEL_ORIGIN, CANONICAL_HOST } from './config.js';
import { db } from './db.js';
import { attachUser, authRouter, requireAuth } from './auth.js';
import { mailRouter, processScheduledMessages } from './mail.js';
import { driveRouter, publicShareRouter } from './drive.js';
import { adminRouter, requireAdmin } from './admin.js';
import { sseRouter } from './events.js';
import { mailAccountsRouter, startMailSyncWorker } from './mailAccounts.js';
import { domainRouter, requireDomainAdmin } from './domainadmin.js';
import { searchRouter } from './search.js';
import { provisionRouter } from './provision.js';

// Make sure a brand-new install has useful demo content.
if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0) {
  const { seedDatabase } = await import('./seed.js');
  await seedDatabase();
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
/* One address for RAW IP access (WEBMAIL_CANONICAL_HOST): opening the
 * webmail by IP answers with a redirect to its name. This webmail is
 * deliberately many names, though - every site's mail.<domain> proxies
 * here - so the rule fires only when the Host is a non-loopback IP
 * literal: redirecting every other non-canonical host broke exactly
 * those aliases (mail.<site> bounced to webmail.letzshop.co.in).
 * Loopback passes for local tooling; an empty canonical host keeps the
 * rule off. GET/HEAD only. */
if (CANONICAL_HOST) {
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const raw = String(req.headers.host || '');
    const host = (raw.startsWith('[')
      ? raw.slice(0, raw.indexOf(']') + 1)
      : raw.split(':')[0]
    ).toLowerCase();
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
    const isLoop = !host || host === 'localhost' || host.startsWith('127.') || host === '[::1]';
    if (!isIp || isLoop) return next();
    res.redirect(307, `http://${CANONICAL_HOST}:${PORT}${req.originalUrl}`);
  });
}
/* The control panel provisions a mailbox's webmail account through here.
 * It signs the raw body, so it has to be mounted BEFORE express.json()
 * below, which would otherwise consume the bytes the signature covers. No
 * session either: the panel proves itself with the shared secret. */
app.use('/api/internal', provisionRouter);

app.use(express.json({ limit: '6mb' }));
app.use(attachUser);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mailMode: smtpConfigured ? 'smtp' : 'demo' });
});

app.use('/api/auth', authRouter);
app.use('/api/public/share', publicShareRouter);

// Everything below requires a signed-in session.
app.use('/api/events', requireAuth, sseRouter);
app.use('/api/search', requireAuth, searchRouter);
app.use('/api/mail/accounts', requireAuth, mailAccountsRouter);
app.use('/api/mail', requireAuth, mailRouter);
app.use('/api/drive', requireAuth, driveRouter);
app.use('/api/admin', requireAuth, requireAdmin, adminRouter);
app.use('/api/domain', requireAuth, requireDomainAdmin, domainRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

const distDir = path.join(ROOT, 'dist');
const indexHtml = path.join(distDir, 'index.html');
if (fs.existsSync(indexHtml)) {
  app.use(
    express.static(distDir, {
      index: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    })
  );
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api')) return next();
    if (NODE_ENV === 'production') {
      /* frame-src must also allow the control panel: the superadmin view
       * embeds it full-screen, and the panel sits on the SAME host but a
       * DIFFERENT port - cross-origin - so 'self' alone refuses it and
       * Chrome shows "This content is blocked". Exactly PANEL_ORIGIN may
       * be framed; blob: stays for in-app previews.
       *
       * frame-ancestors runs the other way: the control panel embeds THIS
       * webmail's admin view, so the panel's origin is allowed to frame us
       * (explicit port again - Chrome does not extend a port-less source
       * to a non-default port). */
      /* The panel has TWO origins - its HTTPS name and its direct HTTP
       * port - and it embeds this webmail's admin view from either one,
       * while the superadmin view embeds the panel back. Both directions
       * must allow both origins, so they are derived from PANEL_ORIGIN's
       * host: whichever scheme PANEL_ORIGIN carries, the other one is
       * added too (explicit port for the HTTP one - Chrome does not
       * extend a port-less source to a non-default port). An HTTPS panel
       * page embedding this webmail over plain HTTP would otherwise be
       * refused by the browser as mixed content. */
      const frameHost = String(req.headers.host || '').split(':')[0];
      const panelOrigins = (() => {
        if (PANEL_ORIGIN) {
          let host = '';
          try { host = new URL(PANEL_ORIGIN).hostname; } catch { /* raw origin only */ }
          const list = [PANEL_ORIGIN];
          if (host) list.push(`https://${host}`, `http://${host}:2087`);
          return [...new Set(list)].map((o) => ` ${o}`).join('');
        }
        return frameHost ? ` http://${frameHost}:2087` : '';
      })();
      const panelFrame = PANEL_ORIGIN ? panelOrigins : '';
      const panelAncestor = panelOrigins;
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'${panelAncestor} http://127.0.0.1:2087 http://localhost:2087; form-action 'self'; img-src 'self' data: blob: https: http:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:${panelFrame}`
      );
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });
} else {
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      return res
        .status(503)
        .type('text/plain')
        .send('The LetzMail frontend has not been built yet. Run "npm run build" or use "npm run dev".');
    }
    next();
  });
}

// Central error handler.
app.use((err, _req, res, _next) => {
  if (res.headersSent) return;
  let status = Number(err?.status) || 500;
  let message = err?.message || 'Something went wrong.';

  if (err?.code === 'LIMIT_FILE_SIZE') {
    status = 413;
    message = `That file is too large. The maximum size is ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB.`;
  } else if (err?.code === 'LIMIT_FILE_COUNT' || err?.code === 'LIMIT_UNEXPECTED_FILE') {
    status = 400;
    message = 'Too many files in one upload. Try uploading fewer files at once.';
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    message = 'That request is too large.';
  } else if (err instanceof SyntaxError && err?.type === 'entity.parse.failed') {
    status = 400;
    message = 'Invalid request body.';
  } else if (status >= 500) {
    console.error('[server error]', err);
    if (!err?.status) message = 'Something went wrong on the server. Please try again.';
  }
  res.status(status).json({ error: message });
});

// Background workers: deliver scheduled / undo-window messages and pull external
// IMAP/POP3 mailboxes when any are configured.
const scheduledTimer = setInterval(() => {
  processScheduledMessages().catch((err) => console.error('[scheduled]', err));
}, 1000);
if (typeof scheduledTimer.unref === 'function') scheduledTimer.unref();
startMailSyncWorker(60000);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  LetzMail is running at http://localhost:${PORT}`);
  console.log(`  Mail transport: ${smtpConfigured ? `SMTP (${process.env.SMTP_HOST})` : 'demo mode (local delivery)'}`);
  if (NODE_ENV !== 'production') console.log('  Dev UI: http://localhost:5173\n');
});
