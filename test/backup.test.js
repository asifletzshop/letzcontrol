'use strict';
/* Tests for the backup module's safety rails: the file-name gate that keeps
 * traversal and foreign paths out of restore/delete/push/pull, and the
 * manifest validation that decides where a restore is allowed to write. */
const test = require('node:test');
const assert = require('node:assert');
const { parseName, validateManifest, BACKUP_NAME_RE, SCOPES } = require('../lib/backup');

const GOOD = 'letzcontrol-full-2026-12-20T14-30-05-123Z.tar.gz';

/* ------------------------------ parseName ------------------------------ */

test('parseName accepts every scope we produce', () => {
  for (const scope of ['full', 'panel', 'sites', 'databases']) {
    const name = `letzcontrol-${scope}-2026-12-20T14-30-05-123Z.tar.gz`;
    const m = parseName(name);
    assert.ok(m, `${name} must parse`);
    assert.strictEqual(m.label, scope);
    assert.strictEqual(m.scope, scope);
    assert.strictEqual(m.createdAt, Date.parse('2026-12-20T14:30:05.123Z'));
  }
});

test('parseName maps the pre-restore safety copy onto the panel scope', () => {
  const m = parseName('letzcontrol-pre-restore-2026-12-20T14-30-05-123Z.tar.gz');
  assert.ok(m);
  assert.strictEqual(m.label, 'pre-restore');
  assert.strictEqual(m.scope, 'panel');
  assert.ok(m.createdAt > 0);
});

test('parseName refuses anything that is not one of our archives', () => {
  const bad = [
    '',
    'evil.tar.gz',
    '../evil.tar.gz',
    '../../etc/passwd',
    '/etc/passwd',
    'letzcontrol-full-2026-12-20T14-30-05-123Z.tar.gz/../../../x',
    'letzcontrol-full-..-..-T00-00-00-000Z.tar.gz',
    'letzcontrol-full-2026-12-20T14-30-05-123Z.tar.gz.bak',
    'letzcontrol-evil-2026-12-20T14-30-05-123Z.tar.gz',
    'pre-update-2026-12-20T14-30-05-123Z.tar.gz',   // the updater's own files
    'letzcontrol-full-20261220T143005Z.tar.gz',     // wrong stamp shape
    'letzcontrol-full-2026-12-20 14-30-05.tar.gz'   // spaces / wrong stamp
  ];
  for (const name of bad) {
    assert.strictEqual(parseName(name), null, `${JSON.stringify(name)} must be refused`);
    assert.strictEqual(BACKUP_NAME_RE.test(name), false, `${JSON.stringify(name)} must not match`);
  }
});

test('the name regex cannot be tricked by suffixes or embedded paths', () => {
  assert.strictEqual(parseName(`${GOOD} extra`), null);
  assert.strictEqual(parseName(`x${GOOD}`), null);
  assert.strictEqual(parseName(`letzcontrol-full-2026-12-20T14-30-05-123Z.tar.gz\x00.sh`), null);
});

test('SCOPES is exactly the four documented scopes', () => {
  assert.deepStrictEqual([...SCOPES].sort(), ['databases', 'full', 'panel', 'sites']);
});

/* ---------------------------- validateManifest -------------------------- */

const goodManifest = () => ({
  format: 'letzcontrol-backup',
  createdAt: Date.parse('2026-12-20T14:30:05.123Z'),
  panelVersion: '1.1.70',
  scope: 'full',
  docroots: {
    'letzshop.co.in': '/var/www/letzshop.co.in',
    'rozanabill.info': '/var/www/rozanabill.info/public'
  },
  databases: ['wp_niyomiakhabar_in'],
  skipped: [],
  hostname: 'vps'
});

test('validateManifest accepts a well-formed manifest', () => {
  const info = validateManifest(goodManifest());
  assert.strictEqual(info.scope, 'full');
  assert.strictEqual(Object.keys(info.docroots).length, 2);
  assert.deepStrictEqual(info.databases, ['wp_niyomiakhabar_in']);
});

test('validateManifest accepts every scope', () => {
  for (const scope of SCOPES) {
    const m = goodManifest();
    m.scope = scope;
    assert.strictEqual(validateManifest(m).scope, scope);
  }
});

test('validateManifest rejects foreign or malformed files', () => {
  assert.throws(() => validateManifest(null), /manifest/);
  assert.throws(() => validateManifest('nope'), /manifest/);
  assert.throws(() => validateManifest({ format: 'other', scope: 'full', createdAt: 1 }), /not a letzControl/);
  assert.throws(() => validateManifest({ ...goodManifest(), scope: 'everything' }), /unknown scope/);
  assert.throws(() => validateManifest({ ...goodManifest(), createdAt: 'yesterday' }), /timestamp/);
});

test('validateManifest refuses paths a restore must never write to', () => {
  const cases = [
    [{ 'evil.com': 'etc/passwd' }, /unsafe path/],                  // relative
    [{ 'evil.com': '/var/www/../etc' }, /unsafe path/],             // traversal
    [{ 'evil.com': '/etc' }, /outside/],                            // outside sites root
    [{ 'evil.com': '/opt/letzcontrol' }, /outside/],                // the panel itself
    [{ 'evil.com': '/var/www' }, /outside/],                        // the root itself
    [{ 'evil.com': '/' }, /outside/],                           // filesystem root
    [{ 'evil.com': 42 }, /unsafe path/],
    [{ '../x.com': '/var/www/x' }, /unsafe domain/],
    [{ 'nodots': '/var/www/x' }, /unsafe domain/],
    [{ 'evil.com;rm -rf /': '/var/www/x' }, /unsafe domain/]
  ];
  for (const [docroots, re] of cases) {
    const m = goodManifest();
    m.docroots = docroots;
    assert.throws(() => validateManifest(m), re, `${JSON.stringify(docroots)} must be refused`);
  }
});

test('validateManifest refuses database names that are not identifiers', () => {
  for (const name of ['foo;drop table users', '../x', 'UPPER', 'a'.repeat(65), 42, ['x']]) {
    const m = goodManifest();
    m.databases = [name];
    assert.throws(() => validateManifest(m), /unsafe database name/, `${JSON.stringify(name)} must be refused`);
  }
});

test('validateManifest tolerates missing optional collections', () => {
  const info = validateManifest({
    format: 'letzcontrol-backup', createdAt: 1, scope: 'panel'
  });
  assert.deepStrictEqual(info.docroots, {});
  assert.deepStrictEqual(info.databases, []);
});
