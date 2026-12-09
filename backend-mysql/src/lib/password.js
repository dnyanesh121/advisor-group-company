'use strict';

const argon2 = require('argon2');
const { dictionary } = require('@zxcvbn-ts/language-common');
const { SECURITY } = require('../config/security');

/** argon2id parameters from design §5.3 (m = 19 MiB, t = 2, p = 1). */
const ARGON2_OPTIONS = Object.freeze({ type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });

const COMMON = new Set(dictionary['passwords-common'].map((p) => p.toLowerCase()));

function hashPassword(password) {
  return argon2.hash(password, ARGON2_OPTIONS);
}

async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false; // malformed hash: treat as a failed verification, never throw details
  }
}

function needsRehash(hash) {
  return argon2.needsRehash(hash, ARGON2_OPTIONS);
}

let dummyHashPromise;
/** Used when the account does not exist, so response timing does not reveal valid emails. */
async function verifyDummy(password) {
  dummyHashPromise = dummyHashPromise || hashPassword('dummy-password-for-timing-only');
  await verifyPassword(await dummyHashPromise, password);
  return false;
}

/**
 * AS9 password policy. Returns a list of problems (empty = acceptable).
 * Never includes the password itself in a message.
 */
function checkPasswordPolicy(password, { email } = {}) {
  const problems = [];
  const { minLength, maxLength } = SECURITY.password;
  if (typeof password !== 'string' || password.length < minLength || password.length > maxLength) {
    problems.push(`Password must be ${minLength}-${maxLength} characters`);
    return problems;
  }
  const lower = password.toLowerCase();
  const base = lower.replace(/[\d\W_]+$/, ''); // e.g. "password2024!!" -> "password"
  if (COMMON.has(lower) || (base.length >= 4 && COMMON.has(base)) || /^(.)\1+$/.test(password)) {
    problems.push('Password is too common');
  }
  if (email) {
    const e = String(email).toLowerCase();
    const local = e.split('@')[0];
    if (lower === e || (local.length >= 4 && lower.includes(local))) {
      problems.push('Password must not contain the email address');
    }
  }
  return problems;
}

module.exports = { ARGON2_OPTIONS, hashPassword, verifyPassword, needsRehash, verifyDummy, checkPasswordPolicy };
