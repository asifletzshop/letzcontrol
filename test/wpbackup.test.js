'use strict';
/**
 * WordPress backups: the three guards that stand between the archive
 * and the server - the file-name pattern (no separators, so no path
 * traversal), the DB_NAME parser (wp-config's own syntax), and the
 * manifest check (an archive may only be restored onto the site it
 * declares).
 *
 * What is asserted here matters because restore runs as root and
 * replaces a document root and a schema: a name that could point
 * outside the site's directory, or a manifest from a different site,
 * must be refused before anything is touched.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const wp = require('../lib/wordpress');

test('backup names are timestamps, never paths', () => {
  assert.ok(wp.validBackupName('2027-01-01T09-30-00-123Z.tar.gz'));
  assert.ok(wp.validBackupName('pre-restore-2027-01-01T09-30-00-123Z.tar.gz'));
  assert.ok(!wp.validBackupName('../../etc/passwd'), 'traversal');
  assert.ok(!wp.validBackupName('..%2F..%2Fetc%2Fpasswd'), 'encoded traversal');
  assert.ok(!wp.validBackupName('/etc/passwd'), 'absolute path');
  assert.ok(!wp.validBackupName('2027-01-01T09-30-00-123Z.tar.gz/../../x'), 'suffix traversal');
  assert.ok(!wp.validBackupName(''), 'empty');
  assert.ok(!wp.validBackupName(null), 'null');
  assert.ok(!wp.validBackupName('random.zip'), 'wrong extension');
});

test('DB_NAME is read from wp-config in either quoting style', () => {
  assert.equal(wp.parseDbName("<?php\ndefine( 'DB_NAME', 'wp_shop' );"), 'wp_shop');
  assert.equal(wp.parseDbName('define("DB_NAME","wp_shop");'), 'wp_shop');
  assert.equal(wp.parseDbName('define("DB_HOST", "localhost");'), null, 'no DB_NAME line');
  assert.equal(wp.parseDbName(''), null);
  assert.equal(wp.parseDbName(null), null);
});

test('a manifest only matches the site it declares', () => {
  const good = { format: 'letzcontrol-wp-backup', domain: 'shop.example.com', databases: ['wp_shop'] };
  assert.ok(wp.validManifest(good, 'shop.example.com'));
  assert.ok(!wp.validManifest(good, 'other.example.com'), 'another site - restore would replace the wrong site');
  assert.ok(!wp.validManifest({ ...good, format: 'something-else' }, 'shop.example.com'), 'foreign format');
  assert.ok(!wp.validManifest({ ...good, databases: 'wp_shop' }, 'shop.example.com'), 'databases must be a list');
  assert.ok(!wp.validManifest(null, 'shop.example.com'), 'missing manifest');
});
