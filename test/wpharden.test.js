'use strict';
/**
 * Hardening + one-click admin login. The generated PHP is the part that
 * lands on a live server, so the tests pin down what it must contain
 * (ABSPATH guard, single-use unlink, hash_equals) and what it must never
 * contain (JS template-literal leftovers, backticks, injectable input).
 * The review and the version compare are pure and fully testable here.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const wp = require('../lib/wordpress');

const NO_BACKTICK = String.fromCharCode(96);

test('guard config PHP is ABSPATH-guarded and literal', () => {
  const on = wp.guardConfigPhp({ blockXmlrpc: true, loginAlerts: true });
  const off = wp.guardConfigPhp({ blockXmlrpc: false, loginAlerts: false });
  for (const php of [on, off]) {
    assert.ok(php.startsWith('<?php'));
    assert.ok(php.includes("defined('ABSPATH') || exit;"), 'a direct request must output nothing');
    assert.ok(!php.includes('${'), 'no JS interpolation markers survive into PHP');
    assert.ok(!php.includes(NO_BACKTICK), 'no backticks');
  }
  assert.ok(on.includes("'block_xmlrpc' => true"));
  assert.ok(on.includes("'login_alerts' => true"));
  assert.ok(off.includes("'block_xmlrpc' => false"));
  assert.ok(off.includes("'login_alerts' => false"));
});

test('the login token file stores only a hash and an integer expiry', () => {
  const hash = 'ab'.repeat(32);
  const php = wp.tokenPhp(hash, 1900000000);
  assert.ok(php.includes("defined('ABSPATH') || exit;"));
  assert.ok(php.includes(`'h' => '${hash}'`));
  assert.ok(php.includes("'e' => 1900000000"));

  /* A hostile hash or expiry cannot inject PHP: hex is kept, the rest
   * is stripped, and the expiry is floored to an integer. */
  const evil = wp.tokenPhp("'; system('id'); //", 1.9e9);
  assert.ok(!evil.includes('system'), 'non-hex characters never reach the file');
  assert.ok(!evil.includes("' ;"), 'quote-stripping leaves no statement break');
  assert.ok(evil.includes("'e' => 1900000000"), 'expiry is an integer literal');
});

test('the guard plugin verifies, unlinks once and never leaks', () => {
  const php = wp.GUARD_PLUGIN_PHP;
  assert.ok(php.startsWith('<?php'));
  assert.ok(php.includes("defined('ABSPATH') || exit;"));
  assert.ok(!php.includes('${'), 'no JS interpolation markers survive into PHP');
  assert.ok(!php.includes(NO_BACKTICK), 'no backticks');
  /* single-use: the token file is gone before the redirect fires */
  assert.ok(php.includes('@unlink($tok)'), 'the token is consumed on first use');
  assert.ok(php.includes('hash_equals'), 'constant-time comparison, no == on the hash');
  assert.ok(php.includes("hash('sha256'"), 'the raw token is never stored');
  assert.ok(php.includes("(int) $t['e'] >= time()"), 'expiry is enforced');
  assert.ok(php.includes("add_filter('xmlrpc_enabled'"), 'XML-RPC switch is wired');
  /* config and token sit in a subdirectory: wp plugin list only scans
   * top-level mu-plugins/*.php, so they never show up as "plugins" */
  assert.ok(php.includes('/letzguard/config.php'), 'config is out of the mu-plugin scan');
  assert.ok(php.includes('/letzguard/token.php'), 'token is out of the mu-plugin scan');
  assert.ok(php.includes("defined('XMLRPC_REQUEST')"), 'the block keys off xmlrpc.php itself');
  assert.ok(php.includes("add_action('init'"), 'the block runs at init, before dispatch');
  assert.ok(php.includes("add_action('wp_login'"), 'login alerts are wired');
  assert.ok(php.includes("add_action('wp_login_failed'"), 'failed-login alerts are wired');
});

test('numeric version compare: 10.0.0 outranks 6.9', () => {
  assert.equal(wp.verLt('10.0.0', '6.9'), false, 'string compare would get this backwards');
  assert.equal(wp.verLt('6.8', '6.9'), true);
  assert.equal(wp.verLt('6.9', '6.9'), false);
  assert.equal(wp.verLt('6.9', '6.10'), true);
  assert.equal(wp.verLt('6.10.1', '6.10.1'), false);
  assert.equal(wp.verLt(null, '6.9'), true);
});

test('known-exploited pins the advisory to old versions only', () => {
  const hits = wp.knownExploited([
    { slug: 'wp-file-manager', version: '6.8', status: 'active' },
    { slug: 'wp-file-manager', version: '6.9', status: 'active' },
    { slug: 'wp-file-manager', version: '10.0.0', status: 'active' },
    { slug: 'hello-dolly', version: '1.7', status: 'active' }
  ]);
  assert.equal(hits.length, 1, 'only the version below the fix is flagged');
  assert.equal(hits[0].slug, 'wp-file-manager');
  assert.equal(hits[0].version, '6.8');
  assert.equal(hits[0].active, true);
  assert.ok(hits[0].title.includes('CVE-2020-25213'));
  assert.equal(wp.knownExploited(null).length, 0);
  assert.equal(wp.knownExploited(undefined).length, 0);
});

test('the review flags the exposed state', () => {
  const bad = wp.securityReview({
    fileEdit: true, fileMods: false, sslAdmin: false, debug: true,
    blockXmlrpc: false, loginAlerts: false, coreAuto: 'off',
    admins: ['admin'], coreUpdate: true, https: true,
    plugins: [
      { slug: 'wp-file-manager', version: '6.8', status: 'active', hasUpdate: true },
      { slug: 'old', version: '1', status: 'inactive', hasUpdate: false },
      { slug: 'mu-always-loaded', status: 'must-use', hasUpdate: false },
      { slug: 'object-cache', status: 'dropin', hasUpdate: false }
    ]
  });
  const codes = bad.map((f) => f.code);
  for (const want of ['fileEdit', 'exploited', 'defaultAdmin', 'debug', 'xmlrpc',
    'alerts', 'sslAdmin', 'core', 'pluginUpdates', 'inactive']) {
    assert.ok(codes.includes(want), `missing finding: ${want}`);
  }
  /* must-use and drop-in are always loaded - only the one plain inactive
   * plugin counts as dormant */
  const off = bad.find((f) => f.code === 'inactive');
  assert.ok(off.label.startsWith('1 inactive'), off.label);
  assert.equal(bad.filter((f) => f.level === 'red').length, 2, 'file editor + exploited plugin');
  assert.ok(bad.every((f) => f.label && f.level), 'every finding carries a level and text');
});

test('the review clears when the site is hardened', () => {
  const good = wp.securityReview({
    fileEdit: false, fileMods: false, sslAdmin: true, debug: false,
    blockXmlrpc: true, loginAlerts: true, coreAuto: 'minor',
    admins: ['asif'], coreUpdate: false, https: true,
    plugins: [{ slug: 'x', version: '1', status: 'active', hasUpdate: false }]
  });
  assert.equal(good.filter((f) => f.level === 'red' || f.level === 'yellow').length, 0,
    JSON.stringify(good, null, 2));
});

test('unknown plugin state adds no plugin findings', () => {
  const r = wp.securityReview({
    fileEdit: false, fileMods: true, sslAdmin: true, debug: false,
    blockXmlrpc: true, loginAlerts: true, coreAuto: 'minor',
    admins: ['asif'], coreUpdate: false, https: true, plugins: null
  });
  assert.deepEqual(r, [], JSON.stringify(r));
});
