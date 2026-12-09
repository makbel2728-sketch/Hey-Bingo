import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'os';
import path from 'path';
import { createApiApp } from '../../serverApp';
import { evaluateBingoClaim } from './bingoRules';

function signTelegramInitData(
  user: { id: number; first_name: string; last_name?: string; username?: string },
  botToken: string,
  authDateSec: number = Math.floor(Date.now() / 1000)
): string {
  const fields: Record<string, string> = {
    auth_date: String(authDateSec),
    query_id: `AAHdF6IQAAAAAN0XohD_${user.id}`,
    user: JSON.stringify(user),
  };
  const dataCheckString = Object.entries(fields)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  const params = new URLSearchParams(fields);
  params.set('hash', hash);
  return params.toString();
}

async function apiJson<T = any>(
  baseUrl: string,
  route: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    method: options?.method || 'GET',
    headers: {
      ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options?.headers || {}),
    },
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

test('Security & 3-User Concurrent End-to-End Suite', async (t) => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevDataDir = process.env.SHEGA_DATA_DIR;
  const prevBotToken = process.env.TELEGRAM_BOT_TOKEN;
  const prevSessionSecret = process.env.SESSION_SECRET;
  const realDateNow = Date.now;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heybingo-e2e-'));
  const TEST_BOT_TOKEN = '987654321:E2E_TEST_BOT_TOKEN_SECRET';

  process.env.NODE_ENV = 'test';
  process.env.SHEGA_DATA_DIR = tempDir;
  process.env.TELEGRAM_BOT_TOKEN = TEST_BOT_TOKEN;
  process.env.SESSION_SECRET = 'e2e-test-session-secret-0123456789abcdef';

  let mockNow = 1_780_000_020_000;
  Date.now = () => mockNow;

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    Date.now = realDateNow;
    process.env.NODE_ENV = prevNodeEnv;
    if (prevDataDir === undefined) delete process.env.SHEGA_DATA_DIR;
    else process.env.SHEGA_DATA_DIR = prevDataDir;
    if (prevBotToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = prevBotToken;
    if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSessionSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const p1Init = signTelegramInitData(
    { id: 100001, first_name: 'Abebe', last_name: 'Bikila', username: 'abebe_tg' },
    TEST_BOT_TOKEN,
    Math.floor(mockNow / 1000)
  );
  const p2Init = signTelegramInitData(
    { id: 100002, first_name: 'Tigist', last_name: 'Mekonnen', username: 'tigist_tg' },
    TEST_BOT_TOKEN,
    Math.floor(mockNow / 1000)
  );
  const p3Init = signTelegramInitData(
    { id: 100003, first_name: 'Dawit', last_name: 'Kebede', username: 'dawit_tg' },
    TEST_BOT_TOKEN,
    Math.floor(mockNow / 1000)
  );

  // 1. Auth & Owner Wallet Isolation PoCs
  const anonState = await apiJson(baseUrl, '/api/state');
  assert.equal(anonState.status, 200);
  assert.equal(anonState.data.authenticated, false);
  assert.equal(anonState.data.user.playWallet, 0);
  assert.equal(anonState.data.walletToken, undefined);

  const tamperedInit = p1Init.replace('Abebe', 'Hacker');
  const forgedState = await apiJson(baseUrl, '/api/state', {
    headers: { 'x-telegram-init-data': tamperedInit },
  });
  assert.equal(forgedState.status, 401);

  const unauthSelect = await apiJson(baseUrl, '/api/rooms/room-10/select', {
    method: 'POST',
    body: { cartelaNumber: 12 },
  });
  assert.equal(unauthSelect.status, 401);

  const unauthWin = await apiJson(baseUrl, '/api/game/win', {
    method: 'POST',
    body: { prize: 5000, roomName: 'Fake Room' },
  });
  assert.equal(unauthWin.status, 401);

  // Initialize 3 distinct Telegram player sessions concurrently
  const [s1, s2, s3] = await Promise.all([
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p1Init } }),
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p2Init } }),
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p3Init } }),
  ]);
  assert.equal(s1.status, 200);
  assert.equal(s2.status, 200);
  assert.equal(s3.status, 200);
  assert.equal(s1.data.user.playWallet, 10);
  assert.equal(s2.data.user.playWallet, 10);
  assert.equal(s3.data.user.playWallet, 10);

  // Privilege & Balance Fraud PoCs on an authenticated player
  const unstakedWinAttempt = await apiJson(baseUrl, '/api/game/win', {
    method: 'POST',
    headers: { 'x-telegram-init-data': p1Init },
    body: { prize: 5000, roomName: 'Stake 10 Birr' },
  });
  assert.equal(unstakedWinAttempt.status, 403);

  const ownerPhoneHijackAttempt = await apiJson(baseUrl, '/api/telegram/register-phone', {
    method: 'POST',
    headers: { 'x-telegram-init-data': p1Init },
    body: { phone: '0910961881' },
  });
  assert.equal(ownerPhoneHijackAttempt.status, 403);

  // 2. Concurrent 3-User Cartela Selection + Contention Race Test
  const roomInit = await apiJson(baseUrl, '/api/rooms/room-10', {
    headers: { 'x-telegram-init-data': p1Init },
  });
  assert.equal(roomInit.status, 200);
  assert.equal(roomInit.data.phase, 'selecting');

  const [pickP1, pickP2Collide, pickP3] = await Promise.all([
    apiJson(baseUrl, '/api/rooms/room-10/select', {
      method: 'POST',
      headers: { 'x-telegram-init-data': p1Init },
      body: { cartelaNumber: 12 },
    }),
    apiJson(baseUrl, '/api/rooms/room-10/select', {
      method: 'POST',
      headers: { 'x-telegram-init-data': p2Init },
      body: { cartelaNumber: 12 },
    }),
    apiJson(baseUrl, '/api/rooms/room-10/select', {
      method: 'POST',
      headers: { 'x-telegram-init-data': p3Init },
      body: { cartelaNumber: 34 },
    }),
  ]);

  // Exactly one of P1 or P2 must hold #12, the other gets 409 Conflict; P3 holds #34
  assert.equal(pickP3.status, 200);
  const statuses = [pickP1.status, pickP2Collide.status].sort();
  assert.deepEqual(statuses, [200, 409]);

  const loserInit = pickP1.status === 409 ? p1Init : p2Init;
  const p1Cartela = pickP1.status === 200 ? 12 : 56;
  const p2Cartela = pickP2Collide.status === 200 ? 12 : 56;

  const retryPick = await apiJson(baseUrl, '/api/rooms/room-10/select', {
    method: 'POST',
    headers: { 'x-telegram-init-data': loserInit },
    body: { cartelaNumber: 56 },
  });
  assert.equal(retryPick.status, 200);
  assert.equal(retryPick.data.playersCount, 3);
  assert.equal(retryPick.data.pot, 30);

  // Over-budget 2nd cartela blocked while balance is 10 Birr
  const overBudgetPick = await apiJson(baseUrl, '/api/rooms/room-10/select', {
    method: 'POST',
    headers: { 'x-telegram-init-data': p1Init },
    body: { cartelaNumber: 77 },
  });
  assert.equal(overBudgetPick.status, 400);

  // 3. Transition to Playing + Atomic Stake Deduction + Ball Calling
  mockNow += 31_000;
  const playingStart = await apiJson(baseUrl, '/api/rooms/room-10', {
    headers: { 'x-telegram-init-data': p1Init },
  });
  assert.equal(playingStart.status, 200);
  assert.equal(playingStart.data.phase, 'playing');
  assert.equal(playingStart.data.pot, 30);
  assert.equal(playingStart.data.calledNumbers.length, 1);

  // Verify premature BINGO claim is rejected cleanly
  const prematureClaim = await apiJson(baseUrl, '/api/rooms/room-10/claim-win', {
    method: 'POST',
    headers: { 'x-telegram-init-data': p1Init },
    body: { cartelaNumber: p1Cartela },
  });
  assert.equal(prematureClaim.status, 400);
  assert.equal(prematureClaim.data.notClosed, true);

  // Verify each of the 3 accounts had 10 Birr stake deducted exactly once (balance 0)
  const [afterStake1, afterStake2, afterStake3] = await Promise.all([
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p1Init } }),
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p2Init } }),
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p3Init } }),
  ]);
  assert.equal(afterStake1.data.user.playWallet, 0);
  assert.equal(afterStake2.data.user.playWallet, 0);
  assert.equal(afterStake3.data.user.playWallet, 0);

  // Step game ticks until BOTH P1 and P2 close at least one line (deterministically before 75 balls)
  let latestRoom = playingStart.data;
  for (let step = 0; step < 75; step++) {
    mockNow += 3_000;
    const polled = await apiJson(baseUrl, '/api/rooms/room-10', {
      headers: { 'x-telegram-init-data': p1Init },
    });
    assert.equal(polled.status, 200);
    latestRoom = polled.data;
    const p1Eval = evaluateBingoClaim({
      playerCartelas: [p1Cartela],
      calledNumbers: latestRoom.calledNumbers,
      targetCartela: p1Cartela,
    });
    const p2Eval = evaluateBingoClaim({
      playerCartelas: [p2Cartela],
      calledNumbers: latestRoom.calledNumbers,
      targetCartela: p2Cartela,
    });
    if (p1Eval.status === 'won' && p2Eval.status === 'won') {
      break;
    }
  }
  assert.equal(latestRoom.phase, 'playing');

  // 4. Simultaneous Concurrent Co-Winner BINGO! Claim & Atomic Payout Settlement
  const [claimP1, claimP2] = await Promise.all([
    apiJson(baseUrl, '/api/rooms/room-10/claim-win', {
      method: 'POST',
      headers: { 'x-telegram-init-data': p1Init },
      body: { cartelaNumber: p1Cartela },
    }),
    apiJson(baseUrl, '/api/rooms/room-10/claim-win', {
      method: 'POST',
      headers: { 'x-telegram-init-data': p2Init },
      body: { cartelaNumber: p2Cartela },
    }),
  ]);
  assert.equal(claimP1.status, 200);
  assert.equal(claimP2.status, 200);

  // Duplicate claim by P1 must be rejected without double-crediting
  const duplicateClaim = await apiJson(baseUrl, '/api/rooms/room-10/claim-win', {
    method: 'POST',
    headers: { 'x-telegram-init-data': p1Init },
    body: { cartelaNumber: p1Cartela },
  });
  assert.equal(duplicateClaim.status, 409);

  // Final balance & leaderboard check: 30 Birr pot split atomically 15 / 15 / 0
  const [final1, final2, final3] = await Promise.all([
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p1Init } }),
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p2Init } }),
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': p3Init } }),
  ]);

  assert.equal(final1.data.user.playWallet, 15);
  assert.equal(final2.data.user.playWallet, 15);
  assert.equal(final3.data.user.playWallet, 0);

  const abebeLb = final1.data.leaderboard.find((u: { name: string }) => u.name === 'Abebe Bikila');
  const tigistLb = final1.data.leaderboard.find((u: { name: string }) => u.name === 'Tigist Mekonnen');
  assert.equal(abebeLb?.wonAmount, 15);
  assert.equal(tigistLb?.wonAmount, 15);
});

