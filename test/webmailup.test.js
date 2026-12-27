'use strict';
/**
 * Is the webmail there?
 *
 * The panel used to decide this one way only: `systemctl is-active letzmail`
 * has to print "active". That is right where systemd is reachable AND the
 * unit happens to be called that - and wrong everywhere else. On a container,
 * an OpenVZ/Virtuozzo box, or an install that named the service something
 * else, systemctl says "inactive" while the webmail is up and serving, and
 * then EVERY Webmail button in the panel answers with
 * `{"error":"The webmail service is not running."}` even though clicking it
 * would have worked.
 *
 * So the port is asked too, and the answer is "up" if either says yes.
 * These tests hold that line: a listening port must count as up whether or
 * not systemd knows anything about it.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { execSync } = require('child_process');

const mail = require('../lib/mail');
const { webmailDown: webmailDownFor } = mail;
const config = require('../config');

/** A port with nothing on it: bind to 0 first to find one that is free. */
async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Listen on a port; resolves once it is accepting connections. */
function listen(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

test('portAnswers: a listening port answers yes', async () => {
  const port = await freePort();
  const server = await listen(port);
  try {
    assert.equal(await mail.portAnswers(port), true, 'connected');
  } finally {
    server.close();
  }
});

test('portAnswers: a port nothing listens on answers no', async () => {
  const port = await freePort();
  assert.equal(await mail.portAnswers(port), false, 'refused, not hung');
});

test('portAnswers: a refused port fails fast rather than blocking the request', async () => {
  const port = await freePort();
  const started = Date.now();
  await mail.portAnswers(port);
  /* The probe is inside a web request, so a dead port must not cost the
   * full timeout every time - on loopback the refusal is immediate. */
  assert.ok(Date.now() - started < 1500, 'returned well inside the timeout');
});

test('webmailUp: a listening port counts as up even if systemd knows no such unit', async () => {
  /* This is the reported bug, reproduced: the webmail answers on its port,
   * but there is (by assumption) no unit called `letzmail` for systemctl to
   * find - so the old check said "not running" and every Webmail button broke.
   *
   * The assertion is the same on every machine: if the port accepts a
   * connection, the webmail is up, whatever systemctl thinks. */
  const port = config.ports.letzmail;
  let server;
  try {
    server = await listen(port);
  } catch (err) {
    /* Something already holds the port - on a box running the real webmail.
     * Then it is up for a second reason, and the claim still holds. */
    assert.equal(err.code, 'EADDRINUSE', `unexpected listen failure: ${err.message}`);
    assert.equal(await mail.webmailUp(), true, 'the real webmail holds the port, so it is up');
    return;
  }
  try {
    assert.equal(await mail.webmailUp(), true, 'the port answers, so the webmail is up');
  } finally {
    server.close();
  }
});

test('webmailUp: down only when nothing answers AND systemd does not claim it', async (t) => {
  /* On a machine running the real unit this cannot be shown - the first
   * half of the OR is already true - so it is skipped rather than faked. */
  let state = 'unknown';
  try {
    state = execSync('systemctl is-active letzmail 2>/dev/null', { timeout: 5000 })
      .toString()
      .trim();
  } catch {
    /* no systemd, or the unit is absent - both mean "not active" */
  }
  if (state === 'active') {
    return t.skip('the real letzmail unit is active on this machine');
  }

  const port = await freePort();
  /* Prove the port half really is what makes the difference: with nothing
   * listening and systemd silent, the answer must be no. */
  const original = config.ports.letzmail;
  config.ports.letzmail = port;
  try {
    assert.equal(await mail.webmailUp(), false, 'nothing listening, no unit - genuinely down');
  } finally {
    config.ports.letzmail = original;
  }
});

/** The bits of an express response webmailDown actually touches. */
function mockRes() {
  return {
    statusCode: 200,
    kind: null,
    body: null,
    contentType: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.kind = 'json';
      this.body = payload;
      return this;
    },
    type(value) {
      this.contentType = value;
      return this;
    },
    send(payload) {
      this.kind = 'html';
      this.body = payload;
      return this;
    },
  };
}

const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

test('a browser gets a page that explains itself, not raw JSON', () => {
  const res = mockRes();
  webmailDownFor({ headers: { accept: BROWSER_ACCEPT } }, res);

  assert.equal(res.statusCode, 503, 'still a 503 - the service really is down');
  assert.equal(res.kind, 'html', 'a page, because a person is following this link');
  assert.ok(res.body.startsWith('<!doctype html'), 'a complete document');
  assert.match(res.body, /The webmail service is not running/i, 'says what is wrong');
  /* It has to be actionable: the old JSON said the service was down and
   * left the reader to work out which service, or that systemctl exists. */
  assert.match(res.body, /systemctl status letzmail/, 'names the unit to check');
  assert.match(res.body, /systemctl start letzmail/, 'and how to start it');
  assert.match(res.body, /checks the port itself/, 'and explains a differently-named unit');
});

