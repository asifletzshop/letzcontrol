#!/usr/bin/env node
'use strict';
/**
 * letzControl - lightweight VPS & hosting control panel.
 * Run as root (it manages system services, vhosts and MySQL).
 */
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const compression = require('compression');
const session = require('express-session');
const { Server } = require('socket.io');

const config = require('./config');
const db = require('./lib/db');
const auth = require('./lib/auth');
const stats = require('./lib/stats');
const services = require('./lib/services');
const files = require('./lib/files');
const docker = require('./lib/docker');
const sites = require('./lib/sites');
const databases = require('./lib/databases');
const php = require('./lib/php');
const users = require('./lib/users');
const setup = require('./lib/setup');
const dns = require('./lib/dns');
const wordpress = require('./lib/wordpress');
const mail = require('./lib/mail');
const porttls = require('./lib/porttls');
const front = require('./lib/front');
const { run } = require('./lib/exec');
const terminal = require('./lib/terminal');
const cron = require('./lib/cron');
const servers = require('./lib/servers');
const addons = require('./lib/addons');
const settings = require('./lib/settings');
const panelsettings = require('./lib/panelsettings');
const updates = require('./lib/updates');
const nodeapps = require('./lib/nodeapps');
const backup = require('./lib/backup');

users.ensureSeedPlans();
users.ensureAdmin();
/* Record the real port each existing Node app listens on, before anything can
 * regenerate a vhost from config and repoint one app at another. */
sites.migrateAppPorts().catch((e) => console.error('[letzControl] app port migration:', e.message));

/* A BLOCKED site is served a 403 notice from its own vhost, a request with
 * no vhost at all (bare IP, unknown host) must not show the distro's stock
 * Apache/nginx placeholder, HTTPS for a hostname with no vhost of its own
 * must not answer with somebody else's website, and a site whose vhost or
 * sites-enabled link is MISSING gets one. All of it once at start - and
 * never by rewriting vhost content that is already on disk: a file there may
 * be hand-written or owned by an app's deploy script, and clobbering it with
 * the current template took rozanabill.info down (see syncVhosts). */
/* Measure outbound delivery (port 25 + the configured relay) once at boot,
 * then every ten minutes: the Outbound mail card reports facts, not claims,
 * and must be true on any box the panel is installed on. */
mail.startOutboundProbe();

/* Site uptime: one pass at boot, then every five minutes - the Uptime
 * tab reads what this writes. */
sites.startUptimeWorker();

const vhostSync = Promise.all([sites.syncVhosts(), sites.ensureHttpsDefault()])
  .then(async ([rewritten, httpsDefault]) => {
    /* The /webmail alias, into vhosts written before it existed - after the
     * sync above, so a vhost the sync just created already carries it and is
     * skipped. It validates its own output and puts every file back if nginx
     * refuses, so a bad insert cannot reach the reload below. */
    let alias = 0;
    try {
      alias = await sites.syncWebmailAlias();
    } catch (e) {
      console.error('[letzControl] /webmail alias:', e.message);
    }
    if (!rewritten && !httpsDefault && !alias) return;
    let check = await run('nginx -t');
    if (!check.ok && httpsDefault) {
      /* The catch-all is the likely culprit - a conflict the scan did not
       * predict. Withdraw it and test again: leaving a file in place that
       * nginx refuses would break every reload from here on, and the
       * catch-all is a nicety, not a reason to take the box down. */
      await sites.ensureHttpsDefault({ withdraw: true });
      check = await run('nginx -t');
      if (check.ok) await run('systemctl reload nginx');
      else console.error('[letzControl] vhost notices were written but nginx refused them:', check.stderr);
      return;
    }
    if (check.ok) await run('systemctl reload nginx');
    else console.error('[letzControl] vhost notices were written but nginx refused them:', check.stderr);
  })
  .catch((e) => console.error('[letzControl] vhost notice sync:', e.message));

/* mail.<domain> - the name people actually type for the webmail. After the
 * sync above rather than alongside it: both write nginx configuration and
 * reload, and running them together would race over the same files.
 *
 * Idempotent, so a normal start changes nothing. A certificate is only
 * attempted for a name that already resolves here - otherwise the attempt
 * would fail on every start - and one that does not is reported once, with
 * the record to add, instead of being retried in to the log for ever. */
