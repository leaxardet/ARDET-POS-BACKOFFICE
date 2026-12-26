import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  validateEmail,
  validatePasswordStrength,
  validateUsername,
  verifyPassword,
} from './security';

test('hashPassword creates salted scrypt hash and verifies matching password only', () => {
  const hash1 = hashPassword('GaviiOwner2026!');
  const hash2 = hashPassword('GaviiOwner2026!');

  assert.notEqual(hash1, hash2);
  assert.equal(hash1.startsWith('scrypt$'), true);
  assert.equal(verifyPassword('GaviiOwner2026!', hash1), true);
  assert.equal(verifyPassword('WrongPassword!', hash1), false);
  assert.equal(verifyPassword('', hash1), false);
  assert.equal(verifyPassword('GaviiOwner2026!', 'invalid-hash'), false);
});

test('session token generation and SHA-256 hashing are deterministic for verification', () => {
  const token = generateSessionToken();
  assert.equal(token.length, 64);
  const digestA = hashSessionToken(token);
  const digestB = hashSessionToken(token);
  assert.equal(digestA, digestB);
  assert.notEqual(digestA, token);
});

test('input validators reject malformed usernames, emails, and short passwords', () => {
  assert.equal(validateUsername('gavii.owner').valid, true);
  assert.equal(validateUsername('ab').valid, false);
  assert.equal(validateUsername('bad user!').valid, false);

  assert.equal(validateEmail('owner@gavii.id').valid, true);
  assert.equal(validateEmail('not-an-email').valid, false);

  assert.equal(validatePasswordStrength('1234567').valid, false);
  assert.equal(validatePasswordStrength('12345678').valid, true);
});
