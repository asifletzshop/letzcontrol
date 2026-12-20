'use strict';
/**
 * Backup & restore - to local disk, to FTP, or both, as chosen per run.
 *
 * One archive format for everything, so a restore never has to care where the
 * file came from:
 *
 *   letzcontrol-<scope>-<ISO stamp>.tar.gz
 *     manifest.json          format, scope, docroots, database names
 *     panel/config.json      the panel's own configuration
 *     panel/data/...         db.json, exports, previews - everything except
 *                            data/backups and data/update-src (the archive is
 *                            written INSIDE data/backups; including it would
 *                            nest every previous backup into the next one,
 *                            which is how the disk once filled to 100%)
 *     sites/<domain>/...     each website document root, copied with its
 *                            ownership intact (cp -a), keyed by domain so two
 *                            sites whose docroots both end in /public cannot
 *                            collide in the archive
 *     databases/<name>.sql   one mysqldump per panel database
 *
 * Scopes: full = all three parts; panel / sites / databases = one part each.
 * The manifest always travels, so even a sites-only archive says what it is.
 *
 * Restore is deliberately paranoid:
 *   - only files whose names match the backup pattern are accepted (no
 *     traversal, no arbitrary paths in, no arbitrary paths out),
 *   - the manifest is validated: domains must be domains, paths must be
 *     absolute, inside the sites root, and free of "..",
 *   - the archive is verified with tar tzf before anything is touched,
 *   - the current config.json and db.json are copied aside first,
 *   - website files are swapped in place (the previous tree is renamed to
 *     <docroot>.pre-restore-<stamp>, never deleted),
 *   - restoring panel data restarts the panel, because db.json lives in
 *     memory and would otherwise be overwritten by the running process.
 */
const express = require('express');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const config = require('../config');
const db = require('./db');
const { requireAdmin } = require('./auth');
const { run } = require('./exec');
const { Job, guard, stream } = require('./job');
const { FtpClient } = require('./ftp');

const router = express.Router();
const INSTALL_DIR = path.join(__dirname, '..');

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const DBNAME_RE = /^[a-z0-9_]{1,64}$/;
const SCOPES = ['full', 'panel', 'sites', 'databases'];
const BACKUP_NAME_RE = /^letzcontrol-(full|panel|sites|databases|pre-restore)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.tar\.gz$/;

/** All long operations - create, restore, push, pull - share one job, exactly
 *  like the Setup Wizard and Updates: one machine, one guard, one log. */
let job = new Job();

const backupsDir = () => path.join(config.dataDir, 'backups');
const stagingRoot = () => path.join(config.dataDir, 'backup-staging');

const fmtBytes = (n) => {
  if (!n && n !== 0) return '-';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
};

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-');

/* ------------------------------- settings ------------------------------ */

function backupSettings() {
  const b = config.backup || {};
  return {
    keep: Number(b.keep) > 0 ? Math.min(Number(b.keep), 500) : 10,
    ftp: {
      host: '', port: 21, user: '', pass: '', dir: '/', secure: false,
      ...(b.ftp || {})
    }
  };
}

/** Persist backup settings into config.json (atomic write, like the port
 *  change in panelsettings) and mirror them into the live config object. */
async function saveSettings({ keep, ftp }) {
  const file = path.join(INSTALL_DIR, 'config.json');
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  const next = { ...cur };
  const merged = backupSettings();
  if (ftp && typeof ftp === 'object') {
    merged.ftp = {
      ...merged.ftp,
      host: String(ftp.host || '').trim(),
      port: Number(ftp.port) || 21,
      user: String(ftp.user || ''),
      dir: String(ftp.dir || '/').trim() || '/',
      secure: !!ftp.secure
    };
    /* An empty password field means "keep the stored one" - the form cannot
     * echo a saved password back without writing it into the page. */
    if (ftp.pass !== undefined && ftp.pass !== '') merged.ftp.pass = String(ftp.pass);
  }
  if (typeof keep === 'number' && Number.isFinite(keep) && keep >= 1) {
    merged.keep = Math.min(Math.floor(keep), 500);
  }
  const backup = { keep: merged.keep };
  if (merged.ftp.host) backup.ftp = merged.ftp;
  next.backup = backup;
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, file);
  config.backup = backup;
  return backup;
}

const ftpConf = () => {
  const f = backupSettings().ftp;
  return f.host ? f : null;
};

