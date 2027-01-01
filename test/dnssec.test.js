'use strict';
/**
 * Secondary DNS and DNSSEC: the parts that end up inside named.conf or
 * inside a signed zone file. What is asserted here is that a peer
 * address cannot smuggle a config fragment past validIp (it becomes a
 * zone stanza the moment it is written), that the DS parser takes the
 * exact shape dnssec-dsfromkey prints (FQDN with its trailing dot,
 * spaces, optional parens), and that the signed twin's path is what the
 * include generator will look for.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const dns = require('../lib/dns');

/* -------------------------------- validIp ---------------------------- */

test('real addresses pass validIp', () => {
  for (const ip of ['1.2.3.4', '66.151.35.55', '255.255.255.255', '0.0.0.0',
    '::1', '2001:db8::1', 'fe80::1', '1:2:3:4:5:6:7:8']) {
    assert.ok(dns.validIp(ip), `${ip} should be valid`);
  }
});

test('anything that could reach named.conf as text is rejected', () => {
  const evil = [
    '1.2.3.4; } zone "evil" { type master; file "/etc/passwd";',
    '1.2.3.4\n    allow-transfer { any; };',
    'localhost',
    '256.1.1.1',
    '1.2.3',
    '1.2.3.4 }',
    'evil$(id)',
    'host.example.com',
    '',
    null,
    '1:2:3:4:5:6:7:8:9:a',
    '1::2::3',
    '1:2:3:4:5:6:7::8',
    ':::;;;'
  ];
  for (const v of evil) {
    assert.equal(dns.validIp(v), false, `${JSON.stringify(v)} must be rejected`);
  }
});

/* ------------------------------ parseDsOutput ------------------------ */

test('parses the exact line dnssec-dsfromkey prints', () => {
  const line = 'example.test. IN DS 60865 13 2 BE28E754AB3F0E0FF77832B41B7116436CA84E797F5B77D5E5511051EA9CF456';
  assert.deepEqual(dns.parseDsOutput(line, 'example.test'), [{
    keytag: 60865, alg: 13, digestType: 2,
    digest: 'BE28E754AB3F0E0FF77832B41B7116436CA84E797F5B77D5E5511051EA9CF456'
  }]);
});

test('parses the parenthesized multi-line form too', () => {
  const multi = 'example.test. IN DS (\n\t60865\t13\t2\n\tBE28E754\n) ; comment';
  const out = dns.parseDsOutput(multi, 'example.test');
  assert.equal(out.length, 1);
  assert.equal(out[0].keytag, 60865);
  assert.equal(out[0].digest, 'BE28E754');
});

test('a different domain or garbage yields nothing', () => {
  assert.deepEqual(dns.parseDsOutput('other.test. IN DS 1 13 2 abcd', 'example.test'), []);
  assert.deepEqual(dns.parseDsOutput('not a ds record', 'example.test'), []);
  assert.deepEqual(dns.parseDsOutput('', 'example.test'), []);
});

test('a domain with regex characters still matches literally', () => {
  const out = dns.parseDsOutput('my.test+zone.example. IN DS 42 13 2 abcd', 'my.test+zone.example');
  assert.equal(out.length, 1, 'the + in the domain must not act as a quantifier');
  assert.equal(out[0].keytag, 42);
});

/* ------------------------------- paths ------------------------------- */

test('the signed twin lives next to the zone file', () => {
  assert.equal(dns.signedPath('example.test'), '/var/lib/bind/example.test.zone.signed');
  assert.notEqual(dns.signedPath('example.test'), dns.signedPath('other.test'));
});

test('transfer lines are complete named.conf in both states', () => {
  /* The no-peer branch once lost its trailing semicolon: every zone
   * stanza became invalid, named-checkconf refused the whole file, and
   * the transfer-off toggle could never complete (rollback saved the
   * server, but the feature was stuck). Both states are pinned. */
  const off = dns.transferLines(null);
  assert.equal(off, 'allow-transfer { none; };');
  assert.ok(off.endsWith(';'), 'the no-peer fragment must end with a semicolon');

  const on = dns.transferLines('1.2.3.4');
  assert.ok(on.includes('allow-transfer { 1.2.3.4; };'));
  assert.ok(on.includes('also-notify { 1.2.3.4; };'));
  for (const line of on.split('\n')) {
    assert.ok(line.trim().endsWith(';'), `every line is a complete statement: ${line}`);
  }

  assert.equal(dns.transferLines('1.2.3.4; } evil'), off, 'an invalid peer falls back to no transfer');
  assert.equal(dns.transferLines(''), off);
});