vhostSync
  .then(() => mail.ensureMailHostnames())
  .then(async (r) => {
    for (const p of r.problems) console.warn('[letzControl] mail hostname:', p);
    /* A certificate issued above flips the site alias from the webmail's own
     * port to mail.<domain>, so the site vhosts are refreshed to match -
     * otherwise they would keep pointing at the fallback for ever. */
    let alias = 0;
    if (r.changed) {
      try {
        alias = await sites.syncWebmailAlias();
      } catch (e) {
        console.error('[letzControl] /webmail alias:', e.message);
      }
    }
    if (!r.changed && !alias) return;
    const reload = await run('systemctl reload nginx');
    if (!reload.ok) console.error('[letzControl] mail hostname vhosts need an nginx reload:', reload.stderr);
  })
  .catch((e) => console.error('[letzControl] mail hostname sync:', e.message));
sites.ensureDefaultPage()
  .then((written) => {
    if (written.length) console.log(`[letzControl] replaced stock placeholder page(s): ${written.join(', ')}`);
  })
  .catch((e) => console.error('[letzControl] default page:', e.message));

/* The admin-tool port (:2089 phpMyAdmin) comes into step with the panel's
 * own certificate on every start, so https://<server>:2089 answers the same
 * way the panel's own https does - and comes off the port again by itself
 * if the certificate goes, rather than leaving nginx pointing at a file that
 * is not there. Reload only when something actually changed: a reload on
 * every start for nothing is noise. */
porttls
  .syncAdminTls()
  .then(async (tls) => {
    if (!tls.changed) return;
    const check = await run('nginx -t');
    if (check.ok) await run('systemctl reload nginx');
    else console.error('[letzControl] admin-tool https was updated but nginx refused it:', check.stderr);
  })
  .catch((e) => console.error('[letzControl] admin-tool https sync:', e.message));

/* The size of each mailbox: the column, the userdb rule and Dovecot's quota
 * plugin. Idempotent - a start where nothing differs changes nothing and
 * restarts nothing - and Dovecot is only restarted when it does differ,
 * because a restart for nothing is a needless gap in mail delivery. A config
 * doveconf refuses is already rolled back by the time this sees it, so it is
 * reported rather than applied. */
mail
  .ensureMailQuota()
  .then(async (r) => {
    if (r.error) return console.error('[letzControl] mailbox size not applied:', r.error);
    if (!r.changed) return;
    const restart = await run('systemctl try-restart dovecot');
    if (!restart.ok) console.error('[letzControl] mailbox size needs dovecot restarted:', restart.stderr);
  })
  .catch((e) => console.error('[letzControl] mailbox size sync:', e.message));

/* Sieve (forwarding, auto-reply, catch-all): same contract - idempotent,
 * Dovecot only restarted when something actually changed, and a config
 * doveconf refuses is already rolled back before this sees it. Runs after
 * the quota sync so the combined user_query lands last (and its table
 * exists before either query that reads it is written). A RESTART, not a
 * reload: the change adds a plugin to the lmtp scope, and workers that
 * already run keep the config they started with. */
mail
  .ensureSieve()
  .then(async (r) => {
    if (r.error) return console.error('[letzControl] sieve not applied:', r.error);
    if (!r.changed) return;
    const restart = await run('systemctl try-restart dovecot');
    if (!restart.ok) console.error('[letzControl] sieve needs dovecot restarted:', restart.stderr);
  })
  .catch((e) => console.error('[letzControl] sieve sync:', e.message));

const app = express();
const server = http.createServer(app);
const io = new Server(server);

/* The panel's own port serves both plain HTTP and https; lib/front works out
 * which from the first byte of each connection. Replaced further down when the
 * listener is built - until then, and forever on a server with no certificate,
 * https simply is not on offer. */
let frontDoor = { tlsAvailable: () => false };

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

const sessionMiddleware = session({
  name: 'letzcontrol.sid',
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  // Read per request so Settings → "Session timeout" takes effect immediately
  // instead of needing a restart.
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: 'auto',
    maxAge: 8 * 60 * 60 * 1000
  }
});
app.use((req, res, next) => {
  const mins = Number(db.data.meta && db.data.meta.sessionMinutes);
  sessionMiddleware(req, res, (err) => {
    if (!err && req.session && req.session.cookie && Number.isFinite(mins) && mins > 0) {
      req.session.cookie.maxAge = mins * 60 * 1000;
    }
    next(err);
  });
});
io.engine.use(sessionMiddleware); // share sessions with Socket.IO