async function withFtp(fn) {
  const f = ftpConf();
  if (!f) throw new Error('FTP is not configured - set it in the FTP destination card first');
  const c = new FtpClient(f);
  try {
    await c.connect();
    return await fn(c);
  } finally {
    await c.close().catch(() => {});
  }
}

/* ------------------------------ file names ----------------------------- */

/** Parse a backup file name into { name, label, scope, createdAt}, or null
 *  when it is not one of ours. This is the ONLY gate for restore, delete,
 *  push and pull - anything that does not match is refused before it is
 *  touched, which is what keeps "../.." or an absolute path out. */
function parseName(name) {
  const m = BACKUP_NAME_RE.exec(String(name || ''));
  if (!m) return null;
  const label = m[1];
  const inner = name.slice('letzcontrol-'.length, -'.tar.gz'.length);
  const dm = inner.match(/^(?:pre-restore|full|panel|sites|databases)-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/);
  const createdAt = dm
    ? Date.parse(`${dm[1]}T${dm[2]}:${dm[3]}:${dm[4]}.${dm[5]}Z`)
    : NaN;
  return { name, label, scope: label === 'pre-restore' ? 'panel' : label, createdAt: Number.isFinite(createdAt) ? createdAt : 0 };
}

async function listLocal() {
  const names = await fsp.readdir(backupsDir()).catch(() => []);
  return names
    .map(parseName)
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Keep only the newest `keep` of our archives. Pre-update backups made by
 *  the updater are a different name pattern and are pruned by that code. */
async function pruneLocal(keep) {
  const all = await listLocal();
  const drop = all.slice(keep || backupSettings().keep);
  for (const f of drop) {
    await fsp.rm(path.join(backupsDir(), f.name), { force: true }).catch(() => {});
  }
  return drop.map((f) => f.name);
}

async function withSizes(files) {
  const dir = backupsDir();
  return Promise.all(files.map(async (f) => {
    const st = await fsp.stat(path.join(dir, f.name)).catch(() => null);
    return { ...f, bytes: st ? st.size : 0 };
  }));
}

async function listRemote() {
  const f = ftpConf();
  if (!f) return null;
  try {
    return await withFtp(async (cc) => remoteEntries(await cc.list(f.dir === '/' ? undefined : f.dir)));
  } catch (e) {
    return { ok: false, error: e.message, files: [] };
  }
}

function remoteEntries(entries) {
  const files = entries
    .map((e) => { const p = parseName(e.name); return p ? { ...p, bytes: e.bytes || 0 } : null; })
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
  return { ok: true, files };
}

/* ------------------------------- manifest ----------------------------- */

function validateManifest(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('The backup has no readable manifest');
  if (m.format !== 'letzcontrol-backup') throw new Error('This file is not a letzControl backup archive');
  if (!SCOPES.includes(m.scope)) throw new Error(`The backup declares an unknown scope (${m.scope})`);
  if (typeof m.createdAt !== 'number') throw new Error('The backup manifest has no timestamp');
  const docroots = m.docroots && typeof m.docroots === 'object' && !Array.isArray(m.docroots) ? m.docroots : {};
  const sitesRoot = path.resolve(config.sitesRoot || '/var/www');
  for (const [domain, target] of Object.entries(docroots)) {
    if (!DOMAIN_RE.test(domain)) throw new Error(`The backup contains an unsafe domain name: ${JSON.stringify(domain)}`);
    if (typeof target !== 'string' || !path.isAbsolute(target) || target.split('/').includes('..')) {
      throw new Error(`The backup contains an unsafe path for ${domain}`);
    }
    /* Restore may only write below the configured sites root. A manifest is
     * data from a file - possibly one that arrived over FTP - and it must not
     * be able to aim a rename at /etc or the panel's own directory. */
    const resolved = path.resolve(target);
    if (resolved === sitesRoot || !resolved.startsWith(sitesRoot + path.sep)) {
      throw new Error(`The backup wants to restore ${domain} outside ${sitesRoot} (${target}) - refused`);
    }
  }
  const databases = Array.isArray(m.databases) ? m.databases : [];
  for (const n of databases) {
    if (typeof n !== 'string' || !DBNAME_RE.test(n)) {
      throw new Error(`The backup contains an unsafe database name: ${JSON.stringify(n)}`);
    }
  }
  return { scope: m.scope, createdAt: m.createdAt, docroots, databases };
}

/* ------------------------------ create -------------------------------- */

async function panelVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(INSTALL_DIR, 'package.json'), 'utf8'));
    return pkg.version || '';
  } catch { return ''; }
}

