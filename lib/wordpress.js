'use strict';
/** WordPress manager: wp-cli powered status, one-click install, core/plugin
 * /theme updates, settings and admin password reset. Every command runs
 *  against the site's docroot via a shell-quoted wp-cli wrapper. */
const express = require('express');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const { run } = require('./exec');
const config = require('../config');
const db = require('./db');
const { checkLimit } = require('./users');
const { siteDatabases } = require('./sites');

const router = express.Router();

/* Every mutating call becomes an activity line - the panel's half of
 * the story (WP-internal events come from the mu-plugin into the same
 * file). Registered first: Express runs layers in order, and a handler
 * that answers without calling next() would strand a later middleware,
 * so this has to sit above every route it observes. The path is copied
 * up front - req.url is restored by the time `finish` fires. GETs are
 * reads and stay out of the log; failures stay out too. */
router.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const p = req.path;
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    try {
      const m = p.match(/^\/([a-f0-9-]{10,36})(\/.*)?$/i);
      if (!m) return;
      const site = db.get('sites', m[1]);
      if (!site) return;
      const base = (m[2] || '').split('/').filter(Boolean).join('.') || req.method.toLowerCase();
      /* the body often carries the verb - /comments/2 + action=spam is
       * indistinguishable from action=approve by path alone */
      const action = req.body && req.body.action
        ? `.${String(req.body.action).replace(/[^\w-]/g, '').slice(0, 30)}`
        : '';
      logActivity(site, base + action, req.user && req.user.username, JSON.stringify(req.body || {}).slice(0, 200));
    } catch { /* never affect the response */ }
  });
  next();
});

const WP_BIN = '/usr/local/bin/wp';
const SLUG_RE = /^[a-z0-9-]{1,64}$/i;
const USER_RE = /^[a-z0-9_.\-]{3,32}$/;
const NAME_RE = /^[a-z0-9_]{1,48}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function canAccess(req, site) {
  return req.user.role === 'admin' || site.ownerId === req.user.id;
}

function siteOf(req, res) {
  const site = db.get('sites', req.params.id);
  if (!site) { res.status(404).json({ error: 'Site not found' }); return null; }
  if (!canAccess(req, site)) { res.status(403).json({ error: 'Not your site' }); return null; }
  return site;
}

/* single-quote shell escaping for values we interpolate */
function shq(v) {
  return `'${String(v).replace(/'/g, `'\\''`)}'`;
}

function wpRoot(site) {
  return path.join(site.docroot, 'public');
}

function isWp(site) {
  return fs.existsSync(path.join(wpRoot(site), 'wp-load.php'));
}

/* Every wp-cli invocation boots a full WordPress (PHP + active plugins):
 * ~100-200 MB each. Nine parallel boots exhausted the 1.8 GB box and the
 * kernel OOM-killed the panel. Cap concurrent boots globally. */
const WP_MAX = 3;
let wpBusy = 0;
const wpQueue = [];
function acquireWp() {
  if (wpBusy < WP_MAX) { wpBusy++; return Promise.resolve(); }
  return new Promise((r) => wpQueue.push(r));
}
function releaseWp() {
  const next = wpQueue.shift();
  if (next) next();
  else wpBusy--;
}

async function wp(site, args, opts = {}) {
  await acquireWp();
  try {
    return await run(
      `${WP_BIN} --path=${shq(wpRoot(site))} --allow-root ${args}`,
      { timeout: 120_000, ...opts }
    );
  } finally {
    releaseWp();
  }
}

async function wpJson(site, args, opts) {
  const r = await wp(site, `${args} --format=json`, opts);
  // wp-cli exits non-zero for some "nothing found" results while still
  // printing valid JSON - parse first, only fail if the output is garbage
  try { return JSON.parse(r.stdout); } catch { throw new Error(r.error || r.stdout.trim() || 'wp-cli failed'); }
}

/* php-cli + wp-cli.phar on demand (the Setup Wizard already installs
 * php-cli; this covers servers where it is missing). Memoised so
 * concurrent requests never download the phar twice. */
let ensureP = null;
function doEnsure() {
  return (async () => {
    const need = [];
    if (!fs.existsSync('/usr/bin/php')) need.push('php-cli');
    if (!fs.existsSync('/usr/bin/curl')) need.push('curl');
    if (need.length) {
      const r = await run(
        `apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${need.join(' ')}`,
        { timeout: 300_000 }
      );
      if (!r.ok) throw new Error(`Installing ${need.join(', ')} failed: ${r.error}`);
    }
    if (!fs.existsSync(WP_BIN)) {
      const r = await run(
        `curl -fsSL -o ${WP_BIN}.new https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar` +
        ` && chmod 755 ${WP_BIN}.new && mv ${WP_BIN}.new ${WP_BIN}`,
        { timeout: 300_000 }
      );
      if (!r.ok || !fs.existsSync(WP_BIN)) throw new Error(`Downloading wp-cli failed: ${r.error}`);
    }
  })();
}

function ensureWpCli() {
  if (fs.existsSync(WP_BIN) && fs.existsSync('/usr/bin/php')) return Promise.resolve();
  if (!ensureP) {
    ensureP = doEnsure().catch((e) => { ensureP = null; throw e; });
  }
  return ensureP;
}

const part = (p, fallback = null) => p.catch(() => fallback);

/* ---------------- fast status helpers (no wp-cli boot) ---------------- */
/* Core version straight from the file - instant, no PHP. */
function fsReadVersion(site) {
  try {
    const src = fs.readFileSync(path.join(wpRoot(site), 'wp-includes', 'version.php'), 'utf8');
    const m = /\$wp_version\s*=\s*'([^']+)'/.exec(src);
    return m ? m[1] : null;
  } catch { return null; }
}

/* wp-cli installs wp-config next to wp-load (docroot/public); a manual
 * setup sometimes keeps it one level up - try both. */
function readConfigSrc(site) {
  try { return fs.readFileSync(path.join(wpRoot(site), 'wp-config.php'), 'utf8'); }
  catch {
    try { return fs.readFileSync(path.join(site.docroot, 'wp-config.php'), 'utf8'); }
    catch { return null; }
  }
}

/* wp-config constants by regex instead of 3x `wp config get` boots. */
function fsReadConfig(site) {
  const out = { dbName: null, debug: false, coreAuto: 'minor', prefix: 'wp_' };
  const src = readConfigSrc(site);
  if (src === null) return out;

  const def = (name) => {
    const m = new RegExp(`define\\(\\s*['"]${name}['"]\\s*,\\s*(.+?)\\s*\\);`).exec(src);
    return m ? m[1].trim() : null;
  };
  const str = (v) => {
    const m = /^'([^']*)'$|^"([^"]*)"$/.exec(v || '');
    return m ? (m[1] !== undefined ? m[1] : m[2]) : null;
  };

  const d = def('DB_NAME');
  if (d !== null) out.dbName = str(d) ?? (/[A-Za-z0-9_]/.test(d) ? d : null);

  const dbg = def('WP_DEBUG');
  if (dbg !== null) out.debug = /^(true|1|'true'|"true")$/i.test(dbg);

  const ca = def('WP_AUTO_UPDATE_CORE');
  if (ca !== null) {
    const s = str(ca);
    if (ca === 'true' || ca === '1' || s === 'true') out.coreAuto = 'all';
    else if (ca === 'false' || ca === '0' || s === 'false' || s === '') out.coreAuto = 'off';
    else out.coreAuto = 'minor';
  }

  const p = /\$table_prefix\s*=\s*['"]([^'"]+)['"]/.exec(src);
  if (p) out.prefix = p[1];
  return out;
}

/* siteurl + administrators via direct SQL - no WP boot, no plugin filters. */
async function dbInfo(site, prefix, dbName) {
  const out = { siteurl: null, admins: [] };
  if (!dbName) return out; // unqualified table names need a default database
  const m = config.mysql;
  const c = await mysql.createConnection({
    ...(m.socketPath
      ? { socketPath: m.socketPath, user: m.user, password: m.password }
      : { host: m.host, port: m.port, user: m.user, password: m.password }),
    database: dbName,
    connectTimeout: 5000
  });
  try {
    const [u] = await c.query(
      'SELECT option_value FROM ?? WHERE option_name = ? LIMIT 1',
      [`${prefix}options`, 'siteurl']
    ).catch(() => [[]]);
    if (Array.isArray(u) && u[0] && u[0].option_value) out.siteurl = u[0].option_value;

    const [a] = await c.query(
      'SELECT u.user_login FROM ?? u JOIN ?? m ON m.user_id = u.ID ' +
      "WHERE m.meta_key = ? AND m.meta_value LIKE ?",
      [`${prefix}users`, `${prefix}usermeta`, `${prefix}capabilities`, '%"administrator"%']
    ).catch(() => [[]]);
    if (Array.isArray(a)) out.admins = a.map((r) => r.user_login).filter(Boolean);
  } catch { /* tables missing mid-install - keep defaults */ }
  await c.end().catch(() => {});
  return out;
}

/* Compare against wordpress.org from Node - one HTTPS call, no PHP boot. */
function coreLatest(current) {
  return new Promise((resolve) => {
    const url = 'https://api.wordpress.org/core/version-check/1.7/' +
      (current ? `?version=${encodeURIComponent(current)}` : '');
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const fallback = { coreUpdate: false, latest: null };
    let req;
    try {
      req = https.get(url, { timeout: 8000 }, (res) => {
        let b = '';
        res.on('data', (c) => { b += c; if (b.length > 500_000) req.destroy(); });
        res.on('end', () => {
          try {
            const j = JSON.parse(b);
            const offers = (j && j.offers) || [];
            if (!offers.length || !offers[0].version) return finish(fallback);
            const latest = offers[0].version;
            finish({ coreUpdate: !!current && latest !== current, latest });
          } catch { finish(fallback); }
        });
      });
    } catch { return finish(fallback); }
    req.on('error', () => finish(fallback));
    req.on('timeout', () => { req.destroy(); finish(fallback); });
  });
}