test('a script still gets the JSON it expects', () => {
  const res = mockRes();
  webmailDownFor({ headers: { accept: 'application/json' } }, res);

  assert.equal(res.statusCode, 503, 'still a 503');
  assert.equal(res.kind, 'json', 'JSON, because it asked for JSON');
  assert.deepEqual(res.body, { error: 'The webmail service is not running.' }, 'the original shape, unchanged');
});

test('no Accept header at all falls back to JSON', () => {
  const res = mockRes();
  webmailDownFor({ headers: {} }, res);
  assert.equal(res.kind, 'json', 'only HTML that was explicitly asked for gets HTML');
  assert.equal(res.statusCode, 503);
});

/* The bug this file exists to prevent, and the one it then introduced:
 * the handoff handler is invoked for real, because a dangling identifier in
 * it is exactly what unit tests on the helpers miss - every helper can pass
 * while every request dies with "ReferenceError: letzOn is not defined".
 *
 * The handler is pulled straight out of the router rather than mounted in an
 * app: mail/router.use refuses with 503 when /etc/letzcontrol/mail-configured
 * is absent, which it is on any machine that is not a configured mail server.
 * That guard is correct and is not what is under test - bypassing it here is
 * the difference between exercising the handoff and never reaching it.
 *
 * It also has to LOOK up: webmailUp() must say yes, or the handler returns
 * early through webmailDown() and never touches the line that broke. So the
 * webmail port is bound first.
 */
function findHandler(router, path) {
  for (const layer of router.stack) {
    if (layer.route && layer.route.path === path) return layer.route.stack[0].handle;
  }
  return null;
}

/** The request/response surface the handoff handler actually uses. */
function handoffReq(query = {}, { accept = 'text/html', user = null } = {}) {
  return { query, headers: { accept, host: 'panel.example.test' }, user, protocol: 'http' };
}
function handoffRes() {
  const res = {
    statusCode: 200,
    headers: {},
    redirectedTo: null,
    sentJson: null,
    sentHtml: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.sentJson = payload; return this; },
    type() { return this; },
    send(payload) { this.sentHtml = payload; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; },
    redirect(location) { this.redirectedTo = location; return this; },
  };
  return res;
}

test('the handoff handler runs to completion without throwing', async (t) => {
  const handler = findHandler(mail.router, '/webmail/link');
  assert.ok(handler, 'the handoff route is registered');

  /* Give the webmail something to be: otherwise the handler bails through
   * webmailDown() and the code that broke is never executed. */
  let server;
  try {
    server = await listen(config.ports.letzmail);
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    return t.skip('the real webmail holds the port on this machine');
  }

  try {
    const cases = [
      ['plain', {}, null],
      ['fresh', { fresh: '1' }, null],
      ['to=admin', { to: 'admin' }, { role: 'admin' }],
      ['non-admin', {}, { role: 'user' }],
      /* No `as=` case: that path looks the mailbox up in MariaDB, which does
       * not exist on a machine that is not a configured mail server - it
       * would 500 for an unrelated reason and prove nothing here. It reaches
       * the line under test only AFTER the lookup, so it is covered by the
       * three cases above, which all pass through it. */
    ];
    for (const [label, query, user] of cases) {
      const res = handoffRes();
      /* The handler is async; a thrown ReferenceError rejects rather than
       * surfacing as a synchronous throw, so it must be awaited. */
      await handler(handoffReq(query, { user }), res, () => {});
      assert.ok(
        !res.sentJson || !/is not defined|ReferenceError/.test(JSON.stringify(res.sentJson)),
        `${label}: no ReferenceError surfaced`
      );
      assert.notEqual(res.statusCode, 500, `${label}: no 500`);
    }

    /* The plain handoff must still produce a real redirect to the webmail. */
    const res = handoffRes();
    await handler(handoffReq({}, { user: { role: 'user' } }), res, () => {});
    assert.ok(res.redirectedTo, `a plain handoff redirects, got: ${JSON.stringify(res.sentJson)}`);
    assert.match(res.redirectedTo, /^https?:\/\//, 'absolute target');
    assert.ok(
      res.redirectedTo.includes(`:${config.ports.letzmail}`),
      `to the webmail port, got: ${res.redirectedTo}`
    );
  } finally {
    server.close();
  }
});
