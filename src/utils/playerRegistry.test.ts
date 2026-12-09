import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalTelegramPhone,
  formatVerifiedInviteCode,
  generateHeyBingoInviteCode,
  mergeRegisteredPlayers,
  resolvePlayerInviteCode,
  sortRegisteredPlayers,
  buildPlayersCsv,
} from './playerRegistry';
import { UserProfile } from '../types';

function makePlayer(overrides: Partial<UserProfile>): UserProfile {
  return {
    id: '10001',
    name: 'Test User',
    username: 'testuser',
    mainWallet: 0,
    playWallet: 10,
    friendsJoined: 0,
    earnedFromRefs: 0,
    inviteCode: 'ref_10001',
    avatar: 'T',
    ...overrides,
  };
}

test('canonicalTelegramPhone normalizes Ethiopian Telegram contacts cleanly', () => {
  assert.equal(canonicalTelegramPhone('+251910961881'), '0910961881');
  assert.equal(canonicalTelegramPhone('251930131443'), '0930131443');
  assert.equal(canonicalTelegramPhone('0911223344'), '0911223344');
  assert.equal(canonicalTelegramPhone('00251911223344'), '0911223344');
  assert.equal(canonicalTelegramPhone('+14155551234'), '+14155551234');
});

test('mergeRegisteredPlayers preserves verified phone and bot start across containers', () => {
  const containerA = {
    '777': makePlayer({
      id: '777',
      name: 'Abebe Bikila',
      username: 'abebe',
      botStarted: true,
      registeredAt: '12/5/2026 08:00 AM',
      registeredAtMs: 1000,
      phoneVerified: false,
    }),
  };

  const containerB = {
    '777': makePlayer({
      id: '777',
      name: 'Abebe Bikila',
      username: 'abebe',
      phone: '+251911223344',
      phoneVerified: true,
      phoneSharedAt: '12/5/2026 08:01 AM',
      phoneSharedAtMs: 2000,
      registeredAt: '12/5/2026 08:01 AM',
      registeredAtMs: 2000,
    }),
    '888': makePlayer({
      id: '888',
      name: 'Sara',
      username: 'sara_tg',
      botStarted: true,
      registeredAt: '12/5/2026 08:05 AM',
      registeredAtMs: 3000,
    }),
  };

  const merged = mergeRegisteredPlayers(containerA, containerB);
  assert.equal(merged['777'].phone, '0911223344');
  assert.equal(merged['777'].phoneVerified, true);
  assert.equal(merged['777'].botStarted, true);
  assert.equal(merged['777'].registeredAtMs, 1000);
  assert.equal(merged['888'].name, 'Sara');
});

test('sortRegisteredPlayers places verified players first and newest activity at top', () => {
  const pOldVerified = makePlayer({ id: '1', phone: '0911111111', phoneVerified: true, phoneSharedAtMs: 100 });
  const pNewVerified = makePlayer({ id: '2', phone: '0922222222', phoneVerified: true, phoneSharedAtMs: 500 });
  const pBotStarted = makePlayer({ id: '3', phoneVerified: false, botStarted: true, registeredAtMs: 900 });

  const sorted = sortRegisteredPlayers([pOldVerified, pBotStarted, pNewVerified]);
  assert.deepEqual(
    sorted.map((p) => p.id),
    ['2', '1', '3']
  );

  const csv = buildPlayersCsv(sorted);
  assert.ok(csv.includes('Telegram Name,Username,Phone Number'));
  assert.ok(csv.includes('0922222222'));
  assert.ok(csv.includes('Bot Started'));
});

test('mergeRegisteredPlayers picks newer updatedAtMs wallet balance across Bot and Mini App containers', () => {
  const staleMiniApp = {
    '999': makePlayer({
      id: '999',
      phone: '0911223344',
      phoneVerified: true,
      registeredAtMs: 1000,
      phoneSharedAtMs: 2000,
      playWallet: 10,
      updatedAtMs: 2500,
    }),
  };
  const updatedBot = {
    '999': makePlayer({
      id: '999',
      phone: '0911223344',
      phoneVerified: true,
      registeredAtMs: 1000,
      phoneSharedAtMs: 2000,
      playWallet: 210,
      friendsJoined: 2,
      earnedFromRefs: 10,
      updatedAtMs: 5000,
    }),
  };

  const merged = mergeRegisteredPlayers(staleMiniApp, updatedBot);
  assert.equal(merged['999'].playWallet, 210);
  assert.equal(merged['999'].friendsJoined, 2);
  assert.equal(merged['999'].earnedFromRefs, 10);
});

test('mergeRegisteredPlayers keeps first verified phone permanently locked even if remote update is unverified or newer', () => {
  const firstVerified = {
    '555': makePlayer({
      id: '555',
      phone: '0911223344',
      phoneVerified: true,
      phoneSharedAtMs: 1000,
      updatedAtMs: 1000,
      playWallet: 10,
    }),
  };
  const laterUnverified = {
    '555': makePlayer({
      id: '555',
      phone: undefined,
      phoneVerified: false,
      updatedAtMs: 9000,
      playWallet: 50,
    }),
  };
  const mergedUnverified = mergeRegisteredPlayers(firstVerified, laterUnverified);
  assert.equal(mergedUnverified['555'].phone, '0911223344');
  assert.equal(mergedUnverified['555'].phoneVerified, true);
  assert.equal(mergedUnverified['555'].playWallet, 50);

  const laterDifferentPhone = {
    '555': makePlayer({
      id: '555',
      phone: '0922334455',
      phoneVerified: true,
      phoneSharedAtMs: 5000,
      updatedAtMs: 5000,
    }),
  };
  const mergedDifferent = mergeRegisteredPlayers(firstVerified, laterDifferentPhone);
  assert.equal(mergedDifferent['555'].phone, '0911223344');
  assert.equal(mergedDifferent['555'].phoneVerified, true);
});

test('inviteCode generates Hey! Bingo + 6 digits initially and switches to name + phone on verification', () => {
  const unverified = resolvePlayerInviteCode({
    id: '10001',
    name: 'Dawit',
    phoneVerified: false,
    inviteCode: 'ref_55',
  });
  assert.match(unverified, /^Hey! Bingo \d{6}$/);

  const randomCode = generateHeyBingoInviteCode();
  assert.match(randomCode, /^Hey! Bingo \d{6}$/);

  const verified = resolvePlayerInviteCode({
    id: '10001',
    name: 'Dawit Bekele',
    phone: '+251911223344',
    phoneVerified: true,
    inviteCode: unverified,
  });
  assert.equal(verified, 'Dawit Bekele - 0911223344');
  assert.equal(formatVerifiedInviteCode('MAKBEL', '0910961881'), 'MAKBEL - 0910961881');

  const merged = mergeRegisteredPlayers(
    {
      '10001': makePlayer({
        id: '10001',
        name: 'Dawit Bekele',
        phoneVerified: false,
        inviteCode: unverified,
      }),
    },
    {
      '10001': makePlayer({
        id: '10001',
        name: 'Dawit Bekele',
        phone: '+251911223344',
        phoneVerified: true,
        phoneSharedAtMs: 2000,
      }),
    }
  );
  assert.equal(merged['10001'].inviteCode, 'Dawit Bekele - 0911223344');
});