/* wp-cli runs as root, but PHP runs as www-data on every backend - so
 * hand the whole docroot to www-data after file-writing operations and
 * drop the letzControl placeholder index.html (Apache's stock
 * DirectoryIndex serves index.html before index.php). Without this,
 * wp-admin cannot write files and falls back to the FTP credentials
 * form when installing plugins/themes. Never throws. */
async function harden(site) {
  const root = wpRoot(site);
  if (fs.existsSync(path.join(root, 'wp-load.php'))) {
    await fs.promises.rm(path.join(root, 'index.html'), { force: true }).catch(() => {});
  }
  await run(`chown -R www-data:www-data ${shq(site.docroot)}`);
}

/* ------------------------------------------------------------------ */
/* Status                                                              */
/* ------------------------------------------------------------------ */

/* ---------------- fast theme status (no wp-cli boot) ---------------- */
/* `wp theme list` costs ~4.8s: wp-cli forces 6 api.wordpress.org requests
 * on every run (a forced update-check POST + themes_info per checked
 * theme). Themes are metadata we can read directly instead: directory
 * scan for name/version, the `stylesheet` option for the active theme,
 * and the update transient for hasUpdate (unserialized by one php -r
 * call - php-cli only, WordPress is never loaded). */
async function themeMeta(site, prefix, dbName) {
  const out = { active: '', transient: '' };
  if (!dbName) return out;
  const m = config.mysql;
  const c = await mysql.createConnection({
    ...(m.socketPath
      ? { socketPath: m.socketPath, user: m.user, password: m.password }
      : { host: m.host, port: m.port, user: m.user, password: m.password }),
    database: dbName,
    connectTimeout: 5000
  });
  try {
    const [s] = await c.query(
      'SELECT option_value FROM ?? WHERE option_name = ? LIMIT 1',
      [`${prefix}options`, 'stylesheet']
    ).catch(() => [[]]);
    if (Array.isArray(s) && s[0] && s[0].option_value) out.active = s[0].option_value;
    const [t] = await c.query(
      'SELECT option_value FROM ?? WHERE option_name = ? LIMIT 1',
      [`${prefix}options`, '_site_transient_update_themes']
    ).catch(() => [[]]);
    if (Array.isArray(t) && t[0] && t[0].option_value) out.transient = t[0].option_value;
  } catch { /* tables missing mid-install - defaults stay */ }
  await c.end().catch(() => {});
  return out;
}

/* PHP-serialized transient -> response keys via `php -r` (no wp-load). */
function transientResponseKeys(raw) {
  if (!raw) return Promise.resolve([]);
  const b64 = Buffer.from(String(raw), 'utf8').toString('base64');
  return run(
    `php -r ` + shq(
      '$t=@unserialize(base64_decode($argv[1]));' +
      '$r=is_object($t)&&isset($t->response)?(array)$t->response:' +
      '(is_array($t)&&isset($t["response"])?(array)$t["response"]:[]);' +
      'echo json_encode(array_keys($r));'
    ) + ` ${shq(b64)}`
  ).then((r) => {
    try { const j = JSON.parse(r.stdout); return Array.isArray(j) ? j : []; }
    catch { return []; }
  });
}

async function themesFast(site, prefix, dbName) {
  const out = [];
  const dir = path.join(wpRoot(site), 'wp-content', 'themes');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const d of names) {
    let head = '';
    try { head = fs.readFileSync(path.join(dir, d, 'style.css'), 'utf8').slice(0, 4096); }
    catch { continue; }
    if (!/Theme Name\s*:/i.test(head)) continue; // folder without a theme header
    const pick = (re) => { const m = re.exec(head); return m ? m[1].trim() : ''; };
    out.push({
      name: d,
      title: pick(/^[\s*]*Theme Name\s*:\s*(.+)$/im) || d,
      version: pick(/^[\s*]*Version\s*:\s*(.+)$/im),
      status: 'inactive',
      update: 'none'
    });
  }
  const meta = await themeMeta(site, prefix, dbName).catch(() => ({ active: '', transient: '' }));
  const upd = new Set(await transientResponseKeys(meta.transient));
  for (const t of out) {
    if (meta.active && t.name === meta.active) t.status = 'active';
    if (upd.has(t.name)) t.update = 'available';
  }
  return out;
}

/* wp-cli boots cost seconds on this box - cache the whole status for a
 * minute so revisiting the WordPress menu is instant. Every mutation
 * below busts the entry; the UI's Refresh button passes ?fresh=1.
 * Stale entries are served immediately and refreshed in the background
 * (stale-while-revalidate) so a cold build never blocks a page open. */
const statusCache = new Map();
const STATUS_TTL = 60_000;

async function buildStatus(site, fresh) {
  const cfg = fsReadConfig(site);
  const version = fsReadVersion(site);

  /* Was: 9 wp-cli boots in parallel (version, 3x config, option, user,
   * core check-update, plugin list, theme list) - each boot loads the whole
   * WordPress + active plugins, which OOM-killed the server. Now: ONE boot
   * (plugin list, plugins skipped at bootstrap) plus file reads, direct
   * SQL and one HTTPS call - everything still parallel. The old second
   * boot (theme list, ~4.8s + 6 WP.org requests) became themesFast().
   * --skip-update-check keeps wp-cli from forcing a WP.org refresh on
   * every normal build (~0.7s); ?fresh=1 still forces it so Refresh gives
   * absolutely current badges, and WP's own cron keeps the transient
   * fresh in between. */
  const [dbi, upd, plugins, themes] = await Promise.all([
    part(dbInfo(site, cfg.prefix, cfg.dbName), { siteurl: null, admins: [] }),
    part(coreLatest(version), { coreUpdate: false, latest: null }),
    part(wpJson(site,
      'plugin list --skip-plugins --skip-themes' +
      (fresh ? '' : ' --skip-update-check') +
      ' --fields=name,title,status,version,update,auto_update',
      { timeout: 45_000 }), []),
    part(themesFast(site, cfg.prefix, cfg.dbName), [])
  ]);

  const clean = (list) => (Array.isArray(list) ? list.map((x) => ({
    slug: x.name, // wp-cli's "name" column is the slug
    name: x.title || x.name,
    status: x.status || '',
    version: x.version || '',
    hasUpdate: String(x.update || '').toLowerCase() === 'available',
    autoUpdate: String(x.auto_update || '').toLowerCase() === 'on'
  })) : []);

  return {
    installed: true,
    domain: site.domain,
    wpVersion: version,
    coreUpdate: upd.coreUpdate,
    latest: upd.latest,
    debug: cfg.debug,
    dbName: cfg.dbName,
    siteurl: dbi.siteurl,
    admins: dbi.admins,
    coreAuto: cfg.coreAuto,
    phpVersion: site.phpVersion,
    ssl: !!site.ssl,
    maintenance: maintenanceState(site),
    plugins: clean(plugins),
    /* Known-exploited plugins, version-pinned: the status already has the
     * list, so the flag rides along free (see PLUGIN_ADVISORIES). */
    exploited: knownExploited(clean(plugins)),
    themes: clean(themes)
  };
}

/* Background refresh for stale entries - never blocks a response, and
 * never repopulates a cache the mutation-bust middleware just cleared. */
async function revalidate(site) {
  try {
    await ensureWpCli();
    const json = await buildStatus(site, false);
    if (statusCache.has(site.id)) statusCache.set(site.id, { t: Date.now(), json });
  } catch {
    const hit = statusCache.get(site.id);
    if (hit) hit.revalidating = false;
  }
}

router.get('/:id/status', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  const fresh = String(req.query.fresh || '') === '1';
  if (!fresh) {
    const hit = statusCache.get(site.id);
    if (hit) {
      if (Date.now() - hit.t < STATUS_TTL) {
        /* The maintenance lock is checked outside the cache. A site that
         * goes into maintenance answers 503 to everybody, and a status that
         * is up to a minute stale is a status that does not know the shop
         * is down. It is one stat() call, so there is nothing to save. */
        hit.json.maintenance = maintenanceState(site);
        return res.json(hit.json);
      }
      // stale but usable: answer instantly, rebuild behind the scenes
      if (!hit.revalidating) { hit.revalidating = true; revalidate(site); }
      hit.json.maintenance = maintenanceState(site);
      return res.json(hit.json);
    }
  }
  if (!isWp(site)) return res.json({ installed: false, domain: site.domain });

  try {
    await ensureWpCli();
  } catch (e) {
    return res.json({ installed: true, domain: site.domain, error: e.message });
  }

  const payload = await buildStatus(site, fresh);
  payload.maintenance = maintenanceState(site);
  statusCache.set(site.id, { t: Date.now(), json: payload });
  res.json(payload);
});

/* Any mutation invalidates this site's cached status. */
router.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const id = (req.path.split('/')[1] || '');
    if (id) statusCache.delete(id);
  }
  next();
});

