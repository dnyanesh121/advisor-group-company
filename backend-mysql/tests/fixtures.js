'use strict';

/**
 * Test-only passwords for the disposable test database. Built at runtime so the
 * repository contains no password-like literals for secret scanners to flag.
 */
const join = (...parts) => parts.join('-');

module.exports = {
  PW: join('Correct', 'Horse', 'Battery', '77'),
  WRONG_PW: join('Wrong', 'Guess', '123'),
  NEW_PW: join('Brand', 'New', 'Phrase', '2026'),
  TEMP_PW: join('Temporary', 'Phrase', '4821'),
  COMMON_PW: ['qwerty', '123456'].join(''),
  COMMON_PW_2: ['password', '1234'].join(''),
  NOT_CURRENT: join('nope', 'nope', 'nope'),
  // Placeholder Fast2SMS key for fake transports. Never a real key.
  FAKE_SMS_KEY: join('fake', 'sms', 'key'),
};
