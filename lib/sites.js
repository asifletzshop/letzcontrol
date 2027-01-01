'use strict';
/**
 * Website / virtual host manager.
 *
 * All three web servers can run TOGETHER:
 *   - Nginx          : ports 80/443 (front-end; serves its own sites directly
 *                      and reverse-proxies Apache / OpenLiteSpeed sites)
 *   - Apache         : port 8080 (config.ports.apache)
 *   - OpenLiteSpeed  : port 8088 (config.ports.openlitespeed)
 *
 * Each site picks ONE backend. If the backend is apache/openlitespeed and
 * Nginx is installed, letzControl also creates an Nginx proxy vhost on port
 * 80 so the site is reachable on standard ports. SSL is issued with certbot
 * against the Nginx front vhost.
 */
const express = require('express');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../config');
const db = require('./db');
const { run } = require('./exec');
const snippets = require('./nginxsnippets');
const { checkLimit } = require('./users');
const preview = require('./preview');
const { NAME_RE, SYSTEM_SCHEMAS, canDb, conn: mysqlConn } = require('./databases');

const router = express.Router();

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const PHP_RE = /^\d\.\d$/;
/* 'node' is not a web server the panel manages - it fronts an app the panel
 * neither starts nor configures (a systemd unit already on the box), purely
 * by proxying to the port in config.ports.node. Recording a Node app as
 * openlitespeed used to make every panel save rewrite its vhost back to the
 * OLS port and take the site down. */
const BACKENDS = ['nginx', 'apache', 'openlitespeed', 'node', 'docker'];
const PROXY_BACKENDS = ['apache', 'openlitespeed', 'node', 'docker'];
/* Backends that cannot execute PHP at all. */
const NO_PHP_BACKENDS = ['node', 'docker'];

/* Curated php.ini directives offered in the visual editor + validation,
 * shared with the global PHP view editor in lib/phpini.js. Keys are a
 * strict whitelist - anything not listed there can never reach a
 * .user.ini file or a patched php.ini. */
const { FIELDS: PHP_INI_FIELDS, sanitize: sanitizePhpIni } = require('./phpini');
const olsphp = require('./olsphp');

/** Write the site's <docroot>/public/.user.ini (or remove it when empty).
 *  PHP-FPM reads this for every request under the docroot (Nginx + Apache). */
async function writeUserIni(site) {
  // A Node app has no PHP SAPI under this docroot - a .user.ini there would
  // only ever be a stale leftover from when the site was something else.
  if (NO_PHP_BACKENDS.includes(site.backend)) {
    await fsp.rm(path.join(site.docroot, 'public', '.user.ini'), { force: true });
    return;
  }
  const file = path.join(site.docroot, 'public', '.user.ini');
  const entries = Object.entries(site.phpIni || {});
  if (!entries.length) {
    await fsp.rm(file, { force: true });
    return;
  }
  await fsp.writeFile(file, entries.map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o644 });
}

/* ------------------------------------------------------------------ */
/* Detection                                                           */
/* ------------------------------------------------------------------ */

async function detectBackends() {
  const [nginx, apache] = await Promise.all([
    run('command -v nginx'),
    run('command -v apache2ctl || command -v apachectl')
  ]);
  return {
    nginx: nginx.ok,
    apache: apache.ok,
    openlitespeed: fs.existsSync(path.join(config.openlitespeed.root, 'bin', 'lswsctrl')),
    // Not a server the panel installs - "available" means nothing is listening
    // yet is not a reason to refuse, the app may start later.
    node: true,
    // Nor is this a server at all: a docker site is an nginx vhost forwarding
    // to a port the container publishes, so there is nothing to install or to
    // detect. It is a backend in the record only, which is what makes a linked
    // app sit in the Sites list like any other website.
    docker: true
  };
}

/* ------------------------------------------------------------------ */
/* Vhost templates                                                     */
/* ------------------------------------------------------------------ */

function serverNames(site) {
  return site.www ? `${site.domain} www.${site.domain}` : site.domain;
}

function phpSocket(phpVersion) {
  return `/run/php/php${phpVersion}-fpm.sock`;
}

/* Nginx-direct and Apache sites pass site.phpVersion to PHP-FPM as a socket.
 * OpenLiteSpeed sites do not: their PHP is a global lsapi processor, so the
 * version can only be honoured if a matching lsphp build exists. Rejecting it
 * here stops the panel from saving "PHP 8.4" for a site that would keep
 * running 8.3 (and from restarting an FPM that OLS never uses). */
function assertPhpUsable(backend, phpVersion) {
  if (!phpVersion) return null;
  if (NO_PHP_BACKENDS.includes(backend)) {
    return `A "${backend}" site is served by its own application on port ${config.ports[backend]}, ` +
           `so it does not run PHP here. Set PHP to "None (static site)" instead.`;
  }
  if (backend !== 'openlitespeed') return null;
  if (olsphp.handlerFor(phpVersion)) return null;
  return `OpenLiteSpeed cannot run PHP ${phpVersion} on this server (lsphp builds: ${olsphp.available()}). ` +
         `Pick one of those versions, or install the matching lsphp build first.`;
}

/* A certificate on disk for this domain => the vhost is written with a 443
 * block (+ HTTP->HTTPS redirect). Checking disk (not just the db flag) means
 * regenerated vhosts always pick up existing certs instead of wiping the SSL
 * config that certbot created earlier. */
function hasCert(site) {
  if (!site.ssl) return false;
  return !!certFiles(site.domain);
}

function sslDirectives(site) {
  return `    ssl_certificate     /etc/letsencrypt/live/${site.domain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${site.domain}/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
`;
}

/* ACME challenge stays reachable on :80 (certbot renewals + manual certs) */
function acmeBlock(site) {
  /* `allow all` and `auth_basic off` are load-bearing: a site-level deny
   * list or password prompt would otherwise swallow ACME challenges and
   * silently break certificate renewal - a location with its own access
   * rules does not inherit the server's. Harmless when neither is set. */
  return `    location ^~ /.well-known/acme-challenge/ {
        root ${site.docroot}/public;
        default_type text/plain;
        allow all;
        auth_basic off;
    }

`;
}

/* Block paths that must never be served over HTTP.
 *
 * Plugins guard these with `deny from all` in a .htaccess, but the Apache /
 * OpenLiteSpeed backends here are fronted by Nginx and this OpenLiteSpeed
 * build ignores .htaccess entirely (verified against OLS's own stock Example
 * vhost), so a plugin's .htaccess protects nothing. Backup folders hold full
 * database dumps and site archives, so the rule has to live in Nginx - and it
 * has to be part of the GENERATED template, otherwise the next vhost regen
 * silently drops it and re-exposes the backups. `^~` wins over the static
 * asset regex and the generic location. */
const DENY_PATHS = [
  'wp-content/(?:backuply|updraft|ai1wm-backups|w3tc-config|cache|maintenance|upgrades|backup-db|et-cache)/',
  'wp-content/uploads/updraft/',
  '\\.env',
  'wp-config\\.php\\.(?:bak|old|orig|save|txt|dist)',
  '\\.wp-config\\.php\\.swp'
];

/*
 * The WordPress scanner guard is included only for sites that actually run WordPress.
 *
 * This used to be unconditional, which put a WordPress-specific snippet in front of every
 * proxied site including the Next.js ones. For rozanabill.info that meant /xmlrpc.php and
 * /wp-login.php answering 403 on an application that has no WordPress behind it at all —
 * noise in the access log, and a 403 to anyone whose invoice contained a link to a
 * wp-login.php URL. The deny list for real secrets (wp-config backups, .env) still applies
 * everywhere; only the PHP-bootstrapping guard is WordPress-specific.
 */
function denyBlock(site) {
  /* Only backends that actually run PHP-WordPress get the guard.
     openlitespeed is the one this panel uses for WordPress, and it was missing from the
     first version of this list — which silently stripped the scanner guard from
     letzshop.co.in and niyomiakhabar.in, both real WordPress sites. A regression caught by
     regenerating every vhost and checking the ones this change was NOT supposed to affect. */
  const WORDPRESS_BACKENDS = ["wordpress", "openlitespeed", "ols", "php", "nginx"];
  const wordpressish = !site || WORDPRESS_BACKENDS.includes(site.backend);
  return `    # Answer WordPress scanner probes without booting PHP. ~40% of the
    # traffic to a freshly restored site was automated requests for paths that
    # do not exist, and each one cost a full WordPress bootstrap (1.5-2.5s of
    # CPU) just to render a 404.
${wordpressish ? "    include snippets/wp-scanner-guard.conf;" : ""}

    # Sensitive paths (plugin backup folders, config backups, dotenv).
    # Nginx-only by design: .htaccess is not honoured by this OLS build.
    location ~ ^/(?:${DENY_PATHS.join('|')}) {
        deny all;
        return 403;
    }

`;
}

/* Request body ceiling for a site's vhost.
 *
 * Nginx rejects the whole request with "413 Request Entity Too Large" before
 * PHP is ever reached, and its default is only 1 MB - so uploading any plugin,
 * theme or media larger than that failed even though php.ini (upload_max_
 * filesize / post_max_size) allows 500M. The vhost limit must therefore be at
 * least as generous as the PHP limits, or the generous PHP setting is a lie.
 * Kept in the generated template because a manual edit is erased on the next
 * vhost regeneration. */
const MAX_BODY = '512m';

/* ------------------- access & URL rules (per site) ------------------- */

