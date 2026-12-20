'use strict';
/* Tests for the hand-rolled FTP client: the reply/parsing helpers on their
 * own, then a full round trip against a tiny in-process FTP server - login,
 * ensureDir, upload, list, download, size, delete - because a client that
 * only works against a mock of itself proves nothing. */
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FtpClient, parsePasv, parseList } = require('../lib/ftp');

/* ------------------------------ parsePasv ------------------------------ */

test('parsePasv extracts host and port', () => {
  assert.deepStrictEqual(
    parsePasv('227 Entering Passive Mode (127,0,0,1,19,138)'),
    { host: '127.0.0.1', port: 19 * 256 + 138 });
  assert.deepStrictEqual(
    parsePasv('227 Entering Passive Mode (203,0,113,7,255,255)'),
    { host: '203.0.113.7', port: 65535 });
});

test('parsePasv rejects nonsense', () => {
  assert.strictEqual(parsePasv('200 nope'), null);
  assert.strictEqual(parsePasv('227 (1,2,3)'), null);
  assert.strictEqual(parsePasv('227 (300,0,0,1,0,1)'), null); // octet > 255
  assert.strictEqual(parsePasv('227 (1,2,3,4,0,0)'), null);   // port 0
  assert.strictEqual(parsePasv(''), null);
});

/* ------------------------------ parseList ------------------------------- */

test('parseList reads the Unix format', () => {
  const text = [
    'total 3',
    '-rw-r--r--    1 root     root         1234 Jan  1 12:00 letzcontrol-full-2026-01-01T12-00-00-000Z.tar.gz',
    'drwxr-xr-x    2 www-data www-data     4096 Dec 18 09:30 backups',
    'lrwxrwxrwx    1 root     root            7 Oct 28 09:54 html -> /srv/x'
  ].join('\r\n');
  const out = parseList(text);
  assert.strictEqual(out.length, 3);
  assert.deepStrictEqual(out[0], {
    name: 'letzcontrol-full-2026-01-01T12-00-00-000Z.tar.gz',
    bytes: 1234, dir: false
  });
  assert.strictEqual(out[1].dir, true);
  assert.strictEqual(out[1].name, 'backups');
  assert.strictEqual(out[2].dir, false); // symlink: not 'd'
  assert.strictEqual(out[2].name, 'html -> /srv/x');
});

test('parseList reads the DOS format and skips junk', () => {
  const text = [
    '01-01-26  12:00AM       <DIR>          backups',
    '12-31-25  11:59PM              123456 letzcontrol-panel-2025-12-31T23-59-00-000Z.tar.gz',
    'some banner the server printed',
    ''
  ].join('\r\n');
  const out = parseList(text);
  assert.strictEqual(out.length, 2);
  assert.strictEqual(out[0].dir, true);
  assert.strictEqual(out[0].name, 'backups');
  assert.strictEqual(out[1].bytes, 123456);
  assert.strictEqual(out[1].dir, false);
});

/* --------------------- a real (if tiny) FTP server ---------------------- */

/** Just enough FTP to exercise the client honestly: USER/PASS, TYPE, CWD
 *  against a real directory set, MKD, PASV, STOR, RETR, LIST, SIZE, DELE,
 *  QUIT. Files live in a Map; the LIST is generated from it. */
