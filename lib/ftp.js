'use strict';
/* A dependency-free FTP / explicit-FTPS client, used by the backup system to
 * push and pull archives to and from a remote FTP server.
 *
 * Written by hand rather than pulled from npm because the panel updates itself
 * by replacing code and running npm: a new dependency would have to survive
 * that on every install. This covers exactly what backup needs - login, PASV
 * transfers in both directions, directory listing, delete, size - and nothing
 * more.
 *
 * Protocol notes that the implementation leans on:
 *   - The control channel is line based: replies are <code><sep><text>, where
 *     sep is '-' for an intermediate line of a multiline reply and ' ' for the
 *     final one. Every command gets exactly one final reply.
 *   - Data goes over a second connection opened from a PASV reply
 *     (227 Entering Passive Mode (h1,h2,h3,h4,p1,p2), port = p1*256+p2).
 *   - Transfer commands answer 150 first, then the data flows, then 226.
 *     The 226 can arrive before or after the data socket closes, so replies
 *     are consumed FIFO from an inbox whether or not anyone is waiting yet.
 *
 * Explicit FTPS (AUTH TLS) is supported because many managed FTP hosts now
 * refuse plain logins. The certificate is not verified: appliance FTP servers
 * routinely present self-signed certificates and there is no CA bundle
 * relationship worth configuring in a control panel. The login itself is
 * still encrypted, which is the point.
 */
const net = require('net');
const tls = require('tls');
const fs = require('fs');

class FtpError extends Error {
  constructor(message, code) {
    super(message);
    this.code = typeof code === 'number' ? code : 0;
  }
}

const firstLine = (r) => String((r && r.text) || '').split('\n')[0];

/** Parse a 227 PASV reply into { host, port }, or null when it is not one. */
function parsePasv(text) {
  const m = String(text || '').match(/\((\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})\)/);
  if (!m) return null;
  const nums = m.slice(1, 7).map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  const port = nums[4] * 256 + nums[5];
  if (!port) return null;
  return { host: nums.slice(0, 4).join('.'), port };
}

/** Parse LIST output into [{ name, bytes, dir }]. Handles the Unix style
 *  (what vsftpd/proftpd/pyftpdlib emit) and the DOS style (IIS, some
 *  Windows appliances). Unparseable lines are skipped rather than guessed. */
function parseList(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line || /^total\s+\d+$/i.test(line)) continue;
    let m = line.match(/^(\S+)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\w{3})\s+(\d{1,2})\s+(\d{2}:\d{2}|\d{4})\s+(.+)$/);
    if (m) {
      out.push({ name: m[6], bytes: Number(m[2]), dir: m[1].startsWith('d') });
      continue;
    }
    m = line.match(/^(\d{2}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?:AM|PM)?)\s+(<DIR>|\d+)\s+(.+)$/i);
    if (m) {
      out.push({ name: m[4], bytes: m[3] === '<DIR>' ? 0 : Number(m[3]), dir: m[3] === '<DIR>' });
      continue;
    }
    /* "12-31-25  12:00AM  <DIR>          name" is covered above; anything
     * else (server banners leaked into the listing, unknown formats) is
     * dropped - a wrong entry would delete or restore the wrong file. */
  }
  return out;
}

class FtpClient {
  constructor(opts = {}) {
    this.host = opts.host;
    this.port = Number(opts.port) || 21;
    this.user = opts.user || 'anonymous';
    this.pass = opts.pass != null ? String(opts.pass) : '';
    this.secure = !!opts.secure;
    this.dir = opts.dir || '';
    this.timeout = Number(opts.timeout) || 20000;
    this.sock = null;
    this.buf = '';
    this.inbox = [];
    this.pending = null;
    this.broken = false;
    this._greetWait = null;
  }

  /* ------------------------- control connection ------------------------ */

  _attach(sock) {
    this.sock = sock;
    sock.setEncoding('utf8');
    sock.setNoDelay(true);
    /* Keepalive so a peer that vanishes mid-transfer surfaces as an error
     * instead of leaving the job waiting forever. */
    sock.setKeepAlive(true, 15000);
    sock.on('data', (chunk) => this._onData(chunk));
    sock.on('error', (e) => this._fail(new FtpError(`FTP connection error: ${e.message}`)));
    sock.on('close', () => this._fail(new FtpError('FTP connection closed')));
  }