/** Escape a path for use inside a regex literal (rewrite sources). */
function regexEscape(v) {
  return v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Validate the access & URL settings for a site. Returns { error } or
 * { settings } - the exact shape stored on the site record.
 *
 * The string rules are deliberately strict: every value here is written
 * into an nginx config file, so quotes, semicolons, hashes, backslashes
 * and spaces are rejected rather than escaped - there is no legitimate
 * redirect path that needs them.
 */
function validateAccess(body) {
  const b = body || {};
  const settings = {
    maintenance: !!b.maintenance,
    maintenanceMessage: String(b.maintenanceMessage || '').slice(0, 500),
    basicAuth: !!b.basicAuth,
    authUser: String(b.authUser || '').trim().slice(0, 64),
    hsts: !!b.hsts,
    ipMode: ['off', 'deny', 'allow'].includes(b.ipMode) ? b.ipMode : 'off',
    ips: [],
    redirects: []
  };

  if (settings.basicAuth && !/^[a-zA-Z0-9._-]{1,64}$/.test(settings.authUser)) {
    return { error: 'Password protection needs a username (a-z, 0-9, dot, dash, underscore)' };
  }

  const ips = Array.isArray(b.ips) ? b.ips : [];
  if (ips.length > 200) return { error: 'Too many IP rules (max 200)' };
  for (const raw of ips) {
    const ip = String(raw || '').trim();
    if (!ip) continue;
    if (!/^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(ip)) return { error: `Not an IP address or CIDR: ${ip}` };
    settings.ips.push(ip);
  }
  if (settings.ipMode !== 'off' && settings.ips.length === 0) {
    return { error: 'Add at least one IP address, or switch the IP rule off' };
  }

  const reds = Array.isArray(b.redirects) ? b.redirects : [];
  if (reds.length > 50) return { error: 'Too many redirects (max 50)' };
  const seen = new Set();
  for (const r of reds) {
    const from = String((r && r.from) || '').trim();
    const to = String((r && r.to) || '').trim();
    /* an added-but-unfilled row is not a mistake - it is an open form */
    if (!from && !to) continue;
    const code = Number((r && r.code) || 301);
    if (!from) return { error: 'Each redirect needs a source path like /old-page' };
    if (!from.startsWith('/') || /[\s"'#;?\\]/.test(from)) {
      return { error: `Redirect source must be a plain path like /old-page (got "${from}")` };
    }
    if (from === '/') return { error: 'A redirect from / would take the whole site - use maintenance mode instead' };
    if (from.startsWith('/.well-known')) return { error: 'Redirects may not start with /.well-known (certificate checks need it)' };
    if (!to) return { error: `Each redirect needs a target (a URL or path) - "${from}" has none` };
    if (!/^(https?:\/\/|\/)/.test(to) || /[\s"'#;\\]/.test(to)) {
      return { error: `Redirect target must be a URL or path (got "${to}")` };
    }
    if (![301, 302, 307, 308].includes(code)) return { error: 'Redirect code must be 301, 302, 307 or 308' };
    const prefix = from.endsWith('/');
    if (prefix) {
      if (!to.endsWith('/')) return { error: `A prefix redirect (${from}…) needs a target ending in / (got "${to}")` };
      if (code !== 301 && code !== 302) return { error: 'Prefix redirects support 301 and 302 only - the sub-path is carried along' };
    }
    if (seen.has(from)) return { error: `Duplicate redirect source: ${from}` };
    seen.add(from);
    settings.redirects.push({ from, to, code });
  }
  return { settings };
}

/**
 * Server-level access rules, appended to every server block (both vhost
 * templates share the same `head`): HSTS, IP policy, password protection,
 * redirects and the maintenance error page. The ACME location carries
 * `allow all; auth_basic off;` so certificate renewals are never caught
 * by a deny list or a password prompt - a location with its own access
 * rules does not inherit the server's.
 */
function accessHead(site) {
  const a = site.access;
  if (!a) return '';
  let out = '';
  if (a.hsts && hasCert(site)) {
    out += '    add_header Strict-Transport-Security "max-age=31536000" always;\n';
  }
  if (a.ipMode === 'allow') {
    for (const ip of a.ips || []) out += `    allow ${ip};\n`;
    out += '    deny all;\n';
  } else if (a.ipMode === 'deny') {
    for (const ip of a.ips || []) out += `    deny ${ip};\n`;
  }
  if (a.basicAuth) {
    out += '    auth_basic "Restricted";\n';
    out += `    auth_basic_user_file /etc/nginx/letzcontrol/${site.domain}.htpasswd;\n`;
  }
  for (const r of a.redirects || []) {
    if (r.from.endsWith('/')) {
      /* prefix: carry the sub-path and the query along */
      out += `    location ^~ ${r.from} { rewrite ^${regexEscape(r.from)}(.*)$ ${r.to}$1 ${r.code === 302 ? 'redirect' : 'permanent'}; }\n`;
    } else {
      out += `    location = ${r.from} { return ${r.code} ${r.to}$is_args$args; }\n`;
    }
  }
  if (a.maintenance) {
    /* nginx tokenises on whitespace: `error_page 503` with a space, and
     * without the `=` so the target is served WITH the503 status (the
     * `=` form would answer200). */
    out += '    error_page 503 /_maintenance;\n';
    out += `    location = /_maintenance { root /etc/nginx/letzcontrol; try_files /${site.domain}.maint.html =503; }\n`;
  }
  return out;
}

/** The maintenance short-circuit inside the content `location /` - kept
 *  there (not at server level) so the ACME location keeps answering. */
function accessMaint(site) {
  return site.access && site.access.maintenance ? '        return 503;\n' : '';
}

function nginxDirect(site, aliasTarget) {
  const phpBlock = site.phpVersion
    ? `
    location ~ \\.php$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:${phpSocket(site.phpVersion)};
    }
`
    : '';
  const head = `    server_name ${serverNames(site)};
    root ${site.docroot}/public;
    index index.php index.html index.htm;
    client_max_body_size ${MAX_BODY};

    access_log /var/log/nginx/${site.domain}_access.log;
    error_log  /var/log/nginx/${site.domain}_error.log;
${accessHead(site)}`;
  const body = `${denyBlock(site)}${webmailAlias(site.domain, aliasTarget)}    # Static assets get a long browser cache so repeat visits stop
    # re-downloading CSS/JS/images over the wire.
    location ~* \\.(?:css|js|mjs|jpg|jpeg|png|gif|ico|svg|svgz|webp|avif|woff2?|ttf|otf|eot|mp4|webm|ogg|mp3|pdf)$ {
        expires 30d;
        access_log off;
    }

    location / {
${accessMaint(site)}        try_files $uri $uri/ =404;
    }
${phpBlock}
    location ~ /\\.(?!well-known) {
        deny all;
    }`;
  /* Same edge www -> apex redirect as the proxy template - see nginxProxy. */
  const www80 = site.www
    ? `        if ($host = "www.${site.domain}") { return 301 https://${site.domain}$request_uri; }\n`
    : '';
  const www443 = site.www
    ? `    if ($host = "www.${site.domain}") { return 301 https://${site.domain}$request_uri; }\n\n`
    : '';

  if (hasCert(site)) {
    return `# letzControl site: ${site.domain} (backend: nginx, SSL)
server {
    listen 80;
${head}
${acmeBlock(site)}    location / {
${www80}        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
${head}
${sslDirectives(site)}${www443}${body}
}
`;
  }
  /* The ACME location is not optional here: without it a first
   * certificate issuance (http-01) would land in `location /` and a
   * password prompt or maintenance page would block it. */
  return `# letzControl site: ${site.domain} (backend: nginx)
server {
    listen 80;
${head}
${acmeBlock(site)}${body}
}
${extra443(site, head, body)}`;
}

/*
 * One extra location for a node site, which must be generated rather than added to the
 * vhost by hand, because the vhost is rewritten on every panel save.
 *
 *  location = /sw.js
 *      The service worker is served from a path ending in .js, so the static-asset regex
 *      below matches it and would force "expires 30d" with Cache-Control stripped. That is
 *      fine for a stylesheet and fatal for a worker: the browser would hold the first
 *      version it fetched for a month, so a fix to the worker could never reach a device.
 *      An exact-match location wins over the regex.
 */
const NODE_EXTRAS = (site, port) =>
  site.backend === "node"
    ? `
    location = /sw.js {
        proxy_pass http://127.0.0.1:${port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        expires off;
        add_header Cache-Control "public, max-age=0, must-revalidate" always;
    }


`
    : "";

/* An arbitrary container behind this proxy is reached over plain http and has
 * no idea the visitor used https - nginx ended the TLS. Stock WordPress is the
 * clearest case: X-Forwarded-Proto is sent, core ignores it, and it builds its
 * asset URLs from the scheme it saw. Served over https those become http://
 * stylesheets, which a browser refuses as mixed content, so the HTML arrives
 * and the site renders as raw text.
 *
 * The app cannot be told: a header never becomes $_SERVER['HTTPS'], and any
 * patch written inside the container dies with it on recreate. So when https
 * is forced onto a docker link, the app's own host is rewritten from http to
 * https in the response body instead - the one repair available at this layer,
 * and it needs no cooperation from whatever is running behind us.
 *
 * sub_filter reads the body, so the upstream must not compress it. nginx still
 * gzips for the browser (gzip_proxied any is set globally), so this costs
 * nothing but a little CPU. Only the body is touched - no binary asset passes
 * through this, because the filter lives in location / and the static-asset
 * location above it is left alone.
 */
const SUB_FILTER_TYPES =
  'text/html text/css text/javascript application/javascript application/json';
const subFilter = site =>
  site.backend === 'docker' && site.forceHttps === true
    ? `        proxy_set_header Accept-Encoding "";
        sub_filter_types ${SUB_FILTER_TYPES};
        sub_filter "http://${site.domain}" "https://${site.domain}";
        sub_filter_once off;
`
    : '';

function nginxProxy(site, port, aliasTarget) {
  const head = `    server_name ${serverNames(site)};
    client_max_body_size ${MAX_BODY};

    access_log /var/log/nginx/${site.domain}_access.log;
    error_log  /var/log/nginx/${site.domain}_error.log;
${accessHead(site)}`;
  const pass = `        proxy_pass http://127.0.0.1:${port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
`;
  const body = `${denyBlock(site)}${webmailAlias(site.domain, aliasTarget)}${NODE_EXTRAS(site, port)}    # Static assets get a long browser cache so repeat visits stop
    # re-downloading CSS/JS/images over the wire.
    location ~* \\.(?:css|js|mjs|jpg|jpeg|png|gif|ico|svg|svgz|webp|avif|woff2?|ttf|otf|eot|mp4|webm|ogg|mp3|pdf)$ {
        proxy_hide_header Cache-Control;
        proxy_hide_header Expires;
${pass}        expires 30d;
        access_log off;
    }

    location / {
${accessMaint(site)}${pass}${subFilter(site)}    }`;
  /* www -> apex at the edge. Without it every www hit boots WordPress
   * (~0.5 s) just to answer a 301. On :80 the rule lives inside location /
   * so the ^~ ACME location above it keeps serving certbot renewals; on :443
   * it sits at server level (no ACME there). Skipped when site.www is off. */
  const www80 = site.www
    ? `        if ($host = "www.${site.domain}") { return 301 https://${site.domain}$request_uri; }\n`
    : '';
  const www443 = site.www
    ? `    if ($host = "www.${site.domain}") { return 301 https://${site.domain}$request_uri; }\n\n`
    : '';

  if (hasCert(site)) {
    /* An app behind this proxy is reached over plain http, and unless somebody
     * tells it otherwise it has no idea the visitor arrived over https - nginx
     * ended the TLS. Stock WordPress is the clearest case: X-Forwarded-Proto is
     * sent, core ignores it, and it builds its own asset URLs from the scheme it
     * saw. So redirecting :80 to https hands the browser a page that then tries
     * to load http:// stylesheets, which it refuses as mixed content: the HTML
     * arrives and the site renders as raw text.
     *
     * Nothing at this layer can fix that for the app - a header cannot become
     * $_SERVER['HTTPS'] - so the redirect is only written when the app is known
     * to be told the real scheme. Otherwise :80 keeps serving the app and the
     * https server below still stands ready for an app that can use it.
     *
     * The one thing this layer CAN do is repair the URLs in the response body,
     * which is what subFilter() below does when https has been forced on. */
    const httpsAware = site.backend !== 'docker' || site.forceHttps === true;
    const port80 = httpsAware
      ? `    location / {\n${www80}        return 301 https://$host$request_uri;\n    }\n`
      : `${body}`;
    return `# letzControl site: ${site.domain} (proxy to ${site.backend}:${port}, SSL)
server {
    listen 80;
${head}
${acmeBlock(site)}${port80}}

server {
    listen 443 ssl http2;
${head}
${sslDirectives(site)}${www443}${body}
}
`;
  }
  return `# letzControl site: ${site.domain} (proxy to ${site.backend}:${port})
server {
    listen 80;
${head}
${acmeBlock(site)}${body}
}
${extra443(site, head, body)}`;
}

/* ------------------------------------------------------------------ */
/* Blocked sites - a notice instead of the site                        */
/* ------------------------------------------------------------------ */

/*
 * Disabling a site used to REMOVE its entry from sites-enabled. Every request
 * for that domain then fell through to nginx's default server (root
 * /var/www/html) and the visitor read Ubuntu's stock Apache page - and over
 * https, where no server block matched at all, nginx answered from the FIRST
 * server on 443, which was another site's vhost and another site's
 * certificate. A blocked site therefore keeps its vhost: same names, same
 * ports, same certificate - but every path returns 403 with this notice.
 *
 * The page is written as ONE line, because nginx's `return` takes a single
 * line, and it contains no apostrophe and no backslash - the two characters
 * that would need escaping inside nginx's single-quoted string - and no `$`,
 * which nginx would try to read as a variable of its own.
 */
const NOTICE_STYLE = '<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e7e9ee;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;padding:24px}.card{max-width:540px;width:100%;background:#171a21;border:1px solid #2a2f3a;border-radius:14px;padding:36px 32px;text-align:center;box-shadow:0 18px 50px rgba(0,0,0,.45)}.icon{font-size:44px;line-height:1}h1{font-size:22px;margin:14px 0 8px}.domain{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#7ec8ff;word-break:break-all}p{line-height:1.6;color:#aeb4c0;margin:10px 0 0;font-size:15px}.small{font-size:13px;color:#7d8494}.brand{margin-top:22px;font-size:12px;color:#596173;letter-spacing:.06em;text-transform:uppercase}</style>';

function htmlEsc(value) {
  return String(value).replace(/[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function noticePage(icon, title, bodyHtml) {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${title}</title>${NOTICE_STYLE}</head><body><div class="card">` +
    `<div class="icon">${icon}</div><h1>${title}</h1>${bodyHtml}` +
    '<p class="brand">Served by letzControl</p></div></body></html>';
}

function blockedNotice(site) {
  /* An inline SVG, not an emoji: the panel serves this page to whoever
   * types the domain, on whatever machine, and a 🚫 there is a tofu box
   * the moment the OS has no emoji font (verified in headless Chrome). */
  const icon = '<svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">' +
    '<circle cx="24" cy="24" r="19" fill="none" stroke="#e05c5c" stroke-width="4"/>' +
    '<line x1="10.5" y1="37.5" x2="37.5" y2="10.5" stroke="#e05c5c" stroke-width="4" stroke-linecap="round"/></svg>';
  return noticePage(icon, 'This website has been blocked',
    `<p><span class="domain">${htmlEsc(site.domain)}</span> has been disabled by the ` +
    'server administrator and is not serving content right now.</p>' +
    '<p class="small">If you believe this is a mistake, please contact the administrator of this website.</p>');
}

/* The page behind a request that has no vhost of its own - the bare server
 * IP, an unknown Host header, a direct hit on a backend port. */
function defaultNotice() {
  const icon = '<svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">' +
    '<circle cx="24" cy="24" r="19" fill="none" stroke="#5b9dd9" stroke-width="3.5"/>' +
    '<ellipse cx="24" cy="24" rx="9" ry="19" fill="none" stroke="#5b9dd9" stroke-width="3.5"/>' +
    '<line x1="5" y1="24" x2="43" y2="24" stroke="#5b9dd9" stroke-width="3.5"/></svg>';
  return noticePage(icon, 'No website configured here',
    '<p>This server has no website for the address you requested.</p>' +
    '<p class="small">If you were looking for a specific site, check the domain name for a typo - ' +
    'the site may also have been blocked by its administrator.</p>');
}

/* A certificate on disk for this domain, whatever the site's ssl flag says.
 * hasCert() is this plus the flag - see its comment above. */
function certFiles(domain) {
  const dir = path.join('/etc/letsencrypt/live', domain);
  const cert = path.join(dir, 'fullchain.pem');
  const key = path.join(dir, 'privkey.pem');
  return fs.existsSync(cert) && fs.existsSync(key) ? { cert, key } : null;
}

/* The distro's self-signed certificate, when the box has one (Ubuntu's
 * ssl-cert package installs it). Used for a blocked site that has no real
 * certificate, so https for its name still lands on ITS OWN 403 notice
 * instead of falling through to the first server on 443 - another site. */
function snakeoilCert() {
  const s = config.nginx.snakeoil;
  if (!s || !s.cert || !s.key) return null;
  return fs.existsSync(s.cert) && fs.existsSync(s.key) ? s : null;
}

/**
 * The 443 answer a site gets BEFORE it has a certificate of its own.
 *
 * Without a block of its own, an https request for a brand-new site matches
 * no server_name and nginx answers from the FIRST server block on 443 - a
 * different website entirely (verified live: a freshly created site served
 * rozanaBill's homepage under its own name). So the site gets a block here
 * on the best certificate available: the real one when a certificate is on
 * disk (the site's ssl flag is simply off), otherwise the distro's
 * self-signed pair, which makes the browser warn about the name while it
 * reads THIS site's page rather than somebody else's.
 *
 * Never `default_server` - that belongs to ensureHttpsDefault, which covers
 * hostnames that have no vhost at all.
 */
function extra443(site, head, body) {
  const cert = certFiles(site.domain) || snakeoilCert();
  if (!cert) return '';
  return `
server {
    listen 443 ssl http2;
${head}
    ssl_certificate     ${cert.cert};
    ssl_certificate_key ${cert.key};
    ssl_protocols       TLSv1.2 TLSv1.3;

${body}
}
`;
}

function nginxBlocked(site) {
  const head = `    server_name ${serverNames(site)};

    access_log /var/log/nginx/${site.domain}_blocked_access.log;
    error_log  /var/log/nginx/${site.domain}_blocked_error.log;
`;
  const answer = `    location / {
        default_type text/html;
        return 403 '${blockedNotice(site)}';
    }
`;
  /* ACME stays reachable on :80 so certbot can still renew the certificate
   * this domain already holds while the site itself is off - a blocked site
   * must not silently expire its own certificate. */
  let out = `# letzControl site: ${site.domain} (BLOCKED - a 403 notice, not the site)
server {
    listen 80;
${head}
${acmeBlock(site)}${answer}}
`;
  const cert = certFiles(site.domain) || snakeoilCert();
  if (cert) {
    out += `
server {
    listen 443 ssl http2;
${head}
    ssl_certificate     ${cert.cert};
    ssl_certificate_key ${cert.key};
    ssl_protocols       TLSv1.2 TLSv1.3;

${answer}}
`;
  }
  return out;
}

/* The distro placeholder pages. Both Apache's default vhost and nginx's
 * default server point at /var/www/html, so the Ubuntu Apache page (and
 * nginx's own "Welcome to nginx!" fallback) is what shows up for ANY request
 * without a vhost - which is exactly what a blocked site used to become. */
const STOCK_PAGE = /Apache2 (?:Debian|Ubuntu) Default Page|default welcome page used to test the correct operation of the Apache2 server|Modified from the Debian original for Ubuntu|Welcome to nginx!/i;

async function ensureDefaultPage(dir = '/var/www/html') {
  const written = [];
  for (const name of ['index.html', 'index.nginx-debian.html']) {
    const file = path.join(dir, name);
    let current = null;
    try { current = await fsp.readFile(file, 'utf8'); } catch { /* absent */ }
    /* Three cases: absent (create index.html only), the distro's own
     * placeholder (replace), or a page WE wrote earlier (replace, so an
     * improvement to this notice actually reaches a box that already has
     * one - without that, an old emoji version would sit there forever
     * because it is neither stock nor absent). A file that is none of these is
     * somebody's work, and destroying content nobody asked us to touch is
     * worse than leaving a page we do not control in place. */
    if (current === null && name !== 'index.html') continue;
    const ours = /Served by letzControl/i.test(current || '');
    if (current !== null && !STOCK_PAGE.test(current) && !ours) continue;
    /* Already the current version: nothing to write, nothing to report -
     * a start with nothing to do must stay silent and must not touch the
     * file's timestamp. */
    if (current === defaultNotice()) continue;
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(file, defaultNotice(), { mode: 0o644 });
      written.push(name);
    } catch { /* not writable - leave it alone */ }
  }
  return written;
}

/* Any other `default_server` already claiming443 - a hand-written vhost, a
 * package's own - would make nginx refuse the whole configuration with a
 * duplicate-default error, taking every site down with it. Look before we
 * write, and stay out of the way when somebody else already owns it. */
/* nginx comments run to the end of the line. The distro's default file
 * CONTAINS "# listen 443 ssl default_server;" - commented out - and matching
 * inside that comment made the panel believe somebody else owned the role,
 * so it withdrew its own catch-all on every start and the hole stayed open. */
function uncommented(text) {
  return text.replace(/#.*$/gm, '');
}

function foreignDefault443() {
  const base = config.nginx.confDir;
  const re = /listen\s+(?:\[[^\]]*\]:)?443\s+[^;]*\bdefault_server\b/;
  const files = [path.join(base, 'nginx.conf')];
  try {
    for (const name of fs.readdirSync(path.join(base, 'sites-enabled'))) {
      /* Skip our own file by NAME: it is a symlink, so its path in
       * sites-enabled is not the sites-available path, and reading it would
       * report our own block as a foreign conflict - which would delete it
       * on the next start and rewrite it on the one after, forever. */
      if (name === 'letzcontrol-ssl-default.conf') continue;
      files.push(path.join(base, 'sites-enabled', name));
    }
  } catch { /* no sites-enabled yet */ }
  for (const file of files) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (re.test(uncommented(text))) return file;
  }
  return null;
}

/**
 * The HTTPS answer for a hostname that has NO vhost of its own.
 *
 * On plain HTTP such a request already lands on the distro's default server
 * and reads the neutral placeholder from /var/www/html. On HTTPS there was
 * no default at all: nginx answered from the FIRST server block on 443,
 * which is a different website - the visitor read somebody else's homepage
 * under a name that was never theirs. This block owns that case, on the
 * distro's self-signed certificate (the browser warns about the name, which
 * is honest - no certificate was ever issued for it).
 *
 * Returns true when the configuration changed and nginx therefore needs a
 * reload. Without a snakeoil pair on the box there is nothing to answer
 * with, and a vhost pointing at files that do not exist would stop nginx
 * starting at all - so in that case the file is removed instead.
 */
async function ensureHttpsDefault(opts = {}) {
  const base = config.nginx.confDir;
  const avail = path.join(base, 'sites-available', 'letzcontrol-ssl-default.conf');
  const enabled = path.join(base, 'sites-enabled', 'letzcontrol-ssl-default.conf');
  const cert = opts.withdraw ? null : snakeoilCert();
  const conflict = cert ? foreignDefault443() : null;
  if (!cert || conflict) {
    if (conflict) {
      console.log(`[letzControl] not writing an HTTPS default server: ${conflict} already claims default_server on 443`);
    } else if (opts.withdraw) {
      console.log('[letzControl] HTTPS default server withdrawn (nginx refused the configuration with it in place)');
    }
    let had = false;
    try { await fsp.access(enabled); had = true; } catch { /* not ours to begin with */ }
    await fsp.rm(enabled, { force: true });
    await fsp.rm(avail, { force: true });
    return had;
  }
  const content = `# letzControl: HTTPS for a hostname with no vhost of its own.
# Without this block nginx answers 443 from the first server block it loads,
# which belongs to a different site. The page itself comes from
# /var/www/html (kept current by the panel), so this only has to choose the
# right certificate and the right document root.
server {
    listen 443 ssl default_server;
    listen [::]:443 ssl default_server;
    server_name _;

    ssl_certificate     ${cert.cert};
    ssl_certificate_key ${cert.key};
    ssl_protocols       TLSv1.2 TLSv1.3;

    root /var/www/html;
    index index.html index.htm;

    location / {
        try_files $uri $uri/ =404;
    }
}
`;
  let changed = false;
  try {
    changed = (await fsp.readFile(avail, 'utf8')) !== content;
  } catch { changed = true; }
  if (changed) {
    await fsp.mkdir(path.dirname(avail), { recursive: true });
    await fsp.writeFile(avail, content);
    await fsp.mkdir(path.dirname(enabled), { recursive: true });
    await fsp.rm(enabled, { force: true });
    await fsp.symlink(avail, enabled);
  }
  return changed;
}

function apacheVhost(site) {
  const port = config.ports.apache;
  const phpBlock = site.phpVersion
    ? `
    <FilesMatch \\.php$>
        SetHandler "proxy:unix:${phpSocket(site.phpVersion)}|fcgi://localhost/"
    </FilesMatch>
`
    : '';
  return `# letzControl site: ${site.domain} (backend: apache)
<VirtualHost *:${port}>
    ServerName ${site.domain}
    ${site.www ? `ServerAlias www.${site.domain}` : ''}
    DocumentRoot ${site.docroot}/public

    # Nginx fronts this vhost on 443 and passes the scheme via
    # X-Forwarded-Proto - without this, PHP behind the proxy sees plain
    # HTTP and WordPress redirects wp-login.php to itself forever.
    SetEnvIf X-Forwarded-Proto "^https$" HTTPS=on

    <Directory ${site.docroot}/public>
        Options FollowSymLinks
        AllowOverride All
        DirectoryIndex index.php index.html index.htm
        Require all granted
    </Directory>
${phpBlock}
    ErrorLog \${APACHE_LOG_DIR}/${site.domain}_error.log
    CustomLog \${APACHE_LOG_DIR}/${site.domain}_access.log combined
</VirtualHost>
`;
}

/* LiteSpeed's spelling for loading .htaccess is `RewriteFile`; `autoLoadHtaccess`
 * is the LiteSpeed ENTERPRISE directive and this OpenLiteSpeed build silently
 * ignores it. Keeping RewriteFile here means OLS at least parses the file (and
 * logs it), which is what plugins such as Backuply check for. Note this build
 * does not actually APPLY .htaccess rules to requests - verified against both
 * our vhosts and OLS's own stock Example vhost - so .htaccess must not be the
 * only protection for anything: nginx-level rules carry the real weight. */
function olsVhconf(site, handler) {
  const ini = Object.entries(site.phpIni || {});
  // OLS requires Apache-style php_value / php_flag prefixes - bare "key value"
  // lines are rejected by the config parser ("Not support" errors).
  const iniLine = ([k, v]) => {
    const f = PHP_INI_FIELDS.find((x) => x.key === k);
    return f && f.type === 'bool'
      ? `  php_flag ${k} ${v === '1' ? 'On' : 'Off'}`
      : `  php_value ${k} ${v}`;
  };
  const iniBlock = ini.length
    ? `\nphpIniOverride  {\n${ini.map(iniLine).join('\n')}\n}\n`
    : '';
  return `# letzControl site: ${site.domain} (backend: openlitespeed)
docRoot                   $VH_ROOT/public
vhDomain                  ${site.domain}
vhAliases                 ${site.www ? `www.${site.domain}` : ''}
adminEmails               admin@${site.domain}
enableGzip                1

index  {
  useServer               0
  indexFiles              index.php index.html
}

errorlog $VH_ROOT/logs/error.log {
  useServer               0
  logLevel                WARN
  rollingSize             10M
}

accesslog $VH_ROOT/logs/access.log {
  useServer               0
  logFormat               "%h %l %u %t \\"%r\\" %>s %b"
  rollingSize             10M
}

scripthandler  {
  add                     lsapi:${handler} php
}

rewrite  {
  enable                  1
  RewriteFile             .htaccess
}
${iniBlock}`;
}

/* ------------------------------------------------------------------ */
/* Writers / reloaders                                                 */
/* ------------------------------------------------------------------ */

function nginxPaths(site) {
  return {
    avail: path.join(config.nginx.confDir, 'sites-available', `${site.domain}.conf`),
    enabled: path.join(config.nginx.confDir, 'sites-enabled', `${site.domain}.conf`),
    /* The notice vhost a BLOCKED site is served from. It lives next to the
     * real vhost (which stays on disk untouched) and the enabled name points
     * HERE while the site is off - see writeNginxVhost. */
    blocked: path.join(config.nginx.confDir, 'sites-available', `${site.domain}.blocked.conf`)
  };
}

function apachePaths(site) {
  return {
    avail: path.join(config.apache.confDir, 'sites-available', `${site.domain}.conf`)
  };
}

/**
 * The port a Node app is reached on.
 *
 * Node apps are fronted by Nginx and each one needs its OWN port - two apps
 * cannot share one. config.ports.node is only a fallback for sites that predate
 * the per-site field. Using it as the answer for every site meant the vhost was
 * written from global config rather than from the site, so on a box running two
 * Node apps, regenerating either vhost repointed it at whichever app happened to
 * be on the configured port. That is exactly what happened here: one site's
 * vhost still said 3001 only because it had been written before
 * config.ports.node was changed to 3100.
 */
function appPort(site) {
  const p = Number(site.appPort);
  return Number.isInteger(p) && p > 0 ? p : Number(config.ports.node);
}

/**
 * Where a proxying vhost forwards to.
 *
 *  nginx has no idea what sits at the far end of proxy_pass - a docker app, a
 *  node app and Apache are all, to it, a port on this machine. The site record
 *  is what knows the difference, so this is the single place that reads it:
 *  node and docker carry their own port, and the named servers are reached on
 *  the port the panel configured for them. Anything else reaching here is not
 *  a proxying backend and would already have been refused on validation.
 */
function proxyTarget(site) {
  return site.backend === 'node' || site.backend === 'docker'
    ? appPort(site)
    : config.ports[site.backend];
}

/**
 * Where <domain>/webmail sends the browser.
 *
 * The webmail is served from mail.<domain> - the name people actually type -
 * so the alias points there. It redirects rather than proxies because the
 * webmail addresses its scripts and API from the root: under a prefix it
 * would ask this site for /assets and /api and get 404s, and that cannot be
 * fixed from nginx alone.
 *
 * Which of the three targets applies is decided by asking, not by assuming:
 *
 *   name does not resolve here  -> the webmail's own port, with the domain
 *                                  carried as a query parameter, because an
 *                                  IP address says nothing about which
 *                                  domain is asking and the sign-up offer is
 *                                  per domain. Also the safe answer when DNS
 *                                  cannot be reached at all.
 *   resolves, no certificate    -> plain http on the name itself, which the
 *                                  mail vhost proxies; it upgrades to https
 *                                  by itself once a certificate exists.
 *   resolves, certificate      -> https on the name.
 *
 * A certificate on its own proves nothing: mail.letzshop.co.in had one while
 * its A record was gone, and a redirect to a name that does not resolve is
 * dead no matter what certificate sits behind it. Hence the lookup.
 *
 * The timeout matters for the same reason - an unreachable resolver must
 * degrade to the port, not hang every vhost write.
 */
const ALIAS_DNS_TIMEOUT_MS = 1500;

/** Does this name resolve to this server? An unreachable resolver answers
 *  false rather than throwing - see the timeout in webmailTarget. */
async function pointsHere(hostname) {
  const ip = require('./dns').serverIp();
  try {
    return (await require('dns').promises.resolve4(hostname)).includes(ip);
  } catch {
    return false;
  }
}

async function webmailTarget(domain) {
  const hostname = `mail.${domain}`;
  /* Read the certificate first, before the DNS answer decides anything: the
   * lookup is the expensive part and the branch is the part that has to stay
   * correct - asking for it only on the resolving path meant a mistake there
   * was invisible on any machine where no mail name points at itself. */
  const secured = Boolean(certFiles(hostname));
  const resolves = await Promise.race([
    pointsHere(hostname),
    new Promise((resolve) => setTimeout(() => resolve(false), ALIAS_DNS_TIMEOUT_MS)),
  ]);
  if (!resolves) {
    return {
      url: config.webmailUrl(require('./dns').serverIp()),
      hint: domain
    };
  }
  return {
    url: secured ? `https://${hostname}` : `http://${hostname}`,
    hint: null
  };
}

/** The nginx block for the alias. Pure: the target is decided by webmailTarget. */
function webmailAlias(domain, target) {
  const { url, hint } = target;
  const root = hint ? `${url}/?domain=${hint}` : `${url}/`;
  const sub = hint ? `${url}$1?domain=${hint}` : `${url}$1`;
  return `    # letzControl webmail alias: /webmail -> ${url}${hint ? ` (domain carried as a query)` : ''}
    # Redirected rather than proxied: the webmail addresses its scripts and
    # API from the root, so under a prefix it would ask this site for
    # /assets and /api and get 404s.
    location = /webmail { return 301 ${root}; }
    location ^~ /webmail/ { rewrite ^/webmail(/.*)$ ${sub} permanent; }
`;
}

/** The exact vhost the panel would write for this site right now - the same
 * text writeNginxVhost puts on disk, so "does the file match?" can be asked
 * without writing anything first. */
function vhostContent(site, aliasTarget) {
  return site.backend === 'nginx'
    ? nginxDirect(site, aliasTarget)
    : nginxProxy(site, proxyTarget(site), aliasTarget);
}

/**
 * Put the /webmail alias into vhosts the panel wrote before it existed, and
 * keep the ones it already has correct.
 *
 * syncVhosts deliberately never rewrites content already on disk - a file
 * there may be hand-written or owned by an app's deploy script, and
 * regenerating one once took a real site down - so the template change above
 * only reaches NEW vhosts. This does the surgical version instead: insert
 * the block in front of every `location /`, and touch nothing else.
 *
 * The block's TARGET changes over time - it flips from the webmail's own
 * port to mail.<domain> once that name has a certificate - so an existing
 * block is compared and replaced when it differs rather than left alone for
 * merely carrying the marker. Otherwise a vhost written before the
 * certificate existed would keep pointing at the fallback for ever.
 *
 * Guarded three ways: by a marker this block carries, by any /webmail
 * location somebody may have written themselves, and by `nginx -t` at the
 * end - if the result does not parse, every file is put back exactly as it
 * was and nothing is reloaded.
 *
 * Returns how many vhosts changed (0 = nothing to reload).
 */
async function syncWebmailAlias() {
  const MARKER = 'letzControl webmail alias';
  const backups = [];
  let changed = 0;

  for (const site of db.all('sites')) {
    if (site.enabled === false) continue; // a blocked site serves the notice
    const file = nginxPaths(site).avail;
    const before = await fsp.readFile(file, 'utf8').catch(() => null);
    if (before === null) continue; // no vhost yet - the template already has it
    if (before.includes('location') && /location\s[^;{]*\/webmail/.test(before) && !before.includes(MARKER)) {
      continue; // somebody else's /webmail - never touch it
    }

    const want = webmailAlias(site.domain, await webmailTarget(site.domain)).trimEnd();
    const lines = before.split('\n');
    const out = [];
    let i = 0;
    let touched = false;

    while (i < lines.length) {
      if (lines[i].includes(MARKER)) {
        /* Consume the block: from the marker to its ^~ location. A block
         * that does not end where expected is left exactly as it is -
         * guessing at somebody's file is how vhosts get broken. */
        let end = i;
        while (end < lines.length && end - i < 40 && !lines[end].includes('location ^~ /webmail/')) end++;
        if (end >= lines.length || end - i >= 40) {
          out.push(lines[i]);
          i++;
          continue;
        }
        const existing = lines.slice(i, end + 1).join('\n');
        if (existing === want) out.push(...lines.slice(i, end + 1));
        else {
          out.push(...want.split('\n'));
          touched = true;
        }
        i = end + 1;
        continue;
      }
      out.push(lines[i]);
      i++;
    }

    let after = out.join('\n');
    if (!before.includes(MARKER)) {
      /* Never had one: insert in front of every `location /`. */
      const src = after.split('\n');
      const dst = [];
      let anchors = 0;
      for (const line of src) {
        if (/^\s*location \/ \{\s*$/.test(line)) {
          dst.push(want, '');
          anchors++;
        }
        dst.push(line);
      }
      if (!anchors) continue; // nowhere safe to put it - leave the file alone
      after = dst.join('\n');
      touched = true;
    }

    if (!touched || after === before) continue;
    backups.push({ file, before });
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, after);
    changed++;
  }

  if (!changed) return 0;

  const check = await run('nginx -t');
  if (!check.ok) {
    for (const b of backups) await fsp.writeFile(b.file, b.before);
    console.error(
      '[letzControl] /webmail alias not applied - nginx refused it:',
      (check.stderr || check.stdout || '').trim().slice(0, 300)
    );
    return 0;
  }
  console.log(`[letzControl] /webmail alias written to ${changed} site vhost(s)`);
  return changed;
}

async function writeNginxVhost(site) {
  const p = nginxPaths(site);
  const content = vhostContent(site, await webmailTarget(site.domain));
  /* A WordPress vhost includes snippets/wp-scanner-guard.conf, which nginx does
   * not ship and this panel did not create. Writing the vhost without it leaves
   * a file on disk that cannot be parsed, so every later nginx reload fails and
   * the operator is left with a broken server block and an error that does not
   * mention the real cause. Create-if-absent, never overwriting a hand-edited
   * one. See lib/nginxsnippets.js. */
  if (/include\s+snippets\/wp-scanner-guard\.conf/.test(content)) {
    await snippets.ensureWpGuard();
  }
  await fsp.mkdir(path.dirname(p.avail), { recursive: true });
  await fsp.writeFile(p.avail, content);
  await fsp.mkdir(path.dirname(p.enabled), { recursive: true });
  await fsp.rm(p.enabled, { force: true });
  if (site.enabled === false) {
    /* BLOCKED: point the enabled name at a 403 notice vhost instead of
     * deleting it. Deleting the symlink is what made every request for the
     * domain fall through to nginx's default server (root /var/www/html) and
     * show Ubuntu's stock Apache page - and over https to the first server on
     * 443, which was a different site altogether.
     *
     * The REAL vhost is still written to sites-available first and left
     * there: re-enabling the site, the app-port migration and anything else
     * that reads the vhost off disk must find the site's own configuration,
     * not a notice. */
    await fsp.writeFile(p.blocked, nginxBlocked(site));
    await fsp.symlink(p.blocked, p.enabled);
  } else {
    /* Re-enable: back to the real vhost, and no stale notice file left
     * behind in sites-available for the next person to wonder about. */
    await fsp.rm(p.blocked, { force: true });
    await fsp.symlink(p.avail, p.enabled);
  }
}

/**
 * Where the enabled name points: the path it symlinks to, null when nothing
 * is there, or 'foreign' when it is a REGULAR file. The panel only ever
 * creates symlinks, so a file sitting in sites-enabled under a site's own
 * name is somebody else's work (a deploy script's, an operator's) and must
 * never be deleted to make room for ours.
 */
async function linkState(p) {
  const st = await fsp.lstat(p.enabled).catch(() => null);
  if (!st) return null;
  if (!st.isSymbolicLink()) return 'foreign';
  return fsp.readlink(p.enabled).catch(() => null);
}

/**
 * Repair the STRUCTURE of each site's vhost at start - never its content.
 *
 * What is repaired, both idempotently:
 *   - a BLOCKED site gets its 403 notice vhost (written when missing or in
 *     an older format) and the enabled name is pointed at it. The real vhost
 *     in sites-available is not touched: it belongs to the site, not to the
 *     notice;
 *   - an ENABLED site gets a vhost only when there is none at all, and the
 *     enabled name is pointed at it when the link is missing or points
 *     elsewhere (a stale notice, another site's file).
 *
 * Content already on disk is left exactly as it is. An earlier version of
 * this sync compared every vhost with the current template and rewrote
 * whatever differed - "bringing vhosts current". That destroyed rozanaBill's
 * hand-deployed static marketing vhost on the live box: the site record
 * still said backend: node, so the file became a proxy to port 3000 where
 * nothing was listening, and https://rozanabill.info served 502 until the
 * deploy script's own backup copy was found and restored. A vhost on disk
 * may be hand-written or owned by an application's deploy script; templates
 * change, somebody's file does not get overwritten because of it.
 *
 * opts.sites / opts.backends exist for tests.
 *
 * Returns how many files actually changed (0 = nothing to reload).
 */
async function syncVhosts(opts = {}) {
  const all = opts.sites || db.all('sites');
  if (!all.length) return 0;
  const installed = opts.backends || await detectBackends();
  if (!installed.nginx) return 0;
  let changed = 0;
  for (const site of all) {
    try {
      const p = nginxPaths(site);
      const link = await linkState(p);
      if (link === 'foreign') {
        console.log(`[letzControl] ${site.domain}: sites-enabled entry was not created by the panel - left alone`);
        continue;
      }
      if (site.enabled === false) {
        /* BLOCKED: the notice vhost is panel-owned, so it is rewritten when
         * missing or stale. The real vhost stays untouched. */
        const want = nginxBlocked(site);
        const have = await fsp.readFile(p.blocked, 'utf8').catch(() => null);
        if (have !== want) {
          await fsp.mkdir(path.dirname(p.blocked), { recursive: true });
          await fsp.writeFile(p.blocked, want);
          changed++;
        }
        if (link !== p.blocked) {
          await fsp.mkdir(path.dirname(p.enabled), { recursive: true });
          await fsp.rm(p.enabled, { force: true });
          await fsp.symlink(p.blocked, p.enabled);
          changed++;
        }
      } else {
        /* ENABLED: create the vhost only when there is none at all - a file
         * that exists was written by somebody, possibly by hand. */
        const exists = await fsp.access(p.avail).then(() => true).catch(() => false);
        if (!exists) {
          await writeNginxVhost(site);
          changed++;
          continue;
        }
        if (link !== p.avail) {
          await fsp.mkdir(path.dirname(p.enabled), { recursive: true });
          await fsp.rm(p.enabled, { force: true });
          await fsp.symlink(p.avail, p.enabled);
          await fsp.rm(p.blocked, { force: true });   // stale notice, if any
          changed++;
        }
      }
    } catch (e) {
      console.error(`[letzControl] vhost sync for ${site.domain}:`, e.message);
    }
  }
  return changed;
}

/**
 * Give every Node site an appPort, taking it from the vhost on disk right now.
 * A Node site created before this field existed has a working vhost pointing at
 * a real port, and that port is the truth - guessing it from config would
 * silently repoint the site at a different application.
 */
async function migrateAppPorts() {
  const sites = db.find('sites', (s) => s.backend === 'node' && !Number.isInteger(s.appPort));
  if (!sites.length) return 0;
  let fixed = 0;
  for (const site of sites) {
    let port = null;
    try {
      const conf = await fsp.readFile(nginxPaths(site).avail, 'utf8');
      const m = conf.match(/proxy_pass\s+http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) port = Number(m[1]);
    } catch { /* no vhost on disk yet */ }
    if (!port) port = Number(config.ports.node);
    db.update('sites', site.id, { appPort: port });
    fixed++;
    console.log(`[letzControl] ${site.domain}: recorded app port ${port}`);
  }
  if (fixed) db.save();
  return fixed;
}

async function ensureApachePort() {
  const portsConf = path.join(config.apache.confDir, 'ports.conf');
  const port = config.ports.apache;
  try {
    let content = await fsp.readFile(portsConf, 'utf8');
    if (!new RegExp(`^\\s*Listen\\s+${port}\\s*$`, 'm').test(content)) {
      content += `\n# Added by letzControl so Apache can run next to Nginx\nListen ${port}\n`;
      await fsp.writeFile(portsConf, content);
    }
  } catch { /* ports.conf missing - nothing to do */ }
}

async function writeApacheVhost(site) {
  await ensureApachePort();
  const p = apachePaths(site);
  await fsp.mkdir(path.dirname(p.avail), { recursive: true });
  await fsp.writeFile(p.avail, apacheVhost(site));
  if (site.enabled !== false) await run(`a2ensite ${site.domain}.conf`);
  else await run(`a2dissite ${site.domain}.conf`);
  // PHP-FPM via proxy_fcgi needs these modules; harmless if already on
  if (site.phpVersion) await run('a2enmod proxy_fcgi setenvif');
}

/** Regenerate letzControl's listener + virtualhost blocks for OLS.
 *  Everything is inlined into httpd_config.conf between marker comments
 *  (OLS include-directive support in the main config is unreliable). */
const OLS_BEGIN = '### BEGIN letzControl - do not edit (generated) ###';
const OLS_END = '### END letzControl ###';

/* Tell lsphp to honor per-site .user.ini files (LiteSpeed requires this env
 * var since PHP LSAPI 6.10). Idempotent - injected once, before regenOLS
 * reads httpd_config.conf so the two writes cannot clobber each other. */
async function ensureUserIniEnv(root) {
  const file = path.join(root, 'conf', 'httpd_config.conf');
  let text;
  try { text = await fsp.readFile(file, 'utf8'); } catch { return; }
  if (text.includes('LSPHP_ENABLE_USER_INI')) return;
  const lines = text.split('\n');
  const i = lines.findIndex((l) => /^extProcessor\s+\S*lsphp\S*\s*\{/.test(l));
  if (i === -1) return;
  lines.splice(i + 1, 0, '    env                             LSPHP_ENABLE_USER_INI=on');
  await fsp.writeFile(file, lines.join('\n'));
}

/* OLS runs lsphp as the server user (nobody) unless told otherwise, while
 * Nginx/Apache PHP-FPM run as www-data. WordPress files therefore need to
 * be writable by BOTH - simplest is to make every PHP process www-data, so
 * one `chown -R www-data` after wp-cli operations keeps wp-admin from
 * asking for FTP credentials, no matter which backend serves the site.
 * Top-level user/group lines only (block members are indented). Idempotent. */
async function ensureOlsWebUser(root) {
  const file = path.join(root, 'conf', 'httpd_config.conf');
  let text;
  try { text = await fsp.readFile(file, 'utf8'); } catch { return; }
  const next = text
    .replace(/^user[ \t]+(\S+)[ \t]*$/m, (m, u) => (u === 'www-data' ? m : 'user                             www-data'))
    .replace(/^group[ \t]+(\S+)[ \t]*$/m, (m, g) => (g === 'www-data' ? m : 'group                            www-data'));
  if (next === text) return;
  await fsp.writeFile(file, next);
  // The lsphp listening socket lives in /tmp/lshttpd, owned by the old user
  await run('chown -R www-data:www-data /tmp/lshttpd');
}

async function regenOLS() {
  const root = config.openlitespeed.root;
  const port = config.ports.openlitespeed;
  await ensureUserIniEnv(root);
  await ensureOlsWebUser(root);
  const sites = db.find('sites', (s) => s.backend === 'openlitespeed' && s.enabled !== false);

  const mainConf = path.join(root, 'conf', 'httpd_config.conf');

  // Per-site vhconf files
  for (const site of sites) {
    const vdir = path.join(root, 'conf', 'vhosts', site.domain);
    await fsp.mkdir(vdir, { recursive: true });
    // The scripthandler must name a processor that exists: resolve the site's
    // PHP version to its lsphp processor, falling back to OLS' default one.
    const handler = olsphp.handlerFor(site.phpVersion) || 'lsphp';
    await fsp.writeFile(path.join(vdir, 'vhconf.conf'), olsVhconf(site, handler));
  }

  // Generated block: one listener + one virtualhost entry per site
  let block = `${OLS_BEGIN}\nlistener letzcontrol {\n  address                 *:${port}\n  secure                  0\n`;
  for (const site of sites) {
    block += `  map                     ${site.domain} ${site.domain}\n`;
    if (site.www) block += `  map                     ${site.domain} www.${site.domain}\n`;
  }
  block += '}\n\n';
  for (const site of sites) {
    block += `virtualhost ${site.domain} {
  vhRoot                  ${site.docroot}
  configFile              $SERVER_ROOT/conf/vhosts/${site.domain}/vhconf.conf
  allowSymbolLink         0
  enableScript            1
  restrained              0
}

`;
  }
  block += OLS_END + '\n';

  try {
    let main = await fsp.readFile(mainConf, 'utf8');
    // Drop a previously generated block, if any
    const b = main.indexOf(OLS_BEGIN);
    const e = main.indexOf(OLS_END);
    if (b !== -1 && e !== -1 && e > b) {
      main = main.slice(0, b) + main.slice(e + OLS_END.length + 1);
    }
    // Drop the legacy include line from older versions
    main = main.replace(/\n?# letzControl managed virtual hosts\ninclude conf\/letzcontrol-vhosts\.conf\n?/g, '\n');
    // The stock "listener Default" sits on our port; only one listener can
    // bind a port, so move the stock one aside (idempotent).
    const stockRe = new RegExp(`(listener\\s+Default\\s*\\{[\\s\\S]*?address\\s+)\\*:${port}\\b`);
    if (stockRe.test(main)) {
      main = main.replace(stockRe, `$1*:${port + 1}`);
    }
    await fsp.writeFile(mainConf, main.trimEnd() + '\n\n' + block);
    // Remove the legacy include file, no longer used
    await fsp.rm(path.join(root, 'conf', 'letzcontrol-vhosts.conf'), { force: true });
  } catch { /* OLS not installed yet */ }
}

async function reloadServers(backends, results) {
  const set = new Set(backends);
  if (set.has('nginx')) {
    const t = await run('nginx -t');
    if (t.ok) {
      const r = await run('systemctl reload nginx');
      results.push({ server: 'nginx', ok: r.ok, output: (r.stdout + r.stderr).trim() || 'reloaded' });
    } else {
      results.push({ server: 'nginx', ok: false, output: (t.stdout + t.stderr).trim() });
    }
  }
  if (set.has('apache')) {
    const t = await run('apachectl configtest');
    if (t.ok || t.stderr.includes('Syntax OK')) {
      const r = await run('systemctl reload apache2');
      results.push({ server: 'apache', ok: r.ok, output: (r.stdout + r.stderr).trim() || 'reloaded' });
    } else {
      results.push({ server: 'apache', ok: false, output: (t.stdout + t.stderr).trim() });
    }
  }
  if (set.has('openlitespeed')) {
    // Full stop -> reap lsphp -> start. A plain graceful restart can leave old
    // lsphp children alive, still serving with a stale php.ini (e.g. modules
    // installed since then never load).
    const ctrl = path.join(config.openlitespeed.root, 'bin', 'lswsctrl');
    await run(`${ctrl} stop || true`);
    await run('pkill -9 -x lsphp || true');
    const r = await run(`${ctrl} start || ${ctrl} restart`);
    results.push({ server: 'openlitespeed', ok: r.ok, output: (r.stdout + r.stderr).trim() || 'restarted' });
  }
}

/* ------------------------------------------------------------------ */
/* Document root                                                       */
/* ------------------------------------------------------------------ */

/* The document root is interpolated into nginx, Apache and OLS config
 * files, so it has to survive being a single directive value. These
 * characters either end the directive early, start a comment, or ask the
 * server to expand something:
 *   ;      ends a directive (nginx, Apache)
 *   #      starts a comment (nginx, OLS)
 *   { }    block delimiters (nginx)
 *   $      variable expansion (nginx, OLS)
 *   " ' `  quoting - a quoted value is legal, but a stray quote turns a
 *          generated line into a broken vhost
 *   \      escape character
 *   space  splits the value into two words, and a newline would let a whole
 *          extra directive be injected
 */
const UNSAFE_DOCROOT_RE = /[\s;{}#$"'`\\]/;

/* Directories that must never become a document root, and nothing inside
 * them. Serving /etc hands out /etc/shadow, the MySQL credentials and the
 * SSH keys; /root holds this panel's own backups. */
const FORBIDDEN_DOCROOT_ROOTS = [
  '/etc', '/root', '/proc', '/sys', '/dev', '/boot',
  '/usr', '/bin', '/sbin', '/lib', '/lib64', '/run',
  '/var/log', '/var/lib', '/var/cache', '/var/spool', '/tmp', '/var/tmp'
];

/* Is `child` the same as `parent`, or somewhere below it? */
function isInside(child, parent) {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

/* single-quote shell escaping for values interpolated into a command */
function shq(v) {
  return `'${String(v).replace(/'/g, `'\\''`)}'`;
}

/**
 * Check a proposed document root. Returns an error message, or null when
 * the path is acceptable.
 *
 * The path ends up in server config files and decides what the web server
 * hands to the public, so it is checked on three fronts: the characters
 * that would break the config it lands in, the directories that must never
 * be published, and the folders other sites already use.
 */
function docrootProblem(raw, site, user) {
  const input = String(raw ?? '').trim();
  if (!input) return 'Enter a folder path';
  if (input.length > 200) return 'That path is too long';
  if (UNSAFE_DOCROOT_RE.test(input)) {
    return 'The path may not contain spaces, quotes, $, ;, #, {, }, \\ or other special characters';
  }
  if (!input.startsWith('/')) return 'The path must be absolute, starting with /';
  if (/[\x00-\x1f\x7f]/.test(input)) return 'The path contains control characters';

  /* resolve() collapses "..", so a path that tried to climb out of its own
   * parent now shows up as itself and is caught by the checks below. */
  const resolved = path.resolve(input);

  for (const bad of FORBIDDEN_DOCROOT_ROOTS) {
    if (isInside(resolved, bad)) {
      return `${bad} is a system directory and cannot be served to the public`;
    }
  }
  if (resolved.split('/').filter(Boolean).length < 2) {
    return 'Pick a folder at least two levels deep, for example /var/www/example.com';
  }
  for (const other of db.all('sites')) {
    if (!other.docroot || other.id === site.id) continue;
    /* Two sites must not share a document root, and one must not sit inside
     * the other's: the folder actually published is <docroot>/public, and
     * nesting makes it far too easy for one site to serve another's files. */
    if (isInside(resolved, other.docroot) || isInside(other.docroot, resolved)) {
      return `${other.domain} already uses ${other.docroot}. Two sites cannot share or nest document roots.`;
    }
  }
  if (user.role !== 'admin' && !isInside(resolved, config.sitesRoot)) {
    return `Only an administrator can place a site outside ${config.sitesRoot}`;
  }
  return null;
}

/**
 * Move a directory. rename() is atomic and instant within one filesystem;
 * across filesystems it fails with EXDEV, so the files are copied and the
 * original removed only once the copy has succeeded.
 */
async function moveDirectory(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.rename(from, to);
    return 'renamed';
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    const cp = await run(`cp -a ${shq(from)} ${shq(to)}`);
    if (!cp.ok) {
      await fsp.rm(to, { recursive: true, force: true });
      throw new Error(`could not copy the files: ${(cp.stderr || cp.error || '').trim()}`);
    }
    await fsp.rm(from, { recursive: true, force: true });
    return 'copied';
  }
}

/**
 * A Node app lives inside its document root, so moving the folder moves the
 * app - and the systemd unit that starts it still points at the old path.
 * Rewrite WorkingDirectory when it points into the old docroot; leave the
 * unit alone when it points elsewhere, because then the app did not move.
 */
async function moveNodeUnit(site, oldDocroot, newDocroot) {
  if (site.backend !== 'node') return null;
  // Required lazily: nodeapps requires sites back, and a top-level require
  // here would make the two modules load in an order that leaves one of
  // them half-initialised.
  const { unitName } = require('./nodeapps');
  const unit = unitName(site.domain);
  const unitPath = path.join('/etc/systemd/system', `${unit}.service`);
  let text;
  try { text = await fsp.readFile(unitPath, 'utf8'); } catch { return null; }
  const m = text.match(/^[ \t]*WorkingDirectory[ \t]*=(.*)$/m);
  if (!m) return null;
  const current = m[1].trim();
  if (!current.startsWith('/') || /[\r\n]/.test(current)) return null;
  if (!isInside(current, oldDocroot)) return null;   // the app did not move
  const next = path.join(newDocroot, path.relative(oldDocroot, current));
  if (/[\r\n]/.test(next)) return null;
  const updated = text.replace(
    /^([ \t]*WorkingDirectory[ \t]*=).*$/m,
    (_mm, p1) => `${p1} ${next}`
  );
  // Keep the first original: a rollback calls this again in reverse, and the
  // backup must not be overwritten with the half-moved text.
  const backup = `${unitPath}.pre-docroot-move`;
  if (!fs.existsSync(backup)) await fsp.writeFile(backup, text, { mode: 0o644 });
  await fsp.writeFile(unitPath, updated, { mode: 0o644 });
  await run('systemctl daemon-reload');
  const st = await run(`systemctl restart ${unit}`);
  return {
    server: unit,
    ok: st.ok,
    output: st.ok
      ? `WorkingDirectory -> ${next}`
      : ((st.stdout + st.stderr).trim() || 'the service did not restart')
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function canAccess(req, site) {
  return req.user.role === 'admin' || site.ownerId === req.user.id;
}

function placeholderPage(domain) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${domain}</title>
<style>body{font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0f172a;color:#e2e8f0}
div{text-align:center}h1{color:#34d399}</style></head>
<body><div><h1>&#9889; ${domain}</h1><p>Website provisioned by letzControl. Replace this file in <code>public/</code>.</p></div></body></html>
`;
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.get('/backends', async (_req, res) => {
  res.json({ backends: await detectBackends(), ports: config.ports });
});

router.get('/', async (req, res) => {
  const sites = req.user.role === 'admin'
    ? db.all('sites')
    : db.find('sites', (s) => s.ownerId === req.user.id);

  // Get stats for each site (disk usage, traffic)
  const sitesWithStats = await Promise.all(sites.map(async (s) => {
    const owner = db.get('users', s.ownerId);

    // Disk usage for this site's docroot
    let diskMb = 0;
    if (s.docroot) {
      const r = await run(`du -sm '${String(s.docroot).replace(/'/g, "'\\''")}' 2>/dev/null | awk '{print $1}'`);
      diskMb = r.ok ? parseInt((r.stdout || '0').trim(), 10) || 0 : 0;
    }

    // Traffic this month from nginx access log
    let trafficMb = 0;
    const logPaths = [
      `/var/log/nginx/${s.domain}_access.log`,
      `/var/log/nginx/${s.domain}-access.log`
    ];
    for (const logPath of logPaths) {
      if (!fs.existsSync(logPath)) continue;
      // Get first day of current month
      const now = new Date();
      const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
      const monthStr = firstDay.toISOString().slice(0, 10);
      /* The access log dates look like `01/Jan/2027`, not ISO - match
       * with index() (a regex literal cannot hold the slashes). The old
       * ISO pattern never matched a single line, so traffic read0. */
      const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const monthTag = `${String(firstDay.getDate()).padStart(2, '0')}/${MON[firstDay.getMonth()]}/${firstDay.getFullYear()}`;
      const r = await run(
        `awk -v p=${shq(monthTag)} 'index($0,p){sum+=$10} END{print int(sum/1024/1024)}' ${shq(logPath)} 2>/dev/null || echo 0`
      );
      if (r.ok) {
        trafficMb = parseInt((r.stdout || '0').trim(), 10) || 0;
        break;
      }
    }

    return { ...s, owner: owner ? owner.username : '?', diskMb, trafficMb };
  }));

  res.json({ sites: sitesWithStats });
});

/* ------------------------------------------------------------------ */
/* Site health                                                         */
/* ------------------------------------------------------------------ */

/* Whether a site is actually answering right now.
 *
 * A site record says what is configured; this says whether it works, which
 * is the question a customer actually has. The probe goes to the local
 * server with the site's own Host header and SNI, so it exercises the same
 * vhost and the same backend a visitor would get - without going out to the
 * internet and back.
 *
 * The answers are cached briefly: a dashboard reload should not turn into
 * one request per site per refresh, and a customer should not be able to
 * use refreshes to pin the server.
 */
const HEALTH_TTL = 60_000;
const healthCache = { at: 0, byId: new Map() };

/* Mark a site's cached probe stale so /health re-probes it next time instead
 * of serving a now-wrong result after a toggle, delete, SSL change or
 * docroot move. */
function bustHealth(siteId) {
  healthCache.byId.delete(siteId);
}
function bustAllHealth() {
  healthCache.byId.clear();
  healthCache.at = 0;
}

/* Probe a site with curl rather than from inside the panel's own process.
 *
 * Two reasons, both learned the hard way:
 *
 *  - Asking for "/" on a WordPress site boots PHP, every plugin and the
 *    whole object cache - about a second and a lot of memory per site. Six
 *    of those at once on a busy box overruns any sensible timeout and every
 *    site looks down. A static file is a fast answer straight from the web
 *    server, and it still proves the vhost and the server are replying.
 *
 *  - An HTTP client inside the panel process could open a socket and finish
 *    the TLS handshake and then never receive a response, on a box where the
 *    same request from a separate process answered in 40 ms. The panel
 *    already shells out for everything else it needs to know about the box
 *    (wp-cli, systemctl, mysqldump, certbot), so asking curl is both
 *    consistent and the thing that demonstrably works.
 *
 * The request goes to the local server with the site's own name, so it
 * exercises the same vhost and the same backend a visitor would get without
 * going out to the internet and back.
 */
async function probeSite(site) {
  if (site.enabled === false) return { status: 'disabled', code: 0, ms: 0 };
  const started = Date.now();
  const scheme = site.ssl ? 'https' : 'http';
  const port = site.ssl ? 443 : 80;
  const cmd = `curl -s -o /dev/null -m 8 -k ` +
    `--resolve ${shq(`${site.domain}:${port}:127.0.0.1`)} ` +
    `-w '%{http_code}' ${shq(`${scheme}://${site.domain}/favicon.ico`)}`;
  const r = await run(cmd);
  const code = Number((r.stdout || '').trim()) || 0;
  const ms = Date.now() - started;
  /* Any answer counts: a 404 still means the server and the vhost replied,
   * which is what this check is asking. No answer at all means it did not. */
  if (!code) return { status: 'down', code: 0, ms };
  return { status: code < 500 ? 'up' : 'error', code, ms };
}

/* ------------------------- uptime history ---------------------------- */

/* History lives in <dataDir>/uptime/<siteId>.jsonl - one line per probe
 * cycle - rather than in db.json: a write per site every few minutes
 * would rewrite the panel's whole data file all day. Thirty days are
 * kept; older lines are dropped on the next append. */
const UPTIME_KEEP_DAYS = 30;
const uptimeDir = () => path.join(config.dataDir, 'uptime');
const uptimeFile = (siteId) => path.join(uptimeDir(), `${siteId}.jsonl`);

/** Append one cycle's probes, pruning lines past the retention window. */
async function recordUptime(results) {
  await fsp.mkdir(uptimeDir(), { recursive: true });
  const cutoff = Date.now() - UPTIME_KEEP_DAYS * 86400000;
  for (const { site, probe } of results) {
    if (!site || !probe || probe.status === 'disabled') continue;
    const file = uptimeFile(site.id);
    let lines = [];
    try {
      const raw = await fsp.readFile(file, 'utf8');
      lines = raw.split('\n').filter(Boolean);
      const first = lines.length ? (JSON.parse(lines[0]).at || 0) : 0;
      if (first < cutoff) {
        lines = lines.filter((l) => {
          try { return (JSON.parse(l).at || 0) >= cutoff; } catch { return false; }
        });
      }
    } catch { /* first run for this site */ }
    lines.push(JSON.stringify({ at: Date.now(), status: probe.status, code: probe.code || 0, ms: probe.ms || 0 }));
    await fsp.writeFile(file, `${lines.join('\n')}\n`, { mode: 0o644 });
  }
}

/** The background prober: one pass at boot (so history starts now),
 *  then every five minutes. Failures are swallowed - uptime recording
 *  must never take the panel down. */
let uptimeTimer = null;
function startUptimeWorker(intervalMs = 300000) {
  if (uptimeTimer) return;
  const tick = async () => {
    try {
      const list = db.all('sites');
      const results = await Promise.all(list.map(async (s) => ({ site: s, probe: await probeSite(s) })));
      await recordUptime(results);
    } catch { /* never fatal */ }
  };
  tick();
  uptimeTimer = setInterval(tick, intervalMs);
  if (uptimeTimer.unref) uptimeTimer.unref();
}

/** Uptime %, daily buckets and recent failures from raw history lines -
 *  the shape the Uptime tab renders. Split out so the arithmetic is
 *  testable without a file. */
function summariseUptime(lines, days) {
  const since = Date.now() - days * 86400000;
  const daily = new Map();
  let total = 0;
  let up = 0;
  const outages = [];
  for (const l of lines) {
    if (!l) continue;
    let e;
    try { e = JSON.parse(l); } catch { continue; }
    if (!e || !e.at || e.at < since) continue;
    const key = localDay(new Date(e.at));
    const b = daily.get(key) || { date: key, checks: 0, up: 0, errors: 0, msTotal: 0 };
    b.checks += 1;
    if (e.status === 'up') { b.up += 1; up += 1; }
    if (e.status === 'down' || e.status === 'error') {
      b.errors += 1;
      outages.push({ at: e.at, status: e.status, code: e.code || 0, ms: e.ms || 0 });
    }
    b.msTotal += e.ms || 0;
    daily.set(key, b);
    total += 1;
  }
  outages.sort((a, b2) => b2.at - a.at);
  return {
    days,
    uptimePct: total ? Math.round((up / total) * 1000) / 10 : 100,
    checks: total,
    daily: [...daily.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).map((b) => ({
      date: b.date,
      checks: b.checks,
      up: b.up,
      errors: b.errors,
      uptimePct: b.checks ? Math.round((b.up / b.checks) * 1000) / 10 : 100,
      avgMs: b.checks ? Math.round(b.msTotal / b.checks) : 0
    })),
    outages: outages.slice(0, 20)
  };
}

/* The collected history for one site: uptime %, per-day buckets, and
 * the most recent failures with their status and response time. */
router.get('/:id/uptime', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), UPTIME_KEEP_DAYS);
  let raw = '';
  try { raw = await fsp.readFile(uptimeFile(site.id), 'utf8'); } catch { /* no history yet */ }
  res.json({ ...summariseUptime(raw.split('\n'), days), retentionDays: UPTIME_KEEP_DAYS, intervalMinutes: 5 });
});

router.get('/health', async (req, res) => {
  const sites = req.user.role === 'admin'
    ? db.all('sites')
    : db.find('sites', (s) => s.ownerId === req.user.id);

  /* The probe results are the same for everyone, so they are cached once and
   * filtered per account. */
  const fresh = Date.now() - healthCache.at < HEALTH_TTL;
  if (!fresh) {
    const results = await Promise.all(sites.map(async (s) => {
      const h = await probeSite(s);
      healthCache.byId.set(s.id, h);
      return h;
    }));
    void results;
    healthCache.at = Date.now();
  } else {
    /* A site with no cached result is one added since the cache was filled. */
    await Promise.all(sites.filter((s) => !healthCache.byId.has(s.id)).map(async (s) => {
      healthCache.byId.set(s.id, await probeSite(s));
    }));
  }

  res.json({
    sites: sites.map((s) => ({
      id: s.id,
      domain: s.domain,
      backend: s.backend,
      ssl: !!s.ssl,
      enabled: s.enabled !== false,
      ...(healthCache.byId.get(s.id) || { status: 'unknown', code: 0, ms: 0 })
    }))
  });
});

/* ------------------------------------------------------------------ */
/* Previews                                                            */
/* ------------------------------------------------------------------ */

/* Whether the panel can take screenshots at all. The Websites view needs to
 * know this before it draws anything: without a browser there is no
 * thumbnail, and the cards have to fall back to a placeholder. */
router.get('/previews/status', (_req, res) => {
  const c = preview.chrome();
  res.json({
    available: !!c,
    browser: c ? path.basename(c) : null,
    reason: c ? null : 'No headless browser found. Install Google Chrome to enable visual previews.'
  });
});

/* Serve one site's cached screenshot. The browser is asked for the image by
 * <img src>, so this has to be a real image response, not JSON - and it has
 * to work without the operator waiting for a screenshot to be taken, hence
 * the cache: the picture is generated by the refresh endpoint and served
 * from disk here.
 *
 * This endpoint is unauthenticated because <img> tags cannot send auth headers.
 * It only serves pre-generated cached images, not arbitrary files. */
router.get('/previews/:domain', (req, res) => {
  const domain = String(req.params.domain || '').toLowerCase();
  if (!DOMAIN_RE.test(domain)) return res.status(400).json({ error: 'Invalid domain name' });

  // Just check if site exists - no auth needed for cached screenshots
  const site = db.findOne('sites', (s) => s.domain === domain);
  if (!site) return res.status(404).json({ error: 'Site not found' });

  const file = preview.read(domain);
  if (!file) return res.status(404).json({ error: 'No preview yet' });
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.sendFile(file);
});

/* Take (or re-take) the screenshots. The view calls this when it is opened
 * and when the operator asks for a refresh, and reports progress so the
 * cards can fill in one by one instead of all at the end.
 *
 * One browser at a time: they are run in sequence because a box with a
 * handful of sites would otherwise start a browser per site at once and
 * thrash. Each one takes about a second. */
/* Install the headless browser the previews need. Admin only, and only
 * because it puts a package on the server - about 250 MB for Chrome and its
 * dependencies. */
router.post('/previews/install', async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  const r = await preview.installBrowser();
  if (!r.ok) return res.status(500).json({ error: r.error });
  res.json({ ok: true, browser: r.browser, already: r.already });
});

router.post('/previews/refresh', async (req, res) => {
  const sites = req.user.role === 'admin'
    ? db.all('sites')
    : db.find('sites', (s) => s.ownerId === req.user.id);
  const only = String((req.body && req.body.domain) || '').toLowerCase().trim();
  const targets = only ? sites.filter((s) => s.domain === only) : sites;

  if (!preview.chrome()) {
    return res.status(400).json({
      error: 'Visual previews need a headless browser, and none is installed on this server.'
    });
  }
  if (!targets.length) return res.json({ ok: true, results: {} });

  const results = await preview.takeAll(targets);
  res.json({
    ok: true,
    results: Object.fromEntries(Object.entries(results).map(([d, r]) => [d, r.ok])),
    taken: Object.values(results).filter((r) => r.ok).length,
    failed: Object.values(results).filter((r) => !r.ok).length
  });
});

router.post('/', async (req, res) => {
  const { domain, backend, phpVersion, www = true } = req.body || {};
  const d = String(domain || '').toLowerCase().trim();

  if (!DOMAIN_RE.test(d)) return res.status(400).json({ error: 'Invalid domain name' });
  if (!BACKENDS.includes(backend)) return res.status(400).json({ error: 'Invalid backend server' });
  if (phpVersion && !PHP_RE.test(String(phpVersion))) return res.status(400).json({ error: 'Invalid PHP version' });
  if (db.findOne('sites', (s) => s.domain === d)) return res.status(409).json({ error: 'This domain already exists' });

  const limit = checkLimit(req.user, 'sites');
  if (!limit.ok) return res.status(403).json({ error: limit.error });

  // Admins may create sites for another panel user
  let ownerId = req.user.id;
  const reqOwner = (req.body || {}).ownerId;
  if (reqOwner && reqOwner !== req.user.id) {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admins can choose an owner' });
    const owner = db.get('users', reqOwner);
    if (!owner) return res.status(400).json({ error: 'Unknown owner' });
    ownerId = owner.id;
  }

  const installed = await detectBackends();
  if (!installed[backend]) {
    return res.status(400).json({ error: `${backend} is not installed on this server` });
  }

  const phpErr = assertPhpUsable(backend, phpVersion);
  if (phpErr) return res.status(400).json({ error: phpErr });

  /* A Node site fronts an app that listens on its own port. Give it a real
   * free port now: relying on config.ports.node for every node site means a
   * second node site proxies to the SAME port as the first, so visiting it
   * shows the first site's app. The port is picked from the app range,
   * skipping the panel's ports, every other node site's port, and anything
   * actually listening. */
  let appPort = null;
  if (backend === 'node') {
    const { takenPorts, portListening } = require('./nodeapps');
    const taken = await takenPorts();
    for (let p = 3000; p <= 3999; p++) {
      if (taken.has(p) || (await portListening(p))) continue;
      appPort = p;
      break;
    }
    if (!appPort) {
      return res.status(500).json({ error: 'No free app port available for this Node site' });
    }
  }

  let docroot = path.join(config.sitesRoot, d);
  if ((req.body || {}).docroot) {
    // The site does not exist yet, so it cannot clash with itself.
    const problem = docrootProblem(req.body.docroot, { id: '__new__' }, req.user);
    if (problem) return res.status(400).json({ error: problem });
    docroot = path.resolve(String(req.body.docroot).trim());
  }
  try {
    await fsp.mkdir(path.join(docroot, 'public'), { recursive: true });
    await fsp.mkdir(path.join(docroot, 'logs'), { recursive: true });
    // Never drop a placeholder into a node site's docroot: nginx proxies
    // straight to the app, and a stray index.html there would just confuse
    // whoever deploys the app next.
    if (!NO_PHP_BACKENDS.includes(backend)) {
      await fsp.writeFile(path.join(docroot, 'public', 'index.html'), placeholderPage(d), { flag: 'wx' }).catch(() => {});
    }
  } catch (e) {
    return res.status(500).json({ error: `Could not create docroot: ${e.message}` });
  }

  const site = db.insert('sites', {
    domain: d,
    backend,
    phpVersion: phpVersion || null,
    www: !!www,
    docroot,
    ssl: false,
    enabled: true,
    ownerId,
    ...(appPort ? { appPort } : {})
  });

  const results = [];
  try {
    if (backend === 'apache') await writeApacheVhost(site);
    if (backend === 'openlitespeed') await regenOLS();
    if (installed.nginx) await writeNginxVhost(site);
    await reloadServers(['nginx', backend].filter((s) => s !== 'node'), results);
  } catch (e) {
    db.remove('sites', site.id);
    bustHealth(site.id);
    return res.status(500).json({ error: `Failed to write vhost: ${e.message}` });
  }

  // Auto-create DNS zone for the new site (with mail records)
  try {
    const dns = require('./dns');
    const zoneResult = await dns.createZone(d, ownerId, site.id);
    if (zoneResult.ok) {
      // Add mail DNS records to the new zone
      try {
        const mailRecs = [
          { type: 'A', name: 'mail', value: dns.serverIp(), ttl: 3600 },
          { type: 'MX', name: '@', value: `mail.${d}.`, priority: 10, ttl: 3600 },
          { type: 'TXT', name: '@', value: `v=spf1 a mx ip4:${dns.serverIp()} -all`, ttl: 3600 },
          { type: 'TXT', name: '_dmarc', value: `v=DMARC1; p=none; rua=mailto:postmaster@${d}`, ttl: 3600 }
        ];
        await dns.addRecordsToZone(d, mailRecs);
      } catch (e) {
        results.push(`Mail DNS: ${e.message}`);
      }
    } else {
      results.push(`DNS zone: ${zoneResult.error}`);
    }
  } catch (e) {
    // DNS zone creation is best-effort; don't fail site creation
    results.push(`DNS zone: ${e.message}`);
  }

  res.status(201).json({ site, results });
});

/* Fields offered by the visual php.ini editor (single source of truth) */
router.get('/phpini/fields', (_req, res) => {
  res.json({ fields: PHP_INI_FIELDS });
});

/* Save visual php.ini settings for a site.
 * Nginx/Apache sites: written to <docroot>/public/.user.ini (FPM reads it).
 * OpenLiteSpeed sites: applied via phpIniOverride in the vhost config. */
router.post('/:id/phpini', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });
  if (NO_PHP_BACKENDS.includes(site.backend)) {
    return res.status(400).json({ error: `This site is served by its own application on port ${config.ports[site.backend]} and does not use PHP - there is no php.ini to configure.` });
  }

  const ini = sanitizePhpIni((req.body || {}).settings);
  if (typeof ini === 'string') return res.status(400).json({ error: ini });

  db.update('sites', site.id, { phpIni: ini });
  const updated = db.get('sites', site.id);

  const results = [];
  try {
    await writeUserIni(updated);
    const installed = await detectBackends();
    if (updated.backend === 'openlitespeed') {
      await regenOLS();
      await reloadServers(['openlitespeed'], results);
    }
    if (updated.phpVersion && updated.backend !== 'openlitespeed') {
      // flush FPM's .user.ini directory cache so changes apply immediately
      // (OLS applies them through its own vhost reload + lsphp restart)
      const r = await run(`systemctl restart php${updated.phpVersion}-fpm`);
      results.push({ server: `php${updated.phpVersion}-fpm`, ok: r.ok, output: (r.stdout + r.stderr).trim() || 'restarted' });
    }
  } catch (e) {
    return res.status(500).json({ error: `Failed to apply php.ini: ${e.message}`, results });
  }
  res.json({ site: updated, results });
});

/* Edit site settings: switch "served by", change PHP version or www alias.
 * Configs of the old backend are removed, configs of the new one written,
 * then every affected server is reloaded. */
router.put('/:id', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });

  const { backend, phpVersion, www, ownerId } = req.body || {};
  const newBackend = backend === undefined ? site.backend : backend;
  if (!BACKENDS.includes(newBackend)) return res.status(400).json({ error: 'Invalid backend server' });
  const newPhp = phpVersion === undefined ? site.phpVersion : (phpVersion || null);
  if (newPhp && !PHP_RE.test(String(newPhp))) return res.status(400).json({ error: 'Invalid PHP version' });
  const newWww = www === undefined ? site.www : !!www;

  const patch = { backend: newBackend, phpVersion: newPhp, www: newWww };
  if (ownerId !== undefined && ownerId !== null && ownerId !== '') {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admins can change ownership' });
    const owner = db.get('users', ownerId);
    if (!owner) return res.status(400).json({ error: 'Unknown owner' });
    patch.ownerId = owner.id;
  }

  const installed = await detectBackends();
  if (!installed[newBackend]) {
    return res.status(400).json({ error: `${newBackend} is not installed on this server` });
  }

  const phpErr = assertPhpUsable(newBackend, newPhp);
  if (phpErr) return res.status(400).json({ error: phpErr });

  const oldBackend = site.backend;
  db.update('sites', site.id, patch);
  const updated = db.get('sites', site.id);

  const results = [];
  try {
    // remove configs that no longer apply after a backend switch
    if (oldBackend === 'apache' && newBackend !== 'apache') {
      await run(`a2dissite ${site.domain}.conf`);
      await fsp.rm(apachePaths(site).avail, { force: true });
    }
    if (oldBackend === 'openlitespeed' && newBackend !== 'openlitespeed') {
      await fsp.rm(path.join(config.openlitespeed.root, 'conf', 'vhosts', site.domain), { recursive: true, force: true });
      await regenOLS();
    }
    // write configs for the current state ('node' has none of its own - the
    // panel only proxies to the app, so writing the nginx vhost is enough)
    if (newBackend === 'apache') await writeApacheVhost(updated);
    if (newBackend === 'openlitespeed') await regenOLS();
    if (installed.nginx) await writeNginxVhost(updated);
    // a leftover .user.ini would sit in a PHP-less docroot forever
    if (NO_PHP_BACKENDS.includes(newBackend)) await writeUserIni(updated);
    const servers = [...new Set(['nginx', oldBackend, newBackend]
      .filter((s) => installed[s] && s !== 'node'))];
    await reloadServers(servers, results);
  } catch (e) {
    return res.status(500).json({ error: `Failed to apply settings: ${e.message}`, results });
  }
  res.json({ site: updated, results });
});

/**
 * Change the folder a site is served from.
 *
 * The document root decides what the web server hands to the public, so this
 * is a deliberate operation: the folder is validated, the files are moved
 * (or deliberately left where they are), the vhost is rewritten and the
 * servers are reloaded. If any of that fails, the files and the record are
 * put back the way they were.
 */
router.put('/:id/docroot', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });

  const body = req.body || {};
  const moveFiles = body.moveFiles !== false;
  const problem = docrootProblem(body.docroot, site, req.user);
  if (problem) return res.status(400).json({ error: problem });

  const oldDocroot = site.docroot;
  const newDocroot = path.resolve(String(body.docroot).trim());
  if (newDocroot === path.resolve(oldDocroot)) {
    return res.status(400).json({ error: 'The site already uses this folder' });
  }

  /* Moving into a folder that already holds something would merge two
   * document roots together, so the target has to be empty or absent. */
  if (moveFiles && fs.existsSync(newDocroot)) {
    const entries = await fsp.readdir(newDocroot);
    if (entries.length) {
      return res.status(400).json({
        error: `${newDocroot} already exists and is not empty. Choose an empty folder, ` +
               'or untick "move the files" to point the site at it as it is.'
      });
    }
  }

  const results = [];
  let moved = false;
  try {
    if (moveFiles && fs.existsSync(oldDocroot)) {
      await moveDirectory(oldDocroot, newDocroot);
      moved = true;
    } else {
      await fsp.mkdir(path.join(newDocroot, 'public'), { recursive: true });
      await fsp.mkdir(path.join(newDocroot, 'logs'), { recursive: true });
    }
  } catch (e) {
    return res.status(500).json({ error: `Could not prepare the new folder: ${e.message}` });
  }

  db.update('sites', site.id, { docroot: newDocroot });
  const updated = db.get('sites', site.id);

  try {
    /* The .user.ini belongs to the folder, not to the site record. When the
     * files were moved it travelled with them, so only the stale copy in the
     * old folder needs clearing. */
    if (!moved) {
      await fsp.rm(path.join(oldDocroot, 'public', '.user.ini'), { force: true });
    }
    await writeUserIni(updated);

    const installed = await detectBackends();
    if (updated.backend === 'apache') await writeApacheVhost(updated);
    if (updated.backend === 'openlitespeed') await regenOLS();
    if (installed.nginx) await writeNginxVhost(updated);

    const unit = await moveNodeUnit(updated, oldDocroot, newDocroot);
    if (unit) results.push(unit);

    await reloadServers(['nginx', updated.backend].filter((s) => s !== 'node'), results);
  } catch (e) {
    /* Put the files and the record back the way they were. A site left
     * pointing at a folder that no longer holds its files is worse than one
     * that never changed. */
    db.update('sites', site.id, { docroot: oldDocroot });
    if (moved) {
      try { await moveDirectory(newDocroot, oldDocroot); } catch { /* keep going */ }
    }
    const reverted = db.get('sites', site.id);
    try {
      await writeUserIni(reverted);
      // The unit was already rewritten, so point it back at the old path.
      await moveNodeUnit(reverted, newDocroot, oldDocroot);
      const installed = await detectBackends();
      if (reverted.backend === 'apache') await writeApacheVhost(reverted);
      if (reverted.backend === 'openlitespeed') await regenOLS();
      if (installed.nginx) await writeNginxVhost(reverted);
      await reloadServers(['nginx', reverted.backend].filter((s) => s !== 'node'), results);
    } catch { /* the original error is the useful one */ }
    return res.status(500).json({
      error: `Failed to apply the new folder - the site was left on ${oldDocroot}: ${e.message}`,
      results
    });
  }

  bustHealth(site.id);
  res.json({ site: updated, results, moved, previousDocroot: oldDocroot });
});

