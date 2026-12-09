import test from 'node:test';
import assert from 'node:assert/strict';
import { PlatformState } from '../types';
import {
  DEPOSIT_ACCOUNTS,
  OWNER_PHONE,
  normalizeEthiopianPhone,
  isOwnerPhone,
  isOwnerUsername,
  isOwnerIdentity,
  validateDepositInput,
  validateWithdrawInput,
  validateTransferInput,
  createDepositTransaction,
  createWithdrawalTransaction,
  resolvePendingTransaction,
} from './paymentRules';

const SAMPLE_SCREENSHOT =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makeInitialState(playWallet = 100): PlatformState {
  return {
    user: {
      id: '251910961881',
      name: 'MAKBEL',
      username: 'makbel',
      mainWallet: 0,
      playWallet,
      friendsJoined: 1,
      earnedFromRefs: 5,
      inviteCode: 'ref_55',
      avatar: 'M',
    },
    transactions: [],
    leaderboard: [],
  };
}

test('deposit accounts match requested Telebirr and CBE numbers and name', () => {
  assert.equal(DEPOSIT_ACCOUNTS.Telebirr.accountNumber, '0910961881');
  assert.equal(DEPOSIT_ACCOUNTS.Telebirr.fullName, 'Makbel Maregu Mengstie');
  assert.equal(DEPOSIT_ACCOUNTS.CBE.accountNumber, '1000321337124');
  assert.equal(DEPOSIT_ACCOUNTS.CBE.fullName, 'Makbel Maregu');
});

test('deposit validation rejects <10 Birr, non-Telebirr, and missing transaction ID', () => {
  assert.equal(
    validateDepositInput({
      amount: 9,
      method: 'Telebirr',
      transactionId: 'TX123456',
    }).valid,
    false
  );
  assert.equal(
    validateDepositInput({
      amount: 50,
      method: 'CBE',
      transactionId: 'TX123456',
    }).valid,
    false
  );
  assert.equal(
    validateDepositInput({
      amount: 50,
      method: 'Telebirr',
      transactionId: '123',
    }).valid,
    false
  );
  assert.equal(
    validateDepositInput({
      amount: 10,
      method: 'Telebirr',
      transactionId: 'ETX98765432',
    }).valid,
    true
  );
});

test('deposit stays pending until admin approves, and rejection does not credit wallet', () => {
  let state = makeInitialState(10);
  state = createDepositTransaction(state, {
    id: 'dep-1',
    amount: 50,
    method: 'Telebirr',
    transactionId: 'ETX98765432',
    timestamp: 'Now',
  });
  assert.equal(state.user.playWallet, 10);
  assert.equal(state.transactions[0].status, 'pending');

  const approved = resolvePendingTransaction(state, 'dep-1', 'approve');
  assert.equal(approved.ok, true);
  if (approved.ok) {
    assert.equal(approved.state.user.mainWallet, 0);
    assert.equal(approved.state.user.playWallet, 60);
    assert.equal(approved.state.transactions[0].status, 'success');

    // Cannot approve twice
    const doubleApprove = resolvePendingTransaction(
      approved.state,
      'dep-1',
      'approve'
    );
    assert.equal(doubleApprove.ok, false);
  }

  const rejected = resolvePendingTransaction(state, 'dep-1', 'reject');
  assert.equal(rejected.ok, true);
  if (rejected.ok) {
    assert.equal(rejected.state.user.playWallet, 10);
    assert.equal(rejected.state.transactions[0].status, 'failed');
  }
});

