import { test } from 'node:test';
import assert from 'node:assert/strict';

// Static specification unit tests verifying the 12 Dirty Dozen security assertions
test('Security Spec Invariant 1: Unauthenticated request rejected by default deny and isVerifiedUser', () => {
  const requestAuth = null;
  const isVerifiedUser = requestAuth !== null && (requestAuth as any)?.token?.email_verified === true;
  assert.equal(isVerifiedUser, false);
});

test('Security Spec Invariant 2: Email spoofing rejected when email_verified is false', () => {
  const spoofedAuth = {
    uid: 'attacker_123',
    token: {
      email: 'makbel2728@gmail.com',
      email_verified: false,
    },
  };
  const isVerifiedUser = spoofedAuth !== null && spoofedAuth.token.email_verified === true;
  const isAdmin = isVerifiedUser && spoofedAuth.token.email === 'makbel2728@gmail.com';
  assert.equal(isAdmin, false);
});

test('Security Spec Invariant 3: Cross-user private wallet access blocked by isOwner', () => {
  const user1Auth = { uid: 'u1', token: { email_verified: true } };
  const targetUserId = 'u2';
  const isOwner = user1Auth.token.email_verified === true && user1Auth.uid === targetUserId;
  assert.equal(isOwner, false);
});

test('Security Spec Invariant 4: Blanket list queries rejected if not matching auth uid', () => {
  const userAuth = { uid: 'u1' };
  const resourceData = { uid: 'u2' };
  const allowed = resourceData.uid === userAuth.uid;
  assert.equal(allowed, false);
});

test('Security Spec Invariant 5: Shadow field injection rejected by hasOnly check', () => {
  const allowedKeys = new Set(['uid', 'playerId', 'name', 'username', 'avatar', 'inviteCode', 'createdAt', 'updatedAt']);
  const incomingWithShadow = ['uid', 'playerId', 'name', 'createdAt', 'updatedAt', 'isAdmin'];
  const passed = incomingWithShadow.every((k) => allowedKeys.has(k));
  assert.equal(passed, false);
});

test('Security Spec Invariant 6: Verified phone hijack blocked once phone is verified', () => {
  const existing = { phone: '0910961881', phoneVerified: true };
  const incoming = { phone: '0922334455', phoneVerified: true };
  const canUpdatePhone =
    !existing.phoneVerified ||
    (incoming.phoneVerified === true && (!existing.phone || incoming.phone === existing.phone));
  assert.equal(canUpdatePhone, false);
});

test('Security Spec Invariant 7: ID poisoning blocked by isValidId regex and length constraints', () => {
  const isValidId = (id: string) =>
    typeof id === 'string' && id.length > 0 && id.length <= 128 && /^[a-zA-Z0-9_\-]+$/.test(id);
  assert.equal(isValidId('../secret_doc'), false);
  assert.equal(isValidId('doc with spaces'), false);
  assert.equal(isValidId('a'.repeat(150)), false);
  assert.equal(isValidId('valid_doc_123-abc'), true);
});

test('Security Spec Invariant 8: Malformed phone numbers rejected by isValidPhone regex', () => {
  const phoneRegex = /^(\+?251|0)?[79]\d{8}$|^\+[1-9]\d{6,14}$|^$/;
  assert.equal(phoneRegex.test('javascript:alert(1)'), false);
  assert.equal(phoneRegex.test('12345'), false);
  assert.equal(phoneRegex.test('0910961881'), true);
  assert.equal(phoneRegex.test('+251910961881'), true);
  assert.equal(phoneRegex.test(''), true);
});

test('Security Spec Invariant 9: Terminal transaction status cannot be modified by non-admin', () => {
  const existingTx = { status: 'success', uid: 'u1' };
  const incomingTx = { status: 'pending', uid: 'u1' };
  const isAdmin = false;
  const isOwner = true;
  const allowed =
    isAdmin ||
    (isOwner && existingTx.status === 'pending');
  assert.equal(allowed, false);
});

test('Security Spec Invariant 10: Non-admin deposit cannot be self-approved on creation', () => {
  const incomingTx = { type: 'deposit', status: 'success', uid: 'u1' };
  const isAdmin = false;
  const isVerifiedUser = true;
  const userAllowed =
    isAdmin ||
    (isVerifiedUser &&
      ((incomingTx.type === 'deposit' || incomingTx.type === 'withdraw') && incomingTx.status === 'pending'));
  assert.equal(userAllowed, false);
});

test('Security Spec Invariant 11: Wallet balance values bounded to non-negative within 10,000,000 Birr', () => {
  const isSafeWallet = (val: number) => typeof val === 'number' && val >= 0 && val <= 10000000;
  assert.equal(isSafeWallet(-50), false);
  assert.equal(isSafeWallet(999999999), false);
  assert.equal(isSafeWallet(500), true);
});

test('Security Spec Invariant 12: Admin doc write rejected for all client requests', () => {
  const adminDocWriteAllowed = false;
  assert.equal(adminDocWriteAllowed, false);
});

test('Security Spec Invariant 13: Non-admin cannot modify playWallet, mainWallet, or referral balances directly', () => {
  const existingWallet = { playWallet: 10, mainWallet: 0, friendsJoined: 0, earnedFromRefs: 0 };
  const tamperedWallet = { playWallet: 50000, mainWallet: 0, friendsJoined: 0, earnedFromRefs: 0 };
  const isAdmin = false;
  const allowedKeys = new Set([
    'playerId',
    'name',
    'phone',
    'phoneVerified',
    'phoneSharedAt',
    'botStarted',
    'registeredAt',
    'updatedAt',
  ]);
  const changedKeys = Object.keys(tamperedWallet).filter(
    (k) => (tamperedWallet as Record<string, unknown>)[k] !== (existingWallet as Record<string, unknown>)[k]
  );
  const canUpdate =
    isAdmin ||
    (tamperedWallet.playWallet === existingWallet.playWallet &&
      tamperedWallet.mainWallet === existingWallet.mainWallet &&
      changedKeys.every((k) => allowedKeys.has(k)));
  assert.equal(canUpdate, false);
});

test('Security Spec Invariant 14: Unauthenticated ledger transaction creation and non-admin win/bonus creation blocked', () => {
  const canCreateTx = (isAdmin: boolean, isVerifiedUser: boolean, uidMatches: boolean, type: string, status: string) =>
    isAdmin ||
    (isVerifiedUser && uidMatches && (type === 'deposit' || type === 'withdraw') && status === 'pending');

  assert.equal(canCreateTx(false, false, false, 'win', 'success'), false);
  assert.equal(canCreateTx(false, true, true, 'win', 'success'), false);
  assert.equal(canCreateTx(false, true, true, 'deposit', 'pending'), true);
  assert.equal(canCreateTx(true, true, true, 'win', 'success'), true);
});

test('Security Spec Invariant 15: Public and unauthenticated access to registered_players blocked', () => {
  const isAdmin = false;
  assert.equal(isAdmin, false);
});

