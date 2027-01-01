'use strict';
/**
 * Site logs: the access-log parser, the day bucketing, and the summary
 * counts that power the Logs modal and the daily traffic roll-up.
 *
 * What is asserted here is that a real line from this server's nginx
 * access log - query string, bot user-agent and all - splits into the
 * fields the UI shows; that a day key can be derived for sorting and
 * windowing; and that the summaries (status counts, busiest paths,
 * bytes) add up. An unparseable line must be dropped, not thrown on:
 * a tail can cut one in half.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const sites = require('../lib/sites');

/* Verbatim from /var/log/nginx/letzshop.co.in_access.log - the shape
 * every line on this box has (combined format, default nginx). */
const REAL_LINE =
  '114.119.136.238 - - [01/Jan/2027:00:00:39 +0530] '
  + '"GET /index.php/shop/?filter_cat=realme%2Cuncategorized HTTP/1.1" 308 131 '
  + '"https://letzshop.co.in/index.php/shop/?sale_status=1" '
  + '"Mozilla/5.0 (Linux; Android 7.0;) AppleWebKit/537.36 (HTML, like Gecko) Mobile Safari/537.36 (compatible; PetalBot;+https://webmaster.petalsearch.com/site/petalbot)"';

test('a real access line parses into every field the UI shows', () => {
  const e = sites.parseAccessLine(REAL_LINE);
  assert.ok(e, 'the line parses');
  assert.equal(e.ip, '114.119.136.238');
  assert.equal(e.time, '01/Jan/2027:00:00:39 +0530');
  assert.equal(e.method, 'GET');
  assert.equal(e.path, '/index.php/shop/?filter_cat=realme%2Cuncategorized');
  assert.equal(e.status, 308);
  assert.equal(e.bytes, 131);
  assert.ok(e.ua.includes('PetalBot'), 'the user agent survives intact');
});

test('other methods and a dash for bytes parse too', () => {
  const post = sites.parseAccessLine(
    '203.0.113.7 - - [02/Jan/2027:09:15:00 +0530] "POST /wp-login.php HTTP/1.1" 302 - "-" "Mozilla/5.0"'
  );
  assert.ok(post);
  assert.equal(post.method, 'POST');
  assert.equal(post.status, 302);
  assert.equal(post.bytes, 0, 'a dash means no body counted, not NaN');

  const minimal = sites.parseAccessLine('198.51.100.2 - - [03/Jan/2027:00:00:01 +0530] "GET / HTTP/1.1" 200 5120');
  assert.ok(minimal, 'referrer and user agent are optional');
  assert.equal(minimal.path, '/');
  assert.equal(minimal.referrer, '');
});

test('a partial or garbage line is dropped, never thrown on', () => {
  assert.equal(sites.parseAccessLine(''), null);
  assert.equal(sites.parseAccessLine('not a log line at all'), null);
  assert.equal(
    sites.parseAccessLine('114.119.136.238 - - [01/Jan/2027:00:00:39 +0530] "GET /cut'),
    null,
    'a line the tail cut mid-request parses away'
  );
});

test('day keys come from the log timestamp, month names and all', () => {
  assert.equal(sites.accessDay('01/Jan/2027:00:00:39 +0530'), '2027-01-01');
  assert.equal(sites.accessDay('31/Dec/2026:23:59:59 +0530'), '2026-12-31');
  assert.equal(sites.accessDay('09/Sep/2026:12:00:00 +0530'), '2026-09-09');
  assert.equal(sites.accessDay('nonsense'), null);
  assert.equal(sites.accessDay('01/Xyz/2027:00:00:00 +0530'), null, 'an unknown month is not a date');
});

test('the summary counts statuses, busiest paths and bytes', () => {
  const lines = [
    sites.parseAccessLine('1.1.1.1 - - [01/Jan/2027:01:00:00 +0530] "GET /a HTTP/1.1" 200 100 "-" "x"'),
    sites.parseAccessLine('1.1.1.1 - - [01/Jan/2027:01:00:01 +0530] "GET /a?x=1 HTTP/1.1" 200 200 "-" "x"'),
    sites.parseAccessLine('2.2.2.2 - - [01/Jan/2027:01:00:02 +0530] "GET /b HTTP/1.1" 404 300 "-" "x"'),
    sites.parseAccessLine('2.2.2.2 - - [01/Jan/2027:01:00:03 +0530] "POST /b HTTP/1.1" 500 0 "-" "x"')
  ].filter(Boolean);
  const s = sites.summariseAccess(lines);
  assert.equal(s.total, 4);
  assert.equal(s.bytes, 600);
  assert.deepEqual(s.statuses, { 200: 2, 404: 1, 500: 1 });
  assert.equal(s.topPaths[0].path, '/a', 'the query string is stripped, so /a and /a?x=1 count together');
  assert.equal(s.topPaths[0].count, 2);
  assert.equal(s.topPaths[1].path, '/b');
});