router.post('/:id/toggle', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });

  const previous = site.enabled !== false;      // what it was before this flip
  site.enabled = site.enabled === false;        // flip
  db.save();

  const results = [];
  const installed = await detectBackends();
  try {
    if (site.backend === 'apache') await writeApacheVhost(site);
    if (site.backend === 'openlitespeed') await regenOLS();
    if (installed.nginx) await writeNginxVhost(site);
    await reloadServers(['nginx', site.backend].filter((s) => s !== 'node'), results);
  } catch (e) {
    /* Roll back: restore the DB state we just flipped so disk and DB stay in
     * sync instead of diverging (DB disabled but vhost still enabled, or vice
     * versa). */
    site.enabled = previous;
    db.save();
    return res.status(500).json({ error: e.message });
  }
  /* Blocking a site is also the moment the stock placeholder page in
   * /var/www/html stops being acceptable: it is what any request without a
   * vhost would still fall through to. Idempotent and cheap - see
   * ensureDefaultPage. */
  if (site.enabled === false) await ensureDefaultPage();
  bustHealth(site.id);
  res.json({ site, results });
});

router.post('/:id/ssl', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });

  const installed = await detectBackends();
  if (!installed.nginx) {
    return res.status(400).json({ error: 'SSL requires Nginx (the front server) to be installed' });
  }
  const domains = site.www ? `-d ${site.domain} -d www.${site.domain}` : `-d ${site.domain}`;
  const email = config.certbotEmail
    ? `-m ${config.certbotEmail} --agree-tos`
    : '--register-unsafely-without-email --agree-tos';
  /* certonly + --nginx plugin: validates via nginx but never saves config
   * changes - the panel owns the vhost files. --expand lets an existing
   * certificate grow to cover www; --allow-subset-of-names keeps issuance
   * succeeding when an alias (e.g. www) has no DNS record yet. */
  const r = await run(
    `certbot certonly --nginx ${domains} ${email} --cert-name ${site.domain} ` +
    '--expand --allow-subset-of-names --non-interactive',
    { timeout: 180_000 }
  );
  if (!r.ok) {
    return res.json({ ok: false, output: (r.stdout + r.stderr).trim() });
  }
  db.update('sites', site.id, { ssl: true });
  bustHealth(site.id);

  // Auto-reload nginx when this cert renews, so renewed certs actually get
  // picked up without anyone touching the panel (idempotent per lineage).
  try {
    const rc = path.join('/etc/letsencrypt/renewal', `${site.domain}.conf`);
    let conf = await fsp.readFile(rc, 'utf8');
    if (!conf.includes('deploy_hook')) {
      conf = conf.replace('[renewalparams]', '[renewalparams]\ndeploy_hook = systemctl reload nginx');
      await fsp.writeFile(rc, conf);
    }
  } catch { /* no renewal config yet - nothing to do */ }

  // Cert is on disk now: regenerate the vhost so it gains the 443 block,
  // then reload nginx (config is tested first by reloadServers).
  const results = [];
  let warning;
  try {
    await writeNginxVhost(db.get('sites', site.id));
    await reloadServers(['nginx'], results);
  } catch (e) {
    warning = `Certificate issued, but applying it failed: ${e.message}`;
  }
  res.json({ ok: true, output: (r.stdout + r.stderr).trim(), results, warning });
});