/** Copy everything an update could damage into the stage, minus what must
 *  never travel (previous backups, the update's own staging tree, ours). */
function stagePanelCmd(stageDir) {
  const excludes = ['data/backups', 'data/update-src', 'data/backup-staging', 'data/restore-staging'];
  const flags = excludes.flatMap((e) => [`--exclude=${shq(e)}`, `--exclude=${shq(`./${e}`)}`]).join(' ');
  return `tar -C ${shq(INSTALL_DIR)} -cf - ${flags} config.json data | tar -C ${shq(stageDir)} -xf -`;
}

async function doBackup(scope, dest) {
  const stamp = stampNow();
  const stage = path.join(stagingRoot(), stamp);
  const out = path.join(backupsDir(), `letzcontrol-${scope}-${stamp}.tar.gz`);
  const want = {
    panel: scope === 'full' || scope === 'panel',
    sites: scope === 'full' || scope === 'sites',
    databases: scope === 'full' || scope === 'databases'
  };
  const manifest = {
    format: 'letzcontrol-backup',
    createdAt: Date.now(),
    panelVersion: await panelVersion(),
    scope,
    docroots: {},
    databases: [],
    skipped: [],
    hostname: os.hostname()
  };
  await fsp.mkdir(backupsDir(), { recursive: true });
  await fsp.mkdir(stage, { recursive: true });
  try {
    if (want.panel) {
      job.current = 'staging panel configuration and data';
      job.append('panel: config.json + data/ (without previous backups)');
      const dir = path.join(stage, 'panel');
      await fsp.mkdir(dir, { recursive: true });
      const code = await stream(job, stagePanelCmd(dir));
      if (code !== 0) throw new Error('Could not stage the panel configuration and data');
      if (!fs.existsSync(path.join(dir, 'config.json')) && !fs.existsSync(path.join(dir, 'data', 'db.json'))) {
        throw new Error('Nothing was staged from the panel - refusing to write an empty backup');
      }
    }

    if (want.sites) {
      const sites = db.all('sites').filter((s) => s && s.domain && s.docroot);
      if (sites.length) await fsp.mkdir(path.join(stage, 'sites'), { recursive: true });
      for (const s of sites) {
        if (!DOMAIN_RE.test(s.domain)) { manifest.skipped.push(`${s.domain}: not a domain name`); continue; }
        if (!path.isAbsolute(s.docroot) || s.docroot.split('/').includes('..')) {
          manifest.skipped.push(`${s.domain}: unsafe document root ${s.docroot}`);
          continue;
        }
        if (!fs.existsSync(s.docroot)) {
          manifest.skipped.push(`${s.domain}: document root missing (${s.docroot})`);
          job.append(`site ${s.domain}: skipped, ${s.docroot} does not exist`);
          continue;
        }
        job.current = `copying ${s.domain}`;
        job.append(`site ${s.domain}: ${s.docroot}`);
        /* cp -a to a not-yet-existing target copies the directory itself with
         * its ownership and mode, so the archived sites/<domain> entry is
         * still owned by whoever owned the real docroot - which is what lets
         * a restore recreate the directory exactly, instead of leaving a
         * root-owned shell that PHP cannot write into. */
        const code = await stream(job, `cp -a ${shq(s.docroot)} ${shq(path.join(stage, 'sites', s.domain))}`);
        if (code !== 0) {
          manifest.skipped.push(`${s.domain}: copy failed`);
          job.append(`site ${s.domain}: copy FAILED`);
          continue;
        }
        manifest.docroots[s.domain] = s.docroot;
      }
    }

    if (want.databases) {
      const names = [...new Set(db.all('databases').map((d) => d && d.name).filter((n) => DBNAME_RE.test(n)))];
      if (names.length) await fsp.mkdir(path.join(stage, 'databases'), { recursive: true });
      for (const n of names) {
        job.current = `dumping ${n}`;
        job.append(`database ${n}`);
        const outSql = path.join(stage, 'databases', `${n}.sql`);
        const code = await stream(job,
          `mysqldump -uroot --single-transaction --quick --add-drop-table --routines --triggers ${shq(n)} > ${shq(outSql)}`);
        if (code !== 0) {
          manifest.skipped.push(`database ${n}: dump failed`);
          await fsp.rm(outSql, { force: true }).catch(() => {});
        } else {
          manifest.databases.push(n);
        }
      }
    }

    manifest.createdAt = Date.now();
    await fsp.writeFile(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2));

    job.current = 'writing archive';
    const items = ['manifest.json', 'panel', 'sites', 'databases'].filter((p) => fs.existsSync(path.join(stage, p)));
    const code = await stream(job, `tar czf ${shq(out)} -C ${shq(stage)} ${items.map(shq).join(' ')}`);
    if (code !== 0) throw new Error('tar failed while writing the archive');
    const st = await fsp.stat(out);
    job.append(`archive written: ${path.basename(out)} (${fmtBytes(st.size)})`);
    if (manifest.skipped.length) job.append(`skipped: ${manifest.skipped.join('; ')}`);
    await fsp.rm(stage, { recursive: true, force: true });

    if (dest.ftp) {
      const f = ftpConf();
      job.current = 'uploading to FTP';
      job.append(`uploading to ${f.host}:${f.port}${f.dir && f.dir !== '/' ? f.dir : ''}`);
      const base = path.basename(out);
      await withFtp(async (c) => {
        await c.upload(out, base, {
          onProgress: (sent, total) => { job.done = sent; job.total = total; }
        });
      });
      job.append(`uploaded ${base}`);
      job.done = 0;
      job.total = 0;
      if (!dest.local) {
        await fsp.rm(out, { force: true });
        job.append('local copy removed (FTP was the only destination)');
      }
    }
    if (dest.local) await pruneLocal();
    job.append(`backup finished: ${dest.ftp && !dest.local ? 'FTP' : path.basename(out)}`);
    return out;
  } catch (e) {
    await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(out, { force: true }).catch(() => {});
    throw e;
  }
}