/* ------------------------------------------------------------------ */
/* One-click install                                                   */
/* ------------------------------------------------------------------ */
router.post('/:id/install', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (isWp(site)) return res.status(400).json({ error: 'WordPress is already installed here' });

  const b = req.body || {};
  const title = String(b.title || site.domain).trim().slice(0, 200) || site.domain;
  const adminUser = String(b.adminUser || '');
  const adminPassword = String(b.adminPassword || '');
  const adminEmail = String(b.adminEmail || '');
  if (!USER_RE.test(adminUser)) return res.status(400).json({ error: 'Admin username must be 3-32 chars (letters, numbers, _ . -)' });
  if (adminPassword.length < 8) return res.status(400).json({ error: 'Admin password must be at least 8 characters' });
  if (!EMAIL_RE.test(adminEmail)) return res.status(400).json({ error: 'Invalid admin email' });

  const genBase = ('wp_' + site.domain.replace(/[^a-z0-9]+/gi, '_').toLowerCase()).replace(/_+$/, '');
  const dbName = String(b.dbName || genBase).toLowerCase();
  const dbUser = String(b.dbUser || `${genBase}_u`).toLowerCase();
  const dbPassword = String(b.dbPassword || crypto.randomBytes(18).toString('base64url'));
  if (!NAME_RE.test(dbName)) return res.status(400).json({ error: 'Invalid database name (a-z, 0-9, _; max 48)' });
  if (!NAME_RE.test(dbUser)) return res.status(400).json({ error: 'Invalid database user (a-z, 0-9, _; max 48)' });
  if (dbPassword.length < 8) return res.status(400).json({ error: 'Database password must be at least 8 characters' });

  const limit = checkLimit(req.user, 'databases');
  if (!limit.ok) return res.status(403).json({ error: limit.error });

  try {
    await ensureWpCli();

    // 1. database + user (same conventions as the Databases module)
    const m = config.mysql;
    const c = await mysql.createConnection(
      m.socketPath
        ? { socketPath: m.socketPath, user: m.user, password: m.password }
        : { host: m.host, port: m.port, user: m.user, password: m.password }
    );
    await c.query('CREATE DATABASE IF NOT EXISTS ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [dbName]);
    await c.query("CREATE USER IF NOT EXISTS ?@'%' IDENTIFIED BY ?", [dbUser, dbPassword]);
    await c.query("ALTER USER ?@'%' IDENTIFIED BY ?", [dbUser, dbPassword]);
    await c.query('GRANT ALL PRIVILEGES ON ??.* TO ?@\'%\'', [dbName, dbUser]);
    await c.query('FLUSH PRIVILEGES');
    await c.end();
    if (!db.findOne('databases', (d) => d.name === dbName)) {
      db.insert('databases', { name: dbName, dbUser, ownerId: req.user.id, siteId: site.id });
    }

    // 2. download WordPress core (a placeholder docroot may already have
    //    index.html etc. - --force overwrites collisions only)
    let r = await wp(site, 'core download --force', { timeout: 600_000 });
    if (!r.ok && !isWp(site)) throw new Error(`Downloading WordPress failed: ${r.error}`);

    // 3. wp-config.php
    r = await wp(site,
      `config create --dbname=${shq(dbName)} --dbuser=${shq(dbUser)} --dbpass=${shq(dbPassword)} ` +
      '--dbhost=localhost --force', { timeout: 120_000 });
    if (!r.ok) throw new Error(`Creating wp-config.php failed: ${r.error}`);

    // 4. run the installer
    const url = `${site.ssl ? 'https' : 'http'}://${site.domain}`;
    r = await wp(site,
      `core install --url=${shq(url)} --title=${shq(title)} --admin_user=${shq(adminUser)} ` +
      `--admin_password=${shq(adminPassword)} --admin_email=${shq(adminEmail)} --skip-email`,
      { timeout: 300_000 });
    if (!r.ok) throw new Error(`WordPress install failed: ${r.error}`);

    await harden(site);
    res.json({
      ok: true,
      url,
      adminUser,
      adminPassword,
      db: { name: dbName, user: dbUser, password: dbPassword }
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* ------------------------------------------------------------------ */
/* Updates & plugin/theme actions                                      */
/* ------------------------------------------------------------------ */
router.post('/:id/core-update', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }

  const r1 = await wp(site, 'core update', { timeout: 600_000 });
  if (!r1.ok) return res.json({ ok: false, output: r1.error || r1.stderr });
  const r2 = await wp(site, 'core update-db', { timeout: 300_000 });
  await harden(site);
  res.json({ ok: r2.ok, output: (r1.stdout + r1.stderr + '\n' + r2.stdout + r2.stderr).trim(), dbUpdate: r2.ok });
});

const PLUGIN_ACTIONS = ['activate', 'deactivate', 'update', 'delete', 'auto-on', 'auto-off'];
const THEME_ACTIONS = ['activate', 'update', 'delete', 'auto-on', 'auto-off'];

router.post('/:id/plugin/:slug', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  const slug = req.params.slug;
  const action = String((req.body || {}).action || '');
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: 'Invalid plugin slug' });
  if (!PLUGIN_ACTIONS.includes(action)) return res.status(400).json({ error: 'Invalid action' });
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }

  const cmd = action === 'auto-on' ? 'auto-updates enable'
    : action === 'auto-off' ? 'auto-updates disable'
    : action;
  const r = await wp(site, `plugin ${cmd} ${slug}`, { timeout: 300_000 });
  await harden(site);
  res.json({ ok: r.ok, output: (r.stdout + r.stderr).trim() || (r.ok ? 'Done' : r.error) });
});

router.post('/:id/theme/:slug', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  const slug = req.params.slug;
  const action = String((req.body || {}).action || '');
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: 'Invalid theme slug' });
  if (!THEME_ACTIONS.includes(action)) return res.status(400).json({ error: 'Invalid action' });
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }

  const r = await wp(site, `theme ${action} ${slug}`, { timeout: 300_000 });
  await harden(site);
  res.json({ ok: r.ok, output: (r.stdout + r.stderr).trim() || (r.ok ? 'Done' : r.error) });
});

/* ------------------------------------------------------------------ */
/* Settings: WP_DEBUG, auto-updates, admin password                    */
/* ------------------------------------------------------------------ */
router.post('/:id/settings', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }

  const b = req.body || {};
  const outputs = [];
  const fail = (out) => res.status(500).json({ error: out, outputs });

  if (b.debug !== undefined) {
    const r = await wp(site, `config set WP_DEBUG ${b.debug ? 'true' : 'false'} --raw`);
    if (!r.ok) return fail(`WP_DEBUG: ${r.error}`);
    outputs.push('WP_DEBUG updated');
  }
  if (b.coreAuto !== undefined) {
    // true / minor / false - 'minor' must be quoted (no --raw)
    const val = b.coreAuto === 'all' ? 'true --raw'
      : b.coreAuto === 'off' ? 'false --raw'
      : 'minor';
    const r = await wp(site, `config set WP_AUTO_UPDATE_CORE ${val}`);
    if (!r.ok) return fail(`Core auto-updates: ${r.error}`);
    outputs.push('Core auto-updates updated');
  }
  await harden(site);
  res.json({ ok: true, outputs });
});

router.post('/:id/admin-password', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  const b = req.body || {};
  const username = String(b.username || '');
  const password = String(b.password || '');
  if (!USER_RE.test(username)) return res.status(400).json({ error: 'Invalid username' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }

  const r = await wp(site, `user update ${username} --user_pass=${shq(password)}`);
  res.json({ ok: r.ok, output: (r.stdout + r.stderr).trim() || (r.ok ? 'Password changed' : r.error) });
});

/* ------------------------------------------------------------------ */
/* Maintenance lock                                                    */
/* ------------------------------------------------------------------ */

/* WordPress writes .maintenance in the docroot while it installs or
 * updates something, and serves a "Scheduled Maintenance" page with HTTP
 * 503 to everybody until it is removed.
 *
 * The file is normally removed again when the work finishes - but if the
 * request doing the work dies first (an out-of-memory fatal while
 * unpacking a plugin, say), nothing removes it. The site then answers 503
 * to every visitor, and the only symptom in the logs is the fatal from the
 * update that came before. This has taken the shop down twice, so the panel
 * reports the file and can clear it.
 *
 * WordPress only honours the file for ten minutes after it was written, so
 * the "stale" flag is about a lock that is still live rather than one that
 * is about to lapse. */
function maintenanceState(site) {
  const file = path.join(wpRoot(site), '.maintenance');
  try {
    const st = fs.statSync(file);
    const age = Math.max(0, Math.round((Date.now() - st.mtimeMs) / 1000));
    return { present: true, ageSeconds: age, live: age < 600 };
  } catch {
    return { present: false, ageSeconds: 0, live: false };
  }
}

router.post('/:id/maintenance', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed on this site' });
  const file = path.join(wpRoot(site), '.maintenance');
  const before = maintenanceState(site);
  if (!before.present) return res.json({ ok: true, removed: false, message: 'No maintenance lock is set' });
  try {
    await fs.promises.rm(file, { force: true });
  } catch (e) {
    return res.status(500).json({ error: `Could not remove the lock: ${e.message}` });
  }
  res.json({ ok: true, removed: true, wasAgeSeconds: before.ageSeconds });
});

/* ------------------------------------------------------------------ */
/* Cache                                                               */
/* ------------------------------------------------------------------ */

/* The LiteSpeed Cache plugin's object cache can live in Redis, and its own
 * flush is a FLUSHDB - the whole database, every site on it. Two WordPress
 * sites sharing one Redis would then lose each other's cache every time
 * either was purged from the panel.
 *
 * LSCWP builds its keys as the last five characters of the md5 of its own
 * object-cache class file, then the group, then the key. That class file
 * sits in each site's own plugins directory, so two sites have two
 * different prefixes - which is what makes it a usable boundary. Deleting
 * only the keys with this site's prefix purges this site and leaves the
 * others alone.
 */
const LSCWP_OC_CLASS = 'wp-content/plugins/litespeed-cache/src/object-cache-wp.cls.php';
/* The files the plugin generates in the docroot. All of them are rebuilt
 * on demand, so removing them is safe. The debug log is not - someone
 * looking into a cache problem wants it. */
