'use strict';
/**
 * Access & URL rules: the validator that stands between the modal and
 * an nginx config file.
 *
 * What is asserted here is that every value which ends up written into
 * nginx configuration is either a shape nginx accepts (paths, URLs, IP
 * /CIDR lists, status codes) or is rejected with a message saying why -
 * quotes, semicolons, hashes and spaces never pass, because there is no
 * legitimate redirect path that needs them and escaping them inside
 * nginx strings is a losing game. The prefix-vs-exact redirect rules
 * (sub-path carrying, code limits) are enforced here too, since the
 * config generator relies on them.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const sites = require('../lib/sites');

const base = (over = {}) => ({
  maintenance: false,
  maintenanceMessage: '',
  basicAuth: false,
  authUser: '',
  hsts: false,
  ipMode: 'off',
  ips: [],
  redirects: [],
  ...over
});

test('a full valid settings object passes through untouched', () => {
  const v = sites.validateAccess(base({
    maintenance: true,
    maintenanceMessage: 'Back after lunch',
    basicAuth: true,
    authUser: 'staging.user',
    hsts: true,
    ipMode: 'deny',
    ips: ['203.0.113.7', '10.0.0.0/8', '2001:db8::1'],
    redirects: [
      { from: '/old-page', to: 'https://new.example/', code: 301 },
      { from: '/blog/', to: 'https://new.example/blog/', code: 302 }
    ]
  }));
  assert.ok(!v.error, v.error);
  assert.equal(v.settings.maintenance, true);
  assert.equal(v.settings.authUser, 'staging.user');
  assert.equal(v.settings.ips.length, 3);
  assert.equal(v.settings.redirects.length, 2);
});

test('nginx-hostile characters are rejected, not escaped', () => {
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/a"b', to: 'https://x/', code: 301 }]
  })).error, 'a quote in the source');
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/ok', to: 'https://x/; return200', code: 301 }]
  })).error, 'a semicolon in the target (directive injection)');
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/ok', to: 'https://x/#frag', code: 301 }]
  })).error, 'a hash would start an nginx comment');
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/a b', to: 'https://x/', code: 301 }]
  })).error, 'a space in the source');
  assert.ok(sites.validateAccess(base({ ips: ['1.2.3.4; deny all'] })).error, 'shell/nginx text in an IP rule');
});

test('redirect sources: plain paths only, never / or ACME', () => {
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/', to: 'https://x/', code: 301 }]
  })).error, '/ would take the whole site - maintenance mode exists for that');
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/.well-known/acme-challenge/x', to: 'https://x/', code: 301 }]
  })).error, 'certificate checks must keep working');
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/old?x=1', to: 'https://x/', code: 301 }]
  })).error, 'a location cannot match a query string');
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: 'old-page', to: 'https://x/', code: 301 }]
  })).error, 'a source must start with /');
});

test('prefix redirects (trailing slash) carry sub-paths, so they need a / target and 301/302', () => {
  const ok = sites.validateAccess(base({
    redirects: [{ from: '/old/', to: 'https://new.example/', code: 301 }]
  }));
  assert.ok(!ok.error, ok.error);

  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/old/', to: 'https://new.example', code: 301 }]
  })).error, 'a target without a trailing slash would glue sub-paths onto the host');

  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/old/', to: 'https://new.example/', code: 307 }]
  })).error, 'rewrite flags only produce301/302 - a307 would be a lie');

  /* exact redirects may use any of the four codes */
  assert.ok(!sites.validateAccess(base({
    redirects: [{ from: '/old', to: 'https://new.example/', code: 307 }]
  })).error);
});

test('an added-but-unfilled redirect row is ignored, not an error', () => {
  const v = sites.validateAccess(base({ redirects: [{ from: '', to: '', code: 301 }] }));
  assert.ok(!v.error, v.error);
  assert.equal(v.settings.redirects.length, 0, 'an open form row passes through empty');

  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '', to: 'https://x/', code: 301 }]
  })).error, 'a target with no source is a mistake');
  assert.ok(sites.validateAccess(base({
    redirects: [{ from: '/x', to: '', code: 301 }]
  })).error, 'a source with no target is a mistake');
});

test('duplicate sources are refused (the second would never fire)', () => {
  const v = sites.validateAccess(base({
    redirects: [
      { from: '/a', to: 'https://x/', code: 301 },
      { from: '/a', to: 'https://y/', code: 302 }
    ]
  }));
  assert.ok(v.error && v.error.includes('Duplicate'));
});

test('IP rules: mode and list must agree', () => {
  assert.ok(sites.validateAccess(base({ ipMode: 'allow', ips: [] })).error,
    'allow-list with no addresses would block everyone');
  assert.ok(!sites.validateAccess(base({ ipMode: 'off', ips: [] })).error,
    'no rule needs no addresses');
  assert.ok(sites.validateAccess(base({ ipMode: 'deny', ips: ['not-an-ip'] })).error);
  assert.ok(sites.validateAccess(base({ ipMode: 'deny', ips: Array(201).fill('1.2.3.4') })).error,
    'a cap, because every entry becomes an nginx line');
});

test('password protection needs a valid username', () => {
  assert.ok(sites.validateAccess(base({ basicAuth: true, authUser: '' })).error, 'no username');
  assert.ok(sites.validateAccess(base({ basicAuth: true, authUser: 'has space' })).error, 'space');
  assert.ok(sites.validateAccess(base({ basicAuth: true, authUser: 'ok_user-1.test' })).error === undefined,
    'letters, dot, dash, underscore');
  assert.ok(!sites.validateAccess(base({ basicAuth: false, authUser: '' })).error,
    'off needs nothing');
});

test('the message is capped, not truncated into broken HTML', () => {
  const v = sites.validateAccess(base({ maintenance: true, maintenanceMessage: 'x'.repeat(600) }));
  assert.ok(!v.error);
  assert.equal(v.settings.maintenanceMessage.length, 500);
});
