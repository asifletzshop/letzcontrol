'use strict';
/**
 * The /webmail alias: where <domain>/webmail sends the browser.
 *
 * Two shapes, chosen by whether mail.<domain> has a certificate - which is
 * also the proof that the name resolves here, since a certificate cannot be
 * issued for a name that does not. What matters is that both shapes are
 * valid nginx, that the block is recognisably ours (so a vhost is never
 * given a second copy), and that the prefix cannot be served by the site's
 * own static-asset location instead of being redirected.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const sites = require('../lib/sites');

const NO_CERT_SHAPE = [
  '# letzControl webmail alias',
  'location = /webmail { return 301 ',
  'location ^~ /webmail/ { rewrite ^/webmail(/.*)$ ',
  'permanent; }',
];

test('without a certificate the alias goes to the webmail port and carries the domain', () => {
  const block = sites.webmailAlias('example.com');
  for (const want of NO_CERT_SHAPE) assert.ok(block.includes(want), `missing: ${want}`);

  /* The domain has to travel: the fallback lands on an IP address, which
   * says nothing about which domain is asking, and the sign-up offer is
   * per domain. */
  assert.ok(block.includes('?domain=example.com'), 'the domain must be in the URL');
  assert.ok(/http:\/\/\d+\.\d+\.\d+\.\d+:\d+/.test(block), 'the webmail port, not a site path');
  assert.ok(!block.includes('proxy_pass'), 'a redirect, never a proxy');
});

test('the block is recognisably ours, so a vhost is never given a second copy', () => {
  const block = sites.webmailAlias('example.com');
  assert.ok(block.includes('letzControl webmail alias'), 'carries the marker syncWebmailAlias looks for');
  /* ^~ matters: without it the site's static-asset regex would match
   * /webmail/assets/... first and serve the site's own file instead of
   * redirecting. */
  assert.ok(block.includes('location ^~ /webmail/'), 'prefix location must stop regex evaluation');
  assert.ok(block.includes('location = /webmail '), 'exact match for the bare path');
});

test('the redirect target is absolute and points at the webmail, not this site', () => {
  const block = sites.webmailAlias('example.com');
  const targets = [...block.matchAll(/return 301 ([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(targets.length >= 1, 'has a redirect');
  for (const t of targets) assert.ok(/^https?:\/\//.test(t), `absolute target required: ${t}`);
  /* The rewrite keeps the sub-path: /webmail/mail has to land on the
   * webmail's own /mail, not on its front door. */
  assert.ok(/\$\{?1\}?$|permanent/.test(block), 'keeps the rest of the path');
  assert.ok(block.includes('$1'), 'the sub-path is carried over');
});
