'use strict';
/**
 * DNS records: validation of the per-type value shapes, the BIND-text
 * import parser, and the export round-trip.
 *
 * What is asserted here is the boundary between what a person (or a
 * provider's zone capture) may type and what reaches named-checkzone:
 * every malformed shape must be rejected with a message that says what
 * was wrong, every well-formed one must survive an export->import cycle
 * unchanged, and the SOA must never come back as an error - the panel
 * regenerates it, so importing one is not a mistake.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const dns = require('../lib/dns');

/* ------------------------------ validation ------------------------------ */

test('SRV needs all four fields, in order', () => {
  const ok = dns.validateRecord({ type: 'SRV', name: '_sip', value: '10 60 5060 sip.example.com' });
  assert.ok(!ok.error, ok.error);
  /* the target is made absolute like any hostname value */
  assert.equal(ok.record.value, '10 60 5060 sip.example.com.');

  assert.ok(dns.validateRecord({ type: 'SRV', name: '_sip', value: '10 60 5060' }).error, 'three fields must fail');
  assert.ok(dns.validateRecord({ type: 'SRV', name: '_sip', value: '10 60 99999 x.example.com' }).error, 'port over 65535 must fail');
  assert.ok(dns.validateRecord({ type: 'SRV', name: '_sip', value: '10 60 5060 .' }).error === undefined, 'target "." (no service) is legal');
});

test('DS and SSHFP demand hex digests of even length', () => {
  const ds = dns.validateRecord({ type: 'DS', name: '@', value: '12345 8 2 4E9795310B1C4E5B6D94C48C3F2E1A0B9C8D7E6F5A4B3C2D1E0F9A8B7C6D5E4F' });
  assert.ok(!ds.error, ds.error);
  assert.equal(ds.record.value.split(' ').length, 4);

  assert.ok(dns.validateRecord({ type: 'DS', name: '@', value: '12345 8 2 nothex' }).error, 'non-hex digest must fail');
  assert.ok(dns.validateRecord({ type: 'DS', name: '@', value: '12345 8 2 abc' }).error, 'odd-length digest must fail');

  const fp = dns.validateRecord({ type: 'SSHFP', name: 'server', value: '1 1 a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0' });
  assert.ok(!fp.error, fp.error);
  assert.ok(dns.validateRecord({ type: 'SSHFP', name: 'server', value: '1 1 zz' }).error, 'non-hex fingerprint must fail');
  assert.ok(dns.validateRecord({ type: 'SSHFP', name: 'server', value: '1 1 abc' }).error, 'odd-length fingerprint must fail');
});

test('HTTPS/SVCB: priority, target, key=value parameters', () => {
  const ok = dns.validateRecord({ type: 'HTTPS', name: '@', value: '1 . alpn=h2,h3 ipv4hint=1.2.3.4' });
  assert.ok(!ok.error, ok.error);
  assert.ok(ok.record.value.startsWith('1 . '), 'alias target "." stays as-is');

  const named = dns.validateRecord({ type: 'HTTPS', name: 'www', value: '0 www.example.com alpn=h2' });
  assert.ok(!named.error, named.error);
  assert.equal(named.record.value, '0 www.example.com. alpn=h2');

  assert.ok(dns.validateRecord({ type: 'HTTPS', name: '@', value: '1 . alpn h2' }).error, 'a parameter without = must fail');
  assert.ok(dns.validateRecord({ type: 'HTTPS', name: '@', value: '70000 . alpn=h2' }).error, 'priority over 65535 must fail');
});

test('wildcards are names too - but only as the leftmost label', () => {
  assert.ok(!dns.validateRecord({ type: 'A', name: '*.staging', value: '1.2.3.4' }).error, 'leading wildcard is legal');
  assert.ok(!dns.validateRecord({ type: 'A', name: '*', value: '1.2.3.4' }).error, 'bare apex wildcard is legal');
  assert.ok(dns.validateRecord({ type: 'A', name: 'api.*.example', value: '1.2.3.4' }).error, 'a wildcard in the middle must fail');
  assert.ok(dns.validateRecord({ type: 'A', name: 'www', value: '1.2.3.4' }).error === undefined, 'ordinary names still work');
});

test('the types that already worked still validate the same way', () => {
  assert.ok(!dns.validateRecord({ type: 'A', name: '@', value: '10.0.0.1' }).error);
  assert.ok(dns.validateRecord({ type: 'A', name: '@', value: '999.0.0.1' }).error, 'bad IPv4 must fail');
  assert.ok(!dns.validateRecord({ type: 'MX', name: '@', value: 'mail.x.com', priority: 10 }).error);
  assert.ok(!dns.validateRecord({ type: 'CAA', name: '@', value: '0 issue "letsencrypt.org"' }).error);
  assert.ok(dns.validateRecord({ type: 'CAA', name: '@', value: 'whatever' }).error, 'malformed CAA must fail');
  assert.ok(!dns.validateRecord({ type: 'TXT', name: '_dmarc', value: 'v=DMARC1; p=none' }).error);
});

/* ------------------------------- import -------------------------------- */