/* ---------------------------- pages ------------------------------ */

/* gzip, before anything that can produce a body. The panel ships ~86 KB of
 * JS and CSS that a browser re-downloaded on every visit; compressed it is a
 * fraction of that, and this is by far the cheapest speed win available - no
 * build step, no CDN, no change to what the browser does. */
app.use(compression({
  filter: (req, res) => {
    /* Socket.IO and the file manager stream binary; compressing either wastes
     * CPU for nothing and, for a download, can stall the response. */
    if (req.path.startsWith('/socket.io/')) return false;
    if ((res.getHeader('Content-Type') || '').match(/^(image|video|audio)\//)) return false;
    return compression.filter(req, res);
  },
  threshold: 1024
}));

/* Send a browser that asked for http:// over to https:// - quietly, and only
 * when it is worth doing.
 *
 * Only a browser navigating a page asks for text/html; every script, probe and
 * API client asks for something else - curl asks for anything at all - and
 * passes straight through untouched, so nothing that talks to the panel breaks.
 * The redirect is refused while https is not actually serving a valid
 * certificate, because pointing everyone at a dead end helps nobody - the
 * panel stays reachable over plain HTTP however bad the TLS side gets. */
app.use((req, res, next) => {
  if (req.socket && req.socket.encrypted) return next();
  if (!frontDoor.tlsAvailable()) return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (!String(req.headers.accept || '').includes('text/html')) return next();
  /* The host is taken from the request, so keep it to what a host may be
   * made of before echoing it back into a Location. */
  const host = String(req.headers.host || '');
  if (!/^[A-Za-z0-9.\-[\]:]+$/.test(host)) return next();
  /* 307, not 301: a permanent redirect is cached by browsers long past the
   * day someone turns TLS off again, and then the http:// address they still
   * have in a bookmark keeps bouncing to a port that no longer speaks it. */
  res.redirect(307, `https://${host}${req.originalUrl}`);
});

/* Keep search engines out.
 *
 * This is a control panel, not a website. The only page reachable without a
 * session is the login form, and behind that sits a root web terminal, the
 * database credentials and the file manager. There is nothing here worth
 * ranking and a login page cannot rank anyway - search engines largely
 * de-index auth walls - so being indexed buys nothing and advertises the panel
 * to every scanner on the internet.
 *
 * robots.txt stops well-behaved crawlers but is only a hint, and it is not
 * even read for a page when a noindex header is present, so both are sent. The
 * header is the part that actually matters: it applies to every response,
 * including error pages and anything served straight from express.static.
 *
 * It sits ABOVE the shell route on purpose: a header set by middleware that
 * runs later never reaches a response that route has already sent. */
app.use((req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  /* Clickjacking protection. The webmail's superadmin view frames THIS
   * panel from the same host on a different port, so the panel's own
   * address (any scheme) and the webmail's port are allowed - written
   * with EXPLICIT ports, because Chrome does not extend a port-less
   * host-source to a non-default port: a bare http://<host> refused the
   * webmail on :2090 with ERR_BLOCKED_BY_RESPONSE (reproduced in a real
   * browser). Loopback is allowed too, for tunnel access to both. Every
   * other site on the internet still cannot embed the panel. */
  const frameHost = String(req.headers.host || '').split(':')[0];
  const wlPort = (config.ports && config.ports.letzmail) || 2090;
  const sameHost = frameHost
    ? ` http://${frameHost} https://${frameHost} http://${frameHost}:${wlPort}`
    : '';
  /* The webmail embeds this panel (its unified menu) and is itself
   * embedded by it (the Webmail admin view): whichever name either side
   * is opened by has to be spelled out - Chrome does not extend a
   * port-less source to a non-default port, and hosts differ. The
   * webmail answers over HTTPS on its name (that is what an HTTPS panel
   * page may embed without a mixed-content refusal) and over HTTP on
   * its direct port. */
  const webmailSrc = config.webmailHost
    ? ` http://${config.webmailHost}:${wlPort} https://${config.webmailHost}`
    : '';
  const loopback = ` http://127.0.0.1 http://127.0.0.1:${wlPort} http://localhost http://localhost:${wlPort}`;
  res.setHeader(
    'Content-Security-Policy',
    `frame-ancestors 'self'${sameHost}${webmailSrc}${loopback}`
  );
  next();
});

  /* One address AND one origin. The panel has a name now
   * (PANEL_CANONICAL_HOST) and that name is served over HTTPS in front of
   * this listener: opening the panel by IP - or by the name over plain
   * HTTP on its direct port - answers with a redirect to the HTTPS name,
   * so cookies, links and iframes all live on exactly one origin. Two
   * origins for one host would split the session: the login cookie is
   * Secure when set over HTTPS, and a browser will not let a non-Secure
   * cookie overwrite it, so a plain-HTTP login after an HTTPS one could
   * never stick.
   *
   * Loopback passes - local tooling talks to 127.0.0.1 over plain HTTP -
   * and an empty canonical host keeps the rule off for installs that
   * have no name. GET/HEAD only: a redirect must never turn a POST into
   * a GET. Setting the canonical host implies TLS termination exists for
   * that name (this redirect targets https, port 443). */
  app.use((req, res, next) => {
    const canonical = config.canonicalHost;
    if (!canonical) return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
      return next();
    }
    if (host !== canonical || !req.secure) {
      return res.redirect(307, `https://${canonical}${req.originalUrl}`);
    }
    next();
  });

/* The shell page names every view script, so it is the one file that must
 * never come from an old copy.
 *
 * express.static caches hard (7 days) and these URLs carry no version of their
 * own, so after an update an already-open browser went on running the code it
 * had already fetched: the fix was on disk, the old code was still executing,
 * and a bug that had been repaired kept appearing. Stamping the running
 * version into each local script and stylesheet changes every one of those
 * URLs at once, so the browser has to ask for them again - and no-cache here is
 * what makes it re-read the shell and pick the stamp up in the first place.
 * no-cache rather than no-store: the page is small and stays in the cache, it
 * just has to be revalidated by ETag, which costs a 304.
 *
 * Only paths beginning /js/ or /css/ are stamped; the CDN and data: URLs are
 * left alone, they are already versioned by their own path. */
const assetVersion = require('./package.json').version;
function indexHtml() {
  return fs.readFileSync(path.join(__dirname, 'views', 'index.html'), 'utf8')
    .replace(/(src|href)="(\/(?:js|css)\/[^"?]+)(?:\?[^"]*)?"/g,
      `$1="$2?v=${assetVersion}"`);
}

app.get('/', (req, res) => {
  if (req.session && req.session.userId) {
    res.set('Cache-Control', 'no-cache');
    return res.type('html').send(indexHtml());
  }
  res.redirect('/login.html');
});

app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send('User-agent: *\nDisallow: /\n');
});

