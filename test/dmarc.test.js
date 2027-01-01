'use strict';
/**
 * DMARC aggregate reports: the whole path from a raw postmaster message
 * to structured rows. The attachments are built here the way senders
 * build them - base64, line-wrapped, gzipped or zipped, sometimes with
 * the ZIP sizes deferred to a data descriptor - so what the tests prove
 * is that a real report email parses, that a non-report does not, and
 * that one corrupt attachment cannot take the listing down.
 *
 * Run with: npm test
 */
const { test } = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');

const mail = require('../lib/mail');

const XML = `<?xml version="1.0"?>
<feedback>
  <report_metadata>
    <org_name>Google &amp; Friends</org_name>
    <email>noreply-dmarc-support@google.com</email>
    <report_id>google.com!letzshop.co.in!1798000000!1798600000!12345</report_id>
    <date_range><begin>1798000000</begin><end>1798600000</end></date_range>
  </report_metadata>
  <policy_published><domain>letzshop.co.in</domain></policy_published>
  <record>
    <row>
      <source_ip>203.0.113.7</source_ip>
      <count>120</count>
      <policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated>
    </row>
    <identifiers><header_from>letzshop.co.in</header_from></identifiers>
    <auth_results>
      <dkim><domain>letzshop.co.in</domain><result>pass</result></dkim>
      <spf><domain>letzshop.co.in</domain><result>pass</result></spf>
    </auth_results>
  </record>
  <record>
    <row>
      <source_ip>198.51.100.9</source_ip>
      <count>5</count>
      <policy_evaluated><disposition>quarantine</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated>
    </row>
    <identifiers><header_from>letzshop.co.in</header_from></identifiers>
    <auth_results>
      <spf><domain>evil.example</domain><result>fail</result></spf>
    </auth_results>
  </record>
</feedback>`;

const xmlBuf = () => zlib.gzipSync(Buffer.from(XML));

/* A multipart message the way Google sends one: base64 attachment,
 * wrapped at 76 columns. */
function reportMsg(payload, opts = {}) {
  const {
    type = 'application/gzip',
    filename = 'google.com!letzshop.co.in!123.xml.gz',
    cte = 'base64',
    boundary = '000000000000deadbeef'
  } = opts;
  const data = cte === 'base64'
    ? payload.toString('base64').replace(/(.{76})/g, '$1\r\n')
    : payload;
  return [
    'From: noreply-dmarc-support@google.com\r\n',
    'To: postmaster@letzshop.co.in\r\n',
    'Subject: Report domain: letzshop.co.in Submitter: google.com\r\n',
    `Content-Type: multipart/mixed; boundary="${boundary}"\r\n`,
    'MIME-Version: 1.0\r\n\r\n',
    `--${boundary}\r\n`,
    'Content-Type: text/plain; charset=UTF-8\r\n\r\n',
    'DMARC aggregate report attached.\r\n\r\n',
    `--${boundary}\r\n`,
    `Content-Type: ${type}; name="${filename}"\r\n`,
    `Content-Disposition: attachment; filename="${filename}"\r\n`,
    `Content-Transfer-Encoding: ${cte}\r\n\r\n`,
    `${data}\r\n`,
    `--${boundary}--\r\n`
  ].join('');
}

/* ZIP local-file-header with stored (method 0) data. */
function zipStored(data) {
  const name = Buffer.from('report.xml');
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);   // version needed
  head.writeUInt16LE(0, 6);    // flags
  head.writeUInt16LE(0, 8);    // method: stored
  head.writeUInt32LE(0, 14);   // crc
  head.writeUInt32LE(data.length, 18);
  head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(name.length, 26);
  return Buffer.concat([head, name, data]);
}

/* Deflated ZIP whose local header defers sizes to a data descriptor
 * (flag bit 3) - the path senders like Microsoft take. */
function zipDeflatedWithDescriptor(data) {
  const comp = zlib.deflateRawSync(data);
  const name = Buffer.from('report.xml');
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(8, 6);    // flag bit 3: sizes follow in a descriptor
  head.writeUInt16LE(8, 8);    // method: deflate
  head.writeUInt16LE(name.length, 26);
  const desc = Buffer.alloc(16);
  desc.writeUInt32LE(0x08074b50, 0); // descriptor signature
  desc.writeUInt32LE(comp.length, 4);
  desc.writeUInt32LE(data.length, 8);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(8, 10);     // method
  cd.writeUInt32LE(comp.length, 20);
  cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(name.length, 28);
  cd.writeUInt32LE(0, 42);     // local header offset:0
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt32LE(46 + name.length, 12); // central directory size
  eocd.writeUInt32LE(30 + name.length + comp.length + 16, 16); // offset
  return Buffer.concat([head, name, comp, desc, cd, name, eocd]);
}

/* Real quoted-printable: bytes outside printable ASCII (and '=' itself)
 * become =XX, lines wrapped at 74 with soft breaks. */