test('import: owner, TTL and class are all optional, in BIND order', () => {
  const { records, errors } = dns.parseZoneText([
    '$TTL 600',
    '@ IN A 1.2.3.4',
    'www 300 IN A 1.2.3.4',
    'mail IN A 1.2.3.4',
    'bare A 1.2.3.4',
    'ttl 3600 A 1.2.3.4',
    'nottl IN A 1.2.3.4'
  ].join('\n'));
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.equal(records.length, 6, JSON.stringify(records.map((r) => r.name)));
  assert.equal(records[0].ttl, 600, '$TTL is the default for records without one');
  assert.equal(records[1].ttl, 300, 'a per-record TTL wins');
  assert.equal(records[1].name, 'www');
  assert.equal(records[4].ttl, 3600, 'an explicit TTL on the line itself');
  assert.equal(records[5].ttl, 600, 'a per-record TTL does not become the new default');
});

test('import: comments, the SOA and unknown types never become errors', () => {
  const text = [
    '$TTL 3600',
    '@ IN SOA ns1.example.com. hostmaster.example.com. (',
    '    42 ; serial',
    '    3600 ) ; negative cache TTL',
    '',
    '; a comment line',
    'www IN A 1.2.3.4 ; trailing comment'
  ].join('\n');
  const { records, errors } = dns.parseZoneText(text);
  assert.equal(errors.length, 0, 'the SOA is regenerated by the panel, not an error: ' + JSON.stringify(errors));
  assert.equal(records.length, 1);
  assert.equal(records[0].name, 'www');
  assert.equal(records[0].value, '1.2.3.4');
});

test('import: MX priority and TXT quoting follow BIND semantics', () => {
  const { records, errors } = dns.parseZoneText([
    '@ IN MX 20 mail.example.com.',
    'txtlong IN TXT "first half" "second half"',
    'txtbare IN TXT unquoted value',
    '@ IN CAA 0 issue "letsencrypt.org"'
  ].join('\n'));
  assert.equal(errors.length, 0, JSON.stringify(errors));
  const mx = records.find((r) => r.type === 'MX');
  assert.equal(mx.priority, 20, 'the leading number becomes the priority, not the value');
  assert.equal(mx.value, 'mail.example.com.');
  const long = records.find((r) => r.name === 'txtlong');
  assert.equal(long.value, 'first halfsecond half', 'character-strings concatenate without a space');
  const bare = records.find((r) => r.name === 'txtbare');
  assert.equal(bare.value, 'unquoted value', 'bare words keep their spaces');
  const caa = records.find((r) => r.type === 'CAA');
  assert.equal(caa.value, '0 issue "letsencrypt.org"', 'quotes survive for re-export');
});

test('import: a broken line is reported with its line number, the rest still lands', () => {
  const { records, errors } = dns.parseZoneText([
    'www IN A 1.2.3.4',
    'bad IN A 999.1.1.1',
    'weird IN LOC 12 34',
    'mx IN MX justahost'
  ].join('\n'));
  assert.equal(records.length, 1, 'the good line still imports');
  assert.equal(errors.length, 3, JSON.stringify(errors));
  assert.equal(errors[0].line, 2, 'errors carry their source line');
  assert.match(errors[1].error, /unknown record type/);
  assert.match(errors[2].error, /priority host/);
});

/* ---------------------------- export roundtrip -------------------------- */

test('export -> import returns the same records, SOA regenerated', () => {
  const zone = {
    domain: 'example.com',
    lastSerial: 42,
    records: [
      { type: 'NS', name: '@', value: 'ns1.example.com.', ttl: 3600 },
      { type: 'A', name: 'ns1', value: '10.0.0.1', ttl: 3600 },
      { type: 'A', name: '*.staging', value: '10.0.0.2', ttl: 300 },
      { type: 'MX', name: '@', value: 'mail.example.com.', priority: 10, ttl: 3600 },
      { type: 'TXT', name: '@', value: 'v=spf1 a mx ip4:10.0.0.1 -all', ttl: 3600 },
      { type: 'CAA', name: '@', value: '0 issue "letsencrypt.org"', ttl: 3600 },
      { type: 'SRV', name: '_sip', value: '10 60 5060 sip.example.com.', ttl: 3600 },
      { type: 'HTTPS', name: '@', value: '1 . alpn=h2,h3', ttl: 3600 }
    ]
  };
  const text = dns.zoneFile(zone);
  const { records, errors } = dns.parseZoneText(text);
  assert.equal(errors.length, 0, 'a panel export must import cleanly: ' + JSON.stringify(errors));
  assert.equal(records.length, zone.records.length, 'every record comes back');
  for (const original of zone.records) {
    const back = records.find((r) => r.type === original.type && r.name === original.name);
    assert.ok(back, `missing ${original.type} ${original.name}`);
    assert.equal(back.value, original.value, `${original.type} ${original.name} value changed`);
    assert.equal(back.ttl, original.ttl, `${original.type} ${original.name} ttl changed`);
    if (original.priority != null) assert.equal(back.priority, original.priority);
  }
  assert.ok(text.includes('42 ; serial') || text.includes('42 ;serial') || /42\s+; serial/.test(text),
    'the export carries the serial in its SOA');
});

test('PTR names: a plain IP becomes the reverse zone a resolver expects', () => {
  assert.equal(dns.ptrName('4.3.2.1'), '1.2.3.4.in-addr.arpa');
  const v6 = dns.ptrName('2001:db8::1');
  assert.ok(v6 && v6.endsWith('.ip6.arpa'), 'IPv6 gets an ip6.arpa name');
  const labels = v6.split('.');
  assert.equal(labels.length, 34, '32 nibbles plus the ip6.arpa suffix');
  assert.deepEqual(labels.slice(32), ['ip6', 'arpa']);
  assert.equal(labels[0], '1', 'the least significant nibble comes first');
  assert.equal(dns.ptrName('not-an-ip'), null, 'a hostname has no reverse name');
});
