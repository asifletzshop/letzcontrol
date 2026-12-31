'use strict';
/**
 * letzControl configuration loader.
 * On first run a config.json is created next to this file with sane defaults
 * and a random session secret. Edit config.json to match your server.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_FILE = path.join(__dirname, 'config.json');

const defaults = {
  // Panel web server
  port: 2087,
  host: '0.0.0.0',

  // Generated on first run
  sessionSecret: crypto.randomBytes(32).toString('hex'),

  // Where letzControl stores its JSON database and uploads tmp files
  dataDir: path.join(__dirname, 'data'),

  // Where website document roots are created: <sitesRoot>/<domain>/public
  sitesRoot: '/var/www',

  // Ports used by the "extra" web servers so all three can run together.
  // Nginx keeps 80/443 and proxies to Apache / OpenLiteSpeed when a site
  // uses one of those backends, or to the app's own port for a "node" site
  // (a Node/Express app the panel only fronts - it never starts or rewrites
  // the app, it just proxies to it).
  ports: {
    apache: 8080,
    openlitespeed: 8088,
    node: 3001,
    // The LetzMail webmail client (systemd unit: letzmail, /opt/letzmail) -
    // plain HTTP, no vhost. The panel's Webmail links point here while the
    // service is active. The client-side nav derives the same port from
    // location.hostname, so keep public/js/app.js in step with this value.
    letzmail: 2090
  },

  // Config locations (Debian/Ubuntu layout)
  // snakeoil = the distro's self-signed certificate. A BLOCKED site still gets
  // a 443 server block so nginx can answer https for it (with this certificate
  // when the site has no real one) - without it, an https request for a blocked
  // domain matches no server_name and nginx answers from the first server on
  // 443, which is ANOTHER site's vhost and certificate.
  nginx: {
    confDir: '/etc/nginx',
    snakeoil: {
      cert: '/etc/ssl/certs/ssl-cert-snakeoil.pem',
      key: '/etc/ssl/private/ssl-cert-snakeoil.key'
    }
  },
  apache: { confDir: '/etc/apache2' },
  openlitespeed: { root: '/usr/local/lsws' },

  // MySQL/MariaDB root connection used by the database manager.
  // If socketPath is set it is used instead of host/port (default on Ubuntu:
  // /var/run/mysqld/mysqld.sock with unix-socket root auth).
  mysql: { host: '127.0.0.1', port: 3306, user: 'root', password: '', socketPath: '' },

  // Email used for Let's Encrypt (empty = --register-unsafely-without-email)
  certbotEmail: '',

  /* TLS for the panel's own port. Leave both paths empty and the panel serves
   * plain HTTP exactly as it always has; point them at a certificate and its
   * key and the same port starts answering https too - the two are told apart
   * by the first byte the client sends, so nothing that already uses http://
   * has to change. Any certificate works. A short-lived one issued by Let's
   * Encrypt that covers the server's IP address is what lets
   * https://1.2.3.4:2087 be reached without a browser warning; a name-based
   * certificate works too if you prefer to reach the panel by hostname. The
   * files are re-read every minute, so a renewal is picked up on its own. */
  tls: { cert: '', key: '' },

  // Public IP used for default DNS A records and shown in the NS instructions.
  // Leave empty to auto-detect the first non-loopback IPv4 address.
  publicIp: '',

  // The panel's canonical hostname (e.g. panel.example.com): opening the
  // panel by IP - or by the name over plain HTTP - answers with a redirect
  // to the HTTPS name, so there is exactly one origin for cookies, links
  // and iframes. Setting it implies TLS termination exists for that name
  // (the redirect targets https on port 443). Empty = the rule is off and
  // every host keeps working, as before.
  canonicalHost: process.env.PANEL_CANONICAL_HOST || '',

  // The webmail's hostname (e.g. webmail.example.com): every Webmail link
  // points here instead of this box's IP, and it is an origin the panel's
  // frame-ancestors must allow. Empty = links use this box's IP.
  webmailHost: process.env.WEBMAIL_HOST || '',

  // The mail identity the Setup wizard writes into Postfix (myhostname /
  // mydomain): what every SMTP session greets with and what receivers
  // look up for an A record before accepting mail. Set it to a name that
  // resolves to this server (e.g. mail.example.com) when the machine's
  // own hostname is a provider's bare name with no DNS (AMS915356) -
  // empty keeps the detected hostname, as before.
  mailHostname: process.env.PANEL_MAIL_HOSTNAME || '',

  // Where the webmail answers: its configured hostname when there is one,
  // the given IP otherwise. Shared by every place that builds a webmail
  // link (status, the handoff endpoint, the /webmail alias hint).
  //
  // The configured name is served over HTTPS (nginx terminates TLS for it
  // and proxies to the webmail's port): the control panel's own page is
  // HTTPS when opened by name, and an HTTPS page may not embed an HTTP
  // frame - the browser refuses it as mixed content. Empty = links use
  // this box's IP over the webmail's direct HTTP port, as before.
  webmailUrl(ip) {
    return this.webmailHost
      ? `https://${this.webmailHost}`
      : `http://${ip}:${this.ports.letzmail}`;
  },

  // Directories the file manager is allowed to touch
  fileManagerRoots: ['/'],

  /* Addresses allowed to reach the admin tools (phpMyAdmin on
   * :2089). They sit on a fixed port and get scanned within minutes of being
   * exposed, so the default is localhost only. Plain addresses or CIDR, e.g.
   * ['203.0.113.7', '198.51.100.0/24']. Only consulted when
   * /etc/nginx/snippets/admins-allow.conf does not already exist - an existing
   * file is never overwritten, so hand-edits are safe. */
  adminTools: { allowedCidrs: [] },

  // Where in-place panel updates are fetched from (owner/name). Point this at
  // your own fork if you are not running asifletzshop/letzcontrol.
  githubRepo: 'asifletzshop/letzcontrol',

  /* Shared-secret handoff to the webmail (systemd: WEBMAIL_SSO_SECRET).
   * An admin who clicks Webmail is redirected to the webmail already
   * signed in; empty string = the handoff is off and the link lands on the
   * webmail's own login, where any control-panel mailbox can sign in with
   * its mailbox password. */
  webmailSsoSecret: process.env.WEBMAIL_SSO_SECRET || ''
};