test('Telegram Bot registration permanently verifies phone & name in Mini App and locks Transfer From phone', async (t) => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevDataDir = process.env.SHEGA_DATA_DIR;
  const prevBotToken = process.env.TELEGRAM_BOT_TOKEN;
  const prevSessionSecret = process.env.SESSION_SECRET;
  const prevWebAppUrl = process.env.WEBAPP_URL;
  const realDateNow = Date.now;
  const realFetch = globalThis.fetch;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heybingo-bot-verify-'));
  const TEST_BOT_TOKEN = '987654321:BOT_VERIFY_TEST_TOKEN';

  process.env.NODE_ENV = 'test';
  process.env.SHEGA_DATA_DIR = tempDir;
  process.env.TELEGRAM_BOT_TOKEN = TEST_BOT_TOKEN;
  process.env.SESSION_SECRET = 'bot-verify-session-secret-0123456789abcdef';
  process.env.WEBAPP_URL = 'https://heybingo.example.vercel.app';
  process.env.ADMIN_PASSCODE = 'test-admin-secret-pass';

  let mockNow = 1_780_100_000_000;
  Date.now = () => mockNow;

  const botSentPayloads: Array<{ url: string; body: Record<string, any> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://api.telegram.org/')) {
      const parsedBody =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, any>) : {};
      botSentPayloads.push({ url, body: parsedBody });
      return new Response(JSON.stringify({ ok: true, result: { message_id: botSentPayloads.length } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('transactioninfo.ethiotelecom.et/receipt/')) {
      const receiptJson = JSON.stringify({
        creditedPartyName: 'MAKBEL MAREGU MENGSTIE',
        creditedPartyAccount: '0910961881',
        transactionStatus: 'Completed',
        settledAmount: 250,
      });
      return new Response(receiptJson, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return realFetch(input as any, init);
  }) as typeof fetch;

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    globalThis.fetch = realFetch;
    Date.now = realDateNow;
    process.env.NODE_ENV = prevNodeEnv;
    delete process.env.ADMIN_PASSCODE;
    if (prevDataDir === undefined) delete process.env.SHEGA_DATA_DIR;
    else process.env.SHEGA_DATA_DIR = prevDataDir;
    if (prevBotToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = prevBotToken;
    if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSessionSecret;
    if (prevWebAppUrl === undefined) delete process.env.WEBAPP_URL;
    else process.env.WEBAPP_URL = prevWebAppUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // 1. User starts the bot (/start) without phone shared yet
  const webhookStart = await apiJson(baseUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 200001 },
        from: {
          id: 200001,
          first_name: 'Kebede',
          last_name: 'Tadesse',
          username: 'kebede_tg',
        },
        text: '/start',
      },
    },
  });
  assert.equal(webhookStart.status, 200);
  assert.equal(webhookStart.data.ok, true);

  // 2. User shares contact phone in Telegram Bot -> permanently registers phone & name and sends web_app ይጫወቱ button
  mockNow += 5_000;
  const webhookContact = await apiJson(baseUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 200001 },
        from: {
          id: 200001,
          first_name: 'Kebede',
          last_name: 'Tadesse',
          username: 'kebede_tg',
        },
        contact: {
          phone_number: '+251911223344',
          user_id: 200001,
          first_name: 'Kebede',
          last_name: 'Tadesse',
        },
      },
    },
  });
  assert.equal(webhookContact.status, 200);
  assert.equal(webhookContact.data.ok, true);

  const lastBotMsg = botSentPayloads[botSentPayloads.length - 1]?.body;
  assert.ok(lastBotMsg);
  const playBtn = lastBotMsg.reply_markup?.keyboard?.[0]?.[0];
  assert.equal(playBtn?.text, 'ይጫወቱ 🎲');
  assert.ok(typeof playBtn?.web_app?.url === 'string' && playBtn.web_app.url.includes('heybingo.example.vercel.app'));

  // 3. User opens Mini App via ይጫወቱ (verified initData) -> phone & Telegram name must be permanently verified
  mockNow += 5_000;
  const user1Init = signTelegramInitData(
    { id: 200001, first_name: 'Kebede', last_name: 'Tadesse', username: 'kebede_tg' },
    TEST_BOT_TOKEN,
    Math.floor(mockNow / 1000)
  );
  const miniAppState = await apiJson(baseUrl, '/api/state', {
    headers: { 'x-telegram-init-data': user1Init },
  });
  assert.equal(miniAppState.status, 200);
  assert.ok(typeof miniAppState.data.walletToken === 'string' && miniAppState.data.walletToken.length > 0);
  assert.equal(miniAppState.data.user.phone, '0911223344');
  assert.equal(miniAppState.data.user.phoneVerified, true);
  assert.equal(miniAppState.data.user.name, 'Kebede Tadesse');
  assert.equal(miniAppState.data.user.username, 'kebede_tg');
  assert.ok(typeof miniAppState.data.user.updatedAtMs === 'number' && miniAppState.data.user.updatedAtMs > 0);

  // Even if a subsequent initData carries empty/fallback name, permanent verified name & phone stay intact
  const fallbackNameInit = signTelegramInitData(
    { id: 200001, first_name: 'Player' },
    TEST_BOT_TOKEN,
    Math.floor(mockNow / 1000)
  );
  const miniAppFallbackCheck = await apiJson(baseUrl, '/api/state', {
    headers: { 'x-telegram-init-data': fallbackNameInit },
  });
  assert.equal(miniAppFallbackCheck.status, 200);
  assert.equal(miniAppFallbackCheck.data.user.name, 'Kebede Tadesse');
  assert.equal(miniAppFallbackCheck.data.user.phone, '0911223344');
  assert.equal(miniAppFallbackCheck.data.user.phoneVerified, true);

  // 4. Register User #2 via bot contact so we can test Transfer From enforcement
  await apiJson(baseUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 200002 },
        from: {
          id: 200002,
          first_name: 'Hanna',
          last_name: 'Alemu',
          username: 'hanna_tg',
        },
        contact: {
          phone_number: '0922334455',
          user_id: 200002,
          first_name: 'Hanna',
          last_name: 'Alemu',
        },
      },
    },
  });

  // Spoofed/modified From phone number in Transfer must be rejected with 403
  const spoofedTransfer = await apiJson(baseUrl, '/api/transfer', {
    method: 'POST',
    headers: { 'x-telegram-init-data': user1Init },
    body: {
      fromPhone: '0999887766',
      toPhone: '0922334455',
      amount: 5,
    },
  });
  assert.equal(spoofedTransfer.status, 403);

  // Valid transfer using profile's verified phone succeeds atomically
  const validTransfer = await apiJson(baseUrl, '/api/transfer', {
    method: 'POST',
    headers: { 'x-telegram-init-data': user1Init },
    body: {
      fromPhone: '0911223344',
      toPhone: '0922334455',
      amount: 5,
    },
  });
  assert.equal(validTransfer.status, 200);
  assert.equal(validTransfer.data.user.playWallet, 5);
  assert.equal(validTransfer.data.user.phone, '0911223344');
  assert.equal(validTransfer.data.user.phoneVerified, true);

  const user2Init = signTelegramInitData(
    { id: 200002, first_name: 'Hanna', last_name: 'Alemu', username: 'hanna_tg' },
    TEST_BOT_TOKEN,
    Math.floor(mockNow / 1000)
  );
  const user2State = await apiJson(baseUrl, '/api/state', {
    headers: { 'x-telegram-init-data': user2Init },
  });
  assert.equal(user2State.status, 200);
  assert.equal(user2State.data.user.playWallet, 15);
  assert.equal(user2State.data.user.name, 'Hanna Alemu');
  assert.equal(user2State.data.user.phone, '0922334455');
  assert.equal(user2State.data.user.phoneVerified, true);

  // 5. Test 'እርዳታ 📞' command returns simplified '@lij_makbel' response
  const supportWebhook = await apiJson(baseUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 200001 },
        from: { id: 200001, first_name: 'Kebede' },
        text: 'እርዳታ 📞',
      },
    },
  });
  assert.equal(supportWebhook.status, 200);
  const supportMsg = botSentPayloads[botSentPayloads.length - 1]?.body;
  assert.ok(supportMsg);
  assert.ok(supportMsg.text.includes('@lij_makbel'));
  assert.equal(supportMsg.text.includes('0910961881'), false);
  assert.equal(supportMsg.text.includes('Makbel Maregu Mengstie'), false);

  // Verify default reply keyboard has corrected 'ወጪ ለማድረግ 📤' button
  const keyboardRows = supportMsg.reply_markup?.keyboard || [];
  const hasWechiBtn = keyboardRows.some((row: Array<{ text: string }>) =>
    row.some((btn) => btn.text === 'ወጪ ለማድረግ 📤')
  );
  assert.equal(hasWechiBtn, true);

  // 6. Test 'ወጪ ለማድረግ 📤' menu button triggers withdraw flow
  const withdrawWebhook = await apiJson(baseUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 200001 },
        from: { id: 200001, first_name: 'Kebede' },
        text: 'ወጪ ለማድረግ 📤',
      },
    },
  });
  assert.equal(withdrawWebhook.status, 200);
  const withdrawMsg = botSentPayloads[botSentPayloads.length - 1]?.body;
  assert.ok(withdrawMsg);
  assert.ok(withdrawMsg.text.includes('ወጪ') || withdrawMsg.text.includes('Withdraw'));

  // 7. Register Owner admin in the Bot (/start as @lij_makbel)
  await apiJson(baseUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 999000 },
        from: { id: 999000, first_name: 'Makbel', username: 'lij_makbel' },
        text: '/start',
      },
    },
  });

  // Credit user 1 with 250 Birr deposit so they can withdraw 100 Birr
  const depRes = await apiJson(baseUrl, '/api/deposit', {
    method: 'POST',
    headers: { 'x-telegram-init-data': user1Init },
    body: {
      amount: 250,
      method: 'Telebirr',
      transactionId: 'DB99RECEIPT250',
    },
  });
  assert.equal(depRes.status, 201);
  assert.equal(depRes.data.autoApproved, true);

  // Admin logs in to get adminAuthToken
  const adminLogin = await apiJson(baseUrl, '/api/admin/login', {
    method: 'POST',
    body: { password: 'test-admin-secret-pass' },
  });
  assert.equal(adminLogin.status, 200);
  const adminAuthToken = adminLogin.data.token;
  assert.ok(adminAuthToken);

  // 8. User 1 submits withdrawal with Full Name in Mini App
  const clearPayloadsIndex = botSentPayloads.length;
  const withdrawRes = await apiJson(baseUrl, '/api/withdraw', {
    method: 'POST',
    headers: { 'x-telegram-init-data': user1Init },
    body: {
      amount: 100,
      method: 'Telebirr',
      accountNumber: '0911223344',
      fullName: 'Kebede Tadesse Account',
    },
  });
  assert.equal(withdrawRes.status, 201);
  const createdTx = withdrawRes.data.transactions.find((t: any) => t.type === 'withdraw' && t.status === 'pending');
  assert.ok(createdTx);
  assert.equal(createdTx.accountName, 'Kebede Tadesse Account');

  // Verify Admin received Telegram alert with Full Name & inline buttons
  const adminNotif = botSentPayloads.slice(clearPayloadsIndex).find((p) => String(p.body.chat_id) === '999000');
  assert.ok(adminNotif, 'Admin should receive notification in Telegram');
  assert.ok(adminNotif.body.text.includes('Kebede Tadesse Account'));
  assert.ok(adminNotif.body.text.includes('0911223344'));
  assert.ok(adminNotif.body.reply_markup?.inline_keyboard?.length > 0);

  // Verify Player received Telegram Pending alert on their bot
  const playerPendingNotif = botSentPayloads.slice(clearPayloadsIndex).find((p) => String(p.body.chat_id) === '200001');
  assert.ok(playerPendingNotif, 'Player should receive Pending notification on bot');
  assert.ok(playerPendingNotif.body.text.includes('Pending') || playerPendingNotif.body.text.includes('በመጠባበቅ ላይ'));
  assert.ok(playerPendingNotif.body.text.includes('100'));

  // 9. Admin resolves the withdrawal in Mini App Admin
  const resolveIndex = botSentPayloads.length;
  const resolveRes = await apiJson(baseUrl, `/api/admin/transactions/${createdTx.id}/resolve`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminAuthToken}`,
    },
    body: { decision: 'approve' },
  });
  assert.equal(resolveRes.status, 200);

  // Verify Player received Approved notification on their bot
  const playerApprovedNotif = botSentPayloads.slice(resolveIndex).find((p) => String(p.body.chat_id) === '200001');
  assert.ok(playerApprovedNotif, 'Player should receive Approved notification on bot');
  assert.ok(playerApprovedNotif.body.text.includes('ጸድቋል') || playerApprovedNotif.body.text.includes('Approved'));
  assert.ok(playerApprovedNotif.body.text.includes('100'));

  // 10. Admin tries to approve the SAME transaction again via Telegram Bot callback_query
  let answeredAlertText = '';
  const duplicateCallback = await apiJson(baseUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      callback_query: {
        id: 'cb_dup_123',
        from: { id: 999000, username: 'lij_makbel' },
        message: { chat: { id: 999000 }, message_id: 777, text: adminNotif.body.text },
        data: `adm_app:${createdTx.id}`,
      },
    },
  });
  assert.equal(duplicateCallback.status, 200);
  const cbAnswerCall = botSentPayloads.find((p) => p.url.includes('answerCallbackQuery') && p.body.callback_query_id === 'cb_dup_123');
  assert.ok(cbAnswerCall);
  assert.ok(cbAnswerCall.body.text.includes('Already processed') || cbAnswerCall.body.text.includes('አስቀድሞ ተስተናግዷል'));
  assert.equal(cbAnswerCall.body.show_alert, true);
});

test('Cartela isolation redacts other owners, first selection resets near-expired idle timer, and Bot Play tg_auth shares single profile with Menu Open', async (t) => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevDataDir = process.env.SHEGA_DATA_DIR;
  const prevBotToken = process.env.TELEGRAM_BOT_TOKEN;
  const prevSessionSecret = process.env.SESSION_SECRET;
  const prevWebAppUrl = process.env.WEBAPP_URL;
  const prevEnableRemote = process.env.ENABLE_REMOTE_IN_TEST;
  const prevRtdbUrl = process.env.FIREBASE_RTDB_URL;
  const realDateNow = Date.now;
  const realFetch = globalThis.fetch;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heybingo-isolation-e2e-'));
  const TEST_BOT_TOKEN = '987654321:ISOLATION_E2E_TOKEN';

  process.env.NODE_ENV = 'test';
  process.env.SHEGA_DATA_DIR = tempDir;
  process.env.TELEGRAM_BOT_TOKEN = TEST_BOT_TOKEN;
  process.env.SESSION_SECRET = 'isolation-e2e-secret-0123456789abcdef';
  process.env.WEBAPP_URL = 'https://heybingo.example.vercel.app';
  process.env.ENABLE_REMOTE_IN_TEST = '1';
  process.env.FIREBASE_RTDB_URL = 'https://mock-rtdb.firebaseio.com';

  // Start near the end of an aligned 30s window (2 seconds remaining)
  let mockNow = 1_780_200_028_000;
  Date.now = () => mockNow;

  const rtdbStore: Record<string, any> = {};
  const botSentPayloads: Array<{ url: string; body: Record<string, any> }> = [];
  let rtdbGetShouldFail = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://api.telegram.org/')) {
      const parsedBody =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, any>) : {};
      botSentPayloads.push({ url, body: parsedBody });
      return new Response(JSON.stringify({ ok: true, result: { message_id: botSentPayloads.length } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('https://mock-rtdb.firebaseio.com/')) {
      if (rtdbGetShouldFail) {
        return new Response('Service Unavailable', { status: 503 });
      }
      const key = new URL(url).pathname.replace(/^\/+|\/+$/g, '').replace(/\.json$/, '');
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PUT') {
        const parsed = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        if (key.includes('/')) {
          const [parent, child] = key.split('/');
          rtdbStore[parent] = rtdbStore[parent] || {};
          rtdbStore[parent][child] = parsed;
        } else {
          rtdbStore[key] = parsed;
        }
        return new Response(JSON.stringify(parsed), {
          status: 200,
          headers: { 'Content-Type': 'application/json', etag: 'etag-1' },
        });
      }
      let data = null;
      if (key.includes('/')) {
        const [parent, child] = key.split('/');
        data = rtdbStore[parent]?.[child] ?? null;
      } else {
        data = rtdbStore[key] ?? null;
      }
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json', etag: 'etag-1' },
      });
    }
    return realFetch(input as any, init);
  }) as typeof fetch;

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  let server2: http.Server | null = null;
  t.after(async () => {
    globalThis.fetch = realFetch;
    Date.now = realDateNow;
    process.env.NODE_ENV = prevNodeEnv;
    if (prevDataDir === undefined) delete process.env.SHEGA_DATA_DIR;
    else process.env.SHEGA_DATA_DIR = prevDataDir;
    if (prevBotToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = prevBotToken;
    if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSessionSecret;
    if (prevWebAppUrl === undefined) delete process.env.WEBAPP_URL;
    else process.env.WEBAPP_URL = prevWebAppUrl;
    if (prevEnableRemote === undefined) delete process.env.ENABLE_REMOTE_IN_TEST;
    else process.env.ENABLE_REMOTE_IN_TEST = prevEnableRemote;
    if (prevRtdbUrl === undefined) delete process.env.FIREBASE_RTDB_URL;
    else process.env.FIREBASE_RTDB_URL = prevRtdbUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (server2) {
      await new Promise<void>((resolve) => server2!.close(() => resolve()));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // 1. Register User M2 Movie via Bot contact
  await apiJson(baseUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 8281527204 },
        from: {
          id: 8281527204,
          first_name: 'M2',
          last_name: 'Movie',
          username: 'm2_movie',
        },
        contact: {
          phone_number: '0920561776',
          user_id: 8281527204,
          first_name: 'M2',
          last_name: 'Movie',
        },
      },
    },
  });

  // Extract signed tg_auth URL attached to 'ይጫወቱ 🎲' Reply Keyboard button
  const contactMsg = botSentPayloads[botSentPayloads.length - 1]?.body;
  const playBtnUrl = contactMsg?.reply_markup?.keyboard?.[0]?.[0]?.web_app?.url;
  assert.ok(typeof playBtnUrl === 'string' && playBtnUrl.includes('tg_auth='));
  const tgAuthToken = new URL(playBtnUrl).searchParams.get('tg_auth') || '';
  assert.ok(tgAuthToken.length > 20);

  // Tapping 'ይጫወቱ 🎲' passes ONLY x-telegram-session (empty initData), while Menu 'Open' passes x-telegram-init-data
  const openInit = signTelegramInitData(
    { id: 8281527204, first_name: 'M2', last_name: 'Movie', username: 'm2_movie' },
    TEST_BOT_TOKEN,
    Math.floor(mockNow / 1000)
  );
  const [playTapState, openMenuState] = await Promise.all([
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-session': tgAuthToken } }),
    apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': openInit } }),
  ]);
  assert.equal(playTapState.status, 200);
  assert.equal(openMenuState.status, 200);
  assert.equal(playTapState.data.user.id, '8281527204');
  assert.equal(playTapState.data.user.id, openMenuState.data.user.id);
  assert.equal(playTapState.data.user.phone, '0920561776');
  assert.equal(playTapState.data.user.phoneVerified, true);
  assert.equal(openMenuState.data.user.phone, '0920561776');
  assert.equal(openMenuState.data.user.phoneVerified, true);
  assert.equal(playTapState.data.user.playWallet, openMenuState.data.user.playWallet);

  // 2. Room countdown reset on first cartela selection when near expiry + Cartela Isolation between 2 players
  const userBInit = signTelegramInitData(
    { id: 8281527999, first_name: 'Player', last_name: 'Two', username: 'player_two' },
    TEST_BOT_TOKEN,
    Math.floor(mockNow / 1000)
  );
  await apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': userBInit } });

  const pickA = await apiJson(baseUrl, '/api/rooms/room-10/select', {
    method: 'POST',
    headers: { 'x-telegram-session': tgAuthToken },
    body: { cartelaNumber: 25 },
  });
  assert.equal(pickA.status, 200);
  assert.equal(pickA.data.phase, 'selecting');
  // Since room had < 25s left when empty, timer resets to ~30s so user does not immediately jump into playing!
  assert.ok(pickA.data.secondsRemaining >= 28, `Expected reset seconds >= 28, got ${pickA.data.secondsRemaining}`);
  assert.deepEqual(pickA.data.mySelectedCartelas, [25]);

  const pickB = await apiJson(baseUrl, '/api/rooms/room-10/select', {
    method: 'POST',
    headers: { 'x-telegram-init-data': userBInit },
    body: { cartelaNumber: 48 },
  });
  assert.equal(pickB.status, 200);
  assert.deepEqual(pickB.data.mySelectedCartelas, [48]);
  assert.equal(pickB.data.takenCartelas['48']?.playerId, 'tg:8281527999');
  // Player A's cartela owner MUST be redacted from Player B's payload
  assert.equal(pickB.data.takenCartelas['25']?.playerId, '__other__');
  assert.equal(pickB.data.takenCartelas['25']?.playerName, '');

  const viewA = await apiJson(baseUrl, '/api/rooms/room-10', {
    headers: { 'x-telegram-init-data': openInit },
  });
  assert.deepEqual(viewA.data.mySelectedCartelas, [25]);
  assert.equal(viewA.data.takenCartelas['48']?.playerId, '__other__');
  assert.equal(viewA.data.takenCartelas['48']?.playerName, '');

  // 3. Simulate transient RTDB failure -> must NOT overwrite RTDB players with empty state; then simulate cold container boot
  rtdbGetShouldFail = true;
  await apiJson(baseUrl, '/api/state', { headers: { 'x-telegram-init-data': userBInit } });
  rtdbGetShouldFail = false;
  assert.equal(rtdbStore.players?.['8281527204']?.phone, '0920561776');

  // Simulate cold boot with completely wiped local store directory
  const coldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heybingo-cold-'));
  process.env.SHEGA_DATA_DIR = coldDir;
  const coldApp = createApiApp();
  server2 = http.createServer(coldApp);
  await new Promise<void>((resolve) => server2!.listen(0, '127.0.0.1', () => resolve()));
  const addr2 = server2.address();
  assert.ok(addr2 && typeof addr2 === 'object');
  const coldUrl = `http://127.0.0.1:${addr2.port}`;

  // User clears bot chat and taps '/start' -> restored from DB, 'ይጫወቱ 🎲' web_app button still active (does NOT re-ask phone)
  await apiJson(coldUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 8281527204 },
        from: { id: 8281527204, first_name: 'M2', last_name: 'Movie', username: 'm2_movie' },
        text: '/start',
      },
    },
  });
  const startMsg = botSentPayloads[botSentPayloads.length - 1]?.body;
  assert.ok(startMsg?.reply_markup?.keyboard?.[0]?.[0]?.web_app?.url);

  // User taps 'ይመዝገቡ 📄' -> receives exact concise registered reply
  await apiJson(coldUrl, '/api/telegram/webhook', {
    method: 'POST',
    body: {
      message: {
        chat: { id: 8281527204 },
        from: { id: 8281527204, first_name: 'M2', last_name: 'Movie', username: 'm2_movie' },
        text: 'ይመዝገቡ 📄',
      },
    },
  });
  const regMsg = botSentPayloads[botSentPayloads.length - 1]?.body;
  assert.ok(regMsg?.text.includes('በቋሚነት ተመዝግቧል!'));
  assert.ok(regMsg?.text.includes('📛 *ስም:* M2 Movie'));
  assert.ok(regMsg?.text.includes('🔖 *Username:* @m2\\_movie'));
  assert.ok(regMsg?.text.includes('📱 *ስልክ ቁጥር:* 0920561776'));
  assert.ok(regMsg?.text.includes('🆔 *Telegram ID:* `8281527204`'));
  assert.equal(regMsg?.text.includes('Play Wallet'), false);

  fs.rmSync(coldDir, { recursive: true, force: true });
});

test('Vercel API handler restores __route and answers CORS preflight cleanly without Failed to fetch', async () => {
  const { default: vercelHandler } = await import('../../api/_handler');
  const srv = http.createServer(vercelHandler);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const preflight = await fetch(`${baseUrl}/api?__route=/api/state`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://heybingo.vercel.app',
        'Access-Control-Request-Headers': 'x-client-id, x-telegram-session',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers.get('access-control-allow-origin'),
      'https://heybingo.vercel.app'
    );

    const health = await fetch(`${baseUrl}/api?__route=/api/health`, {
      headers: { Origin: 'https://heybingo.vercel.app' },
    });
    assert.equal(health.status, 200);
    const body = (await health.json()) as { ok?: boolean };
    assert.equal(body.ok, true);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});