/* ------------------------------------------------------------------ */
/* SSL/403 Fix API endpoints                                          */
/* ------------------------------------------------------------------ */

router.get('/:id/ssl-check', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });

  const issues = [];
  
  // Check SSL certificate
  const certPath = `/etc/letsencrypt/live/${site.domain}/fullchain.pem`;
  let hasCert = false;
  try {
    await fsp.access(certPath);
    hasCert = true;
  } catch { hasCert = false; }

  if (!hasCert) issues.push('SSL certificate missing or expired');
  
  if (!site.ssl) issues.push('SSL not enabled (cert not issued)');
  else {
    // Check if SSL is properly configured
    try {
      const result = await run('nginx -t', { timeout: 30_000 });
      if (!result.ok) issues.push('SSL configuration error: ' + (result.stderr || result.stdout).trim());
    } catch { issues.push('Unable to verify SSL configuration'); }
  }
  
  // Check if 443 is listening
  try {
    const result = await run('ss -tln | grep "443"', { timeout: 10_000 });
    if (!result.ok) issues.push('Port 443 is not listening');
  } catch { issues.push('Unable to check port 443'); }

  res.json({
    ok: issues.length === 0,
    issues: issues,
    site: {
      domain: site.domain,
      ssl: site.ssl,
      backend: site.backend,
      hasCert: hasCert
    }
  });
});