/* Static assets are replaced when the panel is updated, not per request, so
 * they can be cached hard. index:false keeps directory listing off.
 *
 * HTML is the exception, and it has to be: a page is what names the other
 * files, so a cached page keeps asking for the old names. Anything ending in
 * .html is revalidated every time while the scripts and styles it points at
 * stay cached for the week - the version stamp in index.html only reaches the
 * browser if the shell itself is re-read. */
app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  maxAge: '7d',
  etag: true,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  }
}));

/* ---------------------------- API -------------------------------- */
const { requireAuth, requireAdmin } = auth;
app.use('/api/auth', auth.router);

// Unauthenticated preview routes (needed because <img> tags can't send auth headers)
const preview = require('./lib/preview');
app.get('/api/preview-status', (_req, res) => {
  const c = preview.chrome();
  res.json({
    available: !!c,
    browser: c ? path.basename(c) : null,
    reason: c ? null : 'No headless browser found'
  });
});

app.get('/api/preview-images/:domain', (req, res) => {
  const domain = String(req.params.domain || '').toLowerCase();
  const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain name' });

  const site = db.findOne('sites', (s) => s.domain === domain);
  if (!site) return res.status(404).json({ error: 'Site not found' });

  const file = preview.read(domain);
  if (!file) return res.status(404).json({ error: 'No preview yet' });
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(file);
});

/* The webmail asks this panel for its domain list so its People list can be
 * filtered by domain. It has no session on this side and must not get one,
 * so the router authenticates the request itself - an HMAC over the shared
 * secret, the same secret the SSO tickets use - and it is mounted OUTSIDE
 * requireAuth, because that is the only way it works. Nothing else belongs
 * on this router: it is the one door here that a cookieless caller opens. */
app.use('/api/internal', mail.internalRouter);