const LSCWP_CACHE_DIRS = ['ccss', 'ucss', 'css', 'js', 'cloud', 'vpi', 'page', 'cache'];
const REDIS_CLI = '/usr/bin/redis-cli';

/* One option value, straight from the site's own database. */
async function dbOption(site, prefix, dbName, name) {
  if (!dbName) return null;
  const m = config.mysql;
  const c = await mysql.createConnection({
    ...(m.socketPath
      ? { socketPath: m.socketPath, user: m.user, password: m.password }
      : { host: m.host, port: m.port, user: m.user, password: m.password }),
    database: dbName,
    connectTimeout: 5000
  });
  try {
    const [r] = await c.query(
      'SELECT option_value FROM ?? WHERE option_name = ? LIMIT 1',
      [`${prefix}options`, name]
    );
    return r && r[0] ? r[0].option_value : null;
  } catch { return null; }
  finally { await c.end().catch(() => {}); }
}

/**
 * The prefix LiteSpeed Cache puts on every object-cache key.
 *
 * The plugin does `define('LSOC_PREFIX', substr(md5(__FILE__), -5))` - the
 * last five characters of the md5 of its own class file. Returns null when
 * the plugin is not installed, which is how the caller knows the prefix
 * cannot be relied on.
 */
function lscwpKeyPrefix(site) {
  const file = path.join(wpRoot(site), LSCWP_OC_CLASS);
  let real;
  try { real = fs.realpathSync(file); } catch { return null; }
  return crypto.createHash('md5').update(real).digest('hex').slice(-5);
}

/* Where this site's object cache lives, and the prefix its keys carry. */
async function objectCacheConf(site) {
  const cfg = fsReadConfig(site);
  if (!cfg.dbName) return null;
  const kind = await dbOption(site, cfg.prefix, cfg.dbName, 'litespeed.conf.object-kind');
  if (!kind) return null;   // the plugin is not using an external store
  const host = (await dbOption(site, cfg.prefix, cfg.dbName, 'litespeed.conf.object-host')) || '127.0.0.1';
  const port = (await dbOption(site, cfg.prefix, cfg.dbName, 'litespeed.conf.object-port')) || '6379';
  const db = (await dbOption(site, cfg.prefix, cfg.dbName, 'litespeed.conf.object-db_id')) || '0';
  return {
    driver: String(kind) === '1' ? 'redis' : 'memcached',
    host, port, db: String(db),
    keyPrefix: lscwpKeyPrefix(site)
  };
}

function redisCmd(conf, extra) {
  return run(`${REDIS_CLI} -h ${shq(conf.host)} -p ${shq(conf.port)} -n ${shq(conf.db)} ${extra}`);
}

/* Count, and delete, the keys matching a pattern. One round trip and one
 * atomic operation each, rather than scanning and deleting in the shell. */
const LUA_COUNT = "local c=0 for _,k in ipairs(redis.call('keys',ARGV[1])) do c=c+1 end return c";
const LUA_DEL = "local c=0 for _,k in ipairs(redis.call('keys',ARGV[1])) do redis.call('del',k) c=c+1 end return c";

async function redisCount(conf, pattern) {
  if (!fs.existsSync(REDIS_CLI)) return null;
  const r = await redisCmd(conf, `eval ${shq(LUA_COUNT)} 0 ${shq(pattern)}`);
  const n = Number((r.stdout || '').trim());
  return Number.isInteger(n) ? n : null;
}

async function redisDel(conf, pattern) {
  if (!fs.existsSync(REDIS_CLI)) return null;
  const r = await redisCmd(conf, `eval ${shq(LUA_DEL)} 0 ${shq(pattern)}`);
  const n = Number((r.stdout || '').trim());
  return Number.isInteger(n) ? n : null;
}

/* How much a directory holds, without walking into it. */
async function dirSize(dir) {
  let files = 0;
  let bytes = 0;
  const walk = async (d, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p, depth + 1);
      else {
        files++;
        try { bytes += (await fs.promises.stat(p)).size; } catch { /* raced away */ }
      }
    }
  };
  await walk(dir, 0);
  return { files, bytes };
}

/**
 * What is cached for this site, and what is shared with other sites.
 *
 * The object cache is the one that bites: a stale copy of a user record
 * there keeps a password change from taking effect, because WordPress
 * compares against the cached hash rather than the one in the database.
 */
async function cacheReport(site) {
  const out = {
    domain: site.domain,
    backend: site.backend,
    objectCache: null,
    lscwp: null,
    server: null,
    shared: []
  };

  const conf = await objectCacheConf(site);
  if (conf) {
    const keys = conf.driver === 'redis' && conf.keyPrefix
      ? await redisCount(conf, `${conf.keyPrefix}*`)
      : null;
    out.objectCache = {
      driver: conf.driver,
      host: conf.host,
      port: conf.port,
      db: conf.db,
      keyPrefix: conf.keyPrefix,
      keys
    };
    /* Anyone else on the same store. Their cache is not this site's to
     * clear, so the panel has to know before it does. */
    for (const other of db.all('sites')) {
      if (other.id === site.id || !isWp(other)) continue;
      const oc = await objectCacheConf(other);
      if (oc && oc.driver === conf.driver && oc.host === conf.host
          && oc.port === conf.port && oc.db === conf.db) {
        out.shared.push({ id: other.id, domain: other.domain });
      }
    }
  }

  const dir = path.join(wpRoot(site), 'wp-content', 'litespeed');
  if (fs.existsSync(dir)) {
    const d = await dirSize(dir);
    out.lscwp = { dir, files: d.files, bytes: d.bytes };
  }

  /* The server-level page cache belongs to OpenLiteSpeed, and every site
   * it serves shares it. */
  const serverCache = path.join(config.openlitespeed.root, 'cachedata');
  if (fs.existsSync(serverCache)) {
    const d = await dirSize(serverCache);
    out.server = { dir: serverCache, files: d.files, bytes: d.bytes, shared: true };
  }

  return out;
}

