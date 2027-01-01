'use strict';
/**
 * WordPress activity + comments: the two parsers that stand between
 * raw wp-cli / JSONL output and what the modals show.
 *
 * What is asserted here: the activity file tolerates garbage lines and
 * rotates newest-first with a cap, and the comment mapper accepts BOTH
 * field namings wp-cli has used (ID/comment_author/comment_approved
 * and id/author/approved) - the same trap that made the cron event list
 * permanently empty before it was caught live.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const wp = require('../lib/wordpress');

test('activity lines: garbage dropped, newest first, capped', () => {
  const raw = [
    JSON.stringify({ at: 100, event: 'login', user: 'admin', via: 'wp' }),
    'not json at all',
    JSON.stringify({ at: 300, event: 'backup', user: 'admin', via: 'panel' }),
    JSON.stringify({ at: 200, event: 'plugin.update', user: '', via: 'panel' }),
    JSON.stringify({ nothing: true }), // no event key - dropped
    ''
  ].join('\n');
  const events = wp.parseActivityLines(raw, 10);
  assert.equal(events.length, 3, 'garbage and event-less lines are dropped');
  assert.deepEqual(events.map((e) => e.event), ['backup', 'plugin.update', 'login'], 'newest first');

  const many = Array.from({ length: 50 }, (_, i) => JSON.stringify({ at: i, event: `e${i}` })).join('\n');
  assert.equal(wp.parseActivityLines(many, 10).length, 10, 'capped');
  assert.deepEqual(wp.parseActivityLines(''), [], 'empty file');
  assert.deepEqual(wp.parseActivityLines(null), [], 'null');
});

test('comment mapping accepts every wp-cli field naming', () => {
  const modern = wp.mapComment({
    ID: 42, author_name: 'Jane', date: '2027-01-01 10:00:00',
    approved: '1', post: 'Hello world', content: '<p>Nice post!</p>'
  });
  assert.equal(modern.id, 42);
  assert.equal(modern.author, 'Jane');
  assert.equal(modern.approved, '1');
  assert.equal(modern.post, 'Hello world');
  assert.equal(modern.content, '<p>Nice post!</p>');

  /* what THIS box's wp comment list actually returns - comment_* names,
   * and no content unless asked for explicitly */
  const real = wp.mapComment({
    comment_ID: '2', comment_post_ID: '1', comment_date: '2027-01-01 05:05:18',
    comment_approved: '1', comment_author: 'Panel Test', comment_author_email: ''
  });
  assert.equal(real.id, 2, 'comment_ID is the field this WP returns');
  assert.equal(real.author, 'Panel Test');
  assert.equal(real.approved, '1');
  assert.equal(real.post, '#1', 'the post id stands in when no title is asked for');

  const legacy = wp.mapComment({
    id: 7, comment_author: 'Sam', comment_date: '2026-12-31',
    comment_approved: 'spam', comment_content: 'buy now', post_title: 'Old post'
  });
  assert.equal(legacy.id, 7);
  assert.equal(legacy.author, 'Sam');
  assert.equal(legacy.approved, 'spam');
  assert.equal(legacy.content, 'buy now');
  assert.equal(legacy.post, 'Old post');

  const odd = wp.mapComment({});
  assert.ok(Number.isNaN(odd.id), 'no id at all is not a comment (filtered by the route)');
  assert.equal(odd.author, '(unknown)');
});
