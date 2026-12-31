'use strict';
/**
 * Message tracking, the queue, and the relay setting: the three parsers
 * that stand between raw system output and what the panel shows.
 *
 * What is asserted here is that a log line from Postfix or Dovecot (in
 * either syslog or journal formatting) becomes a structured event with
 * the queue id, the recipient, the status and - the whole point of
 * looking a message up - the receiving server's own words; that queue
 * JSON maps cleanly and skips noise; and that a relay setting cannot
 * carry shell input into postconf.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const mail = require('../lib/mail');

/* ------------------------------ tracking ------------------------------- */

test('a sent message becomes an event with its queue id and destination', () => {
  const ev = mail.parseMailLogLine(
    'Jan  1 02:00:03 AMS915356 postfix/smtp[3830478]: 321FC116D7A8: '
    + 'to=<admin@rozanabill.info>, relay=rozanabill.info[66.151.35.55]:25, delay=0.69, '
    + 'delays=0.11/0.02/0.36/0.2, dsn=2.0.0, status=sent (250 2.0.0 Ok: queued as BB751E32C3)'
  );
  assert.ok(ev, 'the line parses');
  assert.equal(ev.unit, 'postfix/smtp');
  assert.equal(ev.queueId, '321FC116D7A8');
  assert.equal(ev.to, 'admin@rozanabill.info');
  assert.equal(ev.status, 'sent');
  assert.equal(ev.relay, 'rozanabill.info[66.151.35.55]:25');
  assert.ok(ev.ts.includes('02:00:03'), 'the timestamp survives for display');
});

test('a deferred message carries the remote server\'s words', () => {
  const ev = mail.parseMailLogLine(
    'Jan  1 03:00:00 box postfix/smtp[123]: ABCDEF123456: to=<someone@example.com>, '
    + 'relay=none, delay=1200, delays=10/0/1190/0, dsn=4.0.0, '
    + 'status=deferred (host mx.example.com[1.2.3.4] said 450 4.2.1 Try again later)'
  );
  assert.ok(ev);
  assert.equal(ev.status, 'deferred');
  assert.equal(ev.relay, 'none');
  assert.match(ev.detail, /450 4\.2\.1/, 'the parenthesised reason is extracted');
});

test('journal-format lines (ISO timestamp, fractional seconds) parse too', () => {
  /* rsyslog writes RFC3339 with microseconds - the exact shape in
   * /var/log/mail.log on the live box; a regex without the fraction
   * matched nothing and the first tracking search came back empty. */
  const ev = mail.parseMailLogLine(
    '2027-01-01T03:11:22.533169+05:30 AMS915356 dovecot[4242]: '
    + 'imap-login: Aborted login (auth failed, 1 attempts in 2 secs): '
    + 'user=<someone@example.com>, method=PLAIN, rip=198.51.100.7'
  );
  assert.ok(ev);
  assert.equal(ev.unit, 'dovecot');
  assert.equal(ev.user, 'someone@example.com');
  assert.ok(ev.ts.startsWith('2027-01-01T03:11:22.533169'), 'the fractional timestamp survives');
});

test('anything that is not a syslog line returns null, never throws', () => {
  assert.equal(mail.parseMailLogLine(''), null);
  assert.equal(mail.parseMailLogLine('random text with no structure'), null);
  assert.equal(mail.parseMailLogLine(null), null);
  /* a line with a status= but no syslog wrapper still yields nothing -
   * the parser is fed search hits, and a half-parse would mislead */
  assert.equal(mail.parseMailLogLine('status=sent to=<x@y.com>'), null);
});

/* -------------------------------- queue -------------------------------- */

test('postqueue -j lines map to panel shape, noise skipped', () => {
  const out = mail.parseQueueOutput([
    '{"queue_id":"ABC123DEF","message_size":4096,"arrival_time":1798740000,'
    + '"sender":"a@b.com","recipients":[{"address":"x@y.com","delay_reason":"host said 450"}]}',
    'postqueue: warning: something',
    '',
    '{"queue_id":"DEF456GHI","message_size":128,"arrival_time":1798740100,'
    + '"sender":"","recipients":[{"address":"p@q.com"}]}'
  ].join('\n'));
  assert.equal(out.length, 2, 'non-JSON lines are skipped, not fatal');
  assert.equal(out[0].id, 'ABC123DEF');
  assert.equal(out[0].size, 4096);
  assert.equal(out[0].arrivedAt, 1798740000 * 1000, 'arrival_time is seconds, displayed as ms');
  assert.equal(out[0].recipients[0].reason, 'host said 450');
  assert.equal(out[1].recipients[0].reason, '', 'a missing delay reason is empty, not undefined');
});

/* -------------------------------- relay -------------------------------- */

test('relay settings: the shapes postfix accepts, and nothing else', () => {
  assert.deepEqual(mail.normalizeRelayhost(''), { ok: true, value: '' }, 'empty clears the relay');
  assert.deepEqual(mail.normalizeRelayhost('  smtp.example.com  '), { ok: true, value: 'smtp.example.com' });
  assert.deepEqual(mail.normalizeRelayhost('smtp.example.com:587'), { ok: true, value: 'smtp.example.com:587' });
  assert.deepEqual(mail.normalizeRelayhost('[smtp.example.com]:587'), { ok: true, value: '[smtp.example.com]:587' });
});

test('a relay setting can never carry shell input into postconf', () => {
  for (const bad of [
    'smtp.example.com; rm -rf /',
    'host$(id)',
    'host `id`',
    'a b c',
    'host:99999',
    '-oProxyCommand=x'
  ]) {
    const r = mail.normalizeRelayhost(bad);
    assert.equal(r.ok, false, `must refuse: ${bad}`);
    assert.ok(r.error && r.error.length > 5, 'with a reason');
  }
});