router.post('/:id/fix-ssl', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });

  const results = [];
  
  // If SSL is not enabled, issue the certificate
  if (!site.ssl) {
    const installed = await detectBackends();
    if (!installed.nginx) {
      return res.status(400).json({ error: 'SSL requires Nginx (the front server) to be installed' });
    }
    
    const domains = site.www ? `-d ${site.domain} -d www.${site.domain}` : `-d ${site.domain}`;
    const email = config.certbotEmail
      ? `-m ${config.certbotEmail} --agree-tos`
      : '--register-unsafely-without-email --agree-tos';
    
    const r = await run(
      `certbot certonly --nginx ${domains} ${email} --cert-name ${site.domain} ` +
      '--expand --allow-subset-of-names --non-interactive',
      { timeout: 180_000 }
    );
    
    if (!r.ok) {
      return res.json({ ok: false, error: 'Certificate issuance failed', output: (r.stdout + r.stderr).trim() });
    }
    
    db.update('sites', site.id, { ssl: true });
  bustHealth(site.id);
    
    // Apply the vhost configuration
    try {
      await writeNginxVhost(db.get('sites', site.id));
      await reloadServers(['nginx'], results);
    } catch (e) {
      // Continue even if vhost application fails - certificate is still issued
    }
    
    res.json({ ok: true, message: 'SSL certificate issued and applied', results, output: (r.stdout + r.stderr).trim() });
  }
  
  // If SSL is enabled but may have issues, fix common problems
  else {
    // Check if the SSL certificate file exists
    const certPath = `/etc/letsencrypt/live/${site.domain}/fullchain.pem`;
    const keyPath = `/etc/letsencrypt/live/${site.domain}/privkey.pem`;
    
    try {
      await fsp.access(certPath);
      await fsp.access(keyPath);
    } catch {
      // Certificate files missing, need to reissue
      return res.json({ ok: false, error: 'SSL certificate files missing, need to reissue' });
    }
    
    // Check nginx configuration for this site
    const nginxPaths = nginxPaths(site);
    try {
      // Read the current vhost configuration
      const vhostContent = await fsp.readFile(nginxPaths.enabled, 'utf8');
      
      // Check for SSL configuration
      if (!vhostContent.includes('ssl_certificate')) {
        // Add SSL configuration
        await writeNginxVhost(site);
        await reloadServers(['nginx'], results);
      }
    } catch (e) {
      // If we can't read/write the vhost, try to regenerate it
      try {
        await writeNginxVhost(site);
        await reloadServers(['nginx'], results);
      } catch (e2) {
        res.json({ ok: false, error: 'Failed to fix SSL configuration: ' + e2.message });
        return;
      }
    }
    
    res.json({ ok: true, message: 'SSL configuration fixed', results });
  }
});