test('withdrawal requires minimum 100 Birr, deducts wallet immediately, and refunds back on admin rejection', () => {
  const initial = makeInitialState(150);
  assert.equal(
    validateWithdrawInput({
      amount: 99,
      method: 'Telebirr',
      accountNumber: '0910961881',
      playWallet: 150,
    }).valid,
    false
  );
  assert.equal(
    validateWithdrawInput({
      amount: 160,
      method: 'Telebirr',
      accountNumber: '0910961881',
      playWallet: 150,
    }).valid,
    false
  );
  assert.equal(
    validateWithdrawInput({
      amount: 100,
      method: 'Chapa',
      accountNumber: '0910961881',
      playWallet: 150,
    }).valid,
    false
  );
  assert.equal(
    validateWithdrawInput({
      amount: 100,
      method: 'Telebirr',
      accountNumber: '0910961881',
      playWallet: 150,
    }).valid,
    true
  );

  const afterReq = createWithdrawalTransaction(initial, {
    id: 'wd-1',
    amount: 100,
    method: 'CBE',
    accountNumber: '1000321337124',
    timestamp: 'Now',
  });
  assert.equal(afterReq.user.playWallet, 50);
  assert.equal(afterReq.transactions[0].status, 'pending');

  // If rejected by admin, 100 Birr returns to playWallet
  const rejected = resolvePendingTransaction(afterReq, 'wd-1', 'reject');
  assert.equal(rejected.ok, true);
  if (rejected.ok) {
    assert.equal(rejected.state.user.playWallet, 150);
    assert.equal(rejected.state.transactions[0].status, 'failed');
  }

  // If approved by admin, wallet stays at 50
  const approved = resolvePendingTransaction(afterReq, 'wd-1', 'approve');
  assert.equal(approved.ok, true);
  if (approved.ok) {
    assert.equal(approved.state.user.playWallet, 50);
    assert.equal(approved.state.transactions[0].status, 'success');
  }
});

test('owner phone normalization and transfer validation enforce limits and phone formats', () => {
  assert.equal(normalizeEthiopianPhone('+251910961881'), OWNER_PHONE);
  assert.equal(normalizeEthiopianPhone('251910961881'), OWNER_PHONE);
  assert.equal(normalizeEthiopianPhone('0910 96 18 81'), OWNER_PHONE);
  assert.equal(normalizeEthiopianPhone('910961881'), OWNER_PHONE);
  assert.equal(isOwnerPhone('+251910961881'), true);
  assert.equal(isOwnerPhone('0911223344'), false);

  assert.equal(
    validateTransferInput({
      senderPhone: '0910961881',
      toPhone: '+251910961881',
      amount: 50,
      playWallet: 1000,
    }).valid,
    false
  );
  assert.equal(
    validateTransferInput({
      senderPhone: '0910961881',
      toPhone: '0911223344',
      amount: 3,
      playWallet: 1000,
    }).valid,
    false
  );
  assert.equal(
    validateTransferInput({
      senderPhone: '0910961881',
      toPhone: '0911223344',
      amount: 5500,
      playWallet: 10000,
    }).valid,
    false
  );
  assert.equal(
    validateTransferInput({
      senderPhone: '0910961881',
      toPhone: '0911223344',
      amount: 200,
      playWallet: 100,
    }).valid,
    false
  );
  const okRes = validateTransferInput({
    senderPhone: '0910961881',
    toPhone: '+251911223344',
    amount: 50,
    playWallet: 1000,
  });
  assert.equal(okRes.valid, true);
  if (okRes.valid) {
    assert.equal(okRes.normalizedToPhone, '0911223344');
  }
});

test('isOwnerUsername and isOwnerIdentity recognize 0910961881 and @lij_makbel', () => {
  assert.equal(isOwnerUsername('@lij_makbel'), true);
  assert.equal(isOwnerUsername('LIJ_MAKBEL'), true);
  assert.equal(isOwnerUsername('makbel'), true);
  assert.equal(isOwnerUsername('random_user'), false);

  assert.equal(isOwnerIdentity({ username: 'lij_makbel' }), true);
  assert.equal(isOwnerIdentity({ phone: '+251910961881' }), true);
  assert.equal(isOwnerIdentity({ phone: '0911223344', username: 'other' }), false);
});
