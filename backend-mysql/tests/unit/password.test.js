'use strict';

const { hashPassword, verifyPassword, needsRehash, verifyDummy, checkPasswordPolicy, ARGON2_OPTIONS } = require('../../src/lib/password');

describe('password hashing (argon2id, AS9)', () => {
  test('hash uses argon2id m=19456 t=2 p=1 and verifies', async () => {
    const hash = await hashPassword('Correct-Horse-Battery-77');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(hash, 'Correct-Horse-Battery-77')).toBe(true);
    expect(await verifyPassword(hash, 'wrong')).toBe(false);
    expect(needsRehash(hash)).toBe(false);
    expect(ARGON2_OPTIONS.memoryCost).toBe(19456);
  });

  test('malformed hashes fail closed without throwing', async () => {
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
  });

  test('old parameters are flagged for rehash', async () => {
    const argon2 = require('argon2');
    const weak = await argon2.hash('Correct-Horse-Battery-77', { type: argon2.argon2id, memoryCost: 8192, timeCost: 1, parallelism: 1 });
    expect(needsRehash(weak)).toBe(true);
  });

  test('dummy verification always fails', async () => {
    expect(await verifyDummy('anything')).toBe(false);
    expect(await verifyDummy('again')).toBe(false); // cached dummy hash path
  });
});

describe('password policy (AS9)', () => {
  test('length 12-128', () => {
    expect(checkPasswordPolicy('Short-1')).toEqual(['Password must be 12-128 characters']);
    expect(checkPasswordPolicy('x'.repeat(129))).toEqual(['Password must be 12-128 characters']);
    expect(checkPasswordPolicy(undefined)).toEqual(['Password must be 12-128 characters']);
    expect(checkPasswordPolicy('Correct-Horse-Battery-77')).toEqual([]);
  });

  test('common passwords rejected, including trivial suffix variants and repeats', () => {
    for (const p of ['qwerty123456', 'QWERTY123456', '1qaz2wsx3edc', 'password2024!!', 'aaaaaaaaaaaa']) {
      expect(checkPasswordPolicy(p)).toContain('Password is too common');
    }
  });

  test('must not contain the email', () => {
    expect(checkPasswordPolicy('ramesh.k-Strong-2026', { email: 'ramesh.k@firstadvisor.in' })).toContain(
      'Password must not contain the email address',
    );
    expect(checkPasswordPolicy('ramesh.k@firstadvisor.in', { email: 'Ramesh.K@firstadvisor.in' })).toContain(
      'Password must not contain the email address',
    );
    expect(checkPasswordPolicy('Correct-Horse-Battery-77', { email: 'abc@x.in' })).toEqual([]);
  });
});