/**
 * Access & URL rules for a site: maintenance mode, password protection,
 * HSTS, IP allow/deny and custom redirects. Everything is validated
 * first (these values are written into an nginx file), the vhost is
 * rewritten and nginx is tested - if the test fails the settings are
 * rolled back and the working vhost restored, so a bad combination can
 * never leave a config on disk that nginx cannot parse.
 */
router.post('/:id/access', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });

  const v = validateAccess(req.body || {});
  if (v.error) return res.status(400).json({ error: v.error });
  const settings = v.settings;
  const body = req.body || {};

  const htpasswd = `/etc/nginx/letzcontrol/${site.domain}.htpasswd`;
  const maintPage = `/etc/nginx/letzcontrol/${site.domain}.maint.html`;

  /* Password protection: the hash is written only when a password was
   * typed; enabling without one requires a file from an earlier save,
   * otherwise there would be nothing to check a login against. */
  if (settings.basicAuth) {
    const password = String(body.authPassword || '');
    if (password) {
      if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
      const h = await run(`printf %s ${shq(password)} | openssl passwd -apr1 -stdin`);
      if (!h.ok) return res.status(500).json({ error: 'Could not hash the password' });
      /* The worker reads this file as an unprivileged user, so the
       * directory must be traversable and the file readable by it: the
       * content is an apr1 hash (never the password), which is exactly
       * how htpasswd files are stored everywhere. */
      await fsp.mkdir('/etc/nginx/letzcontrol', { recursive: true, mode: 0o755 });
      await fsp.writeFile(htpasswd, `${settings.authUser}:${h.stdout.trim()}\n`, { mode: 0o644 });
    } else if (!fs.existsSync(htpasswd)) {
      return res.status(400).json({ error: 'Choose a username and password to turn password protection on' });
    }
  } else if (fs.existsSync(htpasswd)) {
    await fsp.rm(htpasswd, { force: true });
  }

  /* The maintenance page is written from the message (HTML-escaped), so
   * switching the mode on is one step, not two. */
  if (settings.maintenance) {
    const msg = settings.maintenanceMessage
      || 'This site is undergoing maintenance. Please check back shortly.';
    const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>Maintenance</title></head>'
      + '<body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#0f1115;color:#e7e9ee">'
      + '<div style="max-width:32em;padding:2rem;text-align:center">'
      + '<h1 style="font-size:22px;font-weight:600">Maintenance in progress</h1>'
      + `<p style="opacity:.85;line-height:1.6">${htmlEsc(msg)}</p></div></body></html>`;
    await fsp.mkdir('/etc/nginx/letzcontrol', { recursive: true });
    await fsp.writeFile(maintPage, html, { mode: 0o644 });
  } else if (fs.existsSync(maintPage)) {
    await fsp.rm(maintPage, { force: true });
  }

  const previous = site.access ? JSON.parse(JSON.stringify(site.access)) : null;
  db.update('sites', site.id, { access: settings });
  const updated = db.get('sites', site.id);

  const installed = await detectBackends();
  const results = [];
  try {
    if (installed.nginx) await writeNginxVhost(updated);
    await reloadServers(['nginx'], results);
  } catch (e) {
    db.update('sites', site.id, { access: previous });
    if (installed.nginx) await writeNginxVhost(db.get('sites', site.id));
    return res.status(500).json({ error: `Failed to apply: ${e.message}`, results });
  }
  const nginxResult = results.find((r) => r.server === 'nginx');
  if (nginxResult && !nginxResult.ok) {
    /* nginx -t refused it: put the previous settings and the vhost that
     * worked back, so disk never keeps a config nginx cannot parse. */
    db.update('sites', site.id, { access: previous });
    if (installed.nginx) await writeNginxVhost(db.get('sites', site.id));
    await reloadServers(['nginx'], []);
    return res.status(400).json({
      error: `nginx rejected the new configuration: ${nginxResult.output}`,
      rolledBack: true
    });
  }
  res.json({ site: db.get('sites', site.id), results });
});

