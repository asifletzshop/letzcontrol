'use strict';
/**
 * Uptime history: the summariser that turns raw JSONL probe lines into
 * what the Uptime tab renders.
 *
 * What is asserted here: the percentage counts only real checks (a
 * corrupt line or one past the window must not move it), days bucket
 * without losing checks, failures come back newest-first with their
 * status, and empty history is a clean "no data" (100%, zero checks)
 * rather than NaN.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const sites = require('../lib/sites');

const now = Date.now();
const line = (agoMs, status, code, ms) =>
  JSON.stringify({ at: now - agoMs, status, code: code || 0, ms: ms || 0 });

test('WordPress is detected by its loader in the wp-cli layout', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-detect-'));
  try {
    assert.equal(sites.hasWordPress(dir), false, 'an empty docroot is not WordPress');
    fs.mkdirSync(path.join(dir, 'public'));
    assert.equal(sites.hasWordPress(dir), false, 'public/ alone is not WordPress');
    fs.writeFileSync(path.join(dir, 'public', 'wp-load.php'), '<?php');
    assert.equal(sites.hasWordPress(dir), true, 'the loader decides');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uptime: percentage, buckets and outages from mixed history', () => {
  const lines = [
    line(0, 'up', 200, 45),
    line(60_000, 'up', 200, 55),
    line(120_000, 'down', 0, 8000),
    line(180_000, 'error', 0, 8100),
    'this is not json',
    '',
    line(40 * 86400_000, 'down', 0, 9000) // older than the7-day window
  ];
  const s = sites.summariseUptime(lines, 7);
  assert.equal(s.checks, 4, 'corrupt and out-of-window lines do not count');
  assert.equal(s.uptimePct, 50, '2 of 4 checks were up');
  assert.equal(s.daily.reduce((a, d) => a + d.checks, 0), 4, 'no check is lost between the total and the buckets');
  assert.equal(s.outages.length, 2, 'only down/error are outages');
  assert.ok(s.outages[0].at >= s.outages[1].at, 'newest failure first');
  assert.equal(s.outages[0].status, 'down', 'the most recent failure comes first');
  assert.equal(s.outages[0].ms, 8000, 'the response time comes along');
  const day = s.daily.find((d) => d.checks === 4) || s.daily[s.daily.length - 1];
  assert.ok(day.uptimePct === 50 || day.checks < 4, 'a whole-window day reports the same ratio');
});

test('uptime: empty history is a clean no-data answer', () => {
  const s = sites.summariseUptime([], 7);
  assert.equal(s.checks, 0);
  assert.equal(s.uptimePct, 100);
  assert.equal(s.daily.length, 0);
  assert.equal(s.outages.length, 0);
});

test('uptime: a perfect day rounds to100 and carries its average response', () => {
  const s = sites.summariseUptime([line(0, 'up', 200, 100), line(1, 'up', 200, 300)], 7);
  assert.equal(s.uptimePct, 100);
  assert.equal(s.daily[0].avgMs, 200, 'mean of100 and300');
  assert.equal(s.daily[0].errors, 0);
});
