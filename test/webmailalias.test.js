'use strict';
/**
 * The /webmail alias: where <domain>/webmail sends the browser.
 *
 * The target is decided elsewhere (webmailTarget asks DNS and checks for a
 * certificate); what is asserted here is that each of the three shapes it
 * can produce is valid nginx, is recognisably ours - so a vhost is never
 * given a second copy - and cannot be served by the site's own
 * static-asset location instead of being redirected.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const sites = require('../lib/sites');

const MARKER = 'letzControl webmail alias';

/** Both locations, in a block that carries our marker. */
function assertShape(block, label) {
  assert.ok(block.includes(MARKER), `${label}: carries the marker syncWebmailAlias looks for`);
  assert.ok(block.includes('location = /webmail '), `${label}: exact match for the bare path`);
  /* ^~ matters: without it the site's static-asset regex would match
   * /webmail/assets/... first and serve the site's own file instead of
   * redirecting. */
  assert.ok(block.includes('location ^~ /webmail/'), `${label}: prefix location must stop regex evaluation`);
  assert.ok(block.includes('$1'), `${label}: the sub-path is carried over`);
  assert.ok(block.includes('permanent'), `${label}: a real redirect`);
  assert.ok(!block.includes('proxy_pass'), `${label}: a redirect, never a proxy`);
  for (const m of block.matchAll(/return 301 ([^;]+);/g)) {
    assert.ok(/^https?:\/\//.test(m[1].trim()), `${label}: absolute target required: ${m[1]}`);
  }
}

test('name does not resolve here -> the webmail port, carrying the domain', () => {
  const block = sites.webmailAlias('example.com', {
    url: 'http://66.151.35.55:2090',
    hint: 'example.com',
  });
  assertShape(block, 'no DNS');
  /* The domain has to travel: the fallback lands on an IP address, which
   * says nothing about which domain is asking, and the sign-up offer is
   * per domain. */
  assert.ok(block.includes('?domain=example.com'), 'the domain must be in the URL');
});

test('resolves without a certificate -> plain http on the name itself', () => {
  const block = sites.webmailAlias('example.com', { url: 'http://mail.example.com', hint: null });
  assertShape(block, 'no cert');
  assert.ok(block.includes('return 301 http://mail.example.com/;'), 'root of the name');
  assert.ok(!block.includes('?domain='), 'the hostname already says which domain');
});

test('resolves with a certificate -> https on the name', () => {
  const block = sites.webmailAlias('example.com', { url: 'https://mail.example.com', hint: null });
  assertShape(block, 'cert');
  assert.ok(block.includes('return 301 https://mail.example.com/;'), 'root of the name');
  assert.ok(block.includes('rewrite ^/webmail(/.*)$ https://mail.example.com$1 permanent'),
    'the sub-path is appended to the name');
});

test('the two shapes differ only where they must', () => {
  const plain = sites.webmailAlias('example.com', { url: 'http://mail.example.com', hint: null });
  const secure = sites.webmailAlias('example.com', { url: 'https://mail.example.com', hint: null });
  /* Same shape, different scheme - so flipping a certificate on does not
   * restructure the vhost, it only changes the target. */
  assert.equal(
    plain.replace(/http:/g, 'https:'),
    secure,
    'the https form is the http form with the scheme swapped'
  );
});

test('webmailTarget always answers with a usable target', async () => {
  /* This is the test that catches using mail.js's certExists() here instead
   * of sites.js's certFiles(): the mistake is a ReferenceError thrown only on
   * the branch where the name DOES resolve, so a target built from a name
   * that does not resolve would never reach it. mail.google.com resolves
   * everywhere and has no certificate on this machine; when DNS is
   * unreachable the function must still answer rather than hang or throw. */
  for (const domain of ['google.com', 'example.com']) {
    const t = await sites.webmailTarget(domain);
    assert.ok(/^https?:\/\/[^/?]+/.test(t.url), `${domain}: an absolute URL, got ${t.url}`);
    assert.ok(!/\s/.test(t.url), `${domain}: no whitespace`);
    assert.ok(t.hint === null || t.hint === domain, `${domain}: hint is the domain or nothing`);
    /* A target on the mail name must be one of the two schemes, never the
     * port fallback with a hint attached - the two are mutually exclusive. */
    if (t.hint === null) assert.ok(/^https?:\/\/mail\./.test(t.url), `${domain}: on the mail name`);
    else assert.ok(t.url.includes(':2090'), `${domain}: on the webmail port`);
  }
});