/* ------------------------------------------------------------------ */
/* Staging: clone files + databases, search-replace URLs               */
/* ------------------------------------------------------------------ */

/** The databases that belong to a site: linked by siteId, or - for
 *  records created before siteId existed - by name embedding the site's
 *  domain (the same rule canDb uses for visibility). */
function siteDatabases(site) {
  const slug = site.domain.toLowerCase().replace(/[^a-z0-9]+/gi, '_');
  return db.find('databases', (d) => d.siteId === site.id || d.name.includes(slug));
}

/** WordPress at the wp-cli layout (docroot/public - the layout
 *  lib/wordpress.js's wpRoot() assumes). Decides which engine swaps
 *  URLs: WordPress needs wp-cli's length-aware replace, plain sites
 *  use SQL. */
function hasWordPress(docroot) {
  return fs.existsSync(path.join(docroot, 'public', 'wp-load.php'));
}

/** A fresh, available name for a cloned database: the original plus a
 *  domain-derived suffix, shortened to the name limit and de-duplicated. */
function cloneDbName(original, targetDomain, taken) {
  const suffix = targetDomain.replace(/[^a-z0-9]+/g, '_');
  const base = `${original}_${suffix}`.replace(/_+$/, '').slice(0, 48);
  let name = base;
  let n = 2;
  while (taken.has(name)) {
    name = `${base.slice(0, 44)}_${n}`.slice(0, 48);
    n += 1;
  }
  return name;
}

/** True when copying src into dst would recurse (one contains the
 *  other, or they are the same directory). */
function overlappingRoots(src, dst) {
  if (src === dst) return true;
  return dst.startsWith(`${src}${path.sep}`) || src.startsWith(`${dst}${path.sep}`);
}

/** Statements that swap `from` for `to` in every text column of a
 *  schema - the search-replace engine, split out so the escaping, the
 *  schema prefix (the connection has no default database) and the
 *  WHERE guard (which keeps a full rewrite from touching rows that do
 *  not contain the string) are testable without a database. */
function buildReplaceStatements(columns, from, to, schema) {
  const f = mysql.escape(from);
  const t = mysql.escape(to);
  const like = mysql.escape(`%${from}%`);
  const scope = schema ? `\`${schema}\`.` : '';
  return columns.map(({ table, column }) =>
    `UPDATE ${scope}\`${table}\` SET \`${column}\` = REPLACE(\`${column}\`, ${f}, ${t}) WHERE \`${column}\` LIKE ${like}`);
}

/** Every text-ish column of a schema - the places a URL can live. */
async function textColumns(conn, schema) {
  const [rows] = await conn.query(
    `SELECT table_name AS tbl, column_name AS col FROM information_schema.columns
      WHERE table_schema = ? AND data_type IN
      ('char','varchar','text','tinytext','mediumtext','longtext','enum','set')`,
    [schema]
  );
  return rows.map((r) => ({ table: r.tbl, column: r.col }));
}

/** Run the search-replace across a schema; returns rows touched. */
async function replaceInSchema(conn, schema, from, to) {
  const cols = await textColumns(conn, schema);
  let touched = 0;
  for (const sql of buildReplaceStatements(cols, from, to, schema)) {
    const [r] = await conn.query(sql);
    touched += r.affectedRows || 0;
  }
  return touched;
}

/** The config files that carry the domain (and the database name) in a
 *  copied app: wp-config.php at either layout root, .env files. Each
 *  pair is swapped whole inside quotes where a quote is used, and as a
 *  bare substring otherwise - the two forms PHP and dotenv actually use. */
async function patchSiteConfigFiles(docroot, pairs) {
  const names = ['wp-config.php', 'public/wp-config.php', '.env', '.env.local', '.env.production', 'public/.env'];
  const keys = pairs.filter((p) => p && p.from && p.from !== p.to)
    /* longest first, so an alternation cannot match a short source
     * inside a longer one */
    .sort((a, b) => b.from.length - a.from.length);
  const touched = [];
  if (!keys.length) return touched;
  /* ONE pass over the original text: applying pairs sequentially let a
   * value that contains another pair's source (a database name that
   * starts with the original) be replaced a second time - DB_NAME came
   * out with the suffix appended twice.
   *
   * A pair marked `whole` only matches as a WHOLE quoted value: a
   * schema name must never be replaced bare, because the app's DB_USER
   * typically starts with the DB name - rewriting it would point the
   * config at a user that was never granted on the cloned schema. */
  const parts = keys.map((k) => {
    const esc = k.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return k.whole ? `(['"])${esc}\\1` : esc;
  });
  const re = new RegExp(parts.join('|'), 'g');
  for (const rel of names) {
    const file = path.join(docroot, rel);
    if (!fs.existsSync(file)) continue;
    const text = await fsp.readFile(file, 'utf8').catch(() => '');
    if (!text) continue;
    const next = text.replace(re, (m) => {
      const hit = keys.find((k) => m === k.from || m === `'${k.from}'` || m === `"${k.from}"`);
      if (!hit) return m;
      if (hit.whole) { const q = m[0]; return `${q}${hit.to}${q}`; }
      return hit.to;
    });
    if (next !== text) {
      await fsp.writeFile(file, next, { mode: 0o644 });
      touched.push(rel);
    }
  }
  return touched;
}

/**
 * Populate a freshly created site by cloning another one into it: files
 * first (rsync --delete, so nothing from an earlier attempt survives),
 * then each selected database - created fresh, GRANTED to the ORIGINAL
 * app user (never re-provisioned: altering that user's password would
 * break the live site), dumped and loaded across - and finally the
 * domain and database names swapped inside the config files that carry
 * them, so the copied app points at its own schema and URL.
 *
 * The frontend creates the target through the normal POST / first
 * (limits, backends, vhost - the tested paths) and calls this to fill
 * it; on failure it deletes the empty target again.
 */
