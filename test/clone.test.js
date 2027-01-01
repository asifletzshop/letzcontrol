'use strict';
/**
 * Staging: the three pure pieces of the clone engine - the target
 * database name (unique, within the name limit), the search-replace
 * statement builder (escaping + the WHERE guard), and the document-root
 * overlap check that stops a copy from recursing into itself.
 *
 * What is asserted here matters because all three end up in shell or
 * SQL that runs as root: a name that overflows MySQL's64-character
 * limit, a quote that breaks out of a REPLACE(), or a source directory
 * containing its own target would each fail in a costly way.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const sites = require('../lib/sites');

test('a whole-value pair never rewrites a value that merely starts with it', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-whole-'));
  try {
    fs.mkdirSync(path.join(dir, 'public'));
    fs.writeFileSync(path.join(dir, 'public', 'wp-config.php'),
      "<?php\ndefine( 'DB_NAME', 'shop_db' );\ndefine( 'DB_USER', 'shop_db_u' );\ndefine( 'WP_HOME', 'https://old.example.com' );\n");
    await sites.patchSiteConfigFiles(dir, [
      /* the WordPress installer generates DB_USER as DB_NAME + suffix -
       * a bare replace would rename the user to one never granted on the
       * cloned schema, and WordPress would fail to connect */
      { from: 'shop_db', to: 'shop_db_clone', whole: true },
      { from: 'old.example.com', to: 'new.example.com' }
    ]);
    const out = fs.readFileSync(path.join(dir, 'public', 'wp-config.php'), 'utf8');
    assert.ok(out.includes("define( 'DB_NAME', 'shop_db_clone' );"), `DB_NAME swapped: ${out}`);
    assert.ok(out.includes("define( 'DB_USER', 'shop_db_u' );"), 'DB_USER untouched - that user holds the grant');
    assert.ok(out.includes('https://new.example.com'), 'the domain pair stays bare (it appears in many forms)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('config patching applies every pair once, even when a value contains another source', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-test-'));
  try {
    fs.mkdirSync(path.join(dir, 'public'));
    fs.writeFileSync(path.join(dir, 'public', 'wp-config.php'),
      "<?php\ndefine('DB_NAME', 'clone_src_db');\ndefine('WP_HOME', 'https://clone-src.example.com');\n");
    const touched = await sites.patchSiteConfigFiles(dir, [
      /* the classic hazard: the cloned schema name CONTAINS the source
       * name as a prefix - sequential replacement appended it twice */
      { from: 'clone_src_db', to: 'clone_src_db_clone_dst_example_com' },
      { from: 'clone-src.example.com', to: 'clone-dst.example.com' }
    ]);
    assert.deepEqual(touched, ['public/wp-config.php']);
    const out = fs.readFileSync(path.join(dir, 'public', 'wp-config.php'), 'utf8');
    assert.ok(out.includes("define('DB_NAME', 'clone_src_db_clone_dst_example_com');"),
      `the suffix appears exactly once: ${out.trim()}`);
    assert.ok(!out.includes('_clone_dst_example_com_clone_dst'), 'never twice');
    assert.ok(out.includes("define('WP_HOME', 'https://clone-dst.example.com');"), 'the domain is swapped too');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cloned database names derive from the target domain and stay unique', () => {
  const taken = new Set();
  const a = sites.cloneDbName('shop_db', 'staging.example.com', taken);
  assert.equal(a, 'shop_db_staging_example_com');
  taken.add(a);
  const b = sites.cloneDbName('shop_db', 'staging.example.com', taken);
  assert.notEqual(b, a, 'the second clone of the same pair gets another name');
  assert.ok(b.endsWith('_2'), `got ${b}`);
});

test('cloned names never exceed the panel name limit (48) even from long inputs', () => {
  const longDomain = 'a-very-long-staging-domain-name-for-testing.example.com';
  const name = sites.cloneDbName('x'.repeat(48), longDomain, new Set());
  assert.ok(name.length <= 48, `got ${name.length} chars`);
  assert.match(name, /^[a-z0-9_]+$/, 'only name-safe characters');
  assert.ok(!name.endsWith('_'), 'no dangling separator after truncation');

  // collisions after truncation still resolve
  const taken = new Set([name]);
  const next = sites.cloneDbName('x'.repeat(48), longDomain, taken);
  assert.notEqual(next, name);
  assert.ok(next.length <= 48);
});

test('overlapping document roots are detected, near-misses are not', () => {
  assert.ok(sites.overlappingRoots('/srv/sites/a', '/srv/sites/a'), 'same directory');
  assert.ok(sites.overlappingRoots('/srv/sites/a', '/srv/sites/a/public'), 'target inside source');
  assert.ok(sites.overlappingRoots('/srv/sites/a/public', '/srv/sites/a'), 'source inside target');
  assert.ok(!sites.overlappingRoots('/srv/sites/a', '/srv/sites/ab'), 'a prefix without a separator is a sibling');
  assert.ok(!sites.overlappingRoots('/srv/sites/a', '/srv/sites/b'), 'plain siblings');
});

test('statements are schema-qualified when a schema is given (the connection has no default database)', () => {
  const scoped = sites.buildReplaceStatements(
    [{ table: 'wp_options', column: 'option_value' }], 'a', 'b', 'the_clone'
  );
  assert.ok(scoped[0].includes('UPDATE `the_clone`.`wp_options` SET'),
    `connection has no default db, so the schema goes in the statement: ${scoped[0]}`);
  const bare = sites.buildReplaceStatements([{ table: 't', column: 'c' }], 'a', 'b');
  assert.ok(bare[0].includes('UPDATE `t` SET'), 'without a schema there is no prefix');
});

test('search-replace statements escape their values and guard with LIKE', () => {
  const stmts = sites.buildReplaceStatements(
    [{ table: 'wp_options', column: 'option_value' }, { table: 'posts', column: 'post_content' }],
    "old-site.com",
    "new-site.com"
  );
  assert.equal(stmts.length, 2, 'one statement per column');
  assert.match(stmts[0], /UPDATE `wp_options` SET `option_value` = REPLACE\(`option_value`, 'old-site\.com', 'new-site\.com'\)/);
  assert.match(stmts[0], /WHERE `option_value` LIKE '%old-site\.com%'/, 'only rows that contain the string are touched');
  assert.match(stmts[1], /UPDATE `posts` SET `post_content`/);

  const nasty = sites.buildReplaceStatements(
    [{ table: 't', column: 'c' }],
    "quote's break",
    'ok'
  )[0];
  assert.ok(nasty.includes("quote\\'s break"), `the quote is escaped: ${nasty}`);
  assert.ok(!nasty.includes("'quote's"), 'never a raw quote inside the string literal');
});