app.use('/api/stats', requireAuth, stats.router);
app.use('/api/services', requireAuth, services.router);
app.use('/api/files', requireAuth, files.router);
app.use('/api/docker', requireAuth, docker.router);
app.use('/api/sites', requireAuth, sites.router);
app.use('/api/databases', requireAuth, databases.router);
app.use('/api/php', requireAuth, php.router);
app.use('/api/users', requireAuth, users.router);
app.use('/api/setup', requireAuth, setup.router);
app.use('/api/dns', requireAuth, dns.router);
app.use('/api/wordpress', requireAuth, wordpress.router);
app.use('/api/mail', requireAuth, mail.router);
app.use('/api/cron', requireAuth, cron.router);
app.use('/api/servers', requireAuth, servers.router);
app.use('/api/addons', requireAuth, addons.router);
app.use('/api/settings', requireAuth, settings.router);
// Panel domain / port / server clock. Admin-only inside the router too, so a
// siteowner reaching this mount still gets 403 rather than a half-answer.
app.use('/api/settings', requireAuth, panelsettings.router);
app.use('/api/updates', requireAuth, updates.router);
app.use('/api/node-apps', requireAuth, nodeapps.router);
app.use('/api/backup', requireAuth, backup.router);

app.get('/api/health', (_req, res) => res.json({ ok: true, name: 'letzControl' }));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API endpoint' }));

/* ------------------------- error handler ------------------------- */
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status === 500) console.error('[letzControl]', err);
  res.status(status).json({ error: err.message || 'Internal server error' });
});

/* ------------------------- websockets ---------------------------- */
stats.attach(io);
terminal.attach(io);

/* --------------------------- start ------------------------------- */
// PHP version/extension installs run apt for minutes - the default 5 min
// requestTimeout would cut the response while apt is still working.
server.requestTimeout = 900_000;

/* One port, both protocols. lib/front takes each connection's first byte and
 * hands it to whichever server can answer it; what is on disk decides whether
 * that is https, and is re-read every minute so a renewed certificate takes
 * effect on its own. */
frontDoor = front.listen({
  port: config.port,
  host: config.host,
  app,
  httpServer: server,
  certPath: config.tls && config.tls.cert,
  keyPath: config.tls && config.tls.key,
  log: (m) => console.error(`[letzControl] ${m}`),
  onTlsServer: (s) => {
    /* Socket.IO has to answer over TLS as well, or the dashboard would go
     * dark the moment https is switched on. */
    io.attach(s);
    s.requestTimeout = 900_000;
  }
});

/* A port that cannot be bound is the one failure that locks the operator out
 * of the only tool that could fix it, so undo it here rather than waiting for
 * the rollback watchdog. panelsettings records the working port in
 * data/last-good-port before writing a new one; if this boot cannot bind, put
 * that back and exit so systemd restarts us on a port that works. */
frontDoor.server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') {
    console.error('[letzControl] server error:', err.message);
    process.exit(1);
  }
  try {
    const marker = path.join(config.dataDir, 'last-good-port');
    const prev = Number(fs.readFileSync(marker, 'utf8').trim());
    if (Number.isInteger(prev) && prev > 0 && prev !== config.port) {
      const file = path.join(__dirname, 'config.json');
      const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ...cur, port: prev }, null, 2));
      fs.rmSync(marker, { force: true });
      console.error(
        `[letzControl] port ${config.port} is already in use - reverted to ${prev} and restarting. `
        + 'Pick a different port in Settings.'
      );
      process.exit(1); // systemd brings us straight back up on the working port
    }
  } catch (e) {
    console.error('[letzControl] could not revert the port automatically:', e.message);
  }
  console.error(`[letzControl] port ${config.port} is already in use. Change it in config.json.`);
  process.exit(1);
});

frontDoor.server.on('listening', () => {
  /* A successful bind means the saved old port is obsolete. Leaving it behind
   * would let some unrelated EADDRINUSE weeks from now silently revert the
   * panel to a port nobody chose any more. */
  try { fs.rmSync(path.join(config.dataDir, 'last-good-port'), { force: true }); } catch { /* fine */ }
  console.log(`[letzControl] panel listening on http://${config.host}:${config.port}`);
  if (process.getuid && process.getuid() !== 0) {
    console.warn('[letzControl] WARNING: not running as root - service/vhost/database management will fail.');
  }
});