let config;
if (fs.existsSync(CONFIG_FILE)) {
  try {
    const file = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    config = {
      ...defaults,
      ...file,
      ports: { ...defaults.ports, ...(file.ports || {}) },
      nginx: { ...defaults.nginx, ...(file.nginx || {}) },
      apache: { ...defaults.apache, ...(file.apache || {}) },
      openlitespeed: { ...defaults.openlitespeed, ...(file.openlitespeed || {}) },
      mysql: { ...defaults.mysql, ...(file.mysql || {}) },
      tls: { ...defaults.tls, ...(file.tls || {}) }
    };
    /* A config.json that has no sessionSecret of its own still gets one from
     * `defaults` above - and until now it was never written back, so the
     * process signed its session cookies with a fresh random secret on every
     * boot: every login died on the next restart, with nothing in the log to
     * say why. This happens on any install whose config.json was created
     * without one (the installer used to write {"port":2087} alone to honour
     * --port, which also suppressed the first-run write below). Persist it
     * now, once, so the secret is the same after a restart as before it. */
    if (!file.sessionSecret) {
      config.sessionSecret = crypto.randomBytes(32).toString('hex');
      try {
        fs.writeFileSync(CONFIG_FILE, JSON.stringify({ ...file, sessionSecret: config.sessionSecret }, null, 2));
      } catch (e) {
        console.error('[letzControl] could not persist sessionSecret to config.json:', e.message);
      }
    }
  } catch (e) {
    console.error('[letzControl] config.json is invalid JSON, using defaults:', e.message);
    config = defaults;
  }
} else {
  config = defaults;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(defaults, null, 2));
}

fs.mkdirSync(config.dataDir, { recursive: true });

module.exports = config;
