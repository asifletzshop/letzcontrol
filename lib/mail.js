'use strict';
/**
 * Mail manager: virtual mailboxes stored in MariaDB (Postfix/Dovecot read
 * them directly), OpenDKIM key generation and the DNS records a domain
 * needs to send & receive mail through this server.
 */
const express = require('express');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const zlib = require('zlib');
const dnsPromises = require('dns').promises;
const mysql = require('mysql2/promise');
const { run } = require('./exec');
const { requireAdmin } = require('./auth');
const config = require('../config');
const db = require('./db');
const dns = require('./dns');
const sites = require('./sites');

const router = express.Router();

const MAIL_MARKER = '/etc/letzcontrol/mail-configured';
const DKIM_SELECTOR = 'mail';
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/i;
/* Mailbox size bounds, in bytes - the same 1 MB .. 1 TB the webmail accepts,
 * so both ends of the setting agree about what a sane size is. */
const MIN_QUOTA_BYTES = 1024 ** 2;
const MAX_QUOTA_BYTES = 1024 ** 4;
const VMAIL_ROOT = '/var/vmail';

const shq = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

router.use(async (_req, res, next) => {
  if (!fs.existsSync(MAIL_MARKER)) {
    return res.status(503).json({ error: 'Mail server is not installed - add it in the Setup Wizard first' });
  }
  next();
});

async function conn() {
  const m = config.mysql;
  const base = { user: m.user, password: m.password, database: 'mailserver' };
  return mysql.createConnection(
    m.socketPath
      ? { ...base, socketPath: m.socketPath }
      : { ...base, host: m.host, port: m.port }
  );
}

/** Admins everything; normal users only their own site's domains. */
function canUseDomain(req, domain) {
  if (req.user.role === 'admin') return true;
  return !!db.findOne('sites', (s) => s.domain === domain && s.ownerId === req.user.id);
}

/** SHA512-CRYPT hash - matches Dovecot's default_password_scheme. */
async function hashPassword(pw) {
  const salt = crypto.randomBytes(9).toString('hex').slice(0, 16);
  const r = await run(`printf %s ${shq(pw)} | openssl passwd -6 -salt ${shq(salt)} -stdin`);
  if (!r.ok || !r.stdout.trim()) throw new Error('Password hashing failed');
  return r.stdout.trim();
}

const dkimPaths = (domain) => {
  const dir = path.join('/etc/opendkim/keys', domain);
  return { dir, key: path.join(dir, `${DKIM_SELECTOR}.private`), pub: path.join(dir, `${DKIM_SELECTOR}.txt`) };
};

/** The mail.txt DKIM file, flattened into one TXT value. */
async function readDkimValue(domain) {
  const p = dkimPaths(domain);
  if (!fs.existsSync(p.pub)) return null;
  const raw = await fsp.readFile(p.pub, 'utf8');
  const joined = [...raw.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
  return joined || null;
}

/** Generate the key (once), wire it into KeyTable/SigningTable, restart. */
async function ensureDkim(domain) {
  const p = dkimPaths(domain);
  if (!fs.existsSync(p.key)) {
    await fsp.mkdir(p.dir, { recursive: true });
    const g = await run(`opendkim-genkey -b 2048 -d ${shq(domain)} -s ${DKIM_SELECTOR} -D ${shq(p.dir)}`);
    if (!g.ok) throw new Error(`DKIM key generation failed: ${g.error}`);
  }
  const keyLine = `${DKIM_SELECTOR}._domainkey.${domain} ${domain}:${DKIM_SELECTOR}:${p.key}`;
  const signLine = `*@${domain} ${DKIM_SELECTOR}._domainkey.${domain}`;
  const r = await run([
    `grep -qF ${shq(keyLine)} /etc/opendkim/KeyTable 2>/dev/null || echo ${shq(keyLine)} >> /etc/opendkim/KeyTable`,
    `grep -qF ${shq(signLine)} /etc/opendkim/SigningTable 2>/dev/null || echo ${shq(signLine)} >> /etc/opendkim/SigningTable`,
    `grep -qF ${shq(domain)} /etc/opendkim/TrustedHosts 2>/dev/null || echo ${shq(domain)} >> /etc/opendkim/TrustedHosts`,
    'chown -R opendkim:opendkim /etc/opendkim',
    'systemctl restart opendkim'
  ].join(' && '));
  if (!r.ok) throw new Error(`OpenDKIM configuration failed: ${r.error}`);
  return readDkimValue(domain);
}

/** Records every mail domain needs here (plus DKIM when available). */
function mailRecords(domain, dkim) {
  const ip = dns.serverIp();
  const recs = [
    { type: 'A', name: 'mail', value: ip, ttl: 3600, note: 'Mail host A record' },
    { type: 'MX', name: '@', value: `mail.${domain}.`, priority: 10, ttl: 3600, note: 'Incoming mail' },
    { type: 'TXT', name: '@', value: `v=spf1 a mx ip4:${ip} -all`, ttl: 3600, note: 'SPF: this server may send for the domain' },
    { type: 'TXT', name: '_dmarc', value: `v=DMARC1; p=none; rua=mailto:postmaster@${domain}`, ttl: 3600, note: 'DMARC policy (create postmaster@ for reports)' }
  ];
  if (dkim) {
    recs.push({ type: 'TXT', name: `${DKIM_SELECTOR}._domainkey`, value: dkim, ttl: 3600, note: 'DKIM signing key' });
  }
  return recs;
}

/* ------------------------------- routes -------------------------------- */

/**
 * The messages waiting to go out.
 *
 * Postfix can print the queue as JSON (-j), which is worth a lot more than
 * parsing the human-readable table. A stuck queue is the single most common
 * mail problem there is - usually a domain whose MX points at a host that
 * does not answer - and it is invisible from the outside until someone
 * notices their mail is not arriving.
 */
/** postqueue -j, one JSON object per line, mapped into panel shape. */
function parseQueueOutput(stdout) {
  const out = [];
  for (const line of String(stdout).split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      out.push({
        id: m.queue_id,
        size: m.message_size,
        arrivedAt: m.arrival_time ? m.arrival_time * 1000 : null,
        sender: m.sender || '',
        recipients: (m.recipients || []).map((x) => ({
          address: x.address,
          reason: x.delay_reason || ''
        }))
      });
    } catch { /* not json - skip it */ }
  }
  return out;
}

async function queue() {
  const r = await run('postqueue -j 2>/dev/null');
  return r.ok ? parseQueueOutput(r.stdout) : [];
}

/** How much mail is stored, per domain.
 *
 * One du for all of them, not one per domain: a mailbox with a large
 * uploads folder makes each of those slow enough to notice.
 */
async function storageByDomain(domains) {
  const out = {};
  const dirs = [...new Set(domains)]
    .map((d) => path.join(VMAIL_ROOT, d))
    .filter((d) => fs.existsSync(d));
  if (!dirs.length) return out;
  const r = await run(`du -sb -- ${dirs.map(shq).join(' ')} 2>/dev/null`);
  if (!r.ok) return out;
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^(\d+)\t(.*)$/);
    if (!m) continue;
    out[path.basename(m[2])] = Number(m[1]);
  }
  return out;
}

/** Is mail actually working for this domain?
 *
 * The records a domain needs are easy to write down and easy to get wrong:
 * an MX that points at a host which does not answer, an SPF that does not
 * include this server, a missing DMARC, a DKIM key that was regenerated
 * without the DNS being updated. The panel can check all of it, so it might
 * as well - and the answer is per record, so the operator is told which one
 * to fix rather than being told that mail is broken.
 */
async function readiness(domain) {
  const ip = dns.serverIp();
  const checks = [];

  /* MX: does it point at this server? */
  let mx = [];
  try { mx = await dnsPromises.resolveMx(domain); } catch { /* no MX */ }
  const mxList = [];
  let mxHere = false;
  for (const m of mx) {
    let address = '';
    try { address = (await dnsPromises.resolve4(m.exchange))[0] || ''; } catch { /* no A record */ }
    if (address === ip) mxHere = true;
    mxList.push({ exchange: m.exchange, priority: m.priority, address, here: address === ip });
  }
  checks.push({
    key: 'mx',
    label: 'MX points at this server',
    ok: mxHere,
    detail: mxList.length
      ? (mxHere
        ? mxList.map((m) => `${m.exchange} → ${m.address || 'no address'}`).join(', ')
        : `points at ${mxList.map((m) => `${m.exchange} (${m.address || 'no address'})`).join(', ')} - not this server`)
      : 'no MX record'
  });

  /* SPF: does it permit this server to send? */
  let spf = null;
  try {
    const txt = await dnsPromises.resolveTxt(domain);
    spf = txt.map((t) => t.join('')).find((v) => /^v=spf1/i.test(v)) || null;
  } catch { /* no TXT */ }
  const spfOk = !!spf && (spf.includes(ip) || /\b(mx|a)\b/i.test(spf));
  checks.push({
    key: 'spf',
    label: 'SPF allows this server to send',
    ok: spfOk,
    detail: spf ? spf : 'no SPF record'
  });

  /* DMARC: present at all. */
  let dmarc = null;
  try {
    const txt = await dnsPromises.resolveTxt(`_dmarc.${domain}`);
    dmarc = txt.map((t) => t.join('')).find((v) => /^v=DMARC1/i.test(v)) || null;
  } catch { /* no TXT */ }
  checks.push({
    key: 'dmarc',
    label: 'DMARC policy is published',
    ok: !!dmarc,
    detail: dmarc || 'no DMARC record'
  });

  /* DKIM: published, and the same key the server signs with. */
  const localDkim = await readDkimValue(domain);
  let publishedDkim = null;
  try {
    const txt = await dnsPromises.resolveTxt(`${DKIM_SELECTOR}._domainkey.${domain}`);
    publishedDkim = txt.map((t) => t.join('')).find((v) => /v=DKIM1/i.test(v)) || null;
  } catch { /* no TXT */ }
  checks.push({
    key: 'dkim',
    label: 'DKIM key is published and matches',
    ok: !!(localDkim && publishedDkim && localDkim === publishedDkim),
    detail: !localDkim
      ? 'this server has no DKIM key for the domain yet'
      : (!publishedDkim
        ? 'the key is not published in DNS'
        : (localDkim === publishedDkim
          ? 'published and matches'
          : 'published, but it is not the key this server signs with'))
  });

  /* Reverse DNS: receivers check that the sending IP reverses to a name
   * that resolves back - the rDNS/EHLO pairing that mail-tester scores.
   * dns.reverse() does the in-addr.arpa arithmetic (resolvePtr wants an
   * already-reversed name and would ENOTFOUND on a bare IP). The PTR
   * alone is not enough; the forward match is what proves it. */
  let ptrName = null;
  try { const names = await dnsPromises.reverse(ip); ptrName = (names[0] || '').replace(/\.$/, '') || null; } catch { /* no PTR */ }
  let ptrOk = false;
  let ptrDetail = `no PTR record for ${ip}`;
  if (ptrName) {
    try {
      const fwd = await dnsPromises.resolve4(ptrName);
      ptrOk = fwd.includes(ip);
      ptrDetail = ptrName + (ptrOk ? ' - resolves back to this server' : ` - resolves to ${fwd.join(', ')}, not this server`);
    } catch { ptrDetail = `${ptrName} - does not resolve`; }
  }
  checks.push({
    key: 'ptr',
    label: 'Reverse DNS (PTR) matches this server',
    ok: ptrOk,
    detail: ptrDetail
  });

  /* The SMTP greeting name: every session announces it and receivers
   * look it up for an A record (mail-tester: "We check if there is a
   * server (A Record) behind your hostname"). */
  const ehloName = ((await run('postconf -h myhostname 2>/dev/null')).stdout || '').trim();
  let ehloOk = false;
  let ehloDetail = 'could not read myhostname from Postfix';
  if (ehloName) {
    try {
      const a = await dnsPromises.resolve4(ehloName);
      ehloOk = a.includes(ip);
      ehloDetail = ehloName + (ehloOk ? ` - greets with ${ip}` : ` - resolves to ${a.join(', ')}, not this server`);
    } catch { ehloDetail = `${ehloName} - does not resolve in DNS`; }
  }
  checks.push({
    key: 'ehlo',
    label: 'SMTP greeting name (EHLO) resolves here',
    ok: ehloOk,
    detail: ehloDetail
  });

  /* RFC 5321 wants postmaster@ and RFC 2142 wants abuse@ to exist; a
   * missing postmaster@ also means DMARC reports (rua=mailto:postmaster)
   * have nowhere to land. */
  const rfc = { postmaster: false, abuse: false };
  try {
    const c = await conn();
    const [rows] = await c.query(
      'SELECT username FROM mailboxes WHERE domain = ? AND username IN (?, ?)',
      [domain, `postmaster@${domain}`, `abuse@${domain}`]
    );
    await c.end();
    for (const row of rows) {
      if (row.username === `postmaster@${domain}`) rfc.postmaster = true;
      if (row.username === `abuse@${domain}`) rfc.abuse = true;
    }
  } catch { /* schema may not exist yet */ }
  const rfcOk = rfc.postmaster && rfc.abuse;
  checks.push({
    key: 'rfc',
    label: 'postmaster@ and abuse@ mailboxes exist',
    ok: rfcOk,
    detail: rfcOk
      ? 'both exist'
      : `missing: ${[!rfc.postmaster && `postmaster@${domain}`, !rfc.abuse && `abuse@${domain}`].filter(Boolean).join(' and ')}`
  });

  return {
    domain,
    ip,
    dkimReady: !!localDkim,
    checks,
    rfc,
    ready: checks.every((c) => c.ok)
  };
}