router.get('/:id/cache', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.json({ error: 'WordPress is not installed on this site' });
  try { res.json(await cacheReport(site)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

/**
 * Purge the caches for a site.
 *
 * scope=site  - only what belongs to this site. The object cache is
 *               trimmed to this site's own keys, the transients are dropped
 *               and the generated files in the docroot are removed. Other
 *               sites on the same Redis are untouched.
 * scope=all   - everything, including the server-level page cache, which
 *               every OpenLiteSpeed site shares, and the whole object
 *               cache store.
 */
router.post('/:id/cache', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed on this site' });

  const scope = (req.body || {}).scope === 'all' ? 'all' : 'site';
  const report = await cacheReport(site);
  const done = [];
  const notes = [];

  try { await ensureWpCli(); }
  catch (e) { return res.status(500).json({ error: e.message }); }

  /* 1. the object cache */
  if (report.objectCache) {
    const oc = report.objectCache;
    if (oc.driver === 'redis' && oc.keyPrefix) {
      const n = await redisDel({ driver: oc.driver, host: oc.host, port: oc.port, db: oc.db },
        `${oc.keyPrefix}*`);
      if (n === null) {
        notes.push('redis-cli is not available, so the object cache was left alone');
      } else {
        done.push(`object cache: ${n} of this site's key(s) removed`);
        if (report.shared.length) {
          notes.push(`the object cache is shared with ${report.shared.map((s) => s.domain).join(', ')} - only this site's keys were removed`);
        }
      }
    } else {
      const r = await wp(site, 'cache flush');
      done.push(r.ok ? 'object cache flushed' : `object cache flush failed: ${r.error}`);
      if (report.shared.length) {
        notes.push(`the object cache is shared with ${report.shared.map((s) => s.domain).join(', ')} - the flush cleared them too`);
      }
    }
  }

  /* 2. the transients */
  const t = await wp(site, 'transient delete --all');
  done.push(t.ok ? 'transients deleted' : `transients: ${(t.error || '').trim() || 'not deleted'}`);

  /* 3. the files the plugin generated in the docroot */
  if (report.lscwp) {
    let n = 0;
    for (const d of LSCWP_CACHE_DIRS) {
      const p = path.join(report.lscwp.dir, d);
      let entries;
      try { entries = await fs.promises.readdir(p); } catch { continue; }
      for (const e of entries) {
        await fs.promises.rm(path.join(p, e), { recursive: true, force: true });
        n++;
      }
    }
    done.push(n ? `${n} generated cache file(s) removed` : 'no generated cache files to remove');
  }

  /* 4. the page cache, which the server holds and every site shares */
  if (scope === 'all') {
    const purge = await wp(site, 'litespeed-purge all');
    if (purge.ok) {
      done.push('page cache purged');
      if (report.shared.length) {
        notes.push(`the shared object cache was flushed as well, so ${report.shared.map((s) => s.domain).join(', ')} lost theirs too`);
      }
    } else {
      done.push(`page cache purge failed: ${(purge.error || '').trim()}`);
    }
  } else if (report.server) {
    notes.push('the page cache is shared by every OpenLiteSpeed site and was left alone - choose "everything" to clear it');
  }

  res.json({ ok: true, scope, done, notes, report: await cacheReport(site) });
});

/* ------------------------- WordPress backups ------------------------- */

/* One archive per backup: files/, databases/*.sql and a manifest that
 * names the site it belongs to - so a restore can refuse an archive
 * from a different site before touching anything. Kept beside the
 * panel's own backups but in their own tree: the backup module parses
 * its file names strictly and a WordPress archive is not one of them. */
const wpBackupDir = (site) => path.join(config.dataDir, 'wp-backups', site.domain);

/** Backup file names: a timestamp (optionally pre-restore prefixed).
 *  The pattern admits no separators, so a name can never traverse out
 *  of the site's directory. */
function validBackupName(name) {
  return /^(pre-restore-)?[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9-]+Z\.tar\.gz$/.test(String(name || ''));
}

/** The database a WordPress site uses, straight from its config. */
function parseDbName(text) {
  const m = String(text || '').match(/define\s*\(\s*['"]DB_NAME['"]\s*,\s*['"]([^'"]+)['"]\s*\)/);
  return m ? m[1] : null;
}

/** The manifest inside an archive must declare this exact site - a
 *  restore of another site's archive onto this one would be silent
 *  data loss. */
function validManifest(m, domain) {
  return !!m && m.format === 'letzcontrol-wp-backup' && m.domain === domain && Array.isArray(m.databases);
}

async function mysqlConn() {
  const m = config.mysql;
  return mysql.createConnection(
    m.socketPath
      ? { socketPath: m.socketPath, user: m.user, password: m.password }
      : { host: m.host, port: m.port, user: m.user, password: m.password }
  );
}

/** Build one archive for a site: files first, then a dump of every
 *  database the site uses - wp-config's DB_NAME when it is readable
 *  (the authoritative source), plus anything linked to the site. */
async function createWpBackup(site) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = wpBackupDir(site);
  const name = `${stamp}.tar.gz`;
  const out = path.join(dir, name);
  const stage = path.join(dir, `.stage-${stamp}`);
  await fsp.mkdir(stage, { recursive: true });
  try {
    await fsp.mkdir(path.join(stage, 'files'), { recursive: true });
    await fsp.mkdir(path.join(stage, 'databases'), { recursive: true });

    const cp = await run(`cp -a ${shq(site.docroot)}/. ${shq(path.join(stage, 'files'))}/`);
    if (!cp.ok) throw new Error(`copying the site's files failed: ${(cp.error || '').slice(0, 200)}`);

    const candidates = [];
    try {
      const cfg = await fsp.readFile(path.join(site.docroot, 'public', 'wp-config.php'), 'utf8');
      const fromCfg = parseDbName(cfg);
      if (fromCfg) candidates.push(fromCfg);
    } catch { /* unreadable config - the linked records still cover it */ }
    for (const d of siteDatabases(site)) if (!candidates.includes(d.name)) candidates.push(d.name);

    const c = await mysqlConn();
    const dumped = [];
    try {
      for (const dbName of candidates) {
        if (!NAME_RE.test(dbName)) continue;
        const [rows] = await c.query('SELECT COUNT(*) AS n FROM information_schema.schemata WHERE schema_name = ?', [dbName]);
        if (!Number(rows[0].n)) continue;
        const r = await run(`mysqldump --single-transaction --routines --triggers --no-tablespaces ${shq(dbName)} > ${shq(path.join(stage, 'databases', `${dbName}.sql`))}`);
        if (r.ok) dumped.push(dbName);
      }
    } finally {
      await c.end().catch(() => {});
    }

    const manifest = {
      format: 'letzcontrol-wp-backup',
      domain: site.domain,
      createdAt: Date.now(),
      databases: dumped,
      docroot: site.docroot
    };
    await fsp.writeFile(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2));
    const tar = await run(`tar czf ${shq(out)} -C ${shq(stage)} files databases manifest.json`);
    if (!tar.ok) throw new Error(`archiving failed: ${(tar.error || '').slice(0, 200)}`);
    const st = await fsp.stat(out);
    return { name, size: st.size, databases: dumped };
  } finally {
    await fsp.rm(stage, { recursive: true, force: true });
  }
}

/* One-click backup: the whole site (files + databases) as a unit. */
router.post('/:id/backup', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) {
    return res.status(400).json({ error: 'This site has no WordPress to back up (public/wp-load.php is missing)' });
  }
  try {
    const b = await createWpBackup(site);
    res.status(201).json({ ok: true, ...b });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

router.get('/:id/backups', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  let names = [];
  try { names = await fsp.readdir(wpBackupDir(site)); } catch { /* none yet */ }
  const backups = [];
  for (const n of names.filter(validBackupName).sort().reverse()) {
    try {
      const st = await fsp.stat(path.join(wpBackupDir(site), n));
      backups.push({ name: n, size: st.size, at: st.mtimeMs });
    } catch { /* vanished between readdir and stat */ }
  }
  res.json({ backups });
});

router.delete('/:id/backups/:name', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  const name = String(req.params.name || '');
  if (!validBackupName(name)) return res.status(400).json({ error: 'Invalid backup name' });
  const file = path.join(wpBackupDir(site), name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Backup not found' });
  await fsp.rm(file, { force: true });
  res.json({ ok: true });
});

/* One-click restore: files replaced wholesale, each archived schema
 * dropped and re-imported. A snapshot of the CURRENT state is taken
 * first, so restoring the wrong archive is never the last copy of
 * anything. The manifest must name this site. */
router.post('/:id/restore', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  const name = String((req.body || {}).name || '');
  if (!validBackupName(name)) return res.status(400).json({ error: 'Invalid backup name' });
  const archive = path.join(wpBackupDir(site), name);
  if (!fs.existsSync(archive)) return res.status(404).json({ error: 'Backup not found' });

  let snapshot = null;
  try {
    snapshot = await createWpBackup(site);
  } catch (e) {
    snapshot = { error: String(e.message || e).slice(0, 150) };
  }

  const stage = path.join(wpBackupDir(site), `.restore-${Date.now()}`);
  try {
    await fsp.mkdir(stage, { recursive: true });
    const x = await run(`tar xzf ${shq(archive)} -C ${shq(stage)}`);
    if (!x.ok) throw new Error(`extracting the archive failed: ${(x.error || '').slice(0, 200)}`);
    let manifest = null;
    try { manifest = JSON.parse(await fsp.readFile(path.join(stage, 'manifest.json'), 'utf8')); } catch { /* validated below */ }
    if (!validManifest(manifest, site.domain)) {
      throw new Error('That archive is not a backup of this site - restoring it here would replace the wrong site');
    }
    const srcFiles = path.join(stage, 'files');
    if (!fs.existsSync(srcFiles)) throw new Error('The archive carries no files directory');

    const dst = String(site.docroot || '');
    if (!dst || dst === '/') throw new Error('The site has no document root to restore into');
    await fsp.mkdir(dst, { recursive: true });
    const haveRsync = (await run('command -v rsync')).ok;
    const put = haveRsync
      ? await run(`rsync -a --delete ${shq(`${srcFiles}/`)} ${shq(`${dst}/`)}`)
      : await run(`find ${shq(dst)} -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a ${shq(`${srcFiles}/.`)} ${shq(`${dst}/`)}`);
    if (!put.ok) throw new Error(`restoring the files failed: ${(put.error || '').slice(0, 200)}`);

    const restored = [];
    const failed = [];
    const c = await mysqlConn();
    try {
      for (const dbName of manifest.databases) {
        if (!NAME_RE.test(dbName)) { failed.push(`${dbName}: not a valid schema name`); continue; }
        const sqlFile = path.join(stage, 'databases', `${dbName}.sql`);
        if (!fs.existsSync(sqlFile)) { failed.push(`${dbName}: no dump in the archive`); continue; }
        await c.query('DROP DATABASE IF EXISTS ??', [dbName]);
        await c.query('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [dbName]);
        const r = await run(`mysql ${shq(dbName)} < ${shq(sqlFile)}`);
        if (!r.ok) { failed.push(`${dbName}: import failed: ${(r.error || '').slice(0, 150)}`); continue; }
        restored.push(dbName);
      }
    } finally {
      await c.end().catch(() => {});
    }

    res.json({ ok: true, files: true, databases: restored, failed, preRestore: snapshot });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e), preRestore: snapshot });
  } finally {
    await fsp.rm(stage, { recursive: true, force: true });
  }
});

/* --------------------------- WP-cron --------------------------------- */

/* One file per site under /etc/cron.d: the system schedule that replaces
 * WordPress's loopback cron. wp-cron.php only fires when somebody visits
 * the site, so scheduled posts and queued updates silently miss their
 * window on quiet sites - the classic "my scheduled post went out three
 * days late". A file per site (rather than a root-crontab line) keeps
 * enable/disable a single atomic create/remove that cron reads without
 * any restart. */
const wpCronFile = (site) => `/etc/cron.d/letzcontrol-wp-${site.domain.replace(/[^a-z0-9]+/g, '-')}`;

/* What is scheduled, and how WordPress's own cron is configured. */
router.get('/:id/cron', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }

  const cfg = await wp(site, 'config get WP_CRON');
  const loopbackDisabled = cfg.ok && (cfg.stdout || '').trim() === 'false';
  const systemCron = fs.existsSync(wpCronFile(site));

  const ev = await wp(site, 'cron event list --format=json');
  let events = [];
  try { events = JSON.parse(ev.stdout); } catch { /* wp-cli error leaves stdout empty */ }
  /* wp-cli's fields are hook/recurrence/next_run_gmt - filtering on
   * name/next_run matched nothing and the list always came back empty
   * ("Nothing scheduled" on a site with dozens overdue). */
  events = (Array.isArray(events) ? events : [])
    .filter((e) => e && (e.hook || e.name) && (e.next_run_gmt || e.next_run))
    .sort((a, b) => String(a.next_run_gmt || a.next_run).localeCompare(String(b.next_run_gmt || b.next_run)))
    .slice(0, 12)
    .map((e) => ({
      name: e.hook || e.name,
      schedule: e.recurrence || e.schedule || 'once',
      nextRun: e.next_run_gmt || e.next_run
    }));

  res.json({ systemCron, loopbackDisabled, events, intervalMinutes: 5, log: '/var/log/letzcontrol-wp-cron.log' });
});