function toQp(buf) {
  let out = '';
  let line = 0;
  for (const byte of buf) {
    const printable = byte >= 33 && byte <= 126 && byte !== 61;
    const piece = printable ? String.fromCharCode(byte)
      : '=' + byte.toString(16).toUpperCase().padStart(2, '0');
    if (line + piece.length > 74) { out += '=\r\n'; line = 0; }
    out += piece;
    line += piece.length;
  }
  return out;
}

test('a gzipped Google-style report parses into rows', () => {
  const rep = mail.parseReportMessage(reportMsg(xmlBuf()));
  assert.ok(rep, 'report parsed');
  assert.equal(rep.org, 'Google & Friends', 'XML entities decoded');
  assert.equal(rep.domain, 'letzshop.co.in');
  assert.equal(rep.reportId, 'google.com!letzshop.co.in!1798000000!1798600000!12345');
  assert.equal(rep.begin, 1798000000);
  assert.equal(rep.end, 1798600000);
  assert.equal(rep.rows.length, 2);

  const [a, b] = rep.rows;
  assert.deepEqual(
    { ip: a.ip, count: a.count, disposition: a.disposition, dkim: a.dkim, spf: a.spf,
      headerFrom: a.headerFrom, authSpf: a.authSpf, authDkim: a.authDkim },
    { ip: '203.0.113.7', count: 120, disposition: 'none', dkim: 'pass', spf: 'pass',
      headerFrom: 'letzshop.co.in', authSpf: 'pass', authDkim: 'pass' }
  );
  assert.equal(b.disposition, 'quarantine');
  assert.equal(b.spf, 'fail');
  assert.equal(b.authSpf, 'fail');
  assert.equal(b.authDkim, '', 'no dkim result in auth_results becomes empty');
});

test('a zipped report parses - stored and descriptor-deferred alike', () => {
  const stored = mail.parseReportMessage(reportMsg(zipStored(Buffer.from(XML)), {
    type: 'application/zip', filename: 'report.zip'
  }));
  assert.ok(stored, 'stored zip parsed');
  assert.equal(stored.rows.length, 2);

  const deferred = mail.parseReportMessage(reportMsg(
    zipDeflatedWithDescriptor(Buffer.from(XML)),
    { type: 'application/zip', filename: 'report.zip' }
  ));
  assert.ok(deferred, 'descriptor zip parsed');
  assert.equal(deferred.reportId, stored.reportId);
});

test('a single-part application/zip message parses (Microsoft style)', () => {
  const msg = [
    'From: dmarc-noreply@microsoft.com\r\n',
    'Subject: Report domain: letzshop.co.in Submitter: microsoft.com\r\n',
    'Content-Type: application/zip; name="report.zip"\r\n',
    'Content-Transfer-Encoding: base64\r\n\r\n',
    zipStored(Buffer.from(XML)).toString('base64')
  ].join('');
  const rep = mail.parseReportMessage(msg);
  assert.ok(rep, 'single-part report parsed');
  assert.equal(rep.org, 'Google & Friends');
});

test('a quoted-printable attachment decodes too', () => {
  const msg = reportMsg(toQp(zipStored(Buffer.from(XML))), {
    type: 'application/zip', filename: 'r.zip', cte: 'quoted-printable'
  });
  const rep = mail.parseReportMessage(msg);
  assert.ok(rep, 'qp report parsed');
  assert.equal(rep.rows.length, 2);
});

test('ordinary mail and corrupt payloads return null, never throw', () => {
  const plain = [
    'From: someone@example.com\r\n',
    'Subject: hello\r\n',
    'Content-Type: text/plain\r\n\r\n',
    'Just a normal message.\r\n'
  ].join('');
  assert.equal(mail.parseReportMessage(plain), null);

  const corrupt = reportMsg(Buffer.from('this is not gzip at all'));
  assert.equal(mail.parseReportMessage(corrupt), null, 'corrupt attachment is skipped');

  const notFeedback = mail.parseReportMessage(
    reportMsg(zlib.gzipSync(Buffer.from('<notfeedback/>'))));
  assert.equal(notFeedback, null, 'gzip that is not a DMARC report');
});

test('the summary is volume-weighted', () => {
  const rep = mail.parseReportMessage(reportMsg(xmlBuf()));
  const s = mail.dmarcSummary(rep.rows);
  assert.deepEqual(s, {
    total: 125, none: 120, quarantine: 5, reject: 0,
    spfPass: 120, dkimPass: 120, sources: 2
  });
});

test('a fingerprint is stable per report and changes with identity', () => {
  const rep = mail.parseReportMessage(reportMsg(xmlBuf()));
  const fp = mail.dmarcFingerprint(rep);
  assert.equal(fp, mail.dmarcFingerprint({ ...rep }), 'same report, same fingerprint');
  assert.equal(fp.length, 16);
  assert.notEqual(fp, mail.dmarcFingerprint({ ...rep, reportId: 'other' }));
  assert.notEqual(fp, mail.dmarcFingerprint({ ...rep, begin: rep.begin + 1 }));
});
