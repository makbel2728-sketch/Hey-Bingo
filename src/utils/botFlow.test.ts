import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TELEGRAM_BOT_USERNAME,
  buildBotProfileReply,
  buildTelegramInviteLink,
  buildTelegramShareUrl,
  collectUsedDepositTxIds,
  detectBotMenuCommand,
  mergeSharedLedger,
  parseBotWithdrawMessage,
} from './botFlow';
import { Transaction } from '../types';

test('detectBotMenuCommand recognizes all screenshot buttons and /start referral codes', () => {
  assert.deepEqual(detectBotMenuCommand('ይጫወቱ 🎲'), { action: 'play' });
  assert.deepEqual(detectBotMenuCommand('ቀሪ ሂሳብ 💰'), { action: 'balance' });
  assert.deepEqual(detectBotMenuCommand('ይመዝገቡ 📄'), { action: 'register' });
  assert.deepEqual(detectBotMenuCommand('ገቢ ለማድረግ 📥'), { action: 'deposit' });
  assert.deepEqual(detectBotMenuCommand('ወጪ ለማድረግ 📤'), { action: 'withdraw' });
  assert.deepEqual(detectBotMenuCommand('ውጪ ለማድረግ 📤'), { action: 'withdraw' });
  assert.deepEqual(detectBotMenuCommand('የማሸነፊያ ህጎች 🏆'), { action: 'rules' });
  assert.deepEqual(detectBotMenuCommand('ፕሮፋይል 👤'), { action: 'profile' });
  assert.deepEqual(detectBotMenuCommand('ለጓደኛ ለመላክ 🔗'), { action: 'invite' });
  assert.deepEqual(detectBotMenuCommand('እርዳታ 📞'), { action: 'support' });
  assert.deepEqual(detectBotMenuCommand('/start ref_abc123'), {
    action: 'start',
    referralCode: 'ref_abc123',
  });
  assert.deepEqual(detectBotMenuCommand('/start ref_55'), {
    action: 'start',
    referralCode: 'ref_55',
  });
  assert.deepEqual(detectBotMenuCommand('/start@heybingo_bot ref_55'), {
    action: 'start',
    referralCode: 'ref_55',
  });
});

test('buildTelegramInviteLink uses heybingo_bot by default and builds valid share URLs', () => {
  assert.equal(DEFAULT_TELEGRAM_BOT_USERNAME, 'heybingo_bot');
  const link = buildTelegramInviteLink('ref_55');
  assert.equal(link, 'https://t.me/heybingo_bot?start=ref_55');
  const sixDigitLink = buildTelegramInviteLink('Hey! Bingo 482913');
  assert.equal(sixDigitLink, 'https://t.me/heybingo_bot?start=hb_482913');
  assert.deepEqual(detectBotMenuCommand('/start hb_482913'), {
    action: 'start',
    referralCode: 'hb_482913',
  });
  const verifiedLink = buildTelegramInviteLink('MAKBEL - 0910961881', 'heybingo_bot', '998877');
  assert.equal(verifiedLink, 'https://t.me/heybingo_bot?start=hb_998877');
  const custom = buildTelegramInviteLink('ref_999111', '@CustomBot');
  assert.equal(custom, 'https://t.me/CustomBot?start=ref_999111');
  const shareUrl = buildTelegramShareUrl(link);
  assert.match(shareUrl, /^https:\/\/t\.me\/share\/url\?/);
  assert.ok(shareUrl.includes(encodeURIComponent(link)));
});

test('collectUsedDepositTxIds & mergeSharedLedger prevent reusing a bot deposit link in Mini App', () => {
  const botTx: Transaction = {
    id: 'dep-bot-1',
    userId: '777',
    type: 'deposit',
    amount: 50,
    timestamp: 'Today, 09:00 AM',
    status: 'success',
    method: 'Telebirr',
    accountNumber: '0910961881',
    screenshotUrl: 'CFT99887766',
  };

  const merged = mergeSharedLedger([], [], [botTx], ['CFT99887766']);
  const used = collectUsedDepositTxIds(merged.usedDepositTxIds, merged.transactions);

  assert.equal(used.has('CFT99887766'), true);
  assert.equal(merged.transactions.length, 1);
  assert.equal(merged.transactions[0].amount, 50);
});

test('parseBotWithdrawMessage parses Telebirr and CBE amounts and accounts cleanly', () => {
  assert.deepEqual(parseBotWithdrawMessage('200'), { amount: 200 });
  assert.deepEqual(parseBotWithdrawMessage('150 +251911223344'), {
    amount: 150,
    method: 'Telebirr',
    accountNumber: '0911223344',
  });
  assert.deepEqual(parseBotWithdrawMessage('300 CBE 1000321337124'), {
    amount: 300,
    method: 'CBE',
    accountNumber: '1000321337124',
  });
  assert.deepEqual(parseBotWithdrawMessage('0930131443'), {
    method: 'Telebirr',
    accountNumber: '0930131443',
  });
});

test('buildBotProfileReply prompts unverified users to share phone and returns full profile with phone & escaped username for verified users', () => {
  const unverifiedPrompt = buildBotProfileReply(
    {
      id: '12345',
      name: 'Makbel',
      username: 'tg_12345',
      phoneVerified: false,
      playWallet: 10,
      mainWallet: 0,
      friendsJoined: 0,
      earnedFromRefs: 0,
    },
    'register'
  );
  assert.match(unverifiedPrompt, /Share Phone/);
  assert.match(unverifiedPrompt, /ስልክዎን ያጋሩ/);

  const verifiedRegister = buildBotProfileReply(
    {
      id: '998877',
      name: 'Makbel Maregu',
      username: 'lij_makbel',
      phone: '0910961881',
      phoneVerified: true,
      playWallet: 150,
      mainWallet: 20,
      friendsJoined: 3,
      earnedFromRefs: 15,
    },
    'register'
  );
  assert.match(verifiedRegister, /በቋሚነት ተመዝግቧል!/);
  assert.match(verifiedRegister, /📛 \*ስም:\* Makbel Maregu/);
  assert.match(verifiedRegister, /🔖 \*Username:\* @lij\\_makbel/);
  assert.match(verifiedRegister, /📱 \*ስልክ ቁጥር:\* 0910961881/);
  assert.match(verifiedRegister, /🆔 \*Telegram ID:\* `998877`/);
  assert.doesNotMatch(verifiedRegister, /150 Birr/);

  const verifiedProfile = buildBotProfileReply(
    {
      id: '998877',
      name: 'Makbel Maregu',
      username: 'lij_makbel',
      phone: '0910961881',
      phoneVerified: true,
      playWallet: 150,
      mainWallet: 20,
      friendsJoined: 3,
      earnedFromRefs: 15,
    },
    'profile'
  );
  assert.match(verifiedProfile, /0910961881/);
  assert.match(verifiedProfile, /@lij\\_makbel/);
  assert.match(verifiedProfile, /998877/);
  assert.match(verifiedProfile, /150 Birr/);
});

