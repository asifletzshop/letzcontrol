'use strict';
/**
 * Sieve rules: the generated script is what runs on every delivery to a
 * mailbox, so the tests pin its structure (guards, vacation block, the
 * forward dispositions, the multiline terminator), the quoting that
 * keeps a hostile subject from breaking out of the string, the bounds
 * the form input is squeezed into, and the two catch-all queries -
 * which must keep the original quota/mailbox behaviour intact in their
 * first branch and only add rows when domain_settings says so.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');

const mail = require('../lib/mail');

const ADDR = 'asif@letzshop.co.in';

const base = () => ({
  forward: { enabled: false, to: [], mode: 'keep' },
  autoReply: { enabled: false, subject: '', message: '' }
});

test('forwarding keeps a copy with redirect :copy, one action per address', () => {
  const s = base();
  s.forward = { enabled: true, to: ['a@example.com', 'b@example.com'], mode: 'keep' };
  const out = mail.sieveScript(s, ADDR);
  assert.ok(out.includes('require ["copy"];'), `require line: ${out.split('\n')[0]}`);
  assert.ok(!out.includes('"redirect"'), 'redirect is a base command - requiring it fails to compile');
  assert.ok(out.includes('redirect :copy "a@example.com";'));
  assert.ok(out.includes('redirect :copy "b@example.com";'));
  assert.ok(!out.includes('discard'), 'keep mode never discards');
  assert.ok(!out.includes('vacation'), 'no vacation block when disabled');
});

test('move mode forwards without :copy and discards the local copy', () => {
  const s = base();
  s.forward = { enabled: true, to: ['a@example.com'], mode: 'move' };
  const out = mail.sieveScript(s, ADDR);
  assert.ok(out.includes('redirect "a@example.com";'), 'no :copy in move mode');
  assert.ok(!out.includes(':copy'));
  assert.ok(out.includes('discard;'), 'move mode ends with discard');
  assert.ok(!out.includes('"copy"'), 'copy extension not required when unused');
  assert.ok(!out.includes('require'), 'base commands only: no require line at all');
});

test('the auto-reply block guards against loops, lists and spam', () => {
  const s = base();
  s.autoReply = { enabled: true, subject: 'Back on Monday', message: 'Away until Monday.\nWill reply then.' };
  const out = mail.sieveScript(s, ADDR);
  assert.ok(out.includes('require ["vacation"];'));
  assert.ok(out.includes('vacation'));
  assert.ok(out.includes(':days 1'), 'once per sender per day');
  assert.ok(out.includes(`:from "${ADDR}"`), 'replies come from this mailbox');
  assert.ok(out.includes(':subject "Back on Monday"'));
  assert.ok(out.includes('"Away until Monday.\nWill reply then.";'),
    'multi-line message travels inside one quoted string');
  assert.ok(out.includes('if not anyof ('), 'the guard wraps vacation, not the forward');
  for (const hdr of ['Auto-Submitted', 'X-Auto-Response-Suppress', 'Precedence', 'List-Id', 'X-Spam']) {
    assert.ok(out.includes(hdr), `guard on ${hdr}`);
  }
});

test('auto-reply runs before forwarding, so a moved message still answers', () => {
  const s = base();
  s.autoReply = { enabled: true, subject: 's', message: 'm' };
  s.forward = { enabled: true, to: ['x@example.com'], mode: 'move' };
  const out = mail.sieveScript(s, ADDR);
  /* the require line lists extensions alphabetically, so compare the
   * blocks themselves: the vacation guard, then the redirect */
  assert.ok(out.indexOf('if not anyof (') < out.indexOf('redirect "'),
    'vacation block first, forward after');
  assert.ok(out.includes('require ["vacation"];'),
    `require line: ${out.split('\n')[0]}`);
});

test('a message with backslashes and quotes stays inside its string', () => {
  const s = base();
  s.autoReply = { enabled: true, subject: 's', message: 'first\n\\. \nlast' };
  const out = mail.sieveScript(s, ADDR);
  /* the backslash is doubled, so the compiler sees literal content and
   * the quote after the subject can never be closed by the message */
  assert.ok(out.includes('first\n\\\\. \nlast'), 'backslash escaped inside the quoted message');
  assert.ok(!/^first/m.test(out.split(':subject "s"')[1].split(';')[0].trim()),
    'the message never sits outside the string');
});

test('sieveQuote escapes what would break out of the string', () => {
  assert.equal(mail.sieveQuote('plain'), '"plain"');
  assert.equal(mail.sieveQuote('say "hi"'), '"say \\"hi\\""');
  assert.equal(mail.sieveQuote('back\\slash'), '"back\\\\slash"');
  const s = base();
  s.autoReply = { enabled: true, subject: 'evil" ; stop; x "', message: 'm' };
  const out = mail.sieveScript(s, ADDR);
  assert.ok(out.includes(':subject "evil\\" ; stop; x \\""'), 'the quote never closes the string');
});