/* On: WP_CRON off + a /etc/cron.d entry that runs the due events every
 * five minutes - and one real run immediately, so the response proves
 * the loop instead of assuming it. Off: the constant is deleted (its
 * absence IS WordPress's default: cron on visits) and the file goes. */
router.post('/:id/cron', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }
  const enable = !!(req.body || {}).enabled;
  const file = wpCronFile(site);

  if (enable) {
    const set = await wp(site, 'config set WP_CRON false --raw');
    if (!set.ok) {
      return res.status(500).json({ error: `Setting WP_CRON failed: ${((set.error || '') + (set.stdout || '')).slice(0, 300)}` });
    }
    const wpRootPath = path.join(site.docroot, 'public');
    await fsp.writeFile(file, [
      `# letzControl: WordPress cron for ${site.domain} - managed by the panel, do not edit`,
      `*/5 * * * * root cd ${shq(wpRootPath)} && ${WP_BIN} cron event run --due-now --allow-root --quiet >> /var/log/letzcontrol-wp-cron.log 2>&1`,
      ''
    ].join('\n'), { mode: 0o644 });
    const run1 = await wp(site, 'cron event run --due-now', { timeout: 180_000 });
    return res.json({
      ok: true,
      enabled: true,
      testRun: { ok: run1.ok, output: (((run1.stdout || '') + (run1.stderr || '')).trim() || 'Done').slice(0, 400) }
    });
  }

  const del = await wp(site, 'config delete WP_CRON');
  await fsp.rm(file, { force: true });
  res.json({ ok: true, enabled: false, loopbackRestored: del.ok });
});

/* --------------------------- activity -------------------------------- */

/* One file per site: <docroot>/wp-activity.log, JSON lines. Two writers
 * append to it - a mu-plugin (WP-internal events: logins, in-wp-admin
 * updates, user changes) and this panel (every mutating call below) -
 * and the Activity modal reads both, so "who did what to this site" has
 * one home. The path sits above the webroot (vhost root is public/), so
 * the log is never served. */
const activityFile = (site) => path.join(site.docroot, 'wp-activity.log');

async function logActivity(site, event, user, detail) {
  try {
    const file = activityFile(site);
    try {
      const st = await fsp.stat(file);
      if (st.size > 1048576) await fsp.rename(file, `${file}.1`); // one rotation, not unbounded growth
    } catch { /* first entry */ }
    await fsp.appendFile(file, `${JSON.stringify({
      at: Date.now(), event, user: String(user || ''), detail: String(detail || '').slice(0, 300), via: 'panel'
    })}\n`);
    /* Two writers: this panel (root) and the mu-plugin (www-data). The
     * file is created root-owned, and a644 one would make every PHP-side
     * append fail with EACCES - silently, since the plugin suppresses
     * errors. World-writable (it is a log, in a directory the site's
     * user owns) keeps both directions working. */
    await fsp.chmod(file, 0o666);
  } catch { /* activity must never break the operation itself */ }
}

/* The mu-plugin: WP's own events, written into the same file. The PHP
 * deliberately avoids `${` (a JS template literal would interpolate it)
 * and backticks. */
const ACTIVITY_PLUGIN_PHP = `<?php
/* LetzControl activity log - auto-generated, safe to remove (the panel
 * rewrites it when needed). Writes JSON lines to wp-activity.log, one
 * directory above the webroot, for the control panel to display. */
defined('ABSPATH') || exit;

\$letz_log = dirname(__DIR__, 3) . '/wp-activity.log';

function letz_activity(\$event, \$detail = '') {
  global \$letz_log;
  if (@filesize(\$letz_log) > 1048576) { @rename(\$letz_log, \$letz_log . '.1'); }
  \$u = wp_get_current_user();
  \$line = json_encode(array(
    'at' => (int) (microtime(true) * 1000),
    'event' => \$event,
    'user' => (\$u && \$u->exists()) ? \$u->user_login : '',
    'detail' => substr((string) \$detail, 0, 300),
    'via' => 'wp',
  ));
  @file_put_contents(\$letz_log, \$line . \"\\n\", FILE_APPEND | LOCK_EX);
}

add_action('wp_login', function (\$login) { letz_activity('login', \$login); }, 10, 1);
add_action('wp_logout', function (\$login) { letz_activity('logout', \$login); }, 10, 1);
add_action('wp_login_failed', function (\$login) { letz_activity('login_failed', \$login); }, 10, 1);
add_action('activated_plugin', function (\$p) { letz_activity('plugin_activated', \$p); });
add_action('deactivated_plugin', function (\$p) { letz_activity('plugin_deactivated', \$p); });
add_action('switch_theme', function (\$t) { letz_activity('theme_switched', \$t); });
add_action('upgrader_process_complete', function (\$up, \$extra) {
  letz_activity('updated', is_array(\$extra) && isset(\$extra['type']) ? \$extra['type'] : 'core');
}, 10, 2);
add_action('user_register', function (\$id) { letz_activity('user_registered', 'id ' . \$id); }, 10, 1);
add_action('profile_update', function (\$id) { letz_activity('user_updated', 'id ' . \$id); }, 10, 1);
`;

/** Drop the mu-plugin in place (once) so WP's own events start landing
 *  in the log the Activity modal reads. */
async function ensureActivityPlugin(site) {
  if (!isWp(site)) return;
  const dir = path.join(wpRoot(site), 'wp-content', 'mu-plugins');
  const file = path.join(dir, 'panel-activity.php');
  if (fs.existsSync(file)) return;
  try {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(file, ACTIVITY_PLUGIN_PHP, { mode: 0o644 });
  } catch { /* non-fatal: panel-side events still log */ }
}

/** Parse the JSONL activity file: garbage lines dropped, newest first,
 *  capped - the modal asks for the recent story, not an archive. */
function parseActivityLines(raw, cap = 150) {
  const events = String(raw || '').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter((e) => e && e.event);
  events.sort((a, b) => (b.at || 0) - (a.at || 0));
  return events.slice(0, cap);
}

router.get('/:id/activity', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  await ensureActivityPlugin(site);
  let raw = '';
  try { raw = await fsp.readFile(activityFile(site), 'utf8'); } catch { /* nothing yet */ }
  res.json({ events: parseActivityLines(raw) });
});

/* ---------------------------- comments -------------------------------- */

/** Map wp-cli's comment objects - field names differ across versions
 *  (comment_ID vs ID vs id, comment_author vs author, ...), the same
 *  trap as cron events: accept every naming rather than showing an
 *  empty list. */
function mapComment(c) {
  const idRaw = c.comment_ID !== undefined ? c.comment_ID : (c.ID !== undefined ? c.ID : c.id);
  const approved = String(
    c.comment_approved !== undefined ? c.comment_approved
      : (c.approved !== undefined ? c.approved : '')
  ).trim();
  const post = c.post || c.post_title
    || (c.comment_post_ID ? `#${c.comment_post_ID}` : '');
  return {
    id: Number(idRaw),
    author: String(c.comment_author || c.author_name || c.author || '(unknown)'),
    date: String(c.comment_date || c.date || ''),
    approved,
    post: String(post),
    content: String(c.comment_content || c.content || '')
  };
}

router.get('/:id/comments', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }
  /* Ask for the columns explicitly: the default list omits the content
   * entirely, and this WP returns comment_* names. */
  const r = await wp(site, 'comment list --format=json --fields=comment_ID,comment_post_ID,comment_date,comment_approved,comment_author,comment_content');
  let list = [];
  try { list = JSON.parse(r.stdout); } catch { /* empty or wp-cli noise */ }
  if (!Array.isArray(list) && !r.ok) {
    return res.status(500).json({ error: ((r.error || '') + (r.stdout || '')).slice(0, 300) || 'wp comment list failed' });
  }
  const comments = (Array.isArray(list) ? list : []).map(mapComment).filter((c) => Number.isFinite(c.id));
  const counts = { approved: 0, pending: 0, spam: 0, trash: 0 };
  for (const c of comments) {
    if (c.approved === '1') counts.approved++;
    else if (c.approved === 'spam') counts.spam++;
    else if (c.approved === 'trash') counts.trash++;
    else counts.pending++;
  }
  res.json({ comments, counts });
});

router.post('/:id/comments/:commentId', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  const commentId = String(req.params.commentId || '');
  if (!/^\d{1,10}$/.test(commentId)) return res.status(400).json({ error: 'Invalid comment id' });
  const action = String((req.body || {}).action || '');
  const ACTIONS = { approve: 'approve', unapprove: 'unapprove', hold: 'unapprove', spam: 'spam', unspam: 'unspam', trash: 'trash', untrash: 'untrash', delete: 'delete' };
  const cmd = ACTIONS[action];
  if (!cmd) return res.status(400).json({ error: 'Action must be approve, unapprove, spam, unspam, trash, untrash or delete' });
  try { await ensureWpCli(); } catch (e) { return res.status(500).json({ error: e.message }); }
  const r = await wp(site, `comment ${cmd} ${commentId}`);
  res.json({ ok: r.ok, output: ((r.stdout || '') + (r.stderr || '')).trim() || (r.ok ? 'Done' : r.error) });
});

/* ------------------------------------------------------------------ */
/* Hardening + one-click admin login                                   */
/* ------------------------------------------------------------------ */