  _onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\r\n')) !== -1) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 2);
      this._onLine(line);
    }
  }

  _onLine(line) {
    /* A greeting some servers send right after the TLS handshake. The caller
     * asks for it explicitly before the first command; without this it would
     * sit in the inbox and be mistaken for the reply to USER. */
    if (this._greetWait) {
      const done = this._greetWait;
      this._greetWait = null;
      this.inbox.length = 0;
      done();
      return;
    }
    if (this.pending) {
      this.pending.text.push(line);
      const m = line.match(/^(\d{3})([ -])/);
      if (m && m[2] === ' ') {
        const p = this.pending;
        this.pending = null;
        clearTimeout(p.timer);
        p.resolve({ code: Number(m[1]), text: p.text.join('\n') });
      }
      return;
    }
    /* Nobody is waiting: keep the line for the next wait, FIFO. This is how
     * the 226 of a transfer - which often lands before the caller gets back
     * to reading the control channel - is not lost. */
    this.inbox.push(line);
    if (this.inbox.length > 64) this.inbox.shift();
  }

  _fail(err) {
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.broken = true;
    if (this.sock) {
      try { this.sock.destroy(); } catch { /* already gone */ }
      this.sock = null;
    }
  }

  _waitReply(timeoutMs) {
    /* Consume a complete reply from the inbox first: a reply that arrived
     * while nobody was waiting is still the next thing the server said. */
    for (let i = 0; i < this.inbox.length; i++) {
      const m = this.inbox[i].match(/^(\d{3}) /);
      if (!m) continue;
      const text = this.inbox.slice(0, i + 1).join('\n');
      this.inbox.splice(0, i + 1);
      return Promise.resolve({ code: Number(m[1]), text });
    }
    if (this.broken) return Promise.reject(new FtpError('FTP connection is closed'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending && this.pending.timer === timer) this.pending = null;
        this._fail(new FtpError(`FTP timed out waiting for a reply (${timeoutMs}ms)`));
        reject(new FtpError(`FTP timed out waiting for a reply (${timeoutMs}ms)`));
      }, timeoutMs || this.timeout);
      this.pending = { resolve, reject, timer, text: [] };
    });
  }

  async _send(cmd, timeoutMs) {
    if (this.broken || !this.sock) throw new FtpError('FTP connection is closed');
    const wait = this._waitReply(timeoutMs); // arm before writing: replies are fast
    this.sock.write(`${cmd}\r\n`);
    return wait;
  }

  async connect() {
    this.sock = await new Promise((resolve, reject) => {
      const s = net.connect({ host: this.host, port: this.port });
      const onErr = (e) => reject(new FtpError(`Cannot reach ${this.host}:${this.port} - ${e.message}`));
      s.once('connect', () => { s.removeListener('error', onErr); resolve(s); });
      s.once('error', onErr);
    });
    this._attach(this.sock);
    const greet = await this._waitReply();
    if (greet.code !== 220) throw new FtpError(`Unexpected FTP greeting: ${firstLine(greet)}`, greet.code);
    if (this.secure) {
      const a = await this._send('AUTH TLS');
      if (a.code !== 334 && a.code !== 234) {
        throw new FtpError(`Server does not offer explicit FTPS (replied ${a.code})`, a.code);
      }
      await this._upgradeTls();
      await this._drainGreeting(300);
    }
    const u = await this._send(`USER ${this.user}`);
    if (u.code === 331) {
      const p = await this._send(`PASS ${this.pass}`);
      if (p.code !== 230) throw new FtpError(`Login refused: ${firstLine(p)}`, p.code);
    } else if (u.code !== 230) {
      throw new FtpError(`Login refused: ${firstLine(u)}`, u.code);
    }
    const t = await this._send('TYPE I');
    if (t.code !== 200) throw new FtpError(`Server rejected binary mode: ${firstLine(t)}`, t.code);
    if (this.dir && this.dir !== '/') await this.ensureDir(this.dir);
    return this;
  }

  _upgradeTls() {
    return new Promise((resolve, reject) => {
      const old = this.sock;
      old.removeAllListeners('data');
      old.removeAllListeners('error');
      old.removeAllListeners('close');
      const s = tls.connect({ socket: old, servername: this.host, rejectUnauthorized: false }, () => {
        this._attach(s);
        resolve();
      });
      s.once('error', (e) => reject(new FtpError(`TLS handshake failed: ${e.message}`)));
    });
  }

  /** Some servers send a fresh 220 after the handshake, some do not. Wait a
   *  short moment for it and discard it either way, so it can never be read
   *  as the reply to USER. */
  _drainGreeting(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this._greetWait = () => { clearTimeout(timer); resolve(); };
    }).then(() => { this._greetWait = null; });
  }

  /* ------------------------------ commands ----------------------------- */

  async cwd(dir) {
    const r = await this._send(`CWD ${dir}`);
    if (r.code !== 250 && r.code !== 200) throw new FtpError(`Cannot change directory to ${dir}: ${firstLine(r)}`, r.code);
  }

  /** Change into dir, creating it a segment at a time when it is missing.
   *  FTP has no recursive MKD, so each level is attempted and failures for
   *  levels that already exist are ignored - the final CWD is the truth. */
  async ensureDir(dir) {
    try {
      await this.cwd(dir);
      return;
    } catch { /* create it below */ }
    const parts = String(dir || '').split('/').filter(Boolean);
    const abs = String(dir || '').startsWith('/');
    let cur = abs ? '' : null;
    for (const part of parts) {
      cur = cur === null ? part : `${cur}/${part}`;
      /* MKD answers 257 on success and 550 when it already exists; both are
       * fine here - the final CWD is what decides whether the directory is
       * usable, and it reports the real failure if one remains. */
      await this._send(`MKD ${cur}`).catch(() => {});
    }
    await this.cwd(dir);
  }

  async _pasv() {
    const r = await this._send('PASV');
    if (r.code !== 227) throw new FtpError(`PASV refused: ${firstLine(r)}`, r.code);
    const addr = parsePasv(r.text);
    if (!addr) throw new FtpError(`Cannot parse PASV reply: ${firstLine(r)}`);
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: addr.host, port: addr.port });
      s.setKeepAlive(true, 15000);
      const timer = setTimeout(() => {
        s.destroy();
        reject(new FtpError('FTP data connection timed out'));
      }, this.timeout);
      s.once('connect', () => { clearTimeout(timer); resolve(s); });
      s.once('error', (e) => {
        clearTimeout(timer);
        reject(new FtpError(`FTP data connection failed: ${e.message}`));
      });
    });
  }

  /** Run a transfer: open data, send the command, let `handler` drive the
   *  data socket, then require the final 226/250. Any failure tears the whole
   *  client down - after a broken transfer the control channel's reply stream
   *  can no longer be trusted. */
  async _transfer(cmd, handler) {
    const data = await this._pasv();
    try {
      const r = await this._send(cmd);
      if (r.code !== 150 && r.code !== 125) {
        data.destroy();
        throw new FtpError(`${cmd} refused: ${firstLine(r)}`, r.code);
      }
      await handler(data);
    } catch (e) {
      try { data.destroy(); } catch { /* fine */ }
      this._fail(e instanceof FtpError ? e : new FtpError(String(e.message || e)));
      throw e;
    }
    const done = await this._waitReply(this.timeout * 30); // long transfers get a long reply wait
    if (done.code !== 226 && done.code !== 250) {
      const err = new FtpError(`Transfer failed: ${firstLine(done)}`, done.code);
      this._fail(err);
      throw err;
    }
  }

  /** Upload a local file (path) to remoteName. onProgress(sent, total). */
  async upload(localPath, remoteName, { onProgress } = {}) {
    const stat = fs.statSync(localPath);
    const rs = fs.createReadStream(localPath);
    let sent = 0;
    await this._transfer(`STOR ${remoteName}`, (data) => new Promise((resolve, reject) => {
      /* pipe FIRST, then the progress listener, in the same synchronous
       * block. Attaching a 'data' listener on its own puts the stream into
       * flowing mode immediately; if that happens a turn before pipe() is
       * attached (here: while waiting for the 150 reply), every chunk read
       * in the meantime is delivered to the progress listener and dropped -
       * the file silently uploads its last chunk only. */
      rs.pipe(data);
      rs.on('data', (c) => {
        sent += c.length;
        if (onProgress) onProgress(sent, stat.size);
      });
      rs.on('error', reject);
      data.on('error', reject);
      data.on('close', resolve);
    }));
    return stat.size;
  }

  /** Download remoteName to a filesystem path or a writable stream.
   *  onProgress(received, total?) - total is 0, the protocol has no size. */
  async download(remoteName, out, { onProgress } = {}) {
    const ws = typeof out === 'string' ? fs.createWriteStream(out) : out;
    let got = 0;
    await this._transfer(`RETR ${remoteName}`, (data) => new Promise((resolve, reject) => {
      data.pipe(ws);
      data.on('data', (c) => {
        got += c.length;
        if (onProgress) onProgress(got, 0);
      });
      data.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
    }));
    return got;
  }

  /** LIST the current directory (or `dir`), returning parsed entries. */
  async list(dir) {
    if (dir) await this.cwd(dir);
    let text = '';
    await this._transfer('LIST', (data) => new Promise((resolve, reject) => {
      data.setEncoding('utf8');
      data.on('data', (c) => { text += c; });
      data.on('end', resolve);
      data.on('error', reject);
    }));
    return parseList(text);
  }

  /** Delete a remote file. Returns false when it is not there. */
  async delete(remoteName) {
    const r = await this._send(`DELE ${remoteName}`);
    if (r.code === 550) return false;
    if (r.code !== 250 && r.code !== 200) throw new FtpError(`Delete failed: ${firstLine(r)}`, r.code);
    return true;
  }

  /** Size of a remote file in bytes, or null when it is not there. */
  async size(remoteName) {
    const r = await this._send(`SIZE ${remoteName}`);
    if (r.code === 550) return null;
    if (r.code !== 213) throw new FtpError(`SIZE failed: ${firstLine(r)}`, r.code);
    /* The reply text is "213 12345" - the code comes with it, so take the
     * number off the end rather than parsing the whole line. */
    const n = Number(String(r.text).trim().split('\n').pop().replace(/^\d{3}\s*/, ''));
    return Number.isFinite(n) ? n : null;
  }

  async close() {
    if (this.sock && !this.broken) {
      try {
        const wait = this._waitReply(2000);
        this.sock.write('QUIT\r\n');
        await wait.catch(() => {});
      } catch { /* best effort */ }
    }
    this._fail(new FtpError('closed'));
    this.inbox = [];
    this.buf = '';
  }
}

module.exports = { FtpClient, FtpError, parsePasv, parseList };
