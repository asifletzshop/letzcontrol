'use strict';
/**
 * Cloudflare import: the translation layer between what Cloudflare's
 * API hands over and what the panel's validateRecord will accept. The
 * mapper only translates - but every shape it silently got wrong would
 * become a wrong record in a live zone, so each type, each skip reason
 * and both field layouts of SRV/CAA are pinned here, along with the
 * token format gate that keeps junk out of stored credentials.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const dns = require('../lib/dns');

const ZONE = 'example.com';

const cf = (over) => ({ type: 'A', name: 'example.com', content: '1.2.3.4', ttl: 300, ...over });

/* -------------------------------- token ------------------------------ */

test('only token-shaped strings are accepted for storage', () => {
  assert.ok(dns.validCfToken('v1.0-abcDEF1234567890_abcdefghijklmnopqrst'), 'CF tokens are URL-safe base64-ish');
  assert.ok(dns.validCfToken('X'.repeat(40)));
  for (const bad of ['', 'short', 'has spaces in it', 'x'.repeat(201), 'token; rm -rf /', null, undefined]) {
    assert.equal(dns.validCfToken(bad), false, `${JSON.stringify(bad)} must be rejected`);
  }
});

/* ------------------------------ names ------------------------------- */

test('names are stripped to the panel\'s relative form', () => {
  assert.equal(dns.cfRecordToPanel(cf({ name: 'www.example.com' }), ZONE).record.name, 'www');
  assert.equal(dns.cfRecordToPanel(cf({ name: 'example.com' }), ZONE).record.name, '@');
  assert.equal(dns.cfRecordToPanel(cf({ name: 'example.com.' }), ZONE).record.name, '@', 'FQDN with dot');
  assert.equal(dns.cfRecordToPanel(cf({ name: '_dmarc.example.com' }), ZONE).record.name, '_dmarc');
  const outside = dns.cfRecordToPanel(cf({ name: 'other.test' }), ZONE);
  assert.ok(outside.skip, 'a name outside the zone is skipped, not mangled');
});

test('records BIND cannot store are skipped with a reason', () => {
  const cname = dns.cfRecordToPanel(cf({ type: 'CNAME', name: 'example.com', content: 'target.example.net' }), ZONE);
  assert.ok(cname.skip.includes('apex'), 'CF flattens apex CNAMEs - BIND would reject the zone');
  const ns = dns.cfRecordToPanel(cf({ type: 'NS', name: 'example.com', content: 'ada.ns.cloudflare.com' }), ZONE);
  assert.ok(ns.skip.includes('apex NS'));
  const ptr = dns.cfRecordToPanel(cf({ type: 'PTR', name: '4.3.2.1.in-addr.arpa' }), ZONE);
  assert.ok(ptr.skip.includes('PTR'));
});

/* -------------------------------- TTL ------------------------------- */

test('Cloudflare TTLs are mapped into the panel\'s range', () => {
  assert.equal(dns.cfRecordToPanel(cf({ ttl: 1 }), ZONE).record.ttl, 3600, 'CF ttl1 means auto');
  assert.equal(dns.cfRecordToPanel(cf({ ttl: 30 }), ZONE).record.ttl, 60, 'clamped up to the panel minimum');
  assert.equal(dns.cfRecordToPanel(cf({ ttl: 999999 }), ZONE).record.ttl, 86400, 'clamped down to a day');
  assert.equal(dns.cfRecordToPanel(cf({ ttl: undefined }), ZONE).record.ttl, 3600, 'missing ttl');
  assert.equal(dns.cfRecordToPanel(cf({ ttl: 86400 }), ZONE).record.ttl, 86400);
});

/* --------------------------- type shapes ---------------------------- */

test('MX carries its priority across', () => {
  const r = dns.cfRecordToPanel(
    { type: 'MX', name: 'example.com', content: 'mail.example.com', priority: 10, ttl: 1 }, ZONE);
  assert.equal(r.record.type, 'MX');
  assert.equal(r.record.value, 'mail.example.com');
  assert.equal(r.record.priority, 10);
  assert.equal(r.record.ttl, 3600);
});

test('CAA is rebuilt from CF\'s separate fields, or passed through', () => {
  const fields = dns.cfRecordToPanel(
    { type: 'CAA', name: 'example.com', flags: 0, tag: 'issue', value: 'letsencrypt.org', ttl: 300 }, ZONE);
  assert.equal(fields.record.value, '0 issue "letsencrypt.org"');
  const flat = dns.cfRecordToPanel(
    { type: 'CAA', name: 'example.com', content: '0 issue "letsencrypt.org"', ttl: 300 }, ZONE);
  assert.equal(flat.record.value, '0 issue "letsencrypt.org"', 'content-only shape passes through');
});

test('SRV is assembled in RFC 2782 order from either CF layout', () => {
  const fields = dns.cfRecordToPanel({
    type: 'SRV', name: '_sip._tcp.example.com', priority: 10, weight: 60, port: 5060,
    target: 'sip.example.com', ttl: 300
  }, ZONE);
  assert.equal(fields.record.value, '10 60 5060 sip.example.com');

  const partial = dns.cfRecordToPanel({
    type: 'SRV', name: '_sip._tcp.example.com', priority: 10, content: '60 5060 sip.example.com', ttl: 300
  }, ZONE);
  assert.equal(partial.record.value, '10 60 5060 sip.example.com', 'priority field + content tail');

  const full = dns.cfRecordToPanel({
    type: 'SRV', name: '_sip._tcp.example.com', content: '10 60 5060 sip.example.com', ttl: 300
  }, ZONE);
  assert.equal(full.record.value, '10 60 5060 sip.example.com', 'all four already in content');
});

test('TXT passes through untouched', () => {
  const r = dns.cfRecordToPanel(
    { type: 'TXT', name: 'example.com', content: 'v=spf1 include:_spf.google.com -all', ttl: 300 }, ZONE);
  assert.equal(r.record.value, 'v=spf1 include:_spf.google.com -all');
  assert.equal(r.record.name, '@');
});

/* ------------------------ end-to-end validity ----------------------- */

test('what the mapper emits passes the panel\'s own validator', () => {
  const samples = [
    cf({ name: 'www.example.com' }),
    cf({ type: 'AAAA', name: 'www.example.com', content: '2001:db8::1' }),
    { type: 'MX', name: 'example.com', content: 'mail.example.com', priority: 20, ttl: 1 },
    { type: 'SRV', name: '_sip._tcp.example.com', priority: 10, weight: 60, port: 5060, target: 'sip.example.com', ttl: 300 },
    { type: 'CAA', name: 'example.com', flags: 0, tag: 'issue', value: 'letsencrypt.org', ttl: 300 },
    { type: 'TXT', name: 'example.com', content: 'hello world', ttl: 300 }
  ];
  for (const rec of samples) {
    const m = dns.cfRecordToPanel(rec, ZONE);
    assert.ok(m.record, `${rec.type} mapped: ${m.skip || ''}`);
    const v = dns.validateRecord(m.record);
    assert.ok(!v.error, `${rec.type} validates after mapping: ${v.error || 'ok'}`);
  }
});