/* Everything here is file-based so reading the state never boots
 * WordPress:
 *  - DISALLOW_FILE_EDIT / DISALLOW_FILE_MODS / FORCE_SSL_ADMIN are
 *    regex-read from wp-config (same walk as fsReadConfig);
 *  - one mu-plugin (panel-guard.php) switches XML-RPC off, emails login
 *    alerts and accepts a single-use login token from the panel, with
 *    its switches in panel-guard-config.php;
 *  - securityReview() turns all of it into red/yellow/grey findings for
 *    the Hardening card, and knownExploited() version-pins the curated
 *    advisory list. The PHP is built by string builders (not one big
 *    template literal) so a test can pin down exactly what lands on the
 *    server: no "${" that a JS literal would interpolate, no backticks,
 *    ABSPATH guard on every file. */

const GUARD_DIR = (site) => path.join(wpRoot(site), 'wp-content', 'mu-plugins');
const GUARD_PLUGIN_FILE = (site) => path.join(GUARD_DIR(site), 'panel-guard.php');
/* Config and token live in a subdirectory: WP's mu-plugin scan (and so
 * `wp plugin list`) only looks at top-level .php files, so these two are
 * never shown as must-use "plugins" with Activate buttons - while a
 * direct web request still executes them into blank output. */
const GUARD_SUBDIR = (site) => path.join(GUARD_DIR(site), 'letzguard');
const GUARD_CONFIG_FILE = (site) => path.join(GUARD_SUBDIR(site), 'config.php');
const GUARD_TOKEN_FILE = (site) => path.join(GUARD_SUBDIR(site), 'token.php');

function fsHardening(site) {
  const out = { fileEdit: false, fileMods: false, sslAdmin: false };
  const src = readConfigSrc(site);
  if (src === null) return out;
  const on = (name) => {
    const m = new RegExp(`define\\(\\s*['"]${name}['"]\\s*,\\s*(.+?)\\s*\\);`).exec(src);
    return m !== null && /^(true|1|'true'|"true")$/i.test(m[1].trim());
  };
  out.fileEdit = on('DISALLOW_FILE_EDIT');
  out.fileMods = on('DISALLOW_FILE_MODS');
  out.sslAdmin = on('FORCE_SSL_ADMIN');
  return out;
}

/* The guard's switches, read from the generated PHP (a regex over two
 * key => true/false pairs - cheaper and safer than executing anything). */
function readGuardConfig(site) {
  const out = { guard: false, blockXmlrpc: false, loginAlerts: false };
  out.guard = fs.existsSync(GUARD_PLUGIN_FILE(site));
  try {
    const src = fs.readFileSync(GUARD_CONFIG_FILE(site), 'utf8');
    const b = (name) => {
      const m = new RegExp(`'${name}'\\s*=>\\s*(true|false)`).exec(src);
      return m ? m[1] === 'true' : false;
    };
    out.blockXmlrpc = b('block_xmlrpc');
    out.loginAlerts = b('login_alerts');
  } catch { /* no config written yet: both features off */ }
  return out;
}

function guardConfigPhp(cfg) {
  return '<?php\n' +
    '/* LetzControl guard config - auto-generated, safe to remove. */\n' +
    "defined('ABSPATH') || exit;\n" +
    `return array('block_xmlrpc' => ${cfg.blockXmlrpc ? 'true' : 'false'}, ` +
    `'login_alerts' => ${cfg.loginAlerts ? 'true' : 'false'});\n`;
}

/* Only the sha256 of the token is stored: a file that leaks (a static
 * serving misconfiguration) still cannot be replayed. */
function tokenPhp(hash, expiresAt) {
  const h = String(hash || '').replace(/[^a-f0-9]/gi, '').slice(0, 64);
  const e = Number(expiresAt);
  return '<?php\n' +
    '/* LetzControl single-use login token - auto-generated, expires fast. */\n' +
    "defined('ABSPATH') || exit;\n" +
    `return array('h' => '${h}', 'e' => ${Number.isFinite(e) ? Math.floor(e) : 0});\n`;
}

const GUARD_PLUGIN_PHP = '<?php\n' +
  '/* LetzControl guard - auto-generated, safe to remove (the panel rewrites\n' +
  ' * it when its own logic changes). One-click admin login from the panel,\n' +
  ' * an XML-RPC switch and login alert emails. Switches live in\n' +
  ' * panel-guard-config.php next to this file. */\n' +
  "defined('ABSPATH') || exit;\n" +
  '\n' +
  'function letz_guard_cfg() {\n' +
  '  static $cfg = null;\n' +
  '  if ($cfg === null) {\n' +
  '    $cfg = array();\n' +
  "    $f = __DIR__ . '/letzguard/config.php';\n" +
  "    if (is_readable($f)) { $c = @include $f; if (is_array($c)) { $cfg = $c; } }\n" +
  '  }\n' +
  '  return $cfg;\n' +
  '}\n' +
  '\n' +
  '/* One-click login: the panel writes panel-sso-token.php (sha256 of the\n' +
  ' * token + expiry) and hands the raw token to the operator\'s browser.\n' +
  ' * hash_equals + single-use unlink: the file is gone before the redirect\n' +
  ' * fires, so the link works exactly once and a leaked URL dies with it. */\n' +
  'add_action(\'init\', function () {\n' +
  "  if (!isset($_GET['letz_sso']) || !is_string($_GET['letz_sso'])) { return; }\n" +
  "  $tok = __DIR__ . '/letzguard/token.php';\n" +
  '  $ok = false;\n' +
  '  if (is_readable($tok)) {\n' +
  '    $t = @include $tok;\n' +
  "    if (is_array($t) && !empty($t['h']) && isset($t['e']) && (int) $t['e'] >= time()\n" +
  "        && hash_equals((string) $t['h'], hash('sha256', $_GET['letz_sso']))) {\n" +
  '      $ok = true;\n' +
  '      @unlink($tok);\n' +
  '    }\n' +
  '  }\n' +
  '  if ($ok) {\n' +
  "    $admins = get_users(array('role' => 'administrator', 'number' => 1, 'orderby' => 'ID', 'order' => 'ASC'));\n" +
  '    if ($admins) {\n' +
  '      $uid = $admins[0]->ID;\n' +
  '      wp_set_current_user($uid);\n' +
  '      wp_set_auth_cookie($uid, false, is_ssl());\n' +
  "      if (function_exists('letz_activity')) { letz_activity('sso_login', 'panel'); }\n" +
  '      wp_safe_redirect(admin_url());\n' +
  '      exit;\n' +
  '    }\n' +
  '  }\n' +
  '  status_header(403);\n' +
  "  header('Content-Type: text/plain; charset=utf-8');\n" +
  '  echo \'LetzControl: this login link is invalid or has expired.\';\n' +
  '  exit;\n' +
  '}, 0);\n' +
  '\n' +
  '/* Hard block: with the switch on, every request to xmlrpc.php dies\n' +
  ' * here with 403 - XMLRPC_REQUEST is defined before wp-load, so init\n' +
  ' * catches every method, pingbacks and system.listMethods included.\n' +
  ' * The filter below stays as a second net. */\n' +
  'add_action(\'init\', function () {\n' +
  "  if (!empty(letz_guard_cfg()['block_xmlrpc']) && defined('XMLRPC_REQUEST')) {\n" +
  '    status_header(403);\n' +
  "    header('Content-Type: text/plain; charset=utf-8');\n" +
  "    echo 'XML-RPC is disabled on this site (LetzControl).';\n" +
  '    exit;\n' +
  '  }\n' +
  '}, 0);\n' +
  '\n' +
  '/* Second net: XML-RPC off via WP\'s own switch (covers authenticated\n' +
  ' * methods even if the init block above is ever bypassed). */\n' +
  'add_filter(\'xmlrpc_enabled\', function ($enabled) {\n' +
  "  return !empty(letz_guard_cfg()['block_xmlrpc']) ? false : $enabled;\n" +
  '});\n' +
  '\n' +
  '/* Login alerts: one email to the site admin per successful login, and\n' +
  ' * per burst of failures (10 min lock per username, so a brute-force\n' +
  ' * cannot turn into a mail flood). */\n' +
  'add_action(\'wp_login\', function ($login) {\n' +
  "  if (empty(letz_guard_cfg()['login_alerts'])) { return; }\n" +
  "  $host = parse_url(get_site_url(), PHP_URL_HOST);\n" +
  "  wp_mail(get_option('admin_email'), '[LetzControl] Login to ' . $host,\n" +
  "    'A login succeeded on ' . get_site_url() . ' as \"' . $login . '\" at '\n" +
  "    . gmdate('Y-m-d H:i:s') . \" UTC.\\nIf this was not you, change that password now.\");\n" +
  '}, 10, 1);\n' +
  '\n' +
  'add_action(\'wp_login_failed\', function ($login) {\n' +
  "  if (empty(letz_guard_cfg()['login_alerts'])) { return; }\n" +
  "  $lock = 'letz_alert_' . md5($login);\n" +
  '  if (get_transient($lock)) { return; }\n' +
  '  set_transient($lock, 1, 600);\n' +
  "  $host = parse_url(get_site_url(), PHP_URL_HOST);\n" +
  "  wp_mail(get_option('admin_email'), '[LetzControl] Failed login to ' . $host,\n" +
  "    'A login failed for \"' . $login . '\" on ' . get_site_url() . ' at '\n" +
  "    . gmdate('Y-m-d H:i:s') . \" UTC.\\nRepeat failures are only mailed once every 10 minutes.\");\n" +
  '}, 10, 1);\n';

/** Write/refresh the mu-plugin. Compared before writing: this function
 *  runs on every sso/harden call and a pointless rewrite would race a
 *  request that is including the file. */
async function ensureGuardPlugin(site) {
  if (!isWp(site)) return false;
  try {
    await fsp.mkdir(GUARD_SUBDIR(site), { recursive: true }); // creates mu-plugins/letzguard
    const file = GUARD_PLUGIN_FILE(site);
    let cur = null;
    try { cur = await fsp.readFile(file, 'utf8'); } catch { /* new */ }
    if (cur !== GUARD_PLUGIN_PHP) {
      await fsp.writeFile(file, GUARD_PLUGIN_PHP, { mode: 0o644 });
    }
    return true;
  } catch { return false; }
}