test('normalize keeps only real addresses, capped and deduplicated', () => {
  const r = mail.normalizeSieveSettings({
    forward: {
      enabled: true, mode: 'sideways',
      to: ['  A@Example.COM ', 'a@example.com', 'bad', 'x@y', 'c@d.co', 'e@f.co', 'g@h.co', 'i@j.co', 'k@l.co']
    },
    autoReply: { enabled: false, subject: 'x', message: 'y' }
  });
  assert.ok(!r.error, r.error);
  assert.equal(r.settings.forward.mode, 'keep', 'unknown mode falls back to keep');
  assert.deepEqual(r.settings.forward.to, ['a@example.com', 'c@d.co', 'e@f.co', 'g@h.co', 'i@j.co'],
    'trimmed, lowercased, deduplicated, capped at 5, junk dropped');
});

test('normalize refuses half-filled rules instead of writing a broken script', () => {
  assert.ok(mail.normalizeSieveSettings({ forward: { enabled: true, to: ['nope', 'still-nope'] } }).error,
    'forward on with no valid address');
  assert.ok(mail.normalizeSieveSettings({ autoReply: { enabled: true, subject: '', message: 'm' } }).error,
    'auto-reply without a subject');
  assert.ok(mail.normalizeSieveSettings({ autoReply: { enabled: true, subject: 's', message: '   ' } }).error,
    'auto-reply without a message');
  const ok = mail.normalizeSieveSettings({ autoReply: { enabled: true, subject: 'a\r\nb', message: 'x\r\ny' } });
  assert.ok(!ok.error);
  assert.equal(ok.settings.autoReply.subject, 'a b', 'subject newlines become a space');
  assert.equal(ok.settings.autoReply.message, 'x\ny', 'message newlines normalized');
});

test('the combined user_query keeps quota in both branches and gates catch-all on the table', () => {
  const q = mail.SIEVE_USER_QUERY;
  assert.ok(q.startsWith('user_query = '), 'line form the replace() matches');
  assert.ok(q.includes('quota_rule'), 'quota still arrives from the userdb');
  assert.ok(q.includes('UNLIMITED_BYTES'.replace(/./, '')) || q.includes(`*:storage=${10995116277760 / 1024}K`),
    'the unsized fallback is the same10 TB');
  assert.ok(q.includes('ROUND(quota_bytes / 1024)') || q.includes('ROUND(t.quota_bytes / 1024)'),
    'sized mailbox maths present');
  assert.ok(q.includes('UNION ALL'));
  assert.ok(q.includes('domain_settings s JOIN mailboxes t'), 'catch-all resolves through the target row');
  assert.ok(q.includes(`s.domain = '%d'`), 'only the recipient\'s own domain');
  assert.ok(q.includes(`'%u' NOT IN (SELECT username FROM mailboxes)`), 'a real mailbox always wins');
  assert.equal((q.match(/quota_rule/g) || []).length, 2, 'both branches return the column');
});

test('the combined mailbox map keeps the original row and adds catch-all only for unknown addresses', () => {
  const q = mail.SIEVE_MAILBOX_MAP_QUERY;
  assert.ok(q.startsWith('query = '), 'line form the replace() matches');
  assert.ok(q.includes(`FROM mailboxes WHERE username='%s'`), 'the original lookup untouched');
  assert.ok(q.includes('UNION ALL'));
  assert.ok(q.includes(`s.domain = SUBSTRING_INDEX('%s', '@', -1)`), 'domain taken from the recipient');
  assert.ok(q.includes(`'%s' NOT IN (SELECT username FROM mailboxes)`), 'never shadows a real mailbox');
  assert.equal((q.match(/SELECT username FROM mailboxes/g) || []).length, 1, 'single guard subquery');
});

test('domain_settings is created with the collation mailboxes uses', () => {
  /* The join in both catch-all queries compares domain_settings columns
   * against mailboxes'. A table created with the DATABASE default here
   * (utf8mb4_unicode_ci) instead of the charset default mailboxes got
   * (utf8mb4_general_ci) fails every user_query with "Illegal mix of
   * collations" - i.e. all mail delivery - so the DDL pins it. */
  assert.ok(mail.DOMAIN_SETTINGS_DDL.includes('COLLATE=utf8mb4_general_ci'), mail.DOMAIN_SETTINGS_DDL);
  assert.ok(mail.DOMAIN_SETTINGS_DDL.includes('domain VARCHAR(253) NOT NULL PRIMARY KEY'));
});
