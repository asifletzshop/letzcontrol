'use strict';
/**
 * WP-cron: the /etc/cron.d file name is derived from the site's domain
 * - one file per site, and the suffix must never be able to escape the
 * directory (cron.d is parsed by root).
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const wp = require('../lib/wordpress');

test('cron file names are per-site and filename-safe', () => {
  assert.equal(
    wp.wpCronFile({ domain: 'shop.example.com' }),
    '/etc/cron.d/letzcontrol-wp-shop-example-com'
  );
  assert.equal(
    wp.wpCronFile({ domain: 'sub.domain.co.uk' }),
    '/etc/cron.d/letzcontrol-wp-sub-domain-co-uk'
  );
  for (const domain of ['a/b', '../../etc/passwd', 'weird name', 'x;y']) {
    const file = wp.wpCronFile({ domain });
    const suffix = file.slice('/etc/cron.d/'.length);
    assert.ok(!suffix.includes('/'), `no separators for ${domain}: ${suffix}`);
    assert.ok(!suffix.includes('..'), `no traversal for ${domain}: ${suffix}`);
    assert.ok(/^[a-z0-9-]+$/.test(suffix), `only safe characters for ${domain}: ${suffix}`);
  }
});