function startServer({ user = 'backup', pass = 'secret' } = {}) {
  const files = new Map();
  const dirs = new Set(['/']);
  const conns = new Set();
  let server;
  let port = 0;
  const ready = new Promise((resolve) => {
    server = net.createServer((ctl) => {
      conns.add(ctl);
      ctl.on('close', () => conns.delete(ctl));
      let cwd = '/';
      let buf = '';
      let dataSrv = null;
      let dataConn = null;
      let mode = null;      // 'store' | 'retr' | 'list'
      let storeBuf = null;

      const reply = (s) => ctl.write(`${s}\r\n`);
      reply('220 test FTP ready');
      const resolvePath = (p) => {
        if (!p.startsWith('/')) p = `${cwd === '/' ? '' : cwd}/${p}`;
        const parts = p.split('/').filter((x) => x && x !== '.');
        const out = [];
        for (const part of parts) {
          if (part === '..') out.pop();
          else out.push(part);
        }
        return `/${out.join('/')}`;
      };
      const cleanupData = () => {
        if (dataSrv) { try { dataSrv.close(); } catch { /* fine */ } dataSrv = null; }
        if (dataConn) { try { dataConn.destroy(); } catch { /* fine */ } }
        dataConn = null;
        mode = null;
        storeBuf = null;
      };
      const beginStore = (conn) => {
        storeBuf = [];
        mode = 'store';
        conn.on('data', (c) => storeBuf.push(c));
        conn.on('end', () => {
          files.set(currentName, Buffer.concat(storeBuf));
          /* Half-close back and wait for the socket to actually die before
           * answering 226 - destroying it straight after end() can drop the
           * FIN and leave the client waiting for a close that never comes. */
          try { conn.end(); } catch { /* fine */ }
          conn.on('close', () => { reply('226 transfer complete'); cleanupData(); });
        });
      };
      let currentName = '';

      ctl.on('data', (chunk) => {
        buf += chunk.toString();
        let i;
        while ((i = buf.indexOf('\r\n')) !== -1) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          handle(line);
        }
      });
      ctl.on('error', () => { /* client hung up */ });

      function handle(line) {
        const sp = line.indexOf(' ');
        const cmd = (sp === -1 ? line : line.slice(0, sp)).toUpperCase();
        const arg = sp === -1 ? '' : line.slice(sp + 1);
        switch (cmd) {
          case 'USER': reply('331 password required'); break;
          case 'PASS': reply(arg === pass ? '230 logged in' : '530 wrong password'); break;
          case 'TYPE': reply('200 ok'); break;
          case 'OPTS': reply('200 ok'); break;
          case 'PWD': reply(`257 "${cwd}"`); break;
          case 'CWD': {
            const t = resolvePath(arg);
            if (dirs.has(t)) { cwd = t; reply('250 ok'); } else reply('550 no such directory');
            break;
          }
          case 'MKD': {
            const t = resolvePath(arg);
            if (dirs.has(t)) reply('550 already exists');
            else { dirs.add(t); reply(`257 "${t}" created`); }
            break;
          }
          case 'PASV': {
            cleanupData();
            dataSrv = net.createServer((d) => {
              dataConn = d;
              conns.add(d);
              d.on('close', () => conns.delete(d));
              d.on('error', () => { /* client hung up */ });
            });
            dataSrv.listen(0, '127.0.0.1', () => {
              const p = dataSrv.address().port;
              reply(`227 Entering Passive Mode (127,0,0,1,${p >> 8},${p & 255})`);
            });
            break;
          }
          case 'STOR': {
            if (!dataConn) { reply('425 no data connection'); break; }
            currentName = arg;
            reply('150 ok');
            if (storeBuf === null) beginStore(dataConn);
            break;
          }
          case 'RETR': {
            const data = files.get(arg);
            if (data === undefined) { reply('550 no such file'); break; }
            if (!dataConn) { reply('425 no data connection'); break; }
            reply('150 ok');
            const rc = dataConn;
            rc.end(data);
            rc.on('close', () => { reply('226 transfer complete'); cleanupData(); });
            break;
          }
          case 'LIST': {
            if (!dataConn) { reply('425 no data connection'); break; }
            reply('150 ok');
            const lc = dataConn;
            const lines = ['total 1'];
            for (const [name, buf2] of files) {
              lines.push(`-rw-r--r--    1 owner     group     ${String(buf2.length).padStart(10)} Jan  1 12:00 ${name}`);
            }
            lc.end(`${lines.join('\r\n')}\r\n`);
            lc.on('close', () => { reply('226 transfer complete'); cleanupData(); });
            break;
          }
          case 'SIZE': {
            const data = files.get(arg);
            if (data === undefined) reply('550 no such file');
            else reply(`213 ${data.length}`);
            break;
          }
          case 'DELE': {
            if (!files.delete(arg)) reply('550 no such file');
            else reply('250 deleted');
            break;
          }
          case 'QUIT': reply('221 bye'); ctl.end(); break;
          default: reply('502 not implemented'); break;
        }
      }
    });
    server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(); });
  });
  return ready.then(() => ({
    files,
    dirs,
    port,
    close: () => new Promise((resolve) => {
      for (const c of conns) c.destroy();
      conns.clear();
      server.close(() => resolve());
      /* server.close waits for in-flight handles; after destroying them it
       * resolves promptly, but never block the test run on a straggler. */
      setTimeout(resolve, 2000).unref();
    })
  }));
}

