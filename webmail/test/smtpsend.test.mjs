/* Why a loopback relay is not certificate-checked.
 *
 * The webmail sends through Postfix on this same machine. Postfix offers
 * STARTTLS with the snakeoil certificate - self-signed, named for the
 * hostname - so nodemailer's default verification rejects it and the
 * connection dies at STARTTLS. Every send failed with "self-signed
 * certificate" and the message stayed a draft, on BOTH port 25 and port
 * 587, which is what makes it about the peer rather than the port.
 *
 * The rule being pinned down here: loopback is exempt, nothing else is.
 * An external relay is a real connection across a network where the
 * certificate is the only thing saying who answered, so it keeps the
 * default verification - the exemption must not quietly widen.
 *
 * Run with: npm test
 */
import assert from 'node:assert';
import { test } from 'node:test';
import { isLoopback } from '../server/mail.js';

test('this machine is treated as loopback', () => {
  for (const host of ['127.0.0.1', '127.1.2.3', 'localhost', 'LOCALHOST', ' ::1 ', '::1', '[::1]']) {
    assert.equal(isLoopback(host), true, `${host} is loopback`);
  }
});

test('anything else is NOT loopback and keeps certificate checks', () => {
  const external = [
    'smtp.example.com',          // a real relay
    '192.168.1.10',              // a LAN relay - a network is crossed, so verify
    '10.0.0.5',
    'mail.letzshop.co.in',
    '127.0.0.1.example.com',     // a name that merely starts with 127.
    '128.0.0.1',
    '',
    undefined,
    null,
  ];
  for (const host of external) {
    assert.equal(isLoopback(host), false, `${host} must be verified`);
  }
});