router.post('/:id/clone-from', async (req, res) => {
  const target = db.get('sites', req.params.id);
  if (!target) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, target)) return res.status(403).json({ error: 'Not your site' });

  const source = db.get('sites', String((req.body || {}).from || ''));
  if (!source) return res.status(400).json({ error: 'Source site not found' });
  if (!canAccess(req, source)) return res.status(403).json({ error: 'Not the owner of the source site' });
  if (source.id === target.id) return res.status(400).json({ error: 'A site cannot be cloned into itself' });

  const src = path.resolve(String(source.docroot || ''));
  const dst = path.resolve(String(target.docroot || ''));
  if (src === '/' || dst === '/') return res.status(400).json({ error: 'Refusing to copy from or to a root directory' });
  if (overlappingRoots(src, dst)) {
    return res.status(400).json({ error: 'The two document roots overlap - that copy would recurse into itself' });
  }
  if (!fs.existsSync(src)) return res.status(400).json({ error: `Source document root does not exist: ${src}` });

  await fsp.mkdir(dst, { recursive: true });
  const haveRsync = (await run('command -v rsync')).ok;
  const copy = haveRsync
    ? await run(`rsync -a --delete ${shq(`${src}/`)} ${shq(`${dst}/`)}`)
    : await run(`find ${shq(dst)} -mindepth 1 -maxdepth 1 -exec rm -rf {} + && cp -a ${shq(`${src}/.`)} ${shq(dst + '/')}`);
  if (!copy.ok) {
    return res.status(500).json({ error: `Copying files failed: ${((copy.stderr || '') + (copy.stdout || '')).slice(0, 300)}` });
  }

  const wanted = Array.isArray((req.body || {}).databases) ? (req.body || {}).databases.map(String) : [];
  const replace = (req.body || {}).replace !== false;
  const conn = await mysqlConn();
  const created = [];
  const skipped = [];
  try {
    const owned = new Map(db.find('databases', (d) => canDb(req, d)).map((d) => [d.name, d]));
    const taken = new Set(db.all('databases').map((d) => d.name));
    for (const name of wanted) {
      const record = owned.get(name);
      if (!record) { skipped.push(`${name}: not a database you can use`); continue; }
      if (SYSTEM_SCHEMAS.includes(name) || !NAME_RE.test(name)) { skipped.push(`${name}: not cloneable`); continue; }
      const newName = cloneDbName(name, target.domain, taken);
      taken.add(newName);
      await conn.query('CREATE DATABASE IF NOT EXISTS ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [newName]);
      /* Grant to the user the app already authenticates as - the copied
       * wp-config keeps its DB_USER and DB_PASSWORD, so only the schema
       * name changes. MySQL8 no longer creates users on GRANT, and the
       * user exists: this is the original app's own. The `.*` matters -
       * `ON dbname` alone is not a grantable object and answers "No
       * database selected". */
      await conn.query(`GRANT ALL PRIVILEGES ON ??.* TO ?@'%'`, [newName, record.dbUser]);
      await conn.query('FLUSH PRIVILEGES');
      const dump = await run(`mysqldump --single-transaction --routines --triggers --no-tablespaces ${shq(name)} | mysql ${shq(newName)}`);
      if (!dump.ok) {
        await conn.query('DROP DATABASE IF EXISTS ??', [newName]).catch(() => {});
        skipped.push(`${name}: copy failed: ${((dump.stderr || '') + (dump.stdout || '')).slice(0, 200)}`);
        continue;
      }
      created.push({ from: name, to: newName, dbUser: record.dbUser });
    }

    /* The copied app must point at its own schema and URL: wp-config.php
     * (either layout) and .env files get the pairs swapped. Schema names
     * are `whole`-only: DB_USER starts with the DB name in WordPress's
     * generated configs, and a bare swap would rename the user to one
     * that was never granted. */
    const pairs = [
      ...created.map((c) => ({ from: c.from, to: c.to, whole: true })),
      { from: source.domain, to: target.domain }
    ];
    const patched = await patchSiteConfigFiles(dst, pairs);

    /* ...and the content. WordPress stores options PHP-serialized
     * (s:NN:"..."), where a raw REPLACE that changes the string length
     * corrupts every affected value - WordPress then unserializes
     * garbage. wp-cli fixes the lengths as it goes, so a WordPress
     * site's domain swap runs there instead, inside the TARGET (whose
     * wp-config now points at the cloned schema). Plain sites keep the
     * SQL engine. */
    let replaced = 0;
    let replacedVia = null;
    if (replace && hasWordPress(dst)) {
      const wpmod = require('./wordpress');
      await wpmod.ensureWpCli();
      /* --precise forces PHP for ALL columns: wp-cli's default samples
       * columns and takes the fast SQL path when the sampled rows look
       * plain - wp_options starts with plain rows, so a serialized row
       * further down was replaced without its s:NN length being fixed
       * (proved by the E2E: s:24 left on a29-char string). */
      const r = await wpmod.wp(target, `search-replace ${shq(source.domain)} ${shq(target.domain)} --all-tables --precise`);
      if (!r.ok) {
        return res.status(500).json({
          error: `Files and databases were copied, but the WordPress URL swap failed: ${((r.error || '') + (r.stdout || '')).slice(0, 300)}`,
          databases: created,
          replacedVia: 'wp-cli'
        });
      }
      replacedVia = 'wp-cli';
      const m = (r.stdout || '').match(/Made\s+(\d+)\s+replacements/i);
      replaced = m ? Number(m[1]) : null;
    } else if (replace) {
      for (const c of created) replaced += await replaceInSchema(conn, c.to, source.domain, target.domain);
      replacedVia = 'sql';
    }

    for (const c of created) {
      db.insert('databases', { name: c.to, dbUser: c.dbUser, ownerId: target.ownerId, siteId: target.id });
    }
    res.json({ ok: true, databases: created, skipped, patchedFiles: patched, replacedRows: replaced, replacedVia });
  } catch (e) {
    for (const c of created) await conn.query('DROP DATABASE IF EXISTS ??', [c.to]).catch(() => {});
    res.status(500).json({ error: `Clone failed: ${e.message}` });
  } finally {
    await conn.end().catch(() => {});
  }
});

/** Swap a string through every text column of the site's databases and
 *  its config files - the migration tool: run it with the live domain
 *  after a move, or with a URL when the protocol changed. */
router.post('/:id/search-replace', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });
  const from = String((req.body || {}).from || '').trim();
  const to = String((req.body || {}).to || '').trim();
  if (!from || !to) return res.status(400).json({ error: 'Both a "from" and a "to" value are required' });
  if (from === to) return res.status(400).json({ error: 'They are already the same value' });
  if (from.length > 300 || to.length > 300) return res.status(400).json({ error: 'Keep each value under 300 characters' });
  if (/[\r\n]/.test(from) || /[\r\n]/.test(to)) return res.status(400).json({ error: 'One line at a time' });

  /* WordPress: wp-cli's length-aware replace - a raw SQL REPLACE over
   * PHP-serialized options changes string contents without the s:NN
   * lengths, and WordPress then unserializes garbage. Same reason as the
   * clone path; the config files (WP_HOME and friends) are plain PHP
   * and still get the SQL-free file swap below. */
  if (hasWordPress(String(site.docroot || ''))) {
    try {
      const wpmod = require('./wordpress');
      await wpmod.ensureWpCli();
      /* --precise: see the clone path - the default's column sampling
       * can take the SQL path over a column with mixed plain and
       * serialized rows, which mangles the lengths. */
      const r = await wpmod.wp(site, `search-replace ${shq(from)} ${shq(to)} --all-tables --precise`);
      if (!r.ok) {
        return res.status(500).json({ error: `wp-cli search-replace failed: ${((r.error || '') + (r.stdout || '')).slice(0, 300)}` });
      }
      const m = (r.stdout || '').match(/Made\s+(\d+)\s+replacements/i);
      const patchedFiles = await patchSiteConfigFiles(String(site.docroot || ''), [{ from, to }]);
      return res.json({ from, to, via: 'wp-cli', replaced: m ? Number(m[1]) : null, results: [], patchedFiles });
    } catch (e) {
      return res.status(500).json({ error: String(e.message || e) });
    }
  }

  const list = siteDatabases(site);
  if (!list.length) return res.status(400).json({ error: 'No databases are linked to this site' });

  const conn = await mysqlConn();
  try {
    const results = [];
    for (const d of list) {
      try {
        results.push({ database: d.name, replaced: await replaceInSchema(conn, d.name, from, to) });
      } catch (e) {
        results.push({ database: d.name, error: String(e.message || e).slice(0, 200) });
      }
    }
    const patchedFiles = await patchSiteConfigFiles(String(site.docroot || ''), [{ from, to }]);
    res.json({ from, to, results, patchedFiles });
  } finally {
    await conn.end().catch(() => {});
  }
});

router.delete('/:id', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });

  const results = [];
  const installed = await detectBackends();
  try {
    if (site.backend === 'apache') {
      await run(`a2dissite ${site.domain}.conf`);
      await fsp.rm(apachePaths(site).avail, { force: true });
    }
    if (installed.nginx) {
      const p = nginxPaths(site);
      await fsp.rm(p.enabled, { force: true });
      await fsp.rm(p.avail, { force: true });
      await fsp.rm(p.blocked, { force: true });   // the notice vhost, if it was blocked
    }
    if (site.backend === 'openlitespeed') {
      await fsp.rm(path.join(config.openlitespeed.root, 'conf', 'vhosts', site.domain), { recursive: true, force: true });
    }
    db.remove('sites', site.id);
    bustHealth(site.id);
    if (site.backend === 'openlitespeed') await regenOLS(); // regenerate without this site
    await reloadServers(['nginx', site.backend], results);

    if (req.query.deleteFiles === 'true') {
      await fsp.rm(site.docroot, { recursive: true, force: true });
    }
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
  res.json({ ok: true, results });
});

/* ------------------------------------------------------------------ */
/* Logs & traffic                                                      */
/* ------------------------------------------------------------------ */

/** One combined-format access log line into parts. Returns null for a
 *  partial or unmatched line - a tail can cut one in half. */
function parseAccessLine(line) {
  const m = String(line).match(
    /^(\S+) \S+ \S+ \[([^\]]+)\] "([A-Z]+) (\S+)[^"]*" (\d{3}) (\d+|-)(?: "([^"]*)" "([^"]*)")?/
  );
  if (!m) return null;
  return {
    ip: m[1],
    time: m[2],
    method: m[3],
    path: m[4],
    status: Number(m[5]),
    bytes: m[6] === '-' ? 0 : Number(m[6]),
    referrer: m[7] || '',
    ua: m[8] || ''
  };
}

/** `01/Jan/2027:00:00:39 +0530` -> `2027-01-01` (the day bucket key). */
const LOG_MONTHS = {
  Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
  Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12'
};
function accessDay(time) {
  const m = String(time).match(/^(\d{2})\/([A-Za-z]{3})\/(\d{4}):/);
  if (!m || !LOG_MONTHS[m[2]]) return null;
  return `${m[3]}-${LOG_MONTHS[m[2]]}-${m[1]}`;
}

/** Counts over parsed lines: statuses, busiest paths, total bytes. */
function summariseAccess(lines) {
  const statuses = {};
  const paths = new Map();
  let bytes = 0;
  for (const l of lines) {
    statuses[l.status] = (statuses[l.status] || 0) + 1;
    const p = l.path.split('?')[0] || '/';
    paths.set(p, (paths.get(p) || 0) + 1);
    bytes += l.bytes;
  }
  const topPaths = [...paths.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([path, count]) => ({ path, count }));
  return { total: lines.length, bytes, statuses, topPaths };
}

/** Local date key (YYYY-MM-DD): the log's timestamps are this box's own
 *  timezone, so a UTC key would skew day buckets by hours. */
function localDay(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* Tail a site's nginx logs: the access log parsed into rows (status,
 * path, IP - with the filter a person actually reaches for) and the
 * error log as it stands - the two answers to "why 404/500 here?". */
router.get('/:id/logs', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });
  const kind = String(req.query.kind || 'access') === 'error' ? 'error' : 'access';
  const want = Math.min(Math.max(Number(req.query.lines) || 200, 20), 2000);
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 200);
  const file = (kind === 'error'
    ? [`/var/log/nginx/${site.domain}_error.log`]
    : [`/var/log/nginx/${site.domain}_access.log`, `/var/log/nginx/${site.domain}-access.log`]
  ).find((f) => fs.existsSync(f));
  if (!file) {
    return res.json({ kind, source: null, lines: [], summary: null, note: 'No log file yet for this site.' });
  }
  const r = await run(`tail -n ${want} ${shq(file)}`);
  const raw = (r.stdout || '').split('\n').filter(Boolean);
  if (kind === 'error') return res.json({ kind, source: file, lines: raw, summary: null });
  const parsed = raw.map(parseAccessLine).filter(Boolean);
  const filtered = q
    ? parsed.filter((l) => l.path.toLowerCase().includes(q) || l.ip.includes(q) || String(l.status) === q)
    : parsed;
  res.json({
    kind,
    source: file,
    lines: filtered,
    summary: summariseAccess(filtered),
    /* a tail cut mid-line parses away - honest about it */
    unparsed: raw.length - parsed.length
  });
});

/* Daily traffic and busiest paths over the last N days - parsed from
 * the access logs (current file plus the previous rotation, so a month
 * boundary is covered). */
router.get('/:id/traffic', async (req, res) => {
  const site = db.get('sites', req.params.id);
  if (!site) return res.status(404).json({ error: 'Site not found' });
  if (!canAccess(req, site)) return res.status(403).json({ error: 'Not your site' });
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 90);
  const since = localDay(new Date(Date.now() - days * 86400000));
  const files = [
    `/var/log/nginx/${site.domain}_access.log`,
    `/var/log/nginx/${site.domain}_access.log.1`
  ].filter((f) => fs.existsSync(f));
  if (!files.length) {
    return res.json({ days, since, daily: [], statuses: {}, topPaths: [], total: 0, bytes: 0, note: 'No access log yet for this site.' });
  }
  const daily = new Map();
  const statuses = {};
  const paths = new Map();
  let total = 0;
  let bytes = 0;
  for (const f of files) {
    const content = await fsp.readFile(f, 'utf8').catch(() => '');
    for (const line of content.split('\n')) {
      if (!line) continue;
      const e = parseAccessLine(line);
      if (!e) continue;
      const day = accessDay(e.time);
      if (!day || day < since) continue;
      const bucket = daily.get(day) || { date: day, requests: 0, bytes: 0, errors: 0 };
      bucket.requests += 1;
      bucket.bytes += e.bytes;
      if (e.status >= 400) bucket.errors += 1;
      daily.set(day, bucket);
      statuses[e.status] = (statuses[e.status] || 0) + 1;
      const p = e.path.split('?')[0] || '/';
      paths.set(p, (paths.get(p) || 0) + 1);
      total += 1;
      bytes += e.bytes;
    }
  }
  const topPaths = [...paths.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([path, count]) => ({ path, count }));
  res.json({
    days,
    since,
    daily: [...daily.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
    statuses,
    topPaths,
    total,
    bytes
  });
});

module.exports = {
  router, migrateAppPorts, appPort, proxyTarget, writeNginxVhost,
  reloadServers, nginxPaths, DOMAIN_RE, nginxBlocked, webmailAlias, webmailTarget,
  syncVhosts, syncWebmailAlias, ensureDefaultPage, ensureHttpsDefault,
  /* shared with the WordPress module (site <-> database linkage) */
  siteDatabases,
  /* exported for the test suite */
  parseAccessLine, accessDay, summariseAccess, validateAccess,
  cloneDbName, buildReplaceStatements, overlappingRoots, patchSiteConfigFiles,
  summariseUptime, startUptimeWorker, hasWordPress
};