/* systemctl is-active for one unit: 'active', 'inactive', 'unknown' - the
 * string the service-health rows and the webmail handoff both read. */
const serviceActive = async (name) =>
  (await run(`systemctl is-active ${name} 2>/dev/null`)).stdout.trim() || 'unknown';

/* Does anything actually answer on the webmail port?
 *
 * `systemctl is-active letzmail` is the obvious question, but it is only
 * answered correctly where systemd is reachable AND the unit happens to be
 * called that. On a container, an OpenVZ/Virtuozzo box, or an install that
 * named the service something else, it cheerfully reports "inactive" while
 * the webmail is up and serving - and then every Webmail button in the
 * panel claims the service is not running.
 *
 * The port is the thing that has to answer, so it is asked directly. Over
 * loopback, because this is the server checking itself and no packet needs
 * to leave the box; with a short timeout, because it runs inside a request.
 */
function portAnswers(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: Number(port) });
    let settled = false;
    const finish = (up) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(1500, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/* The webmail is there if systemd says so OR the port answers. Refusing is
 * only right when BOTH say no: one failed systemctl must not take the
 * webmail away from everybody. */
const webmailUp = async () =>
  (await serviceActive('letzmail')) === 'active' || (await portAnswers(config.ports.letzmail));

/* What a Webmail button shows when nothing is listening.
 *
 * A browser follows this link, and raw JSON is a poor thing to land on - it
 * is what the panel used to hand over, and it tells a person nothing. So a
 * client that asks for HTML - which every <a target="_blank"> does - gets a
 * page saying what is wrong and how to fix it, while a script still gets the
 * JSON it was expecting. Decided by the Accept header, because that is the
 * only honest signal of who is on the other end.
 */
function webmailDown(req, res) {
  const wantsHtml = String((req && req.headers && req.headers.accept) || '').includes('text/html');
  if (!wantsHtml) return res.status(503).json({ error: 'The webmail service is not running.' });
  return res.status(503).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Webmail is not running</title>
<style>
 body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b1020;color:#e7ecff;
      display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}
 main{max-width:520px;background:#131a2e;border:1px solid #26304d;border-radius:16px;padding:32px}
 h1{font-size:20px;margin:0 0 10px}
 p{color:#9fb0d8;font-size:14.5px;line-height:1.6;margin:0 0 14px}
 code{background:#0b1020;border:1px solid #26304d;border-radius:6px;padding:2px 7px;font-size:13px}
 a{color:#8ea6ff}
 ul{color:#9fb0d8;font-size:14.5px;line-height:1.7;padding-left:20px;margin:0 0 16px}
</style></head><body><main>
<h1>The webmail service is not running</h1>
<p>Nothing is answering on this server&apos;s webmail port, so there is nowhere to send you.</p>
<ul>
 <li>Check it with <code>systemctl status letzmail</code></li>
 <li>Start it with <code>systemctl start letzmail</code></li>
 <li>If it runs under a different name, that is fine - the panel also checks the port itself</li>
</ul>
<p><a href="/#/mail">Back to Mail</a></p>
</main></body></html>`);
}

/* The one URL every Webmail button points at. It hands the browser to the
 * webmail that is actually running: while the LetzMail client is up, an admin
 * carries a one-minute signed ticket and lands already signed in - the
 * panel has already proved who they are, so there is no second password.
 * Everyone else, and every install without WEBMAIL_SSO_SECRET, lands on the
 * webmail's own login, where any mailbox created here can sign in with its
 * mailbox password. Extra query parameters are carried over to whichever
 * client answers. */
router.get('/webmail/link', async (req, res) => {
  const ip = dns.serverIp();
  /* Declared, not inlined: the same answer is read again below when deciding
   * whether to mint an admin ticket, and an inline `if (!(await webmailUp()))`
   * left that later use with no binding at all - every handoff then died with
   * "ReferenceError: letzOn is not defined". */
  const letzOn = await webmailUp();
  /* There is one webmail now: if nothing is listening there is nothing to
   * hand off to, and saying so beats linking at a port nothing serves. */
  if (!letzOn) return webmailDown(req, res);
  const target = config.webmailUrl(ip);
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(req.query || {})) {
    if (typeof value === 'string') qs.set(key, value);
  }

  /* Two panel-side directives, both folded into the handoff rather than
   * passed through: they say what THIS button means, and neither belongs on
   * the webmail's own URL. */
  const fresh = qs.get('fresh') === '1';
  const as = String(qs.get('as') || '').trim().toLowerCase();
  const toAdmin = qs.get('to') === 'admin';
  qs.delete('fresh');
  qs.delete('as');
  qs.delete('to');

  /* "Webmail" in the toolbar opens it SIGNED OUT - the button for starting
   * fresh, not for dropping back into whoever this browser already is.
   * Only the webmail can drop its own cookie (the panel cannot set a cookie
   * for another origin), so this hands off to its logout, which clears the
   * session and lands on the login page. */
  if (fresh) return res.redirect(`${target}/api/auth/logout`);

  /* "Webmail" on a mailbox row opens THAT mailbox's webmail. The panel has
   * no password for it - only the hash Dovecot reads - so it cannot log in
   * the usual way; instead it signs a ticket naming the address, which the
   * webmail trusts because only this panel holds the secret. */
  if (as) {
    const domain = as.split('@')[1] || '';
    if (!DOMAIN_RE.test(domain) || !canUseDomain(req, domain)) {
      return res.status(403).json({ error: 'That domain does not belong to you' });
    }
    try {
      const c = await conn();
      const [rows] = await c.query('SELECT username FROM mailboxes WHERE username = ?', [as]);
      await c.end();
      if (!rows.length) return res.status(404).json({ error: 'Mailbox not found' });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
    if (!config.webmailSsoSecret) {
      /* Without the shared secret there is no way to prove the address, so
       * open the webmail plainly rather than pretend to be signed in. */
      return res.redirect(target);
    }
    const payload = `${Math.floor(Date.now() / 1000) + 60}.${crypto.randomBytes(8).toString('hex')}.user:${Buffer.from(as).toString('base64url')}`;
    const sig = crypto.createHmac('sha256', config.webmailSsoSecret).update(payload).digest('base64url');
    return res.redirect(`${target}/api/auth/sso?ticket=${payload}.${sig}`);
  }

  const admin = req.user && req.user.role === 'admin';
  /* `to=admin` asks to land on the webmail's admin section instead of the
   * inbox. It is a panel-side directive: folded into the SIGNED payload,
   * so it cannot be added afterwards. The panel's OWN origin travels with
   * it (whatever address the admin actually opened the panel on - a
   * public IP, a tunnel's localhost, a hostname) so the webmail's admin
   * view can frame THE SAME address, with THE SAME session, instead of a
   * hardcoded one that may not even be reachable from their machine. */
  if (!letzOn || !admin || !config.webmailSsoSecret) {
    const suffix = qs.toString();
    return res.redirect(suffix ? `${target}?${suffix}` : target);
  }
  const panelOrigin = `${req.protocol}://${req.headers.host || ''}`;
  const originPart = toAdmin ? `.${Buffer.from(panelOrigin).toString('base64url')}` : '';
  const payload = `${Math.floor(Date.now() / 1000) + 60}.${crypto.randomBytes(8).toString('hex')}${toAdmin ? '.admin' : ''}${originPart}`;
  const sig = crypto.createHmac('sha256', config.webmailSsoSecret).update(payload).digest('base64url');
  qs.set('ticket', `${payload}.${sig}`);
  res.redirect(`${target}/api/auth/sso?${qs.toString()}`);
});

/* ---------------------------- outbound delivery ----------------------------
 * What the Outbound mail card says has to be TRUE ON WHATEVER BOX THE PANEL
 * RUNS ON - a hardcoded claim about "this server" is a lie the moment the
 * panel is installed somewhere else. So the two facts are measured here:
 * whether port 25 leaves this machine (against a real MX), and whether the
 * configured relayhost actually answers. Probed at boot, then at most every
 * ten minutes, so nobody opening the Mail page ever waits for a probe. */
const outbound = { relayhost: '', relayOk: null, port25: null, at: 0 };
const OUTBOUND_TTL = 10 * 60 * 1000;
const OUTBOUND_PROBE_MX = 'gmail-smtp-in.l.google.com';

function probePort(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function parseRelayhost(value) {
  if (!value) return null;
  const m = value.match(/^\[?([^\]]+?)\]?:(\d+)$/);
  return m ? { host: m[1], port: Number(m[2]) } : { host: value, port: 25 };
}

async function refreshOutbound() {
  const r = await run('postconf -h relayhost');
  outbound.relayhost = String(r.stdout || '').trim();
  try {
    const mx = (await dnsPromises.resolve4(OUTBOUND_PROBE_MX))[0];
    outbound.port25 = await probePort(mx, 25, 4000);
  } catch {
    outbound.port25 = false;
  }
  const target = parseRelayhost(outbound.relayhost);
  outbound.relayOk = target ? await probePort(target.host, target.port, 4000) : null;
  outbound.at = Date.now();
}

/** Start the boot probe + the ten-minute refresh. Safe to call once. */
function startOutboundProbe() {
  const tick = () => {
    if (Date.now() - outbound.at < OUTBOUND_TTL) return;
    refreshOutbound().catch(() => {});
  };
  tick();
  setInterval(tick, 60_000).unref?.();
}

router.get('/status', async (_req, res) => {
  const [postfix, dovecot, opendkim, nginx, letzmail] = await Promise.all([
    serviceActive('postfix'), serviceActive('dovecot'), serviceActive('opendkim'), serviceActive('nginx'), serviceActive('letzmail')
  ]);
  /* Filtering and protection services - reported ONLY where installed, so
   * a box without them (or an install before they were added) shows no
   * red rows for units that do not exist. */
  const services = { postfix, dovecot, opendkim, nginx };
  for (const [key, unit] of [['rspamd', 'rspamd'], ['clamav', 'clamav-daemon'], ['fail2ban', 'fail2ban']]) {
    if ((await run(`systemctl cat ${unit}.service >/dev/null 2>&1`)).ok) {
      services[key] = await serviceActive(unit);
    }
  }
  const ip = dns.serverIp();
  /* The webmail is the LetzMail client (systemd: letzmail, plain HTTP on
   * config.ports.letzmail). There is no second front any more: Roundcube
   * has been removed, so "installed" means the LetzMail service is running.
   *
   * Decided the same way the handoff decides it - systemd OR the port - so
   * the two can never disagree: reporting "not installed" here while the
   * handoff happily opens the webmail would be its own kind of bug. */
  const letzOn = await webmailUp();
  let mailboxCount = 0;
  try {
    const c = await conn();
    const [rows] = await c.query('SELECT COUNT(*) AS n FROM mailboxes');
    mailboxCount = Number(rows[0].n) || 0;
    await c.end();
  } catch { /* schema may not exist yet */ }
  const q = await queue();
  res.json({
    installed: true,
    services,
    webmail: letzOn
      ? {
          installed: true,
          url: config.webmailUrl(ip),
          engine: 'LetzMail',
          /* Always 'active' here: this branch only runs when the webmail IS
           * up. When systemd agrees it says so itself; when only the port
           * answers (a different unit name, or no usable systemd) the raw
           * 'inactive'/'unknown' would put a red row next to a webmail that
           * opens perfectly, so the state is reported as it truly is. */
          state: 'active',
          /* Where that answer came from, for anyone debugging a box where
           * the two disagree. */
          via: letzmail === 'active' ? 'systemd' : 'port'
        }
      : { installed: false },
    mailboxCount,
    serverIp: ip,
    /* The measured outbound facts behind the Outbound mail card - see
     * startOutboundProbe above. port25/relayOk are null until the first
     * probe finishes (a few seconds after boot). */
    outbound: {
      relayhost: outbound.relayhost,
      relayOk: outbound.relayOk,
      port25: outbound.port25,
      checkedAt: outbound.at || null
    },
    queue: {
      count: q.length,
      messages: q.slice(0, 20),
      // How long the oldest message has been waiting. A queue that keeps
      // growing is a different problem from one that is about to clear.
      oldestAt: q.length ? Math.min(...q.map((m) => m.arrivedAt || 0)) : null
    }
  });
});

router.get('/mailboxes', async (req, res) => {
  try {
    const domain = String(req.query.domain || '').trim().toLowerCase();
    const c = await conn();
    const [rows] = await c.query('SELECT id, username, domain, quota_bytes, created_at FROM mailboxes ORDER BY domain, username');
    await c.end();
    const mine = rows.filter((r) => canUseDomain(req, r.domain) && (!domain || r.domain === domain));
    const storage = await storageByDomain(mine.map((r) => r.domain));
    res.json({
      mailboxes: mine,
      storage,
      domains: [...new Set(mine.map((r) => r.domain))].sort()
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Is mail working for this domain? The per-record answer, not a verdict. */
router.get('/readiness/:domain', async (req, res) => {
  const domain = String(req.params.domain || '').toLowerCase();
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain' });
  if (!canUseDomain(req, domain)) return res.status(403).json({ error: 'That domain does not belong to you' });
  try {
    res.json(await readiness(domain));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Throw away everything waiting in the queue.
 *
 *  Only useful when the messages are undeliverable - a domain whose MX
 *  points at a host that no longer exists, say. The alternative is waiting
 *  for Postfix's own expiry, which is days. */
router.post('/queue/flush', requireAdmin, async (_req, res) => {
  const before = await queue();
  if (!before.length) return res.json({ ok: true, removed: 0, message: 'The queue was already empty' });
  const r = await run('postsuper -d ALL');
  if (!r.ok) return res.status(500).json({ error: `Could not empty the queue: ${(r.stderr || r.error || '').trim()}` });
  res.json({ ok: true, removed: before.length, message: `${before.length} message(s) removed from the queue` });
});

/**
 * Give an address its webmail account.
 *
 * The address and the account are one thing: an address with no account is
 * missing from Webmail administration until its owner signs in once, which
 * is how the two drifted apart. Both are made here, at the same moment.
 *
 * The panel has no login on the webmail and must not get one, so it signs
 * the body with the shared SSO secret as `<exp>.<jti>.<sha256(body)>.<hmac>`
 * and sends it in X-Letz-Provision: a minute of life, single use, bound to
 * these exact bytes. It goes to 127.0.0.1 - the webmail runs on this same
 * box - so the password never leaves the host.
 *
 * Best-effort on purpose: the address is what Postfix and Dovecot need, and
 * a first sign-in still provisions the account if the webmail is down or
 * has not been configured. `quotaBytes` is the mailbox size, forwarded so
 * the account's storage allotment matches the cap Dovecot enforces; null
 * means no size was set, and nothing is sent (Drive keeps its default).
 * Returns true when the account is stored.
 */
async function provisionWebmailAccount(address, password, quotaBytes) {
  const secret = config.webmailSsoSecret;
  if (!secret) return false;
  const body = JSON.stringify(
    quotaBytes
      ? { email: address, password, emailQuotaBytes: quotaBytes }
      : { email: address, password }
  );
  const exp = Math.floor(Date.now() / 1000) + 60;
  const jti = crypto.randomBytes(8).toString('hex');
  const payload = `${exp}.${jti}.${crypto.createHash('sha256').update(body).digest('base64url')}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  try {
    const r = await fetch(`http://127.0.0.1:${config.ports.letzmail}/api/internal/mailbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-letz-provision': `${payload}.${sig}` },
      body,
      signal: AbortSignal.timeout(6000)
    });
    return r.ok;
  } catch {
    return false;
  }
}

router.post('/mailboxes', async (req, res) => {
  const b = req.body || {};
  const local = String(b.local || '').trim().toLowerCase();
  const domain = String(b.domain || '').trim().toLowerCase();
  const password = String(b.password || '');
  if (!LOCAL_RE.test(local)) return res.status(400).json({ error: 'Local part must be a-z, 0-9, . _ - (max 64, no leading/trailing dot)' });
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain' });
  if (!canUseDomain(req, domain)) return res.status(403).json({ error: 'That domain does not belong to you' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

  /* The mailbox size, in bytes. Absent means no size was asked for - a
   * password reset leaves whatever the address already had, and an
   * explicit null means unlimited. */
  const hasQuota = 'quotaBytes' in b;
  let quotaBytes = null;
  if (hasQuota && b.quotaBytes !== null && b.quotaBytes !== undefined && b.quotaBytes !== '') {
    const q = Number(b.quotaBytes);
    if (!Number.isInteger(q) || q < MIN_QUOTA_BYTES || q > MAX_QUOTA_BYTES) {
      return res.status(400).json({ error: 'Mailbox size must be between 1 MB and 1 TB' });
    }
    quotaBytes = q;
  }

  try {
    const hash = await hashPassword(password);
    const c = await conn();
    const address = `${local}@${domain}`;
    /* upsert: same address = refresh its password. The size is written only
     * when the caller sent one, so a password reset never clears it. */
    await c.query(
      hasQuota
        ? 'INSERT INTO mailboxes (username, domain, password, quota_bytes) VALUES (?, ?, ?, ?) ' +
            'ON DUPLICATE KEY UPDATE password = VALUES(password), quota_bytes = VALUES(quota_bytes)'
        : 'INSERT INTO mailboxes (username, domain, password, quota_bytes) VALUES (?, ?, ?, NULL) ' +
            'ON DUPLICATE KEY UPDATE password = VALUES(password)',
      hasQuota ? [address, domain, hash, quotaBytes] : [address, domain, hash]
    );
    await c.end();
    /* One action, both records. A password reset lands here too, and the
     * same call refreshes the webmail's stored IMAP credential so the mail
     * keeps syncing instead of failing on the old password. */
    const webmail = await provisionWebmailAccount(address, password, quotaBytes);
    res.status(201).json({ ok: true, address, webmail, quotaBytes });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.delete('/mailboxes/:id', async (req, res) => {
  try {
    const c = await conn();
    const [rows] = await c.query('SELECT id, username, domain FROM mailboxes WHERE id = ?', [req.params.id]);
    if (!rows.length) { await c.end(); return res.status(404).json({ error: 'Mailbox not found' }); }
    const mb = rows[0];
    if (!canUseDomain(req, mb.domain)) { await c.end(); return res.status(403).json({ error: 'Not your mailbox' }); }
    await c.query('DELETE FROM mailboxes WHERE id = ?', [mb.id]);
    await c.end();

    // remove its Maildir - values were regex-validated on insert
    const local = mb.username.split('@')[0];
    if (DOMAIN_RE.test(mb.domain) && LOCAL_RE.test(local)) {
      await run(`rm -rf ${shq(path.join('/var/vmail', mb.domain, local))}`);
    }
    res.json({ ok: true, removed: mb.username });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* --------------------------- DKIM & DNS hints --------------------------- */

router.get('/records/:domain', async (req, res) => {
  const domain = String(req.params.domain || '').toLowerCase();
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain' });
  if (!canUseDomain(req, domain)) return res.status(403).json({ error: 'That domain does not belong to you' });
  try {
    const dkim = await readDkimValue(domain);
    res.json({
      domain,
      zoneInPanel: !!db.findOne('zones', (z) => z.domain === domain),
      dkimReady: !!dkim,
      records: mailRecords(domain, dkim)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/dkim/:domain', async (req, res) => {
  const domain = String(req.params.domain || '').toLowerCase();
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain' });
  if (!canUseDomain(req, domain)) return res.status(403).json({ error: 'That domain does not belong to you' });
  try {
    const value = await ensureDkim(domain);
    res.json({ ok: true, domain, selector: DKIM_SELECTOR, dkim: value });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Generate DKIM if needed and push everything into the panel's zone. */
router.post('/records/:domain/add', async (req, res) => {
  const domain = String(req.params.domain || '').toLowerCase();
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain' });
  if (!canUseDomain(req, domain)) return res.status(403).json({ error: 'That domain does not belong to you' });
  if (!db.findOne('zones', (z) => z.domain === domain)) {
    return res.status(404).json({ error: 'This panel does not host a DNS zone for that domain - use a zone from the DNS section first, or add the records at your provider' });
  }
  try {
    let dkim = await readDkimValue(domain);
    let dkimNote = '';
    if (!dkim) {
      try { dkim = await ensureDkim(domain); }
      catch (e) { dkimNote = `DKIM generation failed: ${e.message}`; }
    }
    const result = await dns.addRecordsToZone(domain, mailRecords(domain, dkim));
    if (!result.ok) return res.status(500).json({ error: result.error });
    res.json({ ok: true, added: result.added, skipped: result.skipped, dkimNote });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* ------------------------- mailbox size (quota) ------------------------ */

const DOVECOT_CONF_DIR = '/etc/dovecot/conf.d';
const DOVECOT_QUOTA_CONF = `${DOVECOT_CONF_DIR}/99-letzcontrol-quota.conf`;
const DOVECOT_SQL = '/etc/dovecot/dovecot-sql.conf.ext';

/* The fallback for a mailbox with no size of its own - more than this disk
 * holds, so unsized mailboxes stay uncapped rather than inheriting a limit.
 * Must match the value written into QUOTA_CONF below. */
const UNLIMITED_BYTES = 10995116277760; // 10 TB

/* Dovecot takes a per-user limit from a `quota_rule` field the userdb
 * returns (see the quota file it ships as 90-quota.conf), so the size lives
 * in the mailbox row rather than in a config file: one number, written when
 * the address is created, enforced against the mail itself.
 *
 * The value is emitted as KiB with an explicit K, never as a bare number:
 * Dovecot reads a bare `storage=` figure as KiB, so the byte count we store
 * came out 1024x too large - a "5 MB" mailbox was enforced as 5 GB and kept
 * accepting mail long after it was meant to be full. Every size this panel
 * accepts is a whole number of KiB, so the conversion is exact.
 *
 * quota_bytes NULL or 0 means no size was set. The explicit fallback keeps
 * the field non-empty (an empty quota_rule is not something to rely on) and
 * points at the same 10 TB the plugin default uses. */
const QUOTA_USER_QUERY =
  "user_query = SELECT CONCAT('/var/vmail/', domain, '/', SUBSTRING_INDEX(username, '@', 1)) AS home, " +
  '5000 AS uid, 5000 AS gid, ' +
  `IF(quota_bytes IS NULL OR quota_bytes = 0, '*:storage=${UNLIMITED_BYTES / 1024}K', ` +
  `CONCAT('*:storage=', ROUND(quota_bytes/1024), 'K')) AS quota_rule ` +
  "FROM mailboxes WHERE username='%u'";

const QUOTA_CONF = [
  '# letzControl: the size of each mailbox.',
  '#',
  '# The limit arrives from the userdb - mailboxes.quota_rule, rewritten into',
  '# dovecot-sql.conf.ext - so it is set per address when the address is',
  '# created instead of being edited into a config file. The maildir backend',
  '# counts usage inside the maildir itself, so no extra table is needed.',
  '#',
  '# A mailbox with no size of its own falls back to the rule here, which is',
  '# more than this disk holds: unsized mailboxes stay uncapped.',
  'mail_plugins = $mail_plugins quota',
  '',
  'plugin {',
  '    quota = maildir:User quota',
  '    quota_rule = *:storage=10T',
  '}',
  ''
].join('\n');

/**
 * Give every mailbox a size: the column, the userdb rule and Dovecot's
 * quota plugin.
 *
 * Idempotent, and meant to run on every start - a fresh install gets the
 * column from CREATE TABLE and everything else from here, an existing one
 * gets all three. Nothing is written unless it differs, so a normal start
 * changes nothing and restarts nothing.
 *
 * A config doveconf refuses is put back exactly as it was before the check
 * rather than left in place: a quota plugin that will not load takes mail
 * delivery down with it, so the file must never survive a failed validation.
 *
 * Returns { changed, error? } - `changed` is what the caller restarts
 * Dovecot for.
 */
async function ensureMailQuota() {
  /* The column. MariaDB's IF NOT EXISTS makes the repeat a no-op, and a
   * missing table simply means mail is not set up on this box yet. */
  try {
    const c = await conn();
    await c.query('ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS quota_bytes BIGINT UNSIGNED NULL');
    await c.end();
  } catch {
    return { changed: false };
  }

  /* Dovecot is optional: without it there is nothing to configure. */
  if (!fs.existsSync(DOVECOT_CONF_DIR)) return { changed: false };

  let changed = false;

  /* The userdb rule. Rewritten only when the line actually differs, so a run
   * that already has the right one changes nothing - and a run carrying an
   * older or wrong form (the bare-bytes one that came out 1024x too large)
   * gets corrected rather than left alone merely for mentioning quota_rule. */
  try {
    const before = await fsp.readFile(DOVECOT_SQL, 'utf8');
    const line = (before.match(/^user_query = .*$/m) || [''])[0];
    /* A line that mentions domain_settings is ensureSieve's combined
     * form: it carries this same quota rule in its first branch, so
     * rewriting it back to the plain form would start a write-war on
     * every start. */
    if (line && line !== QUOTA_USER_QUERY && !line.includes('domain_settings')) {
      await fsp.writeFile(DOVECOT_SQL, before.replace(/^user_query = .*$/m, QUOTA_USER_QUERY));
      changed = true;
    }
  } catch {
    /* the wizard has not written it yet - the next run picks it up */
  }

  /* The plugin itself. */
  const was = await fsp.readFile(DOVECOT_QUOTA_CONF, 'utf8').catch(() => '');
  if (was !== QUOTA_CONF) {
    await fsp.mkdir(DOVECOT_CONF_DIR, { recursive: true });
    await fsp.writeFile(DOVECOT_QUOTA_CONF, QUOTA_CONF);
    const check = await run('doveconf -n');
    if (!check.ok) {
      if (was) await fsp.writeFile(DOVECOT_QUOTA_CONF, was);
      else await fsp.rm(DOVECOT_QUOTA_CONF, { force: true });
      return {
        changed: false,
        error: (check.stderr || check.stdout || 'doveconf refused the quota config').trim().slice(0, 300)
      };
    }
    changed = true;
  }

  return { changed };
}

/* ------------------------- sieve rules ------------------------------ */
/* Per-mailbox forwarding and auto-reply, plus per-domain catch-all -
 * all of it file-based: the panel writes each mailbox's active sieve
 * script (~/.dovecot.sieve, the package default on both boxes) and the
 * JSON it was generated from sits next to it, so a mailbox carries its
 * own rules. The script runs at LMTP delivery only: the plugin is
 * scoped to `protocol lmtp` because IMAP/POP never deliver mail, and
 * the IMAP login path has no LDA to run a script anyway.
 *
 * Catch-all works by teaching TWO queries the same trick - a UNION
 * branch that resolves an unknown recipient of a domain with catch-all
 * on to the target mailbox's path. Postfix then accepts the address and
 * Dovecot delivers it into the target's maildir. Both branches read the
 * panel's domain_settings table, which is empty by default: with no
 * catch-all configured the queries behave exactly as before. */

const DOVECOT_SIEVE_CONF = `${DOVECOT_CONF_DIR}/99-letzcontrol-sieve.conf`;
const MAILBOX_MAPS_CF = '/etc/postfix/mysql-virtual-mailbox-maps.cf';
const SIEVE_SETTINGS_FILE = '.letzcontrol-sieve.json';
const SIEVE_SCRIPT_FILE = '.dovecot.sieve';
/* compiled forms dovecot may leave behind - all removed when the script
 * changes, so a stale binary never serves old rules */
const SIEVE_BINARY_FILES = ['.dovecot.svbin', path.join('sieve', 'active.svbin')];

const SIEVE_CONF = [
  '# letzControl: per-mailbox rules - forwarding and auto-reply.',
  '#',
  '# Scoped to LMTP on purpose. A sieve script runs as a message is',
  '# delivered; loading the plugin into IMAP/POP would serve nothing',
  '# (those protocols never deliver mail) and IMAP has no LDA to run it.',
  'protocol lmtp {',
  '    mail_plugins = $mail_plugins sieve',
  '}',
  ''
].join('\n');

/* The same quota rule the plain user_query carries, in both branches -
 * the catch-all branch resolves to the TARGET's quota, not the
 * original recipient's (there is no row for the recipient). */
const storageRule = (alias) => {
  const p = alias ? `${alias}.` : '';
  return `IF(${p}quota_bytes IS NULL OR ${p}quota_bytes = 0, '*:storage=${UNLIMITED_BYTES / 1024}K', ` +
    `CONCAT('*:storage=', ROUND(${p}quota_bytes / 1024), 'K'))`;
};

const SIEVE_USER_QUERY =
  "user_query = SELECT CONCAT('/var/vmail/', domain, '/', SUBSTRING_INDEX(username, '@', 1)) AS home, " +
  '5000 AS uid, 5000 AS gid, ' +
  `${storageRule('')} AS quota_rule FROM mailboxes WHERE username='%u' ` +
  'UNION ALL ' +
  "SELECT CONCAT('/var/vmail/', s.domain, '/', SUBSTRING_INDEX(s.catchall_target, '@', 1)) AS home, " +
  '5000 AS uid, 5000 AS gid, ' +
  `${storageRule('t')} AS quota_rule ` +
  'FROM domain_settings s JOIN mailboxes t ON t.username = s.catchall_target ' +
  "WHERE s.catchall_target IS NOT NULL AND s.domain = '%d' AND '%u' NOT IN (SELECT username FROM mailboxes)";

/* Postfix's virtual_mailbox_maps: the original row for a real mailbox,
 * plus the catch-all target's path for an unknown address of a domain
 * that has one. %s is the full recipient address (that is what the
 * original query matches on, so the placeholder meaning is unchanged). */
const SIEVE_MAILBOX_MAP_QUERY =
  "query = SELECT CONCAT(domain, '/', SUBSTRING_INDEX(username, '@', 1)) FROM mailboxes WHERE username='%s' " +
  'UNION ALL ' +
  "SELECT CONCAT(s.domain, '/', SUBSTRING_INDEX(s.catchall_target, '@', 1)) FROM domain_settings s " +
  'JOIN mailboxes t ON t.username = s.catchall_target ' +
  "WHERE s.catchall_target IS NOT NULL AND s.domain = SUBSTRING_INDEX('%s', '@', -1) " +
  "AND '%s' NOT IN (SELECT username FROM mailboxes)";

const sieveHome = (username) => {
  const [local, domain] = String(username).split('@');
  return path.join(VMAIL_ROOT, domain || '', local || '');
};

/** A sieve quoted string: backslash and quote escaped, nothing else
 *  touched - the value goes into a config-like language where an
 *  unescaped quote ends the string. Real newlines inside the quotes
 *  are accepted by Dovecot's compiler (sievec verifies this on both
 *  boxes), so a multi-line vacation message needs no other form. */
function sieveQuote(s) {
  return `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** The generated script. Pure: settings + the mailbox address in, the
 *  whole file out - which is what the tests pin down. */
function sieveScript(settings, address) {
  const ext = new Set();
  const parts = ['# letzControl generated - saving the rules again rewrites this file.'];
  const ar = settings.autoReply;
  const fw = settings.forward;

  if (ar.enabled) {
    ext.add('vacation');
    parts.push(
      '# auto-reply: never answer a machine, a list or spam. vacation itself',
      '# keeps to one reply per sender per day.',
      'if not anyof (',
      '    header :contains "Auto-Submitted" ["auto-replied", "auto-generated"],',
      '    header :contains "X-Auto-Response-Suppress" ["OOF", "AutoReply"],',
      '    header :contains "Precedence" ["bulk", "list", "junk"],',
      '    header :contains "List-Id" "<",',
      '    header :contains "X-Spam" "yes"',
      ') {',
      '    vacation',
      '        :days 1',
      `        :from ${sieveQuote(address)}`,
      `        :subject ${sieveQuote(ar.subject)}`,
      `        ${sieveQuote(ar.message)};`,
      '}'
    );
  }

  if (fw.enabled && fw.to.length) {
    /* redirect is a BASE command in Dovecot's sieve - requiring it as a
     * capability is a compile error ("always available"). Only copy (the
     * :copy parameter) and vacation are real extensions here. */
    if (fw.mode !== 'move') ext.add('copy');
    parts.push(
      fw.mode === 'move'
        ? '# forward and do not keep a local copy'
        : '# forward; a copy stays in this mailbox'
    );
    for (const to of fw.to) {
      parts.push(`redirect${fw.mode === 'move' ? '' : ' :copy'} ${sieveQuote(to)};`);
    }
    if (fw.mode === 'move') parts.push('discard;');
  }

  const requires = [...ext].sort();
  const head = requires.length
    ? [`require [${requires.map((e) => `"${e}"`).join(', ')}];`, '']
    : []; // only base commands: no require line at all
  return [...head, ...parts, ''].join('\n');
}

/** Bounds-check what the form sent: unknown fields dropped, addresses
 *  filtered and capped, newlines normalized. Returns { error } or
 *  { settings } - never throws on hostile input. */
function normalizeSieveSettings(input) {
  const out = {
    forward: { enabled: false, to: [], mode: 'keep' },
    autoReply: { enabled: false, subject: '', message: '' }
  };
  const f = input && typeof input === 'object' ? input.forward : null;
  if (f && typeof f === 'object') {
    out.forward.enabled = !!f.enabled;
    out.forward.mode = f.mode === 'move' ? 'move' : 'keep';
    const list = Array.isArray(f.to) ? f.to : String(f.to || '').split(/[\n,;]+/);
    out.forward.to = [...new Set(
      list.map((s) => String(s).trim().toLowerCase())
        .filter((s) => /^[^\s@,;]{1,64}@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(s))
    )].slice(0, 5);
    if (out.forward.enabled && !out.forward.to.length) {
      return { error: 'Forwarding needs at least one valid address (name@host.tld)' };
    }
  }
  const a = input && typeof input === 'object' ? input.autoReply : null;
  if (a && typeof a === 'object') {
    out.autoReply.enabled = !!a.enabled;
    out.autoReply.subject = String(a.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    /* Control characters other than newline/tab have no business in a
     * script that runs on every delivery - strip them, cap the size. */
    out.autoReply.message = String(a.message || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0009\u000b\u000c\u000e-\u001f]/g, '')
      .replace(/\n{4,}/g, '\n\n\n')
      .slice(0, 4000);
    if (out.autoReply.enabled && (!out.autoReply.subject || !out.autoReply.message.trim())) {
      return { error: 'Auto-reply needs both a subject and a message' };
    }
  }
  return { settings: out };
}

const DOMAIN_SETTINGS_DDL =
  'CREATE TABLE IF NOT EXISTS domain_settings (' +
  'domain VARCHAR(253) NOT NULL PRIMARY KEY, catchall_target VARCHAR(255) NULL) ' +
  'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci';

/**
 * Install and wire the sieve feature: package, plugin scope, the
 * domain_settings table, and both catch-all queries. Idempotent like
 * ensureMailQuota - a run where nothing differs changes nothing.
 *
 * The package comes FIRST: `mail_plugins = sieve` with no plugin on
 * disk makes Dovecot refuse to start, so the config file must never
 * land before dpkg confirms the package. A config doveconf refuses is
 * put back exactly as it was (same rollback as the quota file).
 *
 * Returns { changed, error? } - `changed` is what reloads Dovecot.
 */
async function ensureSieve() {
  if (!fs.existsSync(DOVECOT_CONF_DIR)) return { changed: false };

  const pkg = await run('dpkg -s dovecot-sieve');
  if (!pkg.ok) {
    const inst = await run('DEBIAN_FRONTEND=noninteractive apt-get install -y dovecot-sieve', { timeout: 300_000 });
    if (!inst.ok) {
      return {
        changed: false,
        error: `dovecot-sieve is not installed and could not be installed: ${(inst.stderr || inst.stdout || '').trim().slice(0, 300)}`
      };
    }
  }

  /* The table both catch-all branches read - created before either
   * query that names it is written. The JOIN in those queries compares
   * its columns against mailboxes', so the collation must be the same
   * one: a mismatch is "Illegal mix of collations", which fails the
   * whole user_query - and with it every delivery. */
  try {
    const c = await conn();
    await c.query(DOMAIN_SETTINGS_DDL);
    const [want] = await c.query(
      "SELECT COLLATION_NAME AS c FROM information_schema.COLUMNS " +
      "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mailboxes' AND COLUMN_NAME = 'username'"
    );
    const [have] = await c.query(
      "SELECT COLLATION_NAME AS c FROM information_schema.COLUMNS " +
      "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'domain_settings' AND COLUMN_NAME = 'domain'"
    );
    if (want[0] && have[0] && want[0].c !== have[0].c && /^[a-z0-9_]+$/i.test(want[0].c)) {
      /* An already-created table keeps whatever it was made with - line
       * it up with mailboxes before any query joins across the two. */
      await c.query(`ALTER TABLE domain_settings CONVERT TO CHARACTER SET utf8mb4 COLLATE ${want[0].c}`);
    }
    await c.end();
  } catch (e) {
    return { changed: false, error: `could not create domain_settings: ${e.message}` };
  }

  let changed = false;

  /* Dovecot's user_query: upgraded to the combined form (quota +
   * catch-all). ensureMailQuota leaves a line that already mentions
   * domain_settings alone, so the two never write-war. */
  try {
    const before = await fsp.readFile(DOVECOT_SQL, 'utf8');
    const line = (before.match(/^user_query = .*$/m) || [''])[0];
    if (line && line !== SIEVE_USER_QUERY) {
      await fsp.writeFile(DOVECOT_SQL, before.replace(/^user_query = .*$/m, SIEVE_USER_QUERY));
      changed = true;
    }
  } catch { /* the wizard has not written it yet */ }

  /* Postfix's mailbox map: same line-replacement treatment. */
  try {
    const before = await fsp.readFile(MAILBOX_MAPS_CF, 'utf8');
    const line = (before.match(/^query = .*$/m) || [''])[0];
    if (line && line !== SIEVE_MAILBOX_MAP_QUERY) {
      await fsp.writeFile(MAILBOX_MAPS_CF, before.replace(/^query = .*$/m, SIEVE_MAILBOX_MAP_QUERY));
      changed = true;
    }
  } catch { /* mail is not set up on this box */ }

  /* The plugin scope itself. */
  const was = await fsp.readFile(DOVECOT_SIEVE_CONF, 'utf8').catch(() => '');
  if (was !== SIEVE_CONF) {
    await fsp.mkdir(DOVECOT_CONF_DIR, { recursive: true });
    await fsp.writeFile(DOVECOT_SIEVE_CONF, SIEVE_CONF);
    const check = await run('doveconf -n');
    if (!check.ok) {
      if (was) await fsp.writeFile(DOVECOT_SIEVE_CONF, was);
      else await fsp.rm(DOVECOT_SIEVE_CONF, { force: true });
      return {
        changed: false,
        error: (check.stderr || check.stdout || 'doveconf refused the sieve config').trim().slice(0, 300)
      };
    }
    changed = true;
  }

  return { changed };
}

async function readSieveSettings(username) {
  try {
    const raw = await fsp.readFile(path.join(sieveHome(username), SIEVE_SETTINGS_FILE), 'utf8');
    const norm = normalizeSieveSettings(JSON.parse(raw));
    return norm.settings || null;
  } catch { return null; }
}

/* Write (or remove) the active script. Every generated file is handed
 * to uid5000: Dovecot compiles the script as the mail user at delivery
 * time and needs to read the script and write the binary beside it. */
async function writeSieveScript(username, settings) {
  const home = sieveHome(username);
  /* A mailbox that has never received mail has no home yet - Dovecot
   * creates it on first delivery, but rules can be set before then.
   * Same owner Dovecot would use, so it can still create the maildir. */
  await fsp.mkdir(home, { recursive: true }).catch(() => {});
  await fsp.chown(home, 5000, 5000).catch(() => {});
  const active = path.join(home, SIEVE_SCRIPT_FILE);
  const settingsFile = path.join(home, SIEVE_SETTINGS_FILE);
  const enabled = settings.forward.enabled || settings.autoReply.enabled;

  if (!enabled) {
    await fsp.rm(active, { force: true });
    await fsp.rm(settingsFile, { force: true });
  } else {
    await fsp.writeFile(settingsFile, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    await fsp.writeFile(active, sieveScript(settings, username), { mode: 0o644 });
    await fsp.chown(settingsFile, 5000, 5000).catch(() => {});
    await fsp.chown(active, 5000, 5000).catch(() => {});
  }
  for (const bin of SIEVE_BINARY_FILES) {
    await fsp.rm(path.join(home, bin), { force: true });
  }
}

/* Read-only state for the UI: no package installs, no writes - the
 * first save (and every panel start) runs ensureSieve instead. */
router.get('/sieve', async (req, res) => {
  try {
    const c = await conn();
    const [rows] = await c.query('SELECT username, domain FROM mailboxes ORDER BY domain, username');
    let catchalls = [];
    try { const [cc] = await c.query('SELECT domain, catchall_target FROM domain_settings'); catchalls = cc; }
    catch { /* table not created yet */ }
    await c.end();

    const rules = {};
    for (const mb of rows) {
      if (!canUseDomain(req, mb.domain)) continue;
      const s = await readSieveSettings(mb.username);
      if (s) rules[mb.username] = s;
    }
    const catchallMap = {};
    for (const cc of catchalls) {
      if (canUseDomain(req, cc.domain)) catchallMap[cc.domain] = cc.catchall_target;
    }

    res.json({
      ok: true,
      package: (await run('dpkg -s dovecot-sieve')).ok,
      conf: fs.existsSync(DOVECOT_SIEVE_CONF),
      rules,
      catchalls: catchallMap
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/sieve', async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim().toLowerCase();
  const at = username.lastIndexOf('@');
  if (at < 1) return res.status(400).json({ error: 'Invalid address' });
  const local = username.slice(0, at);
  const domain = username.slice(at + 1);
  if (!LOCAL_RE.test(local) || !DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid address' });
  if (!canUseDomain(req, domain)) return res.status(403).json({ error: 'That domain does not belong to you' });

  const norm = normalizeSieveSettings(b.settings);
  if (norm.error) return res.status(400).json({ error: norm.error });

  try {
    const c = await conn();
    const [have] = await c.query('SELECT id FROM mailboxes WHERE username = ?', [username]);
    await c.end();
    if (!have.length) return res.status(404).json({ error: 'No such mailbox' });

    const ens = await ensureSieve();
    if (ens.error) return res.status(500).json({ error: ens.error });

    await writeSieveScript(username, norm.settings);
    if (ens.changed) await run('systemctl try-restart dovecot');
    res.json({ ok: true, settings: norm.settings });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/sieve/catchall', async (req, res) => {
  const b = req.body || {};
  const domain = String(b.domain || '').trim().toLowerCase();
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain' });
  if (!canUseDomain(req, domain)) return res.status(403).json({ error: 'That domain does not belong to you' });

  const ens = await ensureSieve();
  if (ens.error) return res.status(500).json({ error: ens.error });

  let c;
  try {
    c = await conn();
    if (b.target === null || b.target === undefined || b.target === '') {
      await c.query('DELETE FROM domain_settings WHERE domain = ?', [domain]);
      if (ens.changed) await run('systemctl try-restart dovecot');
      return res.json({ ok: true, target: null });
    }
    const target = String(b.target).trim().toLowerCase();
    if (!target.endsWith(`@${domain}`)) {
      return res.status(400).json({ error: `Catch-all must be a mailbox on ${domain}` });
    }
    const [have] = await c.query('SELECT id FROM mailboxes WHERE username = ?', [target]);
    if (!have.length) return res.status(400).json({ error: `No such mailbox: ${target}` });
    await c.query(
      'INSERT INTO domain_settings (domain, catchall_target) VALUES (?, ?) ' +
      'ON DUPLICATE KEY UPDATE catchall_target = VALUES(catchall_target)',
      [domain, target]
    );
    if (ens.changed) await run('systemctl try-restart dovecot');
    res.json({ ok: true, target });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    if (c) await c.end().catch(() => {});
  }
});

/* ------------------------- mail.<domain> vhosts ------------------------ */

const mailHost = (domain) => `mail.${domain}`;
const MAIL_VHOST = (hostname) => path.join('/etc/nginx/sites-available', `webmail-${hostname}.conf`);
const MAIL_VHOST_ENABLED = (hostname) => path.join('/etc/nginx/sites-enabled', `webmail-${hostname}.conf`);
const LETSENCRYPT = '/etc/letsencrypt/live';

/** Is there a certificate on disk that covers this name? */
function certExists(hostname) {
  return (
    fs.existsSync(path.join(LETSENCRYPT, hostname, 'fullchain.pem')) &&
    fs.existsSync(path.join(LETSENCRYPT, hostname, 'privkey.pem'))
  );
}

/** Does this name resolve to this server? */
async function pointsHere(hostname) {
  const ip = dns.serverIp();
  try {
    return (await dnsPromises.resolve4(hostname)).includes(ip);
  } catch {
    return false;
  }
}

/**
 * The nginx vhost for the mail hostname.
 *
 * Written twice: once over plain HTTP so certbot has a server block to
 * validate against, and once with the certificate. The plain version serves
 * the webmail too, so the name is usable in the meantime rather than being a
 * dead end.
 *
 * The proxy is at the root - no prefix - because the webmail addresses its
 * scripts and API from the root. Buffering is off because it pushes updates
 * over SSE, and the body limit is raised because attachments are uploaded
 * straight to it.
 */
function mailVhost(domain, { secure }) {
  const hostname = mailHost(domain);
  const pass = `    location / {
        proxy_pass http://127.0.0.1:${config.ports.letzmail};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # Attachments are uploaded straight to the webmail, past the panel's
        # own limit.
        client_max_body_size 32m;
        # The webmail pushes updates over server-sent events; buffering them
        # would hold every notification until the buffer filled.
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
`;
  if (!secure) {
    return `# letzControl webmail: ${hostname}
server {
    listen 80;
    server_name ${hostname};
${pass}}
`;
  }
  const cert = path.join(LETSENCRYPT, hostname);
  return `# letzControl webmail: ${hostname}
server {
    listen 80;
    server_name ${hostname};
    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name ${hostname};
    ssl_certificate     ${cert}/fullchain.pem;
    ssl_certificate_key ${cert}/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
${pass}}
`;
}

/**
 * Make sure every domain that carries mail is served at mail.<domain>.
 *
 * Idempotent: a vhost that already says exactly this is left alone, so a
 * normal start changes nothing and reloads nothing. Certificates are issued
 * here too, but only for a name that already resolves to this server - a
 * certificate cannot be obtained otherwise, and trying would just fail on
 * every start.
 *
 * Returns { changed, problems } - `changed` is what the caller reloads
 * nginx for, `problems` is what the operator has to do by hand (almost
 * always one missing A record).
 */
async function ensureMailHostnames() {
  /* The panel's own sites as well as the domains that carry mail.
   *
   * The /webmail alias sends any site to mail.<domain>, so a name that has a
   * certificate but no vhost of its own is answered with whatever certificate
   * nginx has for the default server - an SSL error where a webmail should
   * be. mail.dhubripgttcollege.in was exactly that: certificate on disk,
   * A record pointing here, no block to serve it. */
  const wanted = new Set();
  try {
    const c = await conn();
    const [rows] = await c.query('SELECT DISTINCT domain FROM mailboxes');
    await c.end();
    for (const r of rows) if (DOMAIN_RE.test(r.domain)) wanted.add(r.domain);
  } catch {
    /* mail is not set up on this box yet - the sites still count */
  }
  for (const s of db.all('sites')) if (DOMAIN_RE.test(s.domain)) wanted.add(s.domain);

  const problems = [];
  const written = [];
  let changed = 0;

  /* Only a name that resolves here, or one we already hold a certificate
   * for, is worth a block: anything else would be one nothing can reach.
   * These are the same two conditions webmailTarget uses to decide where the
   * alias sends the browser, so the redirect and the vhost can never
   * disagree - one cannot point at a name the other did not build. */
  const domains = [];
  const skipped = [];
  for (const domain of wanted) {
    const hostname = mailHost(domain);
    if (certExists(hostname) || (await pointsHere(hostname))) {
      domains.push(domain);
    } else {
      /* Silently dropping the name here is what made mail.letzshop.co.in go
       * missing with nothing in the log to explain it: the certificate phase
       * below reports a name that does not point here, but this gate runs
       * first and said nothing at all. The operator needs to see which names
       * were left out, and the record to add. */
      skipped.push(hostname);
    }
  }
  if (skipped.length) {
    console.warn(
      `[letzControl] mail hostnames not built (no certificate and DNS does not point here): ${skipped.join(', ')}`
    );
    console.warn(`[letzControl] add an A record for each pointing at ${dns.serverIp()}, then restart the panel`);
  }
  if (!domains.length) return { changed: 0, problems: [] };

  /* 1. A vhost for each - plain until there is a certificate. */
  for (const domain of domains) {
    const hostname = mailHost(domain);
    try {
      const file = MAIL_VHOST(hostname);
      const want = mailVhost(domain, { secure: certExists(hostname) });
      const have = await fsp.readFile(file, 'utf8').catch(() => null);
      if (have === want) continue;
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, want);
      await fsp.rm(MAIL_VHOST_ENABLED(hostname), { force: true });
      await fsp.symlink(file, MAIL_VHOST_ENABLED(hostname));
      written.push(hostname);
      changed++;
    } catch (e) {
      problems.push(`${hostname}: ${e.message}`);
    }
  }

  const check = changed ? await run('nginx -t') : { ok: true };
  if (!check.ok) {
    /* A vhost nginx will not accept takes every site on the box down with
     * it, so withdraw what THIS run wrote rather than leave one in place.
     * Only those: a block that was already on disk and parsed before this
     * run is not this run's to delete. */
    for (const hostname of written) {
      await fsp.rm(MAIL_VHOST(hostname), { force: true });
      await fsp.rm(MAIL_VHOST_ENABLED(hostname), { force: true });
    }
    console.error('[letzControl] mail hostname vhosts withdrawn - nginx refused them:', (check.stderr || '').trim().slice(0, 300));
    return { changed: 0, problems: ['the mail hostname vhosts were refused by nginx and have been withdrawn'] };
  }

  /* Serve them before asking certbot to validate against them: the
   * challenge is fetched over plain HTTP from the running server, so a block
   * that only exists on disk is not enough. */
  if (changed) {
    const reload = await run('systemctl reload nginx');
    if (!reload.ok) {
      problems.push('nginx could not be reloaded, so no certificate was attempted');
      return { changed: 0, problems };
    }
  }

  /* 2. Certificates, for names that already resolve here. */
  for (const domain of domains) {
    const hostname = mailHost(domain);
    if (certExists(hostname)) continue;
    if (!(await pointsHere(hostname))) {
      problems.push(
        `${hostname} does not point at this server - add an A record for it `
          + `pointing at ${dns.serverIp()}, then restart the panel`
      );
      continue;
    }
    const email = config.certbotEmail ? `-m ${config.certbotEmail} --agree-tos` : '--register-unsafely-without-email';
    const cert = await run(
      `certbot certonly --nginx -d ${shq(hostname)} ${email} --cert-name ${shq(hostname)} --expand --non-interactive`,
      { timeout: 180_000 }
    );
    if (!cert.ok) {
      /* The plain vhost stays, so the name still serves the webmail over
       * http. Certbot edits the file while it works, so the canonical
       * version is written back rather than leaving its copy behind. */
      await fsp.writeFile(MAIL_VHOST(hostname), mailVhost(domain, { secure: false }));
      problems.push(`${hostname}: the certificate could not be issued (${(cert.stdout + cert.stderr).trim().slice(0, 200)})`);
      changed++;
      continue;
    }
    await fsp.writeFile(MAIL_VHOST(hostname), mailVhost(domain, { secure: true }));
    changed++;
  }

  if (changed) {
    const after = await run('nginx -t');
    if (!after.ok) {
      console.error('[letzControl] mail hostname config refused after the certificate:', (after.stderr || '').trim().slice(0, 300));
      return { changed: 0, problems };
    }
  }
  return { changed, problems };
}

/* ------------------- what the webmail asks this panel ------------------ */

/**
 * Every domain this panel manages: its sites, plus the domains that carry
 * mail.
 *
 * The webmail asks for this so its People list can be filtered by domain -
 * it cannot see the panel's sites any other way, and deriving the list from
 * its own accounts would hide a domain that has no accounts yet, which is
 * exactly the one an administrator goes looking for.
 */
async function panelDomains() {
  const set = new Set();
  for (const s of db.all('sites')) if (DOMAIN_RE.test(s.domain)) set.add(s.domain);
  try {
    const c = await conn();
    const [rows] = await c.query('SELECT DISTINCT domain FROM mailboxes');
    await c.end();
    for (const r of rows) if (DOMAIN_RE.test(r.domain)) set.add(r.domain);
  } catch {
    /* mail is not set up on this box - the sites still count */
  }
  return [...set].sort();
}

/** The webmail signs `<timestamp>.domains` with the shared secret. */
function domainsAccepted(req) {
  const secret = config.webmailSsoSecret;
  if (!secret) return false;
  const header = String(req.headers['x-letz-domains'] || '');
  const dot = header.indexOf('.');
  if (dot < 1) return false;
  const ts = Number(header.slice(0, dot));
  const sig = header.slice(dot + 1);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 120) return false;
  const expect = crypto.createHmac('sha256', secret).update(`${ts}.domains`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* The webmail has no session on this side and must not get one, so it
 * signs the request with the shared secret instead - the same secret the
 * SSO tickets use. Mounted without requireAuth in server.js, because this
 * is the only route here that is meant to be called without a cookie. */
const internalRouter = express.Router();

internalRouter.get('/domains', async (req, res) => {
  if (!domainsAccepted(req)) return res.status(401).json({ error: 'Not accepted.' });
  try {
    res.json({ domains: await panelDomains() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* ---------------------- queue / tracking / relay ------------------------ */

/** One mail.log or journal line into a structured event. Returns null for
 *  anything that is not a syslog-shaped line - the parser is fed whatever
 *  a text search matched, so it must not throw on odd input. */
function parseMailLogLine(line) {
  const s = String(line);
  const m = s.match(
    /^(?:([A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2})|(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[+-]\d{2}:?\d{2}|Z)?))\s+\S+\s+([A-Za-z0-9_./-]+?)(?:\[\d+\])?:\s*(.*)$/
  );
  if (!m) return null;
  const msg = m[4];
  const ev = { ts: m[1] || m[2], unit: m[3], message: msg };
  const qid = msg.match(/^([A-F0-9]{6,24}):\s/);
  if (qid) ev.queueId = qid[1];
  const from = msg.match(/\bfrom=<([^>]*)>/);
  if (from) ev.from = from[1];
  const to = msg.match(/\bto=<([^>]*)>/);
  if (to) ev.to = to[1];
  const status = msg.match(/\bstatus=(\w+)/);
  if (status) ev.status = status[1];
  const relay = msg.match(/\brelay=([^,\s(]+)/);
  if (relay) ev.relay = relay[1];
  const user = msg.match(/\buser=<([^>]*)>/);
  if (user) ev.user = user[1];
  /* The parenthesised tail on deferred/bounced lines is the receiving
   * server's own words ("host ... said 550 ...") - the whole point of
   * looking a message up. */
  const tail = status && ['deferred', 'bounced', 'failed'].includes(status[1])
    ? msg.match(/\(([^)]{1,400})\)\s*$/)
    : null;
  if (tail) ev.detail = tail[1];
  return ev;
}

/** A relay setting, as postfix wants it: host, host:port or [host]:port.
 *  Empty clears the relay (direct delivery). */
function normalizeRelayhost(v) {
  const h = String(v || '').trim();
  if (!h) return { ok: true, value: '' };
  if (!/^\[?[a-z0-9]([a-z0-9.-]*[a-z0-9])?\]?(?::\d{1,5})?$/i.test(h)) {
    return { ok: false, error: 'Relay must be host, host:port or [host]:port (e.g. [smtp.example.com]:587)' };
  }
  const port = h.includes(':') ? Number(h.split(':').pop()) : null;
  if (port && (port < 1 || port > 65535)) return { ok: false, error: 'Port must be 1-65535' };
  return { ok: true, value: h };
}

/** Read the stored SMTP login for a relay, if any (root-only file; the
 *  panel runs as root and never returns the password to the client). */
async function relayCredentials(relayhost) {
  try {
    const raw = await fsp.readFile('/etc/postfix/sasl_passwd', 'utf8');
    for (const line of raw.split('\n')) {
      const t = line.trim().split(/\s+/);
      if (t.length >= 3 && t[0] === relayhost) return { user: t[1], pass: t.slice(2).join(' ') };
    }
  } catch { /* no map yet */ }
  return { user: '', pass: '' };
}

/** Talk SMTP to a relay - greeting, EHLO, optional AUTH, QUIT. Nothing is
 *  sent: the transaction never reaches DATA, so a successful test leaves
 *  no message anywhere. Reports each step because "it failed" is useless
 *  without knowing at which word. */
function smtpProbe(host, port, user, pass, ehloName) {
  const net = require('net');
  const steps = [];
  return new Promise((resolve) => {
    let done = false;
    let acc = '';
    let expect = null;
    const finish = (ok, note) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch { /* already gone */ }
      resolve({ ok, steps, note });
    };
    const sock = net.connect({ host, port, timeout: 8000 });
    sock.setTimeout(15000, () => finish(false, 'timed out waiting for the relay'));
    sock.on('error', (e) => {
      steps.push({ step: 'connect', ok: false, detail: e.message });
      finish(false, `could not connect to ${host}:${port} - ${e.message}`);
    });
    const send = (s) => sock.write(s + '\r\n');
    const onLine = (l) => {
      const code = /^\d{3}/.test(l) ? Number(l.slice(0, 3)) : 0;
      if (l[3] === '-') return; // keep collecting a multiline reply
      const say = (step, ok, detail) => steps.push({ step, ok, detail: detail.slice(0, 200) });
      if (expect === null) {
        say('greeting', code === 220, l);
        if (code !== 220) return finish(false, 'the relay did not send an SMTP greeting');
        expect = 'ehlo';
        send(`EHLO ${ehloName || 'localhost'}`);
        return;
      }
      if (expect === 'ehlo') {
        say('ehlo', code === 250, l);
        if (code !== 250) return finish(false, 'EHLO was refused');
        if (user) { expect = 'auth-user'; send('AUTH LOGIN'); return; }
        expect = 'quit'; send('QUIT'); return;
      }
      if (expect === 'auth-user') {
        if (code === 334) { expect = 'auth-pass'; send(Buffer.from(user).toString('base64')); return; }
        say('auth', false, l);
        return finish(false, 'AUTH was refused before credentials');
      }
      if (expect === 'auth-pass') {
        if (code === 334) { expect = 'auth-done'; send(Buffer.from(pass).toString('base64')); return; }
        say('auth', false, l);
        return finish(false, 'AUTH was refused');
      }
      if (expect === 'auth-done') {
        say('auth', code === 235, l);
        if (code !== 235) return finish(false, `login rejected: ${l.slice(0, 120)}`);
        expect = 'quit'; send('QUIT'); return;
      }
      if (expect === 'quit') {
        say('quit', code === 221, l);
        return finish(steps.every((s) => s.ok), 'handshake complete - nothing was sent');
      }
    };
    sock.on('data', (d) => {
      acc += d.toString('utf8');
      let i;
      while ((i = acc.indexOf('\r\n')) !== -1) {
        const l = acc.slice(0, i);
        acc = acc.slice(i + 2);
        if (l) onLine(l);
        if (done) return;
      }
    });
  });
}

/** The whole delivery log for one search term: last 4 MB of the log (or
 *  the journal where there is no log file - some boxes log nowhere else),
 *  filtered in-process so a query never becomes shell input. */
async function trackingSearch(q, limit) {
  const sources = ['/var/log/mail.log', '/var/log/syslog'];
  let source = sources.find((f) => {
    try { return fs.statSync(f).size > 0; } catch { return false; }
  });
  let raw;
  if (source) {
    raw = ((await run(`tail -c 4000000 ${shq(source)} 2>/dev/null`)).stdout) || '';
  } else {
    source = 'journal';
    raw = ((await run('journalctl -n 4000 --no-pager -o short 2>/dev/null')).stdout) || '';
  }
  const needle = q.toLowerCase();
  const events = [];
  for (const line of raw.split('\n')) {
    if (!line || line.toLowerCase().indexOf(needle) === -1) continue;
    const ev = parseMailLogLine(line);
    if (ev) events.push(ev);
  }
  return { source, total: events.length, events: events.slice(-limit).reverse() };
}

/* The queue, in full: status only ever carries the first twenty. */
router.get('/queue', requireAdmin, async (_req, res) => {
  const q = await queue();
  res.json({
    count: q.length,
    messages: q,
    oldestAt: q.length ? Math.min(...q.map((m) => m.arrivedAt || Date.now())) : null
  });
});

/** One message: delete it, hold it, release it, or requeue it - the four
 *  things postsuper can do, and the only sensible answers to "this
 *  message is stuck". */
router.post('/queue/:id/action', requireAdmin, async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9]{6,24}$/.test(id)) return res.status(400).json({ error: 'Invalid queue id' });
  const flags = { delete: '-d', hold: '-h', unhold: '-H', requeue: '-r' };
  const flag = flags[String((req.body || {}).action || '')];
  if (!flag) return res.status(400).json({ error: 'Action must be delete, hold, unhold or requeue' });
  const r = await run(`postsuper ${flag} ${shq(id)}`);
  res.json({ ok: r.ok, output: ((r.stdout || '') + (r.stderr || '')).trim() });
});

/* Where did my mail go: the delivery log, newest first. */
router.get('/tracking', requireAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 3) return res.status(400).json({ error: 'Type at least 3 characters (an address, a domain or a queue id)' });
  if (/[\r\n\0]/.test(q)) return res.status(400).json({ error: 'One search term, no line breaks' });
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 10), 300);
  try {
    res.json(await trackingSearch(q, limit));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* The outgoing relay: what is configured, and changing it. */

router.get('/relay', requireAdmin, async (_req, res) => {
  const r = await run('postconf -h relayhost smtp_sasl_auth_enable 2>/dev/null');
  const [relayhost = '', sasl = ''] = r.stdout.split('\n');
  const host = relayhost.trim();
  const creds = host ? await relayCredentials(host) : { user: '', pass: '' };
  res.json({
    relayhost: host,
    auth: sasl.trim() === 'yes' && !!creds.user,
    user: creds.user
  });
});

router.post('/relay', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const norm = normalizeRelayhost(b.relayhost);
  if (!norm.ok) return res.status(400).json({ error: norm.error });
  const user = String(b.user || '').trim();
  const pass = String(b.password || '');
  try {
    const cmds = [];
    if (!norm.value) {
      /* Clearing the relay means direct delivery: stale SMTP logins must
       * not be tried against the receiving servers themselves. */
      cmds.push('postconf -e relayhost=');
      cmds.push(`postconf -e ${shq('smtp_sasl_auth_enable=no')} ${shq('smtp_sasl_password_maps=')}`);
    } else {
      cmds.push(`postconf -e ${shq('relayhost=' + norm.value)}`);
      if (user && pass) {
        const line = `${norm.value} ${user} ${pass}`;
        cmds.push(`printf '%s\\n' ${shq(line)} > /etc/postfix/sasl_passwd`);
        cmds.push('chmod 600 /etc/postfix/sasl_passwd');
        cmds.push('postmap /etc/postfix/sasl_passwd');
        cmds.push(`postconf -e ${shq('smtp_sasl_auth_enable=yes')} ${shq('smtp_sasl_security_options=noanonymous')} ${shq('smtp_sasl_password_maps=hash:/etc/postfix/sasl_passwd')}`);
      } else if (user && !pass) {
        /* Username given, password left blank: keep the stored password
         * but move the login to the new relay key, so switching relays
         * does not silently drop authentication. */
        const existing = await relayCredentials(String(b.previousRelayhost || '').trim() || norm.value);
        if (existing.user && existing.pass) {
          const line = `${norm.value} ${existing.user} ${existing.pass}`;
          cmds.push(`printf '%s\\n' ${shq(line)} > /etc/postfix/sasl_passwd`);
          cmds.push('chmod 600 /etc/postfix/sasl_passwd');
          cmds.push('postmap /etc/postfix/sasl_passwd');
          cmds.push(`postconf -e ${shq('smtp_sasl_auth_enable=yes')} ${shq('smtp_sasl_security_options=noanonymous')} ${shq('smtp_sasl_password_maps=hash:/etc/postfix/sasl_passwd')}`);
        }
      }
      /* neither user nor pass: leave the auth configuration as it is */
    }
    cmds.push('postfix reload');
    const r = await run(cmds.join(' && '));
    if (!r.ok) {
      return res.status(500).json({ error: ((r.stderr || '') + (r.stdout || '') || 'postconf failed').trim().slice(0, 400) });
    }
    /* Re-measure immediately: the outbound card must not keep reporting
     * the previous relay for up to ten minutes. */
    outbound.at = 0;
    refreshOutbound().catch(() => {});
    res.json({ ok: true, relayhost: norm.value, auth: !!(norm.value && user) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Talk to the configured relay without sending anything: greeting, EHLO,
 *  AUTH (with the stored login), QUIT. */
router.post('/relay/test', requireAdmin, async (_req, res) => {
  const r = await run('postconf -h relayhost myhostname 2>/dev/null');
  const [relayhostRaw = '', ehloName = ''] = r.stdout.split('\n');
  const relayhost = relayhostRaw.trim();
  if (!relayhost) {
    return res.status(400).json({ error: 'No relay is configured - set one first. (Direct delivery is measured by the Outbound card.)' });
  }
  const target = parseRelayhost(relayhost);
  if (!target) return res.status(400).json({ error: `Could not parse the relayhost (${relayhost})` });
  const creds = await relayCredentials(relayhost);
  const probe = await smtpProbe(target.host, target.port, creds.user, creds.pass, ehloName.trim() || 'localhost');
  res.json({ relayhost, ...probe });
});

/** RFC mailboxes: postmaster@ (5321) and abuse@ (2142) for a domain.
 *  Created on demand with generated passwords, returned once - they are
 *  ordinary mailboxes afterwards (resettable like any other). */
router.post('/mailboxes/rfc', async (req, res) => {
  const domain = String((req.body || {}).domain || '').trim().toLowerCase();
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain' });
  if (!canUseDomain(req, domain)) return res.status(403).json({ error: 'That domain does not belong to you' });
  const created = {};
  const already = [];
  const failed = [];
  try {
    const c = await conn();
    for (const local of ['postmaster', 'abuse']) {
      const address = `${local}@${domain}`;
      const [have] = await c.query('SELECT id FROM mailboxes WHERE username = ?', [address]);
      if (have.length) { already.push(address); continue; }
      const pw = crypto.randomBytes(9).toString('base64url'); // 12 chars
      const hash = await hashPassword(pw);
      await c.query('INSERT INTO mailboxes (username, domain, password, quota_bytes) VALUES (?, ?, ?, NULL)', [address, domain, hash]);
      /* The webmail account is refreshed too, but a failure there only
       * costs webmail sign-in: mail itself is delivered from the row
       * above, so the address stays created either way. */
      const webmail = await provisionWebmailAccount(address, pw, null);
      created[address] = { password: pw, webmail: !!webmail };
    }
    await c.end();
    res.json({ created, already, failed });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* --------------------------- DMARC reports --------------------------- */
/* Aggregate DMARC reports - what the rua= address in every _dmarc record
 * this panel writes is for - arrive as email at postmaster@<domain> on
 * the server that receives the domain's mail (the MX), carrying a * gzipped or zipped XML attachment. This reads the local postmaster
 * maildirs (/var/vmail/<domain>/postmaster/Maildir) and turns those
 * attachments into structured rows. Everything up to the parsed report
 * is a pure function, so the tests feed it a crafted message instead of
 * a real mailbox. */

function decodeQp(body) {
  return String(body)
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function decodeXml(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&'); // ampersand last, or &amp;lt; decodes twice
}

/* Split a message into header + parts on its MIME boundary. A message
 * whose Content-Type is already application/gzip|zip (single part, no
 * boundary - Microsoft does this) comes back as one part. */
function mimeParts(msg) {
  const s = String(msg);
  const sep = s.search(/\r?\n\r?\n/);
  const headers = sep < 0 ? s : s.slice(0, sep);
  const body = sep < 0 ? '' : s.slice(sep).replace(/^\r?\n\r?\n/, '');
  const ct = /content-type:\s*([^;\r\n]+)/i.exec(headers);
  const type = (ct ? ct[1] : '').trim().toLowerCase();
  if (/^application\/(gzip|x-gzip|zip|x-zip)/.test(type)) {
    return { headers, parts: [{ headers, body }] };
  }
  const b = /boundary="?([^";\r\n]+)"?/i.exec(headers);
  if (!b) return { headers, parts: [] };
  const chunks = body.split('--' + b[1]).slice(1);
  const parts = [];
  for (const chunk of chunks) {
    if (/^--/.test(chunk.trimStart())) break; // closing boundary
    const p = chunk.search(/\r?\n\r?\n/);
    if (p < 0) continue;
    parts.push({ headers: chunk.slice(0, p), body: chunk.slice(p).replace(/^\r?\n\r?\n/, '') });
  }
  return { headers, parts };
}

/* gzip (1f 8b) or zip (PK\x03\x04) to the bytes inside. A ZIP whose
 * local header defers sizes to a data descriptor (flag bit 3) is read
 * through its central directory instead - senders differ on this. */
function inflateAttachment(buf) {
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return zlib.gunzipSync(buf);
  }
  if (buf.length > 30 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03) {
    let method = buf.readUInt16LE(8);
    let csize = buf.readUInt32LE(18);
    let start = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
    if (!csize) {
      const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
      if (eocd < 0) throw new Error('zip without sizes or central directory');
      const cd = buf.readUInt32LE(eocd + 16);
      if (buf.readUInt32LE(cd) !== 0x02014b50) throw new Error('zip central directory missing');
      csize = buf.readUInt32LE(cd + 20);
      const lho = buf.readUInt32LE(cd + 42);
      method = buf.readUInt16LE(lho + 8);
      start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    }
    const data = buf.subarray(start, start + csize);
    if (method === 0) return data;
    if (method === 8) return zlib.inflateRawSync(data);
    throw new Error(`unsupported zip compression method ${method}`);
  }
  throw new Error('attachment is neither gzip nor zip');
}

/* The DMARC aggregate schema is regular enough for scoped regexes: one
 * report_metadata, one policy_published, N records each carrying their
 * own policy_evaluated / identifiers / auth_results blocks. */
function parseDmarcXml(xml) {
  const s = String(xml);
  if (!/<feedback[\s>]/.test(s)) return null;
  const one = (name, src) => {
    const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(src || '');
    return m ? decodeXml(m[1].trim()) : null;
  };
  const meta = one('report_metadata', s) || '';
  const pub = one('policy_published', s) || '';
  const rows = [];
  const recRe = /<record(?:\s[^>]*)?>([\s\S]*?)<\/record>/g;
  let m;
  while ((m = recRe.exec(s)) !== null) {
    const r = m[1];
    const pe = one('policy_evaluated', r) || '';
    const ident = one('identifiers', r) || '';
    const auth = one('auth_results', r) || '';
    rows.push({
      ip: one('source_ip', r) || '',
      count: Number(one('count', r)) || 0,
      disposition: (one('disposition', pe) || '').toLowerCase(),
      dkim: (one('dkim', pe) || '').toLowerCase(),
      spf: (one('spf', pe) || '').toLowerCase(),
      headerFrom: (one('header_from', ident) || '').toLowerCase(),
      authSpf: (one('result', one('spf', auth)) || '').toLowerCase(),
      authDkim: (one('result', one('dkim', auth)) || '').toLowerCase()
    });
  }
  if (!rows.length) return null;
  return {
    org: one('org_name', meta) || '',
    email: one('email', meta) || '',
    reportId: one('report_id', meta) || '',
    begin: Number(one('begin', meta)) || 0,
    end: Number(one('end', meta)) || 0,
    domain: one('domain', pub) || '',
    rows
  };
}

/* One message in, one report out (or null: not a report, no attachment,
 * corrupt payload - never a throw, so one bad message cannot take the
 * whole listing down). */
function parseReportMessage(msg) {
  const { parts } = mimeParts(msg);
  for (const p of parts) {
    const ct = /content-type:\s*([^;\r\n]+)/i.exec(p.headers);
    const type = (ct ? ct[1] : '').trim().toLowerCase();
    const fn = /filename="?([^";]+)"?/i.exec(p.headers);
    const isAttach = /^application\/(gzip|x-gzip|zip|x-zip|octet-stream)/.test(type)
      || /\.(gz|zip)$/i.test(fn ? fn[1] : '');
    if (!isAttach) continue;
    const cte = /content-transfer-encoding:\s*([^\r\n]+)/i.exec(p.headers);
    const enc = (cte ? cte[1] : '7bit').trim().toLowerCase();
    let buf;
    if (enc === 'base64') buf = Buffer.from(p.body.replace(/\s+/g, ''), 'base64');
    else if (enc === 'quoted-printable') buf = Buffer.from(decodeQp(p.body), 'binary');
    else buf = Buffer.from(p.body, 'binary');
    try {
      const xml = inflateAttachment(buf).toString('utf8');
      const rep = parseDmarcXml(xml);
      if (rep) return rep;
    } catch { /* not the report attachment - try the next part */ }
  }
  return null;
}

/* Volume-weighted totals for one report: what the disposition did, and
 * how much of the mail passed each alignment check. */
function dmarcSummary(rows) {
  const s = { total: 0, none: 0, quarantine: 0, reject: 0, spfPass: 0, dkimPass: 0, sources: rows.length };
  for (const r of rows) {
    s.total += r.count;
    if (s[r.disposition] !== undefined) s[r.disposition] += r.count;
    if (r.spf === 'pass') s.spfPass += r.count;
    if (r.dkim === 'pass') s.dkimPass += r.count;
  }
  return s;
}

/* The same report can sit in cur/ and new/ or arrive twice - the * sender's report id plus its window is what makes it one report. */
function dmarcFingerprint(rep) {
  return crypto.createHash('sha256')
    .update([rep.org, rep.reportId, rep.begin, rep.end, rep.domain].join('|'))
    .digest('hex')
    .slice(0, 16);
}

router.get('/dmarc', requireAdmin, async (_req, res) => {
  const out = { ok: true, mailboxes: [], reports: [], parseErrors: 0 };
  let domains = [];
  try { domains = await fsp.readdir(VMAIL_ROOT); } catch { return res.json(out); }

  /* Every postmaster maildir on THIS server - new/ and cur/ of each.
   * The MX decides where reports land, so the other box's panel
   * honestly reports nothing rather than reaching across. */
  const files = [];
  for (const dom of domains) {
    let box = out.mailboxes.find((m) => m.domain === dom);
    for (const sub of ['new', 'cur']) {
      const dir = path.join(VMAIL_ROOT, dom, 'postmaster', 'Maildir', sub);
      let names = [];
      try { names = await fsp.readdir(dir); } catch { continue; }
      if (!box) { box = { domain: dom, messages: 0 }; out.mailboxes.push(box); }
      for (const n of names) {
        if (n.startsWith('dovecot')) continue; // index files, not mail
        box.messages++;
        files.push(path.join(dir, n));
      }
    }
  }

  /* Newest first, capped: a mailbox with years of reports must not turn
   * one page load into a full parse of everything. */
  const statted = await Promise.all(files.map(async (f) => {
    try { const st = await fsp.stat(f); return { f, t: st.mtimeMs }; } catch { return null; }
  }));
  const capped = statted.filter(Boolean).sort((a, b) => b.t - a.t).slice(0, 500);

  const seen = new Set();
  for (const { f } of capped) {
    let msg;
    try { msg = await fsp.readFile(f, 'utf8'); } catch { continue; }
    const rep = parseReportMessage(msg);
    if (!rep) {
      if (/^subject:\s*report domain/im.test(msg)) out.parseErrors++;
      continue;
    }
    const fp = dmarcFingerprint(rep);
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.reports.push({ fingerprint: fp, ...rep, summary: dmarcSummary(rep.rows) });
  }
  out.reports.sort((a, b) => b.end - a.end);
  res.json(out);
});

module.exports = {
  router,
  internalRouter,
  ensureMailQuota,
  ensureMailHostnames,
  webmailUp,
  portAnswers,
  webmailDown,
  startOutboundProbe,
  /* used by the DNS view's record templates (required lazily from there) */
  mailRecords,
  readDkimValue,
  /* exported for the test suite */
  parseMailLogLine,
  parseQueueOutput,
  normalizeRelayhost,
  mimeParts,
  inflateAttachment,
  parseDmarcXml,
  parseReportMessage,
  dmarcSummary,
  dmarcFingerprint,
  ensureSieve,
  DOMAIN_SETTINGS_DDL,
  sieveScript,
  sieveQuote,
  normalizeSieveSettings,
  SIEVE_USER_QUERY,
  SIEVE_MAILBOX_MAP_QUERY,
  QUOTA_USER_QUERY,
  QUOTA_CONF,
  UNLIMITED_BYTES
};