/** A token nobody used must not linger after it expires: the next mint
 *  overwrites it anyway, but in between it sits in the mu-plugin
 *  directory looking like a plugin. Cheap to check, so every harden
 *  read sweeps it. */
async function gcGuard(site) {
  try {
    const file = GUARD_TOKEN_FILE(site);
    const src = await fsp.readFile(file, 'utf8');
    const m = /'e'\s*=>\s*(\d+)/.exec(src);
    if (!m || Number(m[1]) < Math.floor(Date.now() / 1000)) {
      await fsp.rm(file, { force: true });
    }
  } catch { /* no token file */ }
}

/* ---------------- security review (pure) ---------------- */

/* Curated, version-pinned advisories: historically exploited plugins
 * whose fix is a version bump. Not a live scanner - the UI says so. */
const PLUGIN_ADVISORIES = [
  {
    slug: 'wp-file-manager',
    below: '6.9',
    title: 'unauthenticated remote code execution (CVE-2020-25213), fixed in 6.9'
  }
];

/* Numeric dot-wise compare: "10.0.0" must outrank "6.9" - a string
 * compare gets that backwards, and a plugin at 10.x would look ancient. */
function verLt(a, b) {
  const pa = String(a || '0').split(/[^\d]+/).filter(Boolean).map(Number);
  const pb = String(b || '0').split(/[^\d]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}

function knownExploited(plugins) {
  const out = [];
  for (const p of Array.isArray(plugins) ? plugins : []) {
    for (const a of PLUGIN_ADVISORIES) {
      if (p.slug === a.slug && p.version && verLt(p.version, a.below)) {
        out.push({
          slug: p.slug,
          version: p.version,
          title: a.title,
          active: String(p.status || '').toLowerCase() === 'active'
        });
      }
    }
  }
  return out;
}

/* The checklist behind the Hardening card. Every input is optional -
 * an unknown piece (plugins not loaded) simply contributes no finding
 * instead of a wrong one. */
function securityReview(s) {
  const out = [];
  const add = (level, code, label) => out.push({ level, code, label });

  if (s.fileEdit) add('red', 'fileEdit',
    'The built-in file editor is on - anyone in wp-admin can edit theme and plugin PHP.');
  for (const e of knownExploited(s.plugins)) {
    add('red', 'exploited',
      `Known-exploited plugin: ${e.slug} ${e.version} - ${e.title}${e.active ? '' : ' (inactive, but on disk)'}`);
  }
  if (Array.isArray(s.admins) && s.admins.includes('admin')) {
    add('yellow', 'defaultAdmin', 'An administrator still uses the default username "admin".');
  }
  if (s.debug) add('yellow', 'debug', 'WP_DEBUG is on - errors are shown to visitors.');
  if (!s.blockXmlrpc) add('yellow', 'xmlrpc', 'XML-RPC is open - brute-force and amplification attacks use it.');
  if (!s.loginAlerts) add('yellow', 'alerts', 'Login alerts are off - nobody is emailed when someone signs in.');
  if (s.https && !s.sslAdmin) add('yellow', 'sslAdmin', 'FORCE_SSL_ADMIN is not set - wp-admin will not insist on HTTPS.');
  if (s.coreUpdate) add('yellow', 'core', 'A WordPress core update is pending.');
  if (Array.isArray(s.plugins)) {
    const upd = s.plugins.filter((p) => p.hasUpdate).length;
    /* must-use and drop-in plugins are loaded unconditionally - only
     * plain plugins with status != active are genuinely dormant. */
    const off = s.plugins.filter((p) => {
      const st = String(p.status || '').toLowerCase();
      return st !== 'active' && st !== 'must-use' && st !== 'dropin';
    }).length;
    if (upd) add('yellow', 'pluginUpdates', `${upd} plugin(s) have updates available - security fixes ship through updates.`);
    if (off) add('gray', 'inactive', `${off} inactive plugin(s) still on disk.`);
  }
  if (s.coreAuto === 'off') add('gray', 'coreAuto', 'Core auto-updates are off.');
  if (!s.fileMods) add('gray', 'fileMods', 'DISALLOW_FILE_MODS is not set - plugins can still be installed and edited from wp-admin.');
  return out;
}

router.get('/:id/harden', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });

  const cfg = fsReadConfig(site);
  const hard = fsHardening(site);
  const guard = readGuardConfig(site);
  await gcGuard(site); // sweep an expired, never-used login token

  /* Plugins and the core-update flag come from the status cache when it
   * is warm - the manager page fetches status first, so this is a file
   * read instead of a second wp-cli boot. Cold (a direct API call), it
   * boots once. */
  const hit = statusCache.get(site.id);
  let st = hit && Date.now() - hit.t < STATUS_TTL ? hit.json : null;
  if (!st) {
    try {
      await ensureWpCli();
      st = await buildStatus(site, false);
    } catch { st = null; }
  }

  const dbi = await part(dbInfo(site, cfg.prefix, cfg.dbName), { siteurl: null, admins: [] });
  const https = String(dbi.siteurl || '').startsWith('https://');

  res.json({
    ok: true,
    fileEdit: hard.fileEdit,
    fileMods: hard.fileMods,
    sslAdmin: hard.sslAdmin,
    debug: cfg.debug,
    coreAuto: cfg.coreAuto,
    blockXmlrpc: guard.blockXmlrpc,
    loginAlerts: guard.loginAlerts,
    guardInstalled: guard.guard,
    review: securityReview({
      fileEdit: hard.fileEdit,
      fileMods: hard.fileMods,
      sslAdmin: hard.sslAdmin,
      debug: cfg.debug,
      coreAuto: cfg.coreAuto,
      blockXmlrpc: guard.blockXmlrpc,
      loginAlerts: guard.loginAlerts,
      admins: dbi.admins,
      coreUpdate: st ? !!st.coreUpdate : null,
      plugins: st && Array.isArray(st.plugins) ? st.plugins : null,
      https
    })
  });
});

router.post('/:id/harden', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });
  const b = req.body || {};
  const outputs = [];
  const fail = (error) => res.status(500).json({ error, outputs });

  try { await ensureWpCli(); } catch (e) { return fail(e.message); }

  /* wp-config constants: only touch the ones whose value actually
   * changes - `config delete` on a constant that is not there is not a
   * no-op, and a re-sent form should not fail for it. */
  const now = fsHardening(site);
  const CONSTS = [
    ['fileEdit', 'DISALLOW_FILE_EDIT'],
    ['fileMods', 'DISALLOW_FILE_MODS'],
    ['sslAdmin', 'FORCE_SSL_ADMIN']
  ];
  for (const [key, name] of CONSTS) {
    if (b[key] === undefined || !!now[key] === !!b[key]) continue;
    const r = b[key]
      ? await wp(site, `config set ${name} true --raw`)
      : await wp(site, `config delete ${name}`);
    if (!r.ok) return fail(`${name}: ${r.error}`);
    outputs.push(`${name} ${b[key] ? 'set' : 'removed'}`);
  }

  /* Guard switches (XML-RPC, login alerts) live in the generated config
   * file - no WordPress boot, written atomically enough for a mu-plugin
   * that reads it once per request. */
  if (b.blockXmlrpc !== undefined || b.loginAlerts !== undefined) {
    const cur = readGuardConfig(site);
    const next = {
      blockXmlrpc: b.blockXmlrpc === undefined ? cur.blockXmlrpc : !!b.blockXmlrpc,
      loginAlerts: b.loginAlerts === undefined ? cur.loginAlerts : !!b.loginAlerts
    };
    if (!(await ensureGuardPlugin(site))) return fail('Could not write the guard mu-plugin');
    try {
      await fsp.writeFile(GUARD_CONFIG_FILE(site), guardConfigPhp(next), { mode: 0o644 });
    } catch (e) { return fail(`Could not write the guard config: ${e.message}`); }
    outputs.push('Guard config saved');
  }

  await harden(site); // www-data owns everything it now has to read/unlink
  await gcGuard(site);
  res.json({ ok: true, outputs });
});

/* One-click wp-admin login: mint a single-use token (5 minutes, sha256
 * on disk, unlinked by the mu-plugin on first use) and hand the browser
 * a URL that logs the first administrator in and lands in wp-admin. */
router.post('/:id/sso', async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return;
  if (!isWp(site)) return res.status(400).json({ error: 'WordPress is not installed' });

  if (!(await ensureGuardPlugin(site))) {
    return res.status(500).json({ error: 'Could not write the guard mu-plugin' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  const exp = Math.floor(Date.now() / 1000) + 300;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  try {
    await fsp.writeFile(GUARD_TOKEN_FILE(site), tokenPhp(hash, exp), { mode: 0o644 });
  } catch (e) {
    return res.status(500).json({ error: `Could not write the login token: ${e.message}` });
  }
  /* The mu-plugin runs as www-data and must be able to read the token
   * file and unlink it (which needs a www-data-owned directory), so the
   * whole docroot goes back under www-data - same as every other write. */
  await harden(site);
  res.json({
    ok: true,
    url: `https://${site.domain}/wp-admin/?letz_sso=${token}`,
    expiresInSeconds: 300
  });
});

module.exports = { router, wp, ensureWpCli, isWp, validBackupName, parseDbName, validManifest, wpCronFile, parseActivityLines, mapComment, guardConfigPhp, tokenPhp, securityReview, knownExploited, verLt, GUARD_PLUGIN_PHP };