/* ------------------------------- restore ------------------------------ */

async function doRestore(source, name) {
  const meta = parseName(name);
  if (!meta) throw new Error('That file name is not a letzControl backup');
  const localPath = path.join(backupsDir(), name);

  if (source === 'ftp') {
    job.current = 'downloading from FTP';
    job.append(`downloading ${name} from FTP`);
    try {
      await withFtp(async (c) => {
        await c.download(name, localPath, {
          onProgress: (got, total) => { job.done = got; job.total = total; }
        });
      });
    } catch (e) {
      await fsp.rm(localPath, { force: true }).catch(() => {});
      throw e;
    }
    job.done = 0;
    job.total = 0;
    job.append('download complete');
  } else if (!fs.existsSync(localPath)) {
    throw new Error(`${name} is not on this server`);
  }

  job.current = 'verifying archive';
  job.append('verifying the archive (this reads it end to end)…');
  const verify = await stream(job, `tar tzf ${shq(localPath)} > /dev/null`);
  if (verify !== 0) throw new Error('The archive is corrupt or truncated - nothing was changed');

  const m = await run(`tar -xzOf ${shq(localPath)} manifest.json`, { timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
  if (!m.ok) throw new Error('This is not a letzControl backup archive (no manifest)');
  let manifest;
  try { manifest = JSON.parse(m.stdout); } catch { throw new Error('The backup manifest is not valid JSON'); }
  const info = validateManifest(manifest);
  job.append(`backup made ${new Date(info.createdAt).toString()} (panel ${manifest.panelVersion || '?'}, scope ${info.scope})`);

  const hasPanel = info.scope === 'full' || info.scope === 'panel';
  const hasSites = info.scope === 'full' || info.scope === 'sites';
  const hasDbs = info.scope === 'full' || info.scope === 'databases';

  const stamp = stampNow();
  const stage = path.join(config.dataDir, 'restore-staging', stamp);
  await fsp.mkdir(stage, { recursive: true });
  let restart = false;
  try {
    if (hasPanel) {
      job.current = 'restoring panel configuration and data';
      const code = await stream(job, `tar xzf ${shq(localPath)} -C ${shq(stage)} panel`);
      if (code !== 0) throw new Error('Could not extract the panel part of the backup');
      const sp = path.join(stage, 'panel');

      /* Copy the CURRENT state aside before overwriting it: a restore that
       * turns out to be the wrong file should cost one rename to undo. */
      for (const f of ['config.json', path.join('data', 'db.json')]) {
        const from = path.join(INSTALL_DIR, f);
        if (fs.existsSync(from)) {
          const to = `${from}.pre-restore-${stamp}`;
          await fsp.copyFile(from, to);
          job.append(`kept current ${f} as ${path.relative(INSTALL_DIR, to)}`);
        }
      }
      if (fs.existsSync(path.join(sp, 'config.json'))) {
        await fsp.copyFile(path.join(sp, 'config.json'), path.join(INSTALL_DIR, 'config.json'));
        job.append('config.json restored');
      }
      if (fs.existsSync(path.join(sp, 'data'))) {
        const c2 = await stream(job, `cp -a ${shq(path.join(sp, 'data'))}/. ${shq(config.dataDir)}/`);
        if (c2 !== 0) throw new Error('Could not restore the panel data directory');
        job.append('data/ restored (previous backups were left untouched)');
      }
      restart = true;
    }

    if (hasSites && Object.keys(info.docroots).length) {
      job.current = 'restoring website files';
      for (const [domain, target] of Object.entries(info.docroots)) {
        const src = path.join(stage, 'sites', domain);
        /* Extract just this site's subtree into the staging area first, so
         * the live directory is never half-written: tar recreates the
         * archived directory with its original ownership, and only then is
         * the old tree renamed aside and the new one moved into place. */
        const code = await stream(job, `tar xzf ${shq(localPath)} -C ${shq(stage)} ${shq(`sites/${domain}`)}`);
        if (code !== 0 || !fs.existsSync(src)) {
          job.append(`site ${domain}: not in the archive, skipped`);
          continue;
        }
        const parent = path.dirname(target);
        await fsp.mkdir(parent, { recursive: true });
        if (fs.existsSync(target)) {
          const old = `${target}.pre-restore-${stamp}`;
          const mv = await stream(job, `mv ${shq(target)} ${shq(old)}`);
          if (mv !== 0) throw new Error(`Could not move the current files of ${domain} aside`);
          job.append(`site ${domain}: previous files kept at ${old}`);
        }
        const mv2 = await stream(job, `mv ${shq(src)} ${shq(target)}`);
        if (mv2 !== 0) throw new Error(`Could not move the restored files of ${domain} into place`);
        job.append(`site ${domain}: restored to ${target}`);
      }
    }

    if (hasDbs && info.databases.length) {
      job.current = 'restoring databases';
      const code = await stream(job, `tar xzf ${shq(localPath)} -C ${shq(stage)} databases`);
      if (code !== 0) throw new Error('Could not extract the database dumps');
      for (const n of info.databases) {
        const file = path.join(stage, 'databases', `${n}.sql`);
        if (!fs.existsSync(file)) continue;
        job.append(`database ${n}`);
        await stream(job, `mysql -uroot -e ${shq(`DROP DATABASE IF EXISTS \`${n}\``)}`);
        await stream(job,
          `mysql -uroot -e ${shq(`CREATE DATABASE \`${n}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)}`);
        const imp = await stream(job, `mysql -uroot ${shq(n)} < ${shq(file)}`);
        if (imp !== 0) throw new Error(`Import of database ${n} failed`);
        job.append(`database ${n}: restored`);
      }
    }

    await fsp.rm(stage, { recursive: true, force: true });
    job.append('restore finished');
    if (restart) {
      /* db.json is held in memory; without a restart the running process
       * would write its old copy back over the restored one on the next
       * change. Same hand-off the updater uses: answer first, restart
       * a moment later. */
      job.append('restarting the panel now; this page will briefly disconnect');
      setTimeout(() => run('systemctl restart letzcontrol'), 800);
    }
  } catch (e) {
    await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/* -------------------------------- routes ------------------------------ */

router.use(requireAdmin);

/** Everything the page needs in one call: settings, both lists, the job. */
router.get('/', async (_req, res) => {
  try {
    const s = backupSettings();
    const local = await withSizes(await listLocal());
    const remote = await listRemote();
    const f = ftpConf();
    res.json({
      keep: s.keep,
      localDir: backupsDir(),
      sitesRoot: config.sitesRoot || '/var/www',
      local,
      remote,
      ftp: f
        ? { configured: true, host: f.host, port: f.port, user: f.user, dir: f.dir, secure: f.secure, passSet: !!f.pass }
        : { configured: false },
      job: job.public()
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.put('/settings', async (req, res) => {
  try {
    const body = req.body || {};
    if (body.ftp && body.ftp.host !== undefined) {
      const host = String(body.ftp.host || '').trim();
      if (host && host.includes('/')) return res.status(400).json({ error: 'FTP host must be a hostname or IP, not a URL' });
      const port = Number(body.ftp.port) || 21;
      if (port < 1 || port > 65535) return res.status(400).json({ error: 'FTP port must be between 1 and 65535' });
    }
    const keep = body.keep !== undefined ? Number(body.keep) : undefined;
    if (keep !== undefined && (!Number.isFinite(keep) || keep < 1 || keep > 500)) {
      return res.status(400).json({ error: 'Keep between 1 and 500 backups' });
    }
    const saved = await saveSettings({ keep, ftp: body.ftp });
    res.json({ ok: true, keep: saved.keep, ftp: saved.ftp ? { host: saved.ftp.host, port: saved.ftp.port, user: saved.ftp.user, dir: saved.ftp.dir, secure: saved.ftp.secure } : null });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Test the FTP destination. Accepts unsaved form values so the Test button
 *  works before Save - the stored password stands in when the field is
 *  blank, same rule as the save route. */
router.post('/settings/test', async (req, res) => {
  try {
    const body = req.body || {};
    let conf;
    if (body.host) {
      conf = {
        host: String(body.host).trim(),
        port: Number(body.port) || 21,
        user: String(body.user || ''),
        pass: body.pass ? String(body.pass) : backupSettings().ftp.pass,
        dir: String(body.dir || '/').trim() || '/',
        secure: !!body.secure,
        timeout: 12000
      };
    } else {
      conf = { ...ftpConf(), timeout: 12000 };
      if (!conf.host) return res.status(400).json({ error: 'Enter the FTP host first' });
    }
    const c = new FtpClient(conf);
    try {
      await c.connect();
      const files = await c.list(conf.dir === '/' ? undefined : conf.dir)
        .catch(async () => { await c.ensureDir(conf.dir); return c.list(); });
      res.json({ ok: true, message: `Logged in to ${conf.host}:${conf.port}, ${files.length} file(s) visible`, files: files.length });
    } finally {
      await c.close().catch(() => {});
    }
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/** Start a backup. dest: { local, ftp } - either, or both, per run. */
router.post('/run', (req, res) => {
  const busy = guard(job);
  if (busy) return res.status(busy.status).json({ error: busy.error });
  const scope = String((req.body && req.body.scope) || 'full');
  if (!SCOPES.includes(scope)) return res.status(400).json({ error: 'Unknown backup scope' });
  const body = req.body || {};
  const dest = {
    local: !body.dest || body.dest.local !== false,
    ftp: !!(body.dest && body.dest.ftp)
  };
  if (!dest.local && !dest.ftp) return res.status(400).json({ error: 'Pick at least one destination' });
  if (dest.ftp && !ftpConf()) return res.status(400).json({ error: 'FTP is not configured' });

  job = new Job().start();
  res.json({ ok: true, job: job.public() });
  (async () => {
    try {
      await doBackup(scope, dest);
      job.finish({ ok: true });
    } catch (e) {
      job.append(`ERROR: ${e.message}`);
      job.finish({ ok: false, error: e.message });
    }
  })();
});

/** Restore from a local file or from one on the FTP server. */
router.post('/restore', (req, res) => {
  const busy = guard(job);
  if (busy) return res.status(busy.status).json({ error: busy.error });
  const name = String((req.body && req.body.name) || '');
  const source = (req.body && req.body.source) === 'ftp' ? 'ftp' : 'local';
  if (!parseName(name)) return res.status(400).json({ error: 'That is not a letzControl backup file name' });
  if (source === 'ftp' && !ftpConf()) return res.status(400).json({ error: 'FTP is not configured' });

  job = new Job().start();
  res.json({ ok: true, job: job.public() });
  (async () => {
    try {
      await doRestore(source, name);
      job.finish({ ok: true });
    } catch (e) {
      job.append(`ERROR: ${e.message}`);
      job.finish({ ok: false, error: e.message });
    }
  })();
});

/** Upload a local backup to the FTP server. */
router.post('/push', (req, res) => {
  const busy = guard(job);
  if (busy) return res.status(busy.status).json({ error: busy.error });
  const name = String((req.body && req.body.name) || '');
  const meta = parseName(name);
  if (!meta) return res.status(400).json({ error: 'That is not a letzControl backup file name' });
  const localPath = path.join(backupsDir(), name);
  if (!fs.existsSync(localPath)) return res.status(404).json({ error: 'That backup is not on this server' });
  if (!ftpConf()) return res.status(400).json({ error: 'FTP is not configured' });

  job = new Job().start();
  res.json({ ok: true, job: job.public() });
  (async () => {
    try {
      job.current = 'uploading to FTP';
      job.append(`uploading ${name}`);
      await withFtp(async (c) => {
        const existing = await c.size(name).catch(() => null);
        if (existing !== null && existing === fs.statSync(localPath).size) {
          job.append('the FTP server already has a file of exactly this size - skipped');
          return;
        }
        await c.upload(localPath, name, {
          onProgress: (sent, total) => { job.done = sent; job.total = total; }
        });
      });
      job.append('upload finished');
      job.finish({ ok: true });
    } catch (e) {
      job.append(`ERROR: ${e.message}`);
      job.finish({ ok: false, error: e.message });
    }
  })();
});

/** Download a backup from the FTP server onto this server. */
router.post('/pull', (req, res) => {
  const busy = guard(job);
  if (busy) return res.status(busy.status).json({ error: busy.error });
  const name = String((req.body && req.body.name) || '');
  const meta = parseName(name);
  if (!meta) return res.status(400).json({ error: 'That is not a letzControl backup file name' });
  if (!ftpConf()) return res.status(400).json({ error: 'FTP is not configured' });

  job = new Job().start();
  res.json({ ok: true, job: job.public() });
  (async () => {
    try {
      job.current = 'downloading from FTP';
      job.append(`downloading ${name}`);
      const localPath = path.join(backupsDir(), name);
      try {
        await withFtp(async (c) => {
          await c.download(name, localPath, {
            onProgress: (got, total) => { job.done = got; job.total = total; }
          });
        });
      } catch (e) {
        await fsp.rm(localPath, { force: true }).catch(() => {});
        throw e;
      }
      await pruneLocal();
      job.append('download finished');
      job.finish({ ok: true });
    } catch (e) {
      job.append(`ERROR: ${e.message}`);
      job.finish({ ok: false, error: e.message });
    }
  })();
});

/** Delete a backup, local or remote. Small enough to not need the job. */
router.delete('/file', async (req, res) => {
  try {
    const name = String(req.query.name || '');
    const source = req.query.source === 'ftp' ? 'ftp' : 'local';
    if (!parseName(name)) return res.status(400).json({ error: 'That is not a letzControl backup file name' });
    if (source === 'ftp') {
      const ok = await withFtp((c) => c.delete(name));
      if (!ok) return res.status(404).json({ error: 'That file is not on the FTP server' });
    } else {
      const localPath = path.join(backupsDir(), name);
      if (!fs.existsSync(localPath)) return res.status(404).json({ error: 'That backup is not on this server' });
      await fsp.rm(localPath, { force: true });
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Download a backup to the browser - from local disk, or proxied straight
 *  from the FTP server so a remote restore can be saved without first
 *  pulling it in. */
router.get('/file', async (req, res) => {
  const name = String(req.query.name || '');
  if (!parseName(name)) return res.status(400).json({ error: 'That is not a letzControl backup file name' });
  const source = req.query.source === 'ftp' ? 'ftp' : 'local';
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Content-Type', 'application/gzip');
  if (source === 'local') {
    const localPath = path.join(backupsDir(), name);
    if (!fs.existsSync(localPath)) return res.status(404).json({ error: 'That backup is not on this server' });
    return res.download(localPath);
  }
  try {
    const conf = ftpConf();
    if (!conf) return res.status(400).json({ error: 'FTP is not configured' });
    const c = new FtpClient({ ...conf, timeout: 60000 });
    try {
      await c.connect();
      await c.download(name, res, {});
    } finally {
      await c.close().catch(() => {});
    }
  } catch (e) {
    if (res.headersSent) res.destroy();
    else res.status(500).json({ error: e.message });
  }
});

module.exports = {
  router,
  /* exported for the tests */
  parseName,
  validateManifest,
  BACKUP_NAME_RE,
  SCOPES
};