/* --------------------------- client integration ------------------------- */

test('full round trip against a real FTP server', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const port = srv.port;

  const client = new FtpClient({
    host: '127.0.0.1', port, user: 'backup', pass: 'secret', timeout: 5000
  });
  await client.connect();
  t.after(() => client.close());

  /* ensureDir: '/' exists, '/letzcontrol' does not - CWD must fail, MKD must
   * create both levels, CWD must then succeed. */
  await client.ensureDir('/letzcontrol/backups');
  const r = await client._send('PWD');
  assert.match(r.text, /letzcontrol\/backups/);

  /* upload */
  const src = path.join(os.tmpdir(), `ftp-src-${process.pid}.bin`);
  const payload = Buffer.alloc(200 * 1024, 7); // > one TCP segment
  fs.writeFileSync(src, payload);
  t.after(() => fs.rmSync(src, { force: true }));

  let lastPct = 0;
  const sent = await client.upload(src, 'letzcontrol-panel-2026-01-01T00-00-00-000Z.tar.gz', {
    onProgress: (done, total) => {
      assert.strictEqual(total, payload.length);
      assert.ok(done >= lastPct, 'progress must not go backwards');
      lastPct = done;
    }
  });
  assert.strictEqual(sent, payload.length);
  assert.strictEqual(lastPct, payload.length, 'progress must reach the end');

  /* list */
  const entries = await client.list();
  const mine = entries.find((e) => e.name.startsWith('letzcontrol-'));
  assert.ok(mine, `expected our file in the listing, got ${JSON.stringify(entries)}`);
  assert.strictEqual(mine.bytes, payload.length);
  assert.strictEqual(mine.dir, false);

  /* size */
  const sz = await client.size('letzcontrol-panel-2026-01-01T00-00-00-000Z.tar.gz');
  assert.strictEqual(sz, payload.length);
  assert.strictEqual(await client.size('nope.tar.gz'), null);

  /* download to a path */
  const dst = path.join(os.tmpdir(), `ftp-dst-${process.pid}.bin`);
  t.after(() => fs.rmSync(dst, { force: true }));
  const got = await client.download('letzcontrol-panel-2026-01-01T00-00-00-000Z.tar.gz', dst, {
    onProgress: (n) => assert.ok(n <= payload.length)
  });
  assert.strictEqual(got, payload.length);
  assert.ok(fs.readFileSync(dst).equals(payload), 'downloaded bytes must match');

  /* delete, and deleting again reports false */
  assert.strictEqual(await client.delete('letzcontrol-panel-2026-01-01T00-00-00-000Z.tar.gz'), true);
  assert.strictEqual(await client.delete('letzcontrol-panel-2026-01-01T00-00-00-000Z.tar.gz'), false);

  /* a failed login must not be swallowed */
  const bad = new FtpClient({ host: '127.0.0.1', port, user: 'backup', pass: 'wrong', timeout: 5000 });
  await assert.rejects(() => bad.connect(), /Login refused/);
  await bad.close();
});

test('connect fails cleanly when nothing is listening', async () => {
  const c = new FtpClient({ host: '127.0.0.1', port: 1, timeout: 2000 });
  await assert.rejects(() => c.connect(), /Cannot reach/);
  await c.close();
});

test('wrong port on a real server yields the server greeting path, not a hang', async (t) => {
  const srv = await startServer({ user: 'x', pass: 'y' });
  t.after(() => srv.close());
  const c = new FtpClient({ host: '127.0.0.1', port: srv.port, user: 'x', pass: 'y', timeout: 3000 });
  await c.connect();
  /* now the control connection is live: an unimplemented command must come
   * back as a 5xx reply rather than timing out */
  const r = await c._send('FANCY');
  assert.strictEqual(r.code, 502);
  await c.close();
});
