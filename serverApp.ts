import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { LeaderboardUser, PlatformState, Room, Transaction, UserProfile } from './src/types';
import {
  addCoWinnerToRoom,
  advanceSharedRoomState,
  computeRoomPot,
  computeServerlessRoomState,
  countTakenCartelas,
  countTakenPlayers,
  createInitialSharedRoom,
  evaluateBingoClaim,
  findPlayerSelectedCartela,
  findPlayerSelectedCartelas,
  getLockedCartelasForPlayer,
  LockedCartelasMap,
  MAX_CARTELAS_PER_PLAYER,
  mergeRemoteRooms,
  SELECTION_DURATION_SECONDS,
  selectOrReleaseCartela,
  SERVERLESS_BALL_INTERVAL_MS,
  SERVERLESS_CYCLE_MS,
  SharedRoomState,
  TakenCartelasMap,
  WINNER_DISPLAY_SECONDS,
} from './src/utils/bingoRules';
import {
  OWNER_PHONE,
  OWNER_SEED_BALANCE,
  MIN_DEPOSIT_BIRR,
  MIN_WITHDRAW_BIRR,
  DEPOSIT_ACCOUNTS,
  createDepositTransaction,
  createWithdrawalTransaction,
  isOwnerIdentity,
  isOwnerPhone,
  isOwnerUsername,
  isValidEthiopianPhone,
  normalizeEthiopianPhone,
  resolvePendingTransaction,
  validateDepositInput,
  validateTransferInput,
  validateWithdrawInput,
} from './src/utils/paymentRules';
import {
  TelegramIdentity,
  extractVerifiedTelegramContact,
  extractVerifiedTelegramUser,
  formatTelegramDisplayName,
  normalizePhoneNumber,
} from './src/utils/telegramAuth';
import {
  extractTelebirrTransactionId,
  parseTelebirrReceipt,
  verifyTelebirrReceiptData,
} from './src/utils/telebirrVerifier';
import {
  canonicalTelegramPhone,
  formatVerifiedInviteCode,
  generateHeyBingoInviteCode,
  mergeRegisteredPlayers,
  resolvePlayerInviteCode,
  sortRegisteredPlayers,
} from './src/utils/playerRegistry';
import {
  BotChatSessionState,
  DEFAULT_TELEGRAM_BOT_USERNAME,
  buildBotProfileReply,
  buildTelegramInviteLink,
  buildTelegramShareUrl,
  collectUsedDepositTxIds,
  detectBotMenuCommand,
  escapeTelegramMarkdown,
  mergeSharedLedger,
  parseBotWithdrawMessage,
  parseWithdrawAccountToken,
  toTelegramStartToken,
} from './src/utils/botFlow';
import {
  fetchBotPlayerFromFirestore,
  sanitizeDocId,
  syncBotPlayerToFirestore,
  syncBotTransactionToFirestore,
  syncStoreToFirestore,
} from './src/utils/firestoreRest';

const IS_VERCEL = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
const BASE_DIR = process.cwd();
function getDataDir(): string {
  const override = (process.env.SHEGA_DATA_DIR || '').trim();
  if (override) return path.resolve(override);
  return IS_VERCEL
    ? path.join(os.tmpdir(), 'shega-bingo-data')
    : path.resolve(BASE_DIR, '.data');
}
function getStorePath(): string {
  return path.resolve(getDataDir(), 'store.json');
}
function getTelegramBotToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN || '').trim();
}
let cachedBotUsername: { token: string; username: string; expiresAt: number } | null = null;
async function resolveTelegramBotUsername(botToken: string): Promise<string> {
  const fallback =
    (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '').trim() ||
    DEFAULT_TELEGRAM_BOT_USERNAME;
  if (!botToken || process.env.NODE_ENV === 'test') {
    return cachedBotUsername?.username || fallback;
  }
  const now = Date.now();
  if (
    cachedBotUsername &&
    cachedBotUsername.token === botToken &&
    cachedBotUsername.expiresAt > now
  ) {
    return cachedBotUsername.username;
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, {
      signal: AbortSignal.timeout(1200),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        ok?: boolean;
        result?: { username?: string };
      };
      const resolved = (data.result?.username || '').replace(/^@/, '').trim();
      if (data.ok && resolved) {
        cachedBotUsername = {
          token: botToken,
          username: resolved,
          expiresAt: now + 10 * 60 * 1000,
        };
        return resolved;
      }
    }
  } catch {
    // fallback to known active bot username if Telegram API is temporarily unreachable
  }
  return cachedBotUsername?.username || fallback;
}
const RUNTIME_RANDOM_SECRET = crypto.randomBytes(32).toString('hex');
function getSessionSecret(): string {
  const envSecret = (process.env.SESSION_SECRET || '').trim();
  if (envSecret) return envSecret;
  const botToken = getTelegramBotToken();
  if (botToken) {
    return crypto
      .createHash('sha256')
      .update(`shega-session-v1:${botToken}`)
      .digest('hex');
  }
  return RUNTIME_RANDOM_SECRET;
}

interface StoredAdminAuth {
  salt: string;
  hash: string;
}

export interface LocalStakeTicket {
  stake: number;
  roomName: string;
  ts: number;
}

export interface PlayerTokenMeta {
  ts: number;
  stakedKeys: string[];
  wonKeys: string[];
  pendingLocalStakes?: LocalStakeTicket[];
}

export interface PersistedStore extends PlatformState {
  adminAuth?: StoredAdminAuth;
  adminChatId?: string;
  ownerSeeded?: boolean;
  ownerTelegramSeeded?: boolean;
  ownerSeededPlayerIds?: string[];
  usedDepositTxIds?: string[];
  botChatStates?: Record<string, BotChatSessionState>;
  players?: Record<string, UserProfile>;
  guestSessions?: Record<string, UserProfile>;
  rooms?: Record<string, SharedRoomState>;
  playerTokenMeta?: Record<string, PlayerTokenMeta>;
}

function getAlignedRoomStart(now: number): number {
  const cycleMs = 30_000;
  const boundary = Math.floor(now / cycleMs) * cycleMs;
  const remainingMs = boundary + cycleMs - now;
  // If < 5 seconds left in current 30s slot on cold boot, align to next 30s boundary so everyone has fair time
  return remainingMs >= 5000 ? boundary : boundary + cycleMs;
}

function createInitialRooms(now: number = Date.now()): Record<string, SharedRoomState> {
  const startAt = getAlignedRoomStart(now);
  return {
    'room-10': createInitialSharedRoom({
      id: 'room-10',
      name: 'Stake 10 Birr',
      stake: 10,
      roundNumber: 0,
      now: startAt,
    }),
    'room-20': createInitialSharedRoom({
      id: 'room-20',
      name: 'Stake 20 Birr',
      stake: 20,
      roundNumber: 0,
      now: startAt,
    }),
  };
}

function createInitialStore(): PersistedStore {
  return {
    ownerSeeded: true,
    user: {
      id: '251910961881',
      name: 'MAKBEL',
      username: 'makbel',
      phone: OWNER_PHONE,
      phoneVerified: true,
      mainWallet: 0,
      playWallet: 500,
      friendsJoined: 1,
      earnedFromRefs: 5,
      inviteCode: formatVerifiedInviteCode('MAKBEL', OWNER_PHONE),
      avatar: 'M',
    },
    leaderboard: [],
    usedDepositTxIds: [],
    botChatStates: {},
    players: {
      player_7730: {
        id: 'player_7730',
        name: 'Player 7730',
        username: 'player_7730',
        phone: OWNER_PHONE,
        phoneVerified: true,
        mainWallet: 0,
        playWallet: 500,
        friendsJoined: 0,
        earnedFromRefs: 0,
        inviteCode: formatVerifiedInviteCode('Player 7730', OWNER_PHONE),
        avatar: '7',
        botStarted: true,
      },
    },
    guestSessions: {},
    rooms: createInitialRooms(),
    transactions: [
      {
        id: 'tx-owner-seed',
        userId: '251910961881',
        userName: 'MAKBEL',
        userPhone: OWNER_PHONE,
        type: 'bonus',
        amount: OWNER_SEED_BALANCE,
        timestamp: 'Today, 2:15 PM',
        status: 'success',
        method: 'Owner Wallet Seed',
      },
      {
        id: 'tx-2',
        userId: '251910961881',
        userName: 'MAKBEL',
        userPhone: OWNER_PHONE,
        type: 'bonus',
        amount: 5,
        timestamp: 'Today, 2:17 PM',
        status: 'success',
        method: 'Referral Bonus',
      },
    ],
  };
}

const memoryFallbackStores = new Map<string, PersistedStore>();

function readStore(): PersistedStore {
  const storePath = getStorePath();
  try {
    if (fs.existsSync(storePath)) {
      const raw = fs.readFileSync(storePath, 'utf-8');
      const parsed = JSON.parse(raw) as PersistedStore;
      if (parsed && parsed.user && Array.isArray(parsed.transactions)) {
        const defaultRooms = createInitialRooms();
        const merged: PersistedStore = {
          ...createInitialStore(),
          ...parsed,
          ownerSeeded: Boolean(parsed.ownerSeeded),
          ownerTelegramSeeded: Boolean(parsed.ownerTelegramSeeded),
          ownerSeededPlayerIds: Array.isArray(parsed.ownerSeededPlayerIds)
            ? parsed.ownerSeededPlayerIds
            : [],
          usedDepositTxIds: Array.isArray(parsed.usedDepositTxIds)
            ? parsed.usedDepositTxIds
            : [],
          botChatStates:
            parsed.botChatStates && typeof parsed.botChatStates === 'object'
              ? parsed.botChatStates
              : {},
          players:
            parsed.players && typeof parsed.players === 'object'
              ? parsed.players
              : {},
          guestSessions:
            parsed.guestSessions && typeof parsed.guestSessions === 'object'
              ? parsed.guestSessions
              : {},
          rooms: (() => {
            const rawRooms =
              parsed.rooms && typeof parsed.rooms === 'object'
                ? { ...defaultRooms, ...parsed.rooms }
                : defaultRooms;
            const normalized: Record<string, SharedRoomState> = {};
            for (const [key, r] of Object.entries(rawRooms)) {
              normalized[key] =
                r && typeof r.roundNumber === 'number' && r.roundNumber >= 167000
                  ? defaultRooms[key] || { ...r, roundNumber: 0 }
                  : r;
            }
            return normalized;
          })(),
          leaderboard: Array.isArray(parsed.leaderboard) ? parsed.leaderboard : [],
        };

        let seededChanged = false;
        if (!merged.ownerSeeded || !isOwnerPhone(merged.user.phone)) {
          const nextOwnerBalance = Math.max(
            merged.user.playWallet || 0,
            OWNER_SEED_BALANCE
          );
          merged.user = {
            ...merged.user,
            phone: OWNER_PHONE,
            phoneVerified: true,
            playWallet: nextOwnerBalance,
          };
          merged.ownerSeeded = true;
          seededChanged = true;
        }
        const seededIdSet = new Set(merged.ownerSeededPlayerIds || []);
        if (merged.players) {
          for (const [pid, pl] of Object.entries(merged.players)) {
            if (isOwnerIdentity(pl)) {
              const hasTx = merged.transactions.some(
                (t) => t.userId === pid && t.method === 'Owner Wallet Seed'
              );
              if (!seededIdSet.has(pid) && !hasTx) {
                const targetBal = Math.max(
                  pl.playWallet || 0,
                  merged.user.playWallet || 0,
                  OWNER_SEED_BALANCE
                );
                merged.players[pid] = {
                  ...pl,
                  phone: pl.phone || OWNER_PHONE,
                  phoneVerified: true,
                  playWallet: targetBal,
                };
                merged.user = {
                  ...merged.user,
                  playWallet: targetBal,
                };
                seededIdSet.add(pid);
                merged.ownerTelegramSeeded = true;
                seededChanged = true;
              }
              if (!merged.adminChatId && /^\d+$/.test(pid)) {
                merged.adminChatId = pid;
                seededChanged = true;
              }
            }
          }
          if (seededIdSet.size > (merged.ownerSeededPlayerIds || []).length) {
            merged.ownerSeededPlayerIds = Array.from(seededIdSet);
          }
        }
        memoryFallbackStores.set(storePath, merged);
        if (seededChanged) {
          writeStore(merged);
        }
        return merged;
      }
    }
  } catch {
    // fallback to memory/initial state
  }
  const existingMem = memoryFallbackStores.get(storePath);
  if (existingMem) {
    return existingMem;
  }
  const initial = createInitialStore();
  writeStore(initial);
  return initial;
}

function writeStore(store: PersistedStore): void {
  const dataDir = getDataDir();
  const storePath = getStorePath();
  memoryFallbackStores.set(storePath, store);
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2), 'utf-8');
  } catch {
    // keep in-memory store updated if filesystem is read-only
  }
}

function hashPassword(password: string, salt?: string): StoredAdminAuth {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

function verifyPassword(password: string, auth: StoredAdminAuth): boolean {
  const derived = crypto.scryptSync(password, auth.salt, 64);
  const expected = Buffer.from(auth.hash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function constantTimeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function signSignedPayload<T extends object>(payload: T): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedPayload<T>(raw: unknown): T | null {
  if (typeof raw !== 'string' || !raw) return null;
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf-8');
  const expBuf = Buffer.from(expectedSig, 'utf-8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as T;
  } catch {
    return null;
  }
}

interface TelegramSessionPayload {
  kind: 'tg_session';
  id: string;
  name: string;
  username?: string;
  exp: number;
}

function signTelegramSessionToken(identity: TelegramIdentity): string {
  const payload: TelegramSessionPayload = {
    kind: 'tg_session',
    id: String(identity.id),
    name: identity.name,
    ...(identity.username ? { username: identity.username } : {}),
    exp: Date.now() + 90 * 24 * 60 * 60 * 1000,
  };
  return signSignedPayload(payload);
}

function verifyTelegramSessionToken(raw: unknown): TelegramIdentity | null {
  const parsed = verifySignedPayload<TelegramSessionPayload>(raw);
  if (
    !parsed ||
    parsed.kind !== 'tg_session' ||
    typeof parsed.id !== 'string' ||
    !parsed.id ||
    typeof parsed.exp !== 'number' ||
    parsed.exp <= Date.now()
  ) {
    return null;
  }
  return {
    id: String(parsed.id),
    name: typeof parsed.name === 'string' && parsed.name ? parsed.name : 'Player',
    username: typeof parsed.username === 'string' ? parsed.username : '',
  };
}

function appendTgSessionToUrl(baseUrl: string, identity: TelegramIdentity): string {
  const token = signTelegramSessionToken(identity);
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set('tg_auth', token);
    return parsed.toString();
  } catch {
    const sep = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${sep}tg_auth=${encodeURIComponent(token)}`;
  }
}

interface CartelaTicketPayload {
  kind: 'cartela';
  roomId: string;
  roundNumber: number;
  playerId: string;
  playerName: string;
  cartelas: number[];
  exp: number;
}

interface WalletTokenPayload {
  kind: 'wallet';
  playerId: string;
  mainWallet: number;
  playWallet: number;
  phone?: string;
  phoneVerified?: boolean;
  ts: number;
  stakedKeys: string[];
  wonKeys: string[];
  pendingLocalStakes?: LocalStakeTicket[];
}

function signCartelaTicket(params: {
  roomId: string;
  roundNumber: number;
  playerId: string;
  playerName: string;
  cartelas: number[];
  now: number;
  allowEmpty?: boolean;
}): string | null {
  if (params.cartelas.length === 0 && !params.allowEmpty) return null;
  const payload: CartelaTicketPayload = {
    kind: 'cartela',
    roomId: params.roomId,
    roundNumber: params.roundNumber,
    playerId: params.playerId,
    playerName: params.playerName,
    cartelas: params.cartelas,
    exp: params.now + 10 * 60 * 1000,
  };
  return signSignedPayload(payload);
}

function verifyCartelaTicket(
  raw: unknown,
  now: number
): CartelaTicketPayload | null {
  const parsed = verifySignedPayload<CartelaTicketPayload>(raw);
  if (
    !parsed ||
    parsed.kind !== 'cartela' ||
    typeof parsed.roomId !== 'string' ||
    typeof parsed.roundNumber !== 'number' ||
    typeof parsed.playerId !== 'string' ||
    !Array.isArray(parsed.cartelas) ||
    typeof parsed.exp !== 'number' ||
    parsed.exp <= now
  ) {
    return null;
  }
  return parsed;
}

function signWalletToken(
  player: UserProfile,
  meta?: PlayerTokenMeta
): string {
  const payload: WalletTokenPayload = {
    kind: 'wallet',
    playerId: player.id,
    mainWallet: player.mainWallet,
    playWallet: player.playWallet,
    ...(player.phone ? { phone: player.phone } : {}),
    ...(player.phoneVerified ? { phoneVerified: true } : {}),
    ts: meta?.ts || Date.now(),
    stakedKeys: (meta?.stakedKeys || []).slice(-10),
    wonKeys: (meta?.wonKeys || []).slice(-10),
    ...(meta?.pendingLocalStakes && meta.pendingLocalStakes.length > 0
      ? { pendingLocalStakes: meta.pendingLocalStakes.slice(-4) }
      : {}),
  };
  return signSignedPayload(payload);
}

function verifyWalletToken(raw: unknown): WalletTokenPayload | null {
  const parsed = verifySignedPayload<WalletTokenPayload>(raw);
  if (
    !parsed ||
    parsed.kind !== 'wallet' ||
    typeof parsed.playerId !== 'string' ||
    typeof parsed.mainWallet !== 'number' ||
    typeof parsed.playWallet !== 'number' ||
    typeof parsed.ts !== 'number'
  ) {
    return null;
  }
  return {
    ...parsed,
    stakedKeys: Array.isArray(parsed.stakedKeys) ? parsed.stakedKeys : [],
    wonKeys: Array.isArray(parsed.wonKeys) ? parsed.wonKeys : [],
    pendingLocalStakes: Array.isArray(parsed.pendingLocalStakes)
      ? parsed.pendingLocalStakes.filter(
          (s) =>
            s &&
            typeof s.stake === 'number' &&
            s.stake > 0 &&
            typeof s.roomName === 'string' &&
            typeof s.ts === 'number'
        )
      : [],
  };
}

function issueAdminToken(): string {
  const payload = JSON.stringify({
    role: 'admin',
    phone: OWNER_PHONE,
    iat: Date.now(),
    exp: Date.now() + 12 * 60 * 60 * 1000,
    nonce: crypto.randomBytes(12).toString('hex'),
  });
  const encoded = Buffer.from(payload, 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf-8');
  const expBuf = Buffer.from(expectedSig, 'utf-8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf-8')
    ) as { role?: string; phone?: string; exp?: number };
    return (
      parsed.role === 'admin' &&
      isOwnerPhone(parsed.phone) &&
      typeof parsed.exp === 'number' &&
      parsed.exp > Date.now()
    );
  } catch {
    return false;
  }
}

async function isBlockedNonOwnerSessionAsync(
  store: PersistedStore,
  req: Request
): Promise<boolean> {
  const rawInitData = req.headers['x-telegram-init-data'];
  const initData = (Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || '').trim();
  const botToken = getTelegramBotToken();
  let tgIdentity: TelegramIdentity | null = null;
  if (initData && botToken) {
    tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (!tgIdentity) return true;
  } else {
    const rawTgSession = req.headers['x-telegram-session'];
    const tgSession = (Array.isArray(rawTgSession) ? rawTgSession[0] : rawTgSession || '').trim();
    if (!tgSession) return false;
    tgIdentity = verifyTelegramSessionToken(tgSession);
    if (!tgIdentity) return true;
  }
  if (!tgIdentity) return false;
  if (isOwnerIdentity(tgIdentity)) return false;
  let player = store.players?.[tgIdentity.id];
  if (!player) {
    const remotePlayers = await syncPlayersFromRemote(store.players || {});
    player = remotePlayers[tgIdentity.id];
  }
  return !isOwnerIdentity(player);
}

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const store = readStore();
  if (await isBlockedNonOwnerSessionAsync(store, req)) {
    res.status(403).json({ error: 'Admin panel is restricted to owner 0910961881 only.' });
    return;
  }
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || !verifyAdminToken(token)) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  next();
}

function mergeLeaderboards(
  a: LeaderboardUser[],
  b: LeaderboardUser[]
): LeaderboardUser[] {
  const map = new Map<string, LeaderboardUser>();
  for (const item of [...a, ...b]) {
    if (!item || typeof item.name !== 'string' || !item.name) continue;
    const prev = map.get(item.name);
    if (!prev) {
      map.set(item.name, { ...item });
    } else {
      map.set(item.name, {
        ...prev,
        avatar: item.avatar || prev.avatar,
        wonAmount: Math.max(prev.wonAmount || 0, item.wonAmount || 0),
        gamesPlayed: Math.max(prev.gamesPlayed || 0, item.gamesPlayed || 0),
      });
    }
  }
  return Array.from(map.values())
    .sort((x, y) => y.wonAmount - x.wonAmount)
    .map((u, idx) => ({ ...u, rank: idx + 1 }));
}

const mutationLocks = new Map<string, Promise<unknown>>();
async function withMutationLock<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = mutationLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = prev.then(
    () => current,
    () => current
  );
  mutationLocks.set(key, queued);
  try {
    await prev.catch(() => {});
    return await fn();
  } finally {
    release();
    if (mutationLocks.get(key) === queued) {
      mutationLocks.delete(key);
    }
  }
}

const REMOTE_LB_KEY = 'shega:leaderboard_v1';
const REMOTE_PLAYERS_KEY = 'shega:players_v1';
const REMOTE_LEDGER_KEY = 'shega:ledger_v1';
const REMOTE_ROOMS_KEY = 'shega:rooms_v1';
const DEFAULT_FIREBASE_RTDB_URL =
  'https://hey--bingo-default-rtdb.europe-west1.firebasedatabase.app';

type FirebaseRtdbConfig = { type: 'firebase'; url: string; auth?: string };

function getRemoteStoreConfig():
  | { type: 'redis'; url: string; token: string }
  | FirebaseRtdbConfig
  | null {
  if (
    process.env.NODE_ENV === 'test' &&
    process.env.ENABLE_REMOTE_IN_TEST !== '1'
  ) {
    return null;
  }
  const redisUrl = (
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    ''
  ).trim();
  const redisToken = (
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    ''
  ).trim();
  if (redisUrl && redisToken) {
    return { type: 'redis', url: redisUrl.replace(/\/+$/, ''), token: redisToken };
  }
  const fbUrl = (
    process.env.FIREBASE_RTDB_URL ||
    DEFAULT_FIREBASE_RTDB_URL
  ).trim();
  if (fbUrl) {
    const cleanUrl = fbUrl.replace(/\/+$/, '').replace(/\.json$/i, '');
    const fbAuth = (
      process.env.FIREBASE_RTDB_AUTH ||
      process.env.FIREBASE_DATABASE_SECRET ||
      ''
    ).trim();
    return {
      type: 'firebase',
      url: cleanUrl,
      ...(fbAuth ? { auth: fbAuth } : {}),
    };
  }
  return null;
}

function buildFirebaseEndpoint(
  cfg: FirebaseRtdbConfig,
  resource: string
): string {
  const cleanResource = resource.replace(/^\/+/, '').replace(/\.json$/i, '');
  const base = `${cfg.url}/${cleanResource}.json`;
  return cfg.auth ? `${base}?auth=${encodeURIComponent(cfg.auth)}` : base;
}

async function firebaseGetWithEtag<T>(
  cfg: FirebaseRtdbConfig,
  resource: string,
  timeoutMs: number = 4500
): Promise<{ data: T | null; etag: string | null; ok: boolean }> {
  try {
    const res = await fetch(buildFirebaseEndpoint(cfg, resource), {
      headers: { 'X-Firebase-ETag': 'true' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { data: null, etag: null, ok: false };
    const etag = res.headers.get('etag') || res.headers.get('ETag');
    const data = (await res.json()) as T | null;
    return { data, etag, ok: true };
  } catch {
    return { data: null, etag: null, ok: false };
  }
}

async function firebasePutIfMatch(
  cfg: FirebaseRtdbConfig,
  resource: string,
  data: unknown,
  etag: string | null,
  timeoutMs: number = 4500
): Promise<'ok' | 'conflict' | 'error'> {
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (etag) {
      headers['If-Match'] = etag;
    }
    const res = await fetch(buildFirebaseEndpoint(cfg, resource), {
      method: 'PUT',
      headers,
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 412) return 'conflict';
    return res.ok ? 'ok' : 'error';
  } catch {
    return 'error';
  }
}

async function syncLeaderboardFromRemote(
  local: LeaderboardUser[]
): Promise<LeaderboardUser[]> {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return local;
  try {
    if (cfg.type === 'redis') {
      const res = await fetch(`${cfg.url}/get/${REMOTE_LB_KEY}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return local;
      const data = (await res.json()) as { result?: string | null };
      if (!data.result) return local;
      const parsed = JSON.parse(data.result);
      return Array.isArray(parsed) ? mergeLeaderboards(local, parsed) : local;
    }
    const res = await fetch(buildFirebaseEndpoint(cfg, 'leaderboard'), {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return local;
    const parsed = await res.json();
    return Array.isArray(parsed) ? mergeLeaderboards(local, parsed) : local;
  } catch {
    return local;
  }
}

async function pushLeaderboardToRemote(
  list: LeaderboardUser[]
): Promise<void> {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return;
  try {
    if (cfg.type === 'redis') {
      await fetch(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['SET', REMOTE_LB_KEY, JSON.stringify(list)]),
        signal: AbortSignal.timeout(4500),
      });
      return;
    }
    await fetch(buildFirebaseEndpoint(cfg, 'leaderboard'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(list),
      signal: AbortSignal.timeout(4500),
    });
  } catch {
    // non-fatal if remote KV is temporarily unreachable
  }
}

function buildPlayerRemotePath(playerId: string): string {
  return `players/${sanitizeDocId(playerId, 'p')}`;
}

async function syncSinglePlayerFromRemote(
  playerId: string
): Promise<UserProfile | null> {
  const cfg = getRemoteStoreConfig();
  if (!cfg || !playerId) return null;
  try {
    if (cfg.type === 'firebase') {
      const res = await fetch(buildFirebaseEndpoint(cfg, buildPlayerRemotePath(playerId)), {
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
      const parsed = (await res.json()) as UserProfile | null;
      if (parsed && typeof parsed === 'object' && parsed.id) {
        return parsed;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function pushSinglePlayerToRemote(
  player: UserProfile | undefined
): Promise<void> {
  if (!player || !player.id) return;
  const firestoreTask = syncBotPlayerToFirestore(player).catch(() => {});
  const cfg = getRemoteStoreConfig();
  const rtdbTask = (async () => {
    if (!cfg || cfg.type !== 'firebase') return;
    try {
      const pathRes = buildPlayerRemotePath(player.id);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const remote = await firebaseGetWithEtag<UserProfile>(cfg, pathRes, 4500);
        if (!remote.ok) break;
        const mergedMap =
          remote.data && typeof remote.data === 'object' && remote.data.id
            ? mergeRegisteredPlayers({ [player.id]: remote.data }, { [player.id]: player })
            : { [player.id]: player };
        const putRes = await firebasePutIfMatch(
          cfg,
          pathRes,
          mergedMap[player.id] || player,
          remote.etag,
          4500
        );
        if (putRes !== 'conflict') break;
      }
    } catch {
      // non-fatal
    }
  })();

  if (IS_VERCEL) {
    await Promise.all([firestoreTask, rtdbTask]);
  } else {
    void firestoreTask;
    await rtdbTask;
  }
}

async function syncPlayersFromRemote(
  localPlayers: Record<string, UserProfile> = {}
): Promise<Record<string, UserProfile>> {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return localPlayers;
  try {
    if (cfg.type === 'redis') {
      const res = await fetch(`${cfg.url}/get/${REMOTE_PLAYERS_KEY}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return localPlayers;
      const data = (await res.json()) as { result?: string | null };
      if (!data.result) return localPlayers;
      const parsed = JSON.parse(data.result);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? mergeRegisteredPlayers(localPlayers, parsed as Record<string, UserProfile>)
        : localPlayers;
    }
    const res = await fetch(buildFirebaseEndpoint(cfg, 'players'), {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return localPlayers;
    const parsed = await res.json();
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? mergeRegisteredPlayers(localPlayers, parsed as Record<string, UserProfile>)
      : localPlayers;
  } catch {
    return localPlayers;
  }
}

function collectAllPlayersForFirestore(
  store: PersistedStore
): Record<string, UserProfile> {
  const combined: Record<string, UserProfile> = {
    ...(store.players || {}),
  };
  if (store.user?.id && (store.user.name || store.user.phone)) {
    combined[store.user.id] = store.user;
  }
  for (const [gid, gp] of Object.entries(store.guestSessions || {})) {
    if (!gp) continue;
    const key = gp.id || gid;
    const prev = combined[key];
    if (!prev || (gp.updatedAtMs || 0) >= (prev.updatedAtMs || 0)) {
      combined[key] = gp;
    }
  }
  return combined;
}

const syncedPlayersThisProcess = new Set<string>();

async function pushPlayersToRemote(
  players: Record<string, UserProfile>
): Promise<void> {
  const firestoreTask =
    players && typeof players === 'object'
      ? syncStoreToFirestore(players, [], { maxPlayers: 8, maxTransactions: 0 }).catch(() => {})
      : Promise.resolve();
  const cfg = getRemoteStoreConfig();
  const remoteTask = (async () => {
    if (!cfg || !players) return;
    try {
      if (cfg.type === 'redis') {
        await fetch(cfg.url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(['SET', REMOTE_PLAYERS_KEY, JSON.stringify(players)]),
          signal: AbortSignal.timeout(4500),
        });
        return;
      }
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const remote = await firebaseGetWithEtag<Record<string, UserProfile>>(cfg, 'players', 4500);
        if (!remote.ok) break;
        const merged =
          remote.data && typeof remote.data === 'object' && !Array.isArray(remote.data)
            ? mergeRegisteredPlayers(remote.data, players)
            : players;
        const putRes = await firebasePutIfMatch(cfg, 'players', merged, remote.etag, 4500);
        if (putRes !== 'conflict') break;
      }
    } catch {
      // non-fatal if remote KV is temporarily unreachable
    }
  })();

  if (IS_VERCEL) {
    await Promise.all([firestoreTask, remoteTask]);
  } else {
    void firestoreTask;
    await remoteTask;
  }
}

interface RemoteLedgerPayload {
  transactions?: Transaction[];
  usedDepositTxIds?: string[];
  ownerUser?: UserProfile;
  guestSessions?: Record<string, UserProfile>;
  adminChatId?: string;
  ownerSeededPlayerIds?: string[];
}

async function syncLedgerFromRemote(
  store: PersistedStore
): Promise<{ store: PersistedStore; changed: boolean }> {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return { store, changed: false };
  try {
    let parsed: RemoteLedgerPayload | null = null;
    if (cfg.type === 'redis') {
      const res = await fetch(`${cfg.url}/get/${REMOTE_LEDGER_KEY}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return { store, changed: false };
      const data = (await res.json()) as { result?: string | null };
      if (!data.result) return { store, changed: false };
      parsed = JSON.parse(data.result) as RemoteLedgerPayload;
    } else {
      const res = await fetch(buildFirebaseEndpoint(cfg, 'ledger'), {
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return { store, changed: false };
      parsed = (await res.json()) as RemoteLedgerPayload;
    }
    if (!parsed || typeof parsed !== 'object') {
      return { store, changed: false };
    }
    const merged = mergeSharedLedger(
      store.transactions,
      store.usedDepositTxIds || [],
      Array.isArray(parsed.transactions) ? parsed.transactions : [],
      Array.isArray(parsed.usedDepositTxIds) ? parsed.usedDepositTxIds : []
    );

    let nextUser = store.user;
    let userChanged = false;
    if (parsed.ownerUser && typeof parsed.ownerUser === 'object') {
      const remoteOwner = parsed.ownerUser;
      const localTs = store.user.updatedAtMs || 0;
      const remoteTs = remoteOwner.updatedAtMs || 0;
      if (
        remoteTs > localTs ||
        (remoteOwner.friendsJoined || 0) > (store.user.friendsJoined || 0) ||
        (remoteOwner.earnedFromRefs || 0) > (store.user.earnedFromRefs || 0)
      ) {
        const mergedFriends = Math.max(
          store.user.friendsJoined || 0,
          remoteOwner.friendsJoined || 0
        );
        const mergedEarned = Math.max(
          store.user.earnedFromRefs || 0,
          remoteOwner.earnedFromRefs || 0
        );
        const preferred = remoteTs >= localTs ? remoteOwner : store.user;
        nextUser = {
          ...store.user,
          ...preferred,
          friendsJoined: mergedFriends,
          earnedFromRefs: mergedEarned,
          updatedAtMs: Math.max(localTs, remoteTs),
        };
        userChanged = true;
      }
    }

    const remoteGuests =
      parsed.guestSessions && typeof parsed.guestSessions === 'object' && !Array.isArray(parsed.guestSessions)
        ? parsed.guestSessions
        : null;
    const mergedGuests = remoteGuests
      ? mergeRegisteredPlayers(store.guestSessions || {}, remoteGuests)
      : store.guestSessions;
    const guestsChanged = Boolean(
      remoteGuests &&
        Object.keys(mergedGuests || {}).length !== Object.keys(store.guestSessions || {}).length
    ) || Boolean(
      remoteGuests &&
        Object.entries(mergedGuests || {}).some(([k, v]) => {
          const prev = store.guestSessions?.[k];
          return (
            !prev ||
            prev.phone !== v.phone ||
            Boolean(prev.phoneVerified) !== Boolean(v.phoneVerified) ||
            prev.playWallet !== v.playWallet
          );
        })
    );

    const nextAdminChatId = store.adminChatId || parsed.adminChatId;
    const mergedSeededIds = Array.from(
      new Set([
        ...(store.ownerSeededPlayerIds || []),
        ...(Array.isArray(parsed.ownerSeededPlayerIds)
          ? parsed.ownerSeededPlayerIds
          : []),
      ])
    );
    const metaChanged =
      nextAdminChatId !== store.adminChatId ||
      mergedSeededIds.length !== (store.ownerSeededPlayerIds || []).length;

    if (!merged.changed && !userChanged && !metaChanged && !guestsChanged) {
      return { store, changed: false };
    }
    return {
      store: {
        ...store,
        user: nextUser,
        ...(guestsChanged ? { guestSessions: mergedGuests } : {}),
        ...(nextAdminChatId ? { adminChatId: nextAdminChatId } : {}),
        ownerSeededPlayerIds: mergedSeededIds,
        transactions: merged.transactions,
        usedDepositTxIds: merged.usedDepositTxIds,
      },
      changed: true,
    };
  } catch {
    return { store, changed: false };
  }
}

async function pushLedgerToRemote(store: PersistedStore): Promise<void> {
  const allPlayers = store && typeof store === 'object' ? collectAllPlayersForFirestore(store) : {};
  const firestoreTask =
    store && typeof store === 'object'
      ? syncStoreToFirestore(allPlayers, store.transactions || [], {
          maxPlayers: 8,
          maxTransactions: 12,
        }).catch(() => {})
      : Promise.resolve();
  const cfg = getRemoteStoreConfig();
  const remoteTask = (async () => {
    if (!cfg) return;
    const buildPayload = (base?: RemoteLedgerPayload | null): RemoteLedgerPayload => {
      const mergedLedger =
        base && typeof base === 'object'
          ? mergeSharedLedger(
              Array.isArray(base.transactions) ? base.transactions : [],
              Array.isArray(base.usedDepositTxIds) ? base.usedDepositTxIds : [],
              store.transactions,
              store.usedDepositTxIds || []
            )
          : {
              transactions: store.transactions,
              usedDepositTxIds: store.usedDepositTxIds || [],
            };
      const mergedGuests =
        base?.guestSessions && typeof base.guestSessions === 'object' && !Array.isArray(base.guestSessions)
          ? mergeRegisteredPlayers(base.guestSessions, store.guestSessions || {})
          : store.guestSessions || {};
      const nextOwner =
        base?.ownerUser && (base.ownerUser.updatedAtMs || 0) > (store.user.updatedAtMs || 0)
          ? {
              ...base.ownerUser,
              friendsJoined: Math.max(store.user.friendsJoined || 0, base.ownerUser.friendsJoined || 0),
              earnedFromRefs: Math.max(store.user.earnedFromRefs || 0, base.ownerUser.earnedFromRefs || 0),
            }
          : store.user;
      return {
        transactions: mergedLedger.transactions.slice(0, 500),
        usedDepositTxIds: Array.from(
          collectUsedDepositTxIds(mergedLedger.usedDepositTxIds, mergedLedger.transactions)
        ).slice(0, 5000),
        ownerUser: nextOwner,
        guestSessions: mergedGuests,
        ...((store.adminChatId || base?.adminChatId)
          ? { adminChatId: store.adminChatId || base?.adminChatId }
          : {}),
        ownerSeededPlayerIds: Array.from(
          new Set([...(base?.ownerSeededPlayerIds || []), ...(store.ownerSeededPlayerIds || [])])
        ),
      };
    };

    try {
      if (cfg.type === 'redis') {
        await fetch(cfg.url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(['SET', REMOTE_LEDGER_KEY, JSON.stringify(buildPayload())]),
          signal: AbortSignal.timeout(4500),
        });
        return;
      }
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const remote = await firebaseGetWithEtag<RemoteLedgerPayload>(cfg, 'ledger', 4500);
        if (!remote.ok) break;
        const payload = buildPayload(remote.data);
        const putRes = await firebasePutIfMatch(cfg, 'ledger', payload, remote.etag, 4500);
        if (putRes !== 'conflict') break;
      }
    } catch {
      // non-fatal if remote KV is temporarily unreachable
    }
  })();

  if (IS_VERCEL) {
    await Promise.all([firestoreTask, remoteTask]);
  } else {
    void firestoreTask;
    await remoteTask;
  }
}

let lastRemoteRoomsSyncAt = 0;

async function syncRoomsFromRemote(
  localRooms: Record<string, SharedRoomState>,
  force: boolean = false
): Promise<{ rooms: Record<string, SharedRoomState>; changed: boolean }> {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return { rooms: localRooms, changed: false };
  const now = Date.now();
  if (!force && now - lastRemoteRoomsSyncAt < 600) {
    return { rooms: localRooms, changed: false };
  }
  lastRemoteRoomsSyncAt = now;
  try {
    let parsed: Record<string, SharedRoomState> | null = null;
    if (cfg.type === 'redis') {
      const res = await fetch(`${cfg.url}/get/${REMOTE_ROOMS_KEY}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return { rooms: localRooms, changed: false };
      const data = (await res.json()) as { result?: string | null };
      if (!data.result) return { rooms: localRooms, changed: false };
      parsed = JSON.parse(data.result) as Record<string, SharedRoomState>;
    } else {
      const res = await fetch(buildFirebaseEndpoint(cfg, 'rooms'), {
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return { rooms: localRooms, changed: false };
      parsed = (await res.json()) as Record<string, SharedRoomState>;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { rooms: localRooms, changed: false };
    }
    const merged = mergeRemoteRooms(localRooms, parsed);
    return {
      rooms: merged,
      changed: Object.keys(merged).some((k) => merged[k] !== localRooms[k]),
    };
  } catch {
    return { rooms: localRooms, changed: false };
  }
}

async function pushRoomsToRemote(
  rooms?: Record<string, SharedRoomState>
): Promise<void> {
  const cfg = getRemoteStoreConfig();
  if (!cfg || !rooms) return;
  try {
    if (cfg.type === 'redis') {
      await fetch(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['SET', REMOTE_ROOMS_KEY, JSON.stringify(rooms)]),
        signal: AbortSignal.timeout(3000),
      });
      return;
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const remote = await firebaseGetWithEtag<Record<string, SharedRoomState>>(cfg, 'rooms', 3000);
      if (!remote.ok) break;
      const merged =
        remote.data && typeof remote.data === 'object' && !Array.isArray(remote.data)
          ? mergeRemoteRooms(rooms, remote.data)
          : rooms;
      const putRes = await firebasePutIfMatch(cfg, 'rooms', merged, remote.etag, 3000);
      if (putRes !== 'conflict') break;
    }
  } catch {
    // non-fatal if remote KV is temporarily unreachable
  }
}

async function mutateRemoteRoomsAtomic<TResult>(
  localRooms: Record<string, SharedRoomState>,
  mutator: (
    rooms: Record<string, SharedRoomState>
  ) => { ok: true; rooms: Record<string, SharedRoomState>; result: TResult } | { ok: false; status: number; error: string; rooms: Record<string, SharedRoomState> }
): Promise<
  | { ok: true; rooms: Record<string, SharedRoomState>; result: TResult }
  | { ok: false; status: number; error: string; rooms: Record<string, SharedRoomState> }
> {
  const cfg = getRemoteStoreConfig();
  if (!cfg || cfg.type !== 'firebase') {
    return mutator(localRooms);
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const remote = await firebaseGetWithEtag<Record<string, SharedRoomState>>(cfg, 'rooms', 3500);
    const mergedBase =
      remote.ok && remote.data && typeof remote.data === 'object' && !Array.isArray(remote.data)
        ? mergeRemoteRooms(localRooms, remote.data)
        : localRooms;
    const outcome = mutator(mergedBase);
    if (!outcome.ok) {
      return outcome;
    }
    const putStatus = await firebasePutIfMatch(cfg, 'rooms', outcome.rooms, remote.etag, 3500);
    if (putStatus === 'ok') {
      return outcome;
    }
    if (putStatus === 'error') {
      // Remote unreachable; still commit local store outcome cleanly
      return outcome;
    }
    // conflict (412 Precondition Failed) -> retry against fresh remote snapshot
  }
  return {
    ok: false,
    status: 409,
    error: 'Concurrent room update conflict. Please retry.',
    rooms: localRooms,
  };
}

async function syncFullStoreFromRemote(
  rawStore: PersistedStore
): Promise<{ store: PersistedStore; changed: boolean }> {
  const [mergedPlayers, ledgerSync] = await Promise.all([
    syncPlayersFromRemote(rawStore.players || {}),
    syncLedgerFromRemote(rawStore),
  ]);
  const playersChanged = mergedPlayers !== rawStore.players;
  if (!playersChanged && !ledgerSync.changed) {
    return { store: rawStore, changed: false };
  }
  const combined: PersistedStore = {
    ...ledgerSync.store,
    ...(playersChanged ? { players: mergedPlayers } : {}),
  };
  return { store: combined, changed: true };
}

async function hydrateTelegramPlayerFromFirestore(
  store: PersistedStore,
  targetId: string
): Promise<{ store: PersistedStore; changed: boolean }> {
  const cleanId = String(targetId || '').trim();
  if (!cleanId) return { store, changed: false };
  const isGuest = cleanId.startsWith('guest_');
  const existing = isGuest ? store.guestSessions?.[cleanId] : store.players?.[cleanId];
  if (existing?.phoneVerified && existing.phone && !IS_VERCEL) {
    return { store, changed: false };
  }
  const [firestorePlayer, rtdbPlayer] = await Promise.all([
    fetchBotPlayerFromFirestore(cleanId),
    !isGuest ? syncSinglePlayerFromRemote(cleanId) : Promise.resolve(null),
  ]);
  if (!firestorePlayer && !rtdbPlayer) {
    return { store, changed: false };
  }

  let remoteMap: Record<string, UserProfile> = {};
  if (firestorePlayer) {
    remoteMap = mergeRegisteredPlayers(remoteMap, { [cleanId]: firestorePlayer });
  }
  if (rtdbPlayer) {
    remoteMap = mergeRegisteredPlayers(remoteMap, { [cleanId]: rtdbPlayer });
  }

  const baseMap = (isGuest ? store.guestSessions : store.players) || {};
  const mergedNext = mergeRegisteredPlayers(baseMap, remoteMap);
  const resolvedPlayer = mergedNext[cleanId];
  if (!resolvedPlayer) {
    return { store, changed: false };
  }
  const changed =
    !existing ||
    Boolean(resolvedPlayer.phoneVerified) !== Boolean(existing.phoneVerified) ||
    resolvedPlayer.phone !== existing.phone ||
    resolvedPlayer.playWallet !== existing.playWallet ||
    resolvedPlayer.mainWallet !== existing.mainWallet ||
    resolvedPlayer.name !== existing.name ||
    resolvedPlayer.friendsJoined !== existing.friendsJoined;

  if (!changed) {
    return { store, changed: false };
  }

  const nextUser =
    isOwnerIdentity(resolvedPlayer) || store.user?.id === cleanId
      ? {
          ...store.user,
          ...resolvedPlayer,
          playWallet: Math.max(store.user?.playWallet || 0, resolvedPlayer.playWallet || 0),
        }
      : store.user;

  return {
    store: {
      ...store,
      ...(isGuest ? { guestSessions: mergedNext } : { players: mergedNext }),
      user: nextUser,
    },
    changed: true,
  };
}

async function hydrateRequestTelegramFromFirestore(
  store: PersistedStore,
  req: Request
): Promise<{ store: PersistedStore; changed: boolean }> {
  const rawInitData = req.headers['x-telegram-init-data'];
  const initData = (Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || '').trim();
  const botToken = getTelegramBotToken();
  if (initData && botToken) {
    const tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (tgIdentity?.id) {
      return hydrateTelegramPlayerFromFirestore(store, tgIdentity.id);
    }
  }
  const rawTgSession = req.headers['x-telegram-session'];
  const tgSession = (Array.isArray(rawTgSession) ? rawTgSession[0] : rawTgSession || '').trim();
  if (tgSession) {
    const tgIdentity = verifyTelegramSessionToken(tgSession);
    if (tgIdentity?.id) {
      return hydrateTelegramPlayerFromFirestore(store, tgIdentity.id);
    }
  }
  return { store, changed: false };
}

function publicState(store: PersistedStore): PlatformState {
  return {
    user: store.user,
    transactions: store.transactions,
    leaderboard: store.leaderboard,
  };
}

function publicStateForPlayer(
  store: PersistedStore,
  player: UserProfile,
  isIsolatedSession: boolean,
  botUsername: string = cachedBotUsername?.username || DEFAULT_TELEGRAM_BOT_USERNAME
): PlatformState & { walletToken?: string; isServerless?: boolean; isOwner?: boolean; botUsername: string } {
  const meta = store.playerTokenMeta?.[player.id];
  return {
    user: player,
    transactions: isIsolatedSession
      ? store.transactions.filter((t) => t.userId === player.id)
      : store.transactions,
    leaderboard: store.leaderboard,
    walletToken: signWalletToken(player, meta),
    isServerless: IS_VERCEL,
    isOwner: isOwnerIdentity(player),
    botUsername,
  };
}

function formatNow(): string {
  return new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function upsertTelegramPlayer(
  store: PersistedStore,
  identity: TelegramIdentity,
  verifiedPhone?: string,
  options?: { fromBotStart?: boolean }
): { store: PersistedStore; player: UserProfile; changed: boolean } {
  const existingPlayers = store.players || {};
  const existing = existingPlayers[identity.id];
  const avatar = identity.name.charAt(0).toUpperCase() || 'S';
  const nowMs = Date.now();
  const nowStamp = `${new Date(nowMs).toLocaleDateString()} ${formatNow()}`;
  const canonicalPhone = verifiedPhone ? canonicalTelegramPhone(verifiedPhone) : '';
  const fromBotStart = Boolean(options?.fromBotStart);
  const seededIds = new Set(store.ownerSeededPlayerIds || []);
  const hasOwnerSeedTx = store.transactions.some(
    (t) => t.userId === identity.id && t.method === 'Owner Wallet Seed'
  );
  const isOwnerTg =
    isOwnerUsername(identity.username) ||
    Boolean(canonicalPhone && isOwnerPhone(canonicalPhone)) ||
    (existing ? isOwnerIdentity(existing) : false);
  const nextAdminChatId =
    isOwnerTg && /^\d+$/.test(identity.id) && store.adminChatId !== identity.id
      ? identity.id
      : store.adminChatId;

  if (!existing) {
    const initialWallet = isOwnerTg
      ? Math.max(store.user?.playWallet || 0, OWNER_SEED_BALANCE)
      : 10;
    const effectivePhone = canonicalPhone || (isOwnerTg ? OWNER_PHONE : '');
    const newPlayer: UserProfile = {
      id: identity.id,
      name: identity.name,
      username: identity.username || `tg_${identity.id}`,
      registeredAt: nowStamp,
      registeredAtMs: nowMs,
      updatedAtMs: nowMs,
      ...(fromBotStart ? { botStarted: true, botStartedAt: nowStamp } : {}),
      ...(effectivePhone
        ? {
            phone: effectivePhone,
            phoneVerified: true,
            phoneSharedAt: nowStamp,
            phoneSharedAtMs: nowMs,
          }
        : { phoneVerified: false }),
      mainWallet: 0,
      playWallet: initialWallet,
      friendsJoined: isOwnerTg ? Math.max(0, store.user?.friendsJoined || 0) : 0,
      earnedFromRefs: isOwnerTg ? Math.max(0, store.user?.earnedFromRefs || 0) : 0,
      inviteCode: resolvePlayerInviteCode({
        id: identity.id,
        name: identity.name,
        phone: effectivePhone || undefined,
        phoneVerified: Boolean(effectivePhone),
        inviteCode: isOwnerTg && store.user?.inviteCode ? store.user.inviteCode : undefined,
      }),
      avatar,
    };
    const welcomeTx: Transaction = {
      id: `bon-${crypto.randomBytes(4).toString('hex')}`,
      userId: newPlayer.id,
      userName: newPlayer.name,
      ...(effectivePhone ? { userPhone: effectivePhone } : {}),
      type: 'bonus',
      amount: initialWallet,
      timestamp: `Today, ${formatNow()}`,
      status: 'success',
      method: isOwnerTg ? 'Owner Wallet Seed' : 'Welcome Bonus',
    };
    if (isOwnerTg) {
      seededIds.add(identity.id);
    }
    return {
      store: {
        ...store,
        ...(isOwnerTg ? { ownerTelegramSeeded: true, ownerSeededPlayerIds: Array.from(seededIds) } : {}),
        ...(nextAdminChatId ? { adminChatId: nextAdminChatId } : {}),
        players: {
          ...existingPlayers,
          [identity.id]: newPlayer,
        },
        user:
          isOwnerTg || store.user?.id === identity.id
            ? { ...store.user, ...newPlayer }
            : store.user,
        transactions: [welcomeTx, ...store.transactions],
      },
      player: newPlayer,
      changed: true,
    };
  }

  const existingVerifiedPhone =
    existing.phoneVerified && existing.phone ? canonicalTelegramPhone(existing.phone) : '';
  const nextPhone =
    existingVerifiedPhone ||
    canonicalPhone ||
    (existing.phone ? canonicalTelegramPhone(existing.phone) : isOwnerTg ? OWNER_PHONE : undefined);
  const nextVerified = Boolean(existingVerifiedPhone || canonicalPhone || existing.phoneVerified || isOwnerTg);
  const nextUsername = identity.username || existing.username;
  const nextBotStarted = Boolean(existing.botStarted || fromBotStart);
  const nextBotStartedAt = existing.botStartedAt || (fromBotStart ? nowStamp : undefined);
  const nextPhoneSharedAt =
    canonicalPhone && (!existing.phoneSharedAt || canonicalTelegramPhone(existing.phone || '') !== canonicalPhone)
      ? nowStamp
      : existing.phoneSharedAt;
  const nextPhoneSharedAtMs =
    canonicalPhone && (!existing.phoneSharedAtMs || canonicalTelegramPhone(existing.phone || '') !== canonicalPhone)
      ? nowMs
      : existing.phoneSharedAtMs;
  const ownerNeedsSeed = isOwnerTg && !seededIds.has(identity.id) && !hasOwnerSeedTx;
  const nextWallet = ownerNeedsSeed
    ? Math.max(
        existing.playWallet || 0,
        store.user?.playWallet || 0,
        OWNER_SEED_BALANCE
      )
    : existing.playWallet;

  if (isOwnerTg) {
    seededIds.add(identity.id);
  }

  const resolvedName =
    identity.name && identity.name !== 'Player'
      ? identity.name
      : existing.name && existing.name !== 'Player'
      ? existing.name
      : identity.name || existing.name || 'Player';
  const resolvedAvatar = resolvedName.charAt(0).toUpperCase() || avatar;

  const nextInviteCode = resolvePlayerInviteCode({
    id: identity.id,
    name: resolvedName,
    phone: nextPhone,
    phoneVerified: nextVerified,
    inviteCode:
      existing.inviteCode ||
      (isOwnerTg && store.user?.inviteCode ? store.user.inviteCode : undefined),
  });

  const changed =
    ownerNeedsSeed ||
    nextAdminChatId !== store.adminChatId ||
    existing.name !== resolvedName ||
    existing.username !== nextUsername ||
    existing.avatar !== resolvedAvatar ||
    existing.phone !== nextPhone ||
    Boolean(existing.phoneVerified) !== nextVerified ||
    existing.phoneSharedAt !== nextPhoneSharedAt ||
    Boolean(existing.botStarted) !== nextBotStarted ||
    existing.inviteCode !== nextInviteCode ||
    !existing.registeredAtMs ||
    !existing.updatedAtMs;

  const updatedPlayer: UserProfile = {
    ...existing,
    name: resolvedName,
    username: nextUsername,
    avatar: resolvedAvatar,
    playWallet: nextWallet,
    registeredAt: existing.registeredAt || nowStamp,
    registeredAtMs: existing.registeredAtMs || nowMs,
    updatedAtMs: changed ? nowMs : existing.updatedAtMs || nowMs,
    inviteCode: nextInviteCode,
    ...(nextBotStarted ? { botStarted: true } : {}),
    ...(nextBotStartedAt ? { botStartedAt: nextBotStartedAt } : {}),
    ...(nextPhone ? { phone: nextPhone } : {}),
    ...(nextPhoneSharedAt ? { phoneSharedAt: nextPhoneSharedAt } : {}),
    ...(nextPhoneSharedAtMs ? { phoneSharedAtMs: nextPhoneSharedAtMs } : {}),
    phoneVerified: nextVerified,
  };

  const seedTxIfNeeded = ownerNeedsSeed
    ? [
        {
          id: `bon-${crypto.randomBytes(4).toString('hex')}`,
          userId: updatedPlayer.id,
          userName: updatedPlayer.name,
          ...(nextPhone ? { userPhone: nextPhone } : {}),
          type: 'bonus' as const,
          amount: OWNER_SEED_BALANCE,
          timestamp: `Today, ${formatNow()}`,
          status: 'success' as const,
          method: 'Owner Wallet Seed',
        },
        ...store.transactions,
      ]
    : store.transactions;

  return {
    store: changed
      ? {
          ...store,
          ...(isOwnerTg
            ? {
                ownerTelegramSeeded: true,
                ownerSeededPlayerIds: Array.from(seededIds),
              }
            : {}),
          ...(nextAdminChatId ? { adminChatId: nextAdminChatId } : {}),
          players: {
            ...existingPlayers,
            [identity.id]: updatedPlayer,
          },
          user:
            isOwnerTg || store.user?.id === identity.id
              ? { ...store.user, ...updatedPlayer }
              : store.user,
          transactions: seedTxIfNeeded,
        }
      : store,
    player: updatedPlayer,
    changed,
  };
}

function cleanClientId(rawClient: string | string[] | undefined): string {
  const clientId = Array.isArray(rawClient) ? rawClient[0] : rawClient || '';
  return clientId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
}

function upsertGuestPlayer(
  store: PersistedStore,
  clientId: string
): { store: PersistedStore; player: UserProfile; changed: boolean } {
  const existingGuests = store.guestSessions || {};
  const existing = existingGuests[clientId];
  if (existing) {
    return { store, player: existing, changed: false };
  }
  const shortTag = clientId.slice(0, 4).toUpperCase() || 'PLAY';
  const nowStamp = `${new Date().toLocaleDateString()} ${formatNow()}`;
  const guestId = `client:${clientId}`;
  const newGuest: UserProfile = {
    id: guestId,
    name: `Player ${shortTag}`,
    username: `player_${shortTag.toLowerCase()}`,
    registeredAt: nowStamp,
    mainWallet: 0,
    playWallet: 10,
    friendsJoined: 0,
    earnedFromRefs: 0,
    inviteCode: generateHeyBingoInviteCode(guestId),
    avatar: shortTag.charAt(0) || 'P',
  };
  const welcomeTx: Transaction = {
    id: `bon-${crypto.randomBytes(4).toString('hex')}`,
    userId: guestId,
    userName: newGuest.name,
    type: 'bonus',
    amount: 10,
    timestamp: `Today, ${formatNow()}`,
    status: 'success',
    method: 'Welcome Bonus',
  };
  return {
    store: {
      ...store,
      guestSessions: {
        ...existingGuests,
        [clientId]: newGuest,
      },
      transactions: [welcomeTx, ...store.transactions],
    },
    player: newGuest,
    changed: true,
  };
}

type AuthHeaderValidationResult =
  | {
      ok: true;
      initData: string;
      tgIdentity: TelegramIdentity | null;
      clientId: string;
      isAuthenticatedPlayer: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

function validateTelegramAuthHeader(req: Request): AuthHeaderValidationResult {
  const rawInitData = req.headers['x-telegram-init-data'];
  const initData = (Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || '').trim();
  const botToken = getTelegramBotToken();

  if (initData) {
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        error: 'Telegram bot token is not configured on server.',
      };
    }
    const tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (!tgIdentity) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid or forged Telegram initData signature.',
      };
    }
    return {
      ok: true,
      initData,
      tgIdentity,
      clientId: '',
      isAuthenticatedPlayer: true,
    };
  }

  const rawTgSession = req.headers['x-telegram-session'];
  const tgSession = (Array.isArray(rawTgSession) ? rawTgSession[0] : rawTgSession || '').trim();
  if (tgSession) {
    const tgIdentity = verifyTelegramSessionToken(tgSession);
    if (!tgIdentity) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid or expired Telegram session token.',
      };
    }
    return {
      ok: true,
      initData: '',
      tgIdentity,
      clientId: '',
      isAuthenticatedPlayer: true,
    };
  }

  const cleanedClient = cleanClientId(req.headers['x-client-id']);
  const hasValidGuestClient = Boolean(cleanedClient && cleanedClient !== 'server');
  return {
    ok: true,
    initData: '',
    tgIdentity: null,
    clientId: hasValidGuestClient ? cleanedClient : '',
    isAuthenticatedPlayer: hasValidGuestClient,
  };
}

function resolveSessionContext(
  store: PersistedStore,
  session: { initData?: string; tgSession?: string; clientId?: string }
): {
  store: PersistedStore;
  player: UserProfile;
  isTelegramSession: boolean;
  isGuestSession: boolean;
  isAnonymousSession: boolean;
  roomPlayerId: string;
  changed: boolean;
} {
  const initData = (session.initData || '').trim();
  const botToken = getTelegramBotToken();

  if (initData && botToken) {
    const tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (tgIdentity) {
      const upserted = upsertTelegramPlayer(store, tgIdentity);
      return {
        store: upserted.store,
        player: upserted.player,
        isTelegramSession: true,
        isGuestSession: false,
        isAnonymousSession: false,
        roomPlayerId: `tg:${upserted.player.id}`,
        changed: upserted.changed,
      };
    }
  }

  const tgSession = (session.tgSession || '').trim();
  if (tgSession) {
    const tgIdentity = verifyTelegramSessionToken(tgSession);
    if (tgIdentity) {
      const upserted = upsertTelegramPlayer(store, tgIdentity);
      return {
        store: upserted.store,
        player: upserted.player,
        isTelegramSession: true,
        isGuestSession: false,
        isAnonymousSession: false,
        roomPlayerId: `tg:${upserted.player.id}`,
        changed: upserted.changed,
      };
    }
  }

  const cleanedClient = cleanClientId(session.clientId);
  if (cleanedClient && cleanedClient !== 'server') {
    const upserted = upsertGuestPlayer(store, cleanedClient);
    return {
      store: upserted.store,
      player: upserted.player,
      isTelegramSession: false,
      isGuestSession: true,
      isAnonymousSession: false,
      roomPlayerId: `client:${cleanedClient}`,
      changed: upserted.changed,
    };
  }

  const anonymousGuest: UserProfile = {
    id: 'guest:anonymous',
    name: 'Guest Player',
    username: 'guest',
    mainWallet: 0,
    playWallet: 0,
    friendsJoined: 0,
    earnedFromRefs: 0,
    inviteCode: '',
    avatar: 'G',
  };
  return {
    store,
    player: anonymousGuest,
    isTelegramSession: false,
    isGuestSession: false,
    isAnonymousSession: true,
    roomPlayerId: 'guest:anonymous',
    changed: false,
  };
}

function resolveActiveContext(
  store: PersistedStore,
  req: Request
): {
  store: PersistedStore;
  player: UserProfile;
  isTelegramSession: boolean;
  isGuestSession: boolean;
  isAnonymousSession: boolean;
  roomPlayerId: string;
  changed: boolean;
} {
  const rawInitData = req.headers['x-telegram-init-data'];
  const initData = Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || '';
  const rawTgSession = req.headers['x-telegram-session'];
  const tgSession = Array.isArray(rawTgSession) ? rawTgSession[0] : rawTgSession || '';
  const cleanedClient = cleanClientId(req.headers['x-client-id']);
  const base = resolveSessionContext(store, { initData, tgSession, clientId: cleanedClient });

  if (base.isAnonymousSession) {
    return base;
  }

  const rawWalletToken = req.headers['x-wallet-token'];
  const walletHeader = Array.isArray(rawWalletToken)
    ? rawWalletToken[0]
    : rawWalletToken || '';
  const verifiedWallet = verifyWalletToken(walletHeader);
  if (verifiedWallet && verifiedWallet.playerId === base.player.id) {
    const existingMeta = base.store.playerTokenMeta?.[base.player.id];
    const tokenCarriesVerifiedPhone = Boolean(
      verifiedWallet.phoneVerified && verifiedWallet.phone && (!base.player.phoneVerified || !base.player.phone)
    );
    const shouldHydrateWallet =
      IS_VERCEL && (!existingMeta || verifiedWallet.ts > existingMeta.ts);
    if (shouldHydrateWallet || tokenCarriesVerifiedPhone) {
      const restoredPhone =
        base.player.phoneVerified && base.player.phone
          ? base.player.phone
          : verifiedWallet.phone || base.player.phone;
      const hydratedPlayer: UserProfile = {
        ...base.player,
        ...(shouldHydrateWallet
          ? {
              mainWallet: verifiedWallet.mainWallet,
              playWallet: verifiedWallet.playWallet,
            }
          : {}),
        ...(restoredPhone ? { phone: restoredPhone } : {}),
        phoneVerified: Boolean(base.player.phoneVerified || verifiedWallet.phoneVerified),
      };
      const mergedMeta: PlayerTokenMeta = {
        ts: Math.max(existingMeta?.ts || 0, verifiedWallet.ts),
        stakedKeys: Array.from(
          new Set([...(existingMeta?.stakedKeys || []), ...verifiedWallet.stakedKeys])
        ).slice(-10),
        wonKeys: Array.from(
          new Set([...(existingMeta?.wonKeys || []), ...verifiedWallet.wonKeys])
        ).slice(-10),
        pendingLocalStakes:
          verifiedWallet.ts >= (existingMeta?.ts || 0)
            ? verifiedWallet.pendingLocalStakes || existingMeta?.pendingLocalStakes || []
            : existingMeta?.pendingLocalStakes || [],
      };
      const nextStore = persistPlayerUpdate(
        {
          ...base.store,
          playerTokenMeta: {
            ...(base.store.playerTokenMeta || {}),
            [base.player.id]: mergedMeta,
          },
        },
        hydratedPlayer,
        base.isTelegramSession,
        base.store.transactions,
        undefined,
        base.isGuestSession,
        mergedMeta
      );
      return {
        ...base,
        store: nextStore,
        player: hydratedPlayer,
        changed: true,
      };
    }
  }

  return base;
}

function persistPlayerUpdate(
  store: PersistedStore,
  updatedPlayer: UserProfile,
  isTelegramSession: boolean,
  updatedTransactions: Transaction[],
  updatedLeaderboard?: LeaderboardUser[],
  isGuestSession: boolean = false,
  metaUpdate?: Partial<PlayerTokenMeta>
): PersistedStore {
  const isGuest = isGuestSession || updatedPlayer.id.startsWith('client:');
  const guestKey = updatedPlayer.id.startsWith('client:')
    ? updatedPlayer.id.slice('client:'.length)
    : updatedPlayer.id;

  const nowTs = Date.now();
  const stampedPlayer: UserProfile = {
    ...updatedPlayer,
    updatedAtMs: nowTs,
  };

  const prevMeta = store.playerTokenMeta?.[stampedPlayer.id];
  const nextMeta: PlayerTokenMeta = {
    ts: nowTs,
    stakedKeys: metaUpdate?.stakedKeys ?? prevMeta?.stakedKeys ?? [],
    wonKeys: metaUpdate?.wonKeys ?? prevMeta?.wonKeys ?? [],
    pendingLocalStakes:
      metaUpdate?.pendingLocalStakes ?? prevMeta?.pendingLocalStakes ?? [],
  };

  return {
    ...store,
    user: !isTelegramSession && !isGuest ? stampedPlayer : store.user,
    players: isTelegramSession
      ? {
          ...(store.players || {}),
          [stampedPlayer.id]: stampedPlayer,
        }
      : store.players,
    guestSessions: isGuest
      ? {
          ...(store.guestSessions || {}),
          [guestKey]: stampedPlayer,
        }
      : store.guestSessions,
    transactions: updatedTransactions,
    playerTokenMeta: {
      ...(store.playerTokenMeta || {}),
      [stampedPlayer.id]: nextMeta,
    },
    ...(updatedLeaderboard ? { leaderboard: updatedLeaderboard } : {}),
  };
}

function resolveAdminChatIds(store: PersistedStore): string[] {
  const ids = new Set<string>();
  const envChat = (process.env.ADMIN_TELEGRAM_CHAT_ID || '').trim();
  if (envChat) {
    for (const part of envChat.split(',')) {
      const c = part.trim();
      if (c) ids.add(c);
    }
  }
  if (store.adminChatId && /^\d+$/.test(store.adminChatId)) {
    ids.add(store.adminChatId);
  }
  for (const [pid, pl] of Object.entries(store.players || {})) {
    if (isOwnerIdentity(pl) && /^\d+$/.test(pid)) {
      ids.add(pid);
    }
  }
  return Array.from(ids);
}

async function sendTelegramBotApi(
  botToken: string,
  method: string,
  payload: Record<string, unknown>
): Promise<boolean> {
  if (!botToken) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function resolvePlayerTelegramChatId(
  store: PersistedStore | undefined,
  tx: Transaction
): string | null {
  if (tx.userId && /^\d+$/.test(tx.userId)) {
    return tx.userId;
  }
  if (!store) return null;
  if (tx.userId && store.players?.[tx.userId] && /^\d+$/.test(tx.userId)) {
    return tx.userId;
  }
  const targetPhone = normalizeEthiopianPhone(tx.userPhone);
  if (targetPhone) {
    for (const [pid, p] of Object.entries(store.players || {})) {
      if (/^\d+$/.test(pid) && normalizeEthiopianPhone(p.phone) === targetPhone) {
        return pid;
      }
    }
  }
  return null;
}

async function notifyAdminTransaction(params: {
  botToken: string;
  store: PersistedStore;
  tx: Transaction;
  player: UserProfile;
  autoApproved?: boolean;
}): Promise<void> {
  const { botToken, store, tx, player, autoApproved } = params;
  const adminChatIds = resolveAdminChatIds(store);
  if (!botToken || adminChatIds.length === 0) return;

  const phonePart = player.phone || tx.userPhone || 'N/A';
  const usernamePart = player.username ? ` (@${player.username})` : '';
  const lines: string[] = [];
  let inlineKeyboard: Array<Array<{ text: string; callback_data: string }>> | undefined;

  if (tx.type === 'deposit') {
    if (autoApproved) {
      lines.push('💵 አዲስ ገቢ (Auto-Approved ✅)');
      lines.push('');
      lines.push(`👤 ተጫዋች: ${player.name}${usernamePart}`);
      lines.push(`📱 ስልክ: ${phonePart}`);
      lines.push(`💰 መጠን: +${tx.amount} Birr`);
      lines.push(`🏦 መንገድ: ${tx.method || 'Telebirr'}`);
      if (tx.screenshotUrl) lines.push(`🧾 TX ID: ${tx.screenshotUrl}`);
      lines.push(`💼 አዲስ ቀሪ ሂሳብ: ${player.playWallet} Birr`);
    } else {
      lines.push('🔔 አዲስ የገቢ ጥያቄ (Pending Deposit)');
      lines.push('');
      lines.push(`👤 ተጫዋች: ${player.name}${usernamePart}`);
      lines.push(`📱 ስልክ: ${phonePart}`);
      lines.push(`💰 መጠን: +${tx.amount} Birr`);
      lines.push(`🏦 መንገድ: ${tx.method || 'Telebirr'}`);
      if (tx.screenshotUrl) lines.push(`🧾 Receipt/TX: ${tx.screenshotUrl}`);
      lines.push(`🆔 ID: ${tx.id}`);
      inlineKeyboard = [
        [
          { text: `✅ Approve (+${tx.amount} Birr)`, callback_data: `adm_app:${tx.id}` },
          { text: '❌ Reject', callback_data: `adm_rej:${tx.id}` },
        ],
      ];
    }
  } else if (tx.type === 'withdraw') {
    lines.push('🔔 አዲስ የገንዘብ ማውጫ ጥያቄ (Pending Withdrawal)');
    lines.push('');
    lines.push(`👤 ተጫዋች: ${player.name}${usernamePart}`);
    lines.push(`📱 ስልክ: ${phonePart}`);
    lines.push(`💸 መጠን: -${tx.amount} Birr`);
    lines.push(`🏦 መንገድ: ${tx.method || 'Telebirr'}`);
    lines.push(`📲 የሚላክበት ቁጥር: ${tx.accountNumber || 'N/A'}`);
    if (tx.accountName) lines.push(`👤 የሂሳብ ባለቤት ስም: ${tx.accountName}`);
    lines.push(`💼 ቀሪ ሂሳብ: ${player.playWallet} Birr`);
    lines.push(`🆔 ID: ${tx.id}`);
    inlineKeyboard = [
      [
        { text: '✅ Approve Payout', callback_data: `adm_app:${tx.id}` },
        { text: '❌ Reject & Refund', callback_data: `adm_rej:${tx.id}` },
      ],
    ];
  } else {
    return;
  }

  const text = lines.join('\n');
  await Promise.all(
    adminChatIds.map((cid) =>
      sendTelegramBotApi(botToken, 'sendMessage', {
        chat_id: cid,
        text,
        ...(inlineKeyboard ? { reply_markup: { inline_keyboard: inlineKeyboard } } : {}),
      })
    )
  );
}

async function notifyPlayerPending(params: {
  botToken: string;
  store: PersistedStore;
  tx: Transaction;
}): Promise<void> {
  const { botToken, store, tx } = params;
  if (!botToken) return;
  const chatId = resolvePlayerTelegramChatId(store, tx);
  if (!chatId) return;

  let text = '';
  if (tx.type === 'withdraw') {
    const accLabel = tx.accountNumber || 'N/A';
    const nameLabel = tx.accountName ? ` (${tx.accountName})` : '';
    text = `⏳ የ ${tx.amount} Birr የገንዘብ ማውጣት (ወጪ) ጥያቄዎ ደርሶናል!\n\n💸 መጠን: -${tx.amount} Birr\n🏦 መንገድ: ${tx.method || 'Telebirr'}\n📲 የሚላክበት: ${accLabel}${nameLabel}\n🆔 መለያ: ${tx.id}\n\nℹ️ ሁኔታ: በመጠባበቅ ላይ (Pending) — አድሚኑ ሲያረጋግጥ ገንዘቡ ይላካል፤ እዚህም ማረጋገጫ ይደርስዎታል።`;
  } else if (tx.type === 'deposit') {
    text = `⏳ የ ${tx.amount} Birr የገንዘብ ገቢ ጥያቄዎ ደርሶናል!\n\n💵 መጠን: +${tx.amount} Birr\n🏦 መንገድ: ${tx.method || 'Telebirr'}\n🧾 ደረሰኝ: ${tx.screenshotUrl || 'N/A'}\n🆔 መለያ: ${tx.id}\n\nℹ️ ሁኔታ: በመጠባበቅ ላይ (Pending) — አድሚኑ ደረሰኙን ሲያረጋግጥ ዋሌትዎ ውስጥ ገቢ ይሆናል፤ እዚህም ማረጋገጫ ይደርስዎታል።`;
  }
  if (!text) return;

  await sendTelegramBotApi(botToken, 'sendMessage', {
    chat_id: chatId,
    text,
  });
}

async function notifyPlayerDecision(params: {
  botToken: string;
  store?: PersistedStore;
  tx: Transaction;
  decision: 'approve' | 'reject';
  updatedWallet: number;
}): Promise<void> {
  const { botToken, store, tx, decision, updatedWallet } = params;
  if (!botToken) return;
  const chatId = resolvePlayerTelegramChatId(store, tx);
  if (!chatId) return;

  let text = '';
  if (tx.type === 'deposit') {
    text =
      decision === 'approve'
        ? `✅ የ ${tx.amount} Birr ገቢዎ ጸድቋል!\n\n💵 መጠን: +${tx.amount} Birr\n💰 አዲሱ ቀሪ ሂሳብዎ: ${updatedWallet} Birr\n🆔 መለያ: ${tx.id}\n\n🎮 አሁን «ይጫወቱ 🎲» የሚለውን ተጭነው መጫወት ይችላሉ!`
        : `❌ የ ${tx.amount} Birr የገቢ ጥያቄዎ በአድሚን አልጸደቀም።\n🆔 መለያ: ${tx.id}\n\nℹ️ ለእርዳታ @lij_makbel ላይ ያነጋግሩን።`;
  } else if (tx.type === 'withdraw') {
    const accLabel = tx.accountNumber || 'አካውንትዎ';
    const nameLabel = tx.accountName ? ` (${tx.accountName})` : '';
    text =
      decision === 'approve'
        ? `✅ የ ${tx.amount} Birr የገንዘብ ማውጣት (ወጪ) ጥያቄዎ ጸድቋል!\n\n💸 መጠን: ${tx.amount} Birr\n🏦 መንገድ: ${tx.method || 'Telebirr'}\n📲 የተላከበት: ${accLabel}${nameLabel}\n🆔 መለያ: ${tx.id}\n\n🎉 ገንዘቡ በተሳካ ሁኔታ ተልኳል!`
        : `❌ የ ${tx.amount} Birr የገንዘብ ማውጣት ጥያቄዎ ተመልሷል!\n\n💰 የተመለሰው ብር: +${tx.amount} Birr\n💼 አዲሱ ቀሪ ሂሳብዎ: ${updatedWallet} Birr\n🆔 መለያ: ${tx.id}\n\nℹ️ ብሩ ወደ ቢንጎ ዋሌትዎ ተመልሷል።`;
  }
  if (!text) return;

  await sendTelegramBotApi(botToken, 'sendMessage', {
    chat_id: chatId,
    text,
  });
}

function resolveStoreTransactionById(
  store: PersistedStore,
  txId: string,
  decision: 'approve' | 'reject',
  note?: string
):
  | {
      ok: true;
      store: PersistedStore;
      targetTx: Transaction;
      resolvedUser: UserProfile;
      isRegisteredPlayer: boolean;
      isGuestPlayer: boolean;
    }
  | { ok: false; error: string } {
  const targetTx = store.transactions.find((t) => t.id === txId);
  if (!targetTx) {
    return { ok: false, error: 'Transaction not found.' };
  }
  const playerId = targetTx.userId;
  const isRegisteredPlayer = Boolean(playerId && store.players?.[playerId]);
  const isGuestPlayer = Boolean(
    playerId &&
      playerId.startsWith('client:') &&
      store.guestSessions?.[playerId.slice('client:'.length)]
  );
  const guestKey =
    isGuestPlayer && playerId ? playerId.slice('client:'.length) : '';
  const targetPlayer = isRegisteredPlayer
    ? store.players![playerId!]
    : isGuestPlayer
    ? store.guestSessions![guestKey]
    : store.user;

  const result = resolvePendingTransaction(
    {
      user: targetPlayer,
      transactions: store.transactions,
      leaderboard: store.leaderboard,
    },
    txId,
    decision,
    note
  );
  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  const approvedTxId =
    decision === 'approve' && targetTx.type === 'deposit'
      ? extractTelebirrTransactionId(targetTx.screenshotUrl || '')
      : null;
  const nextUsedDepositIds = approvedTxId
    ? Array.from(new Set([approvedTxId, ...(store.usedDepositTxIds || [])])).slice(0, 5000)
    : store.usedDepositTxIds;

  const stampedResolvedUser: UserProfile = {
    ...result.state.user,
    updatedAtMs: Date.now(),
  };

  let nextStore: PersistedStore = {
    ...store,
    ...(nextUsedDepositIds ? { usedDepositTxIds: nextUsedDepositIds } : {}),
    user: isRegisteredPlayer || isGuestPlayer ? store.user : stampedResolvedUser,
    players:
      isRegisteredPlayer && playerId
        ? {
            ...(store.players || {}),
            [playerId]: stampedResolvedUser,
          }
        : store.players,
    guestSessions: isGuestPlayer
      ? {
          ...(store.guestSessions || {}),
          [guestKey]: stampedResolvedUser,
        }
      : store.guestSessions,
    transactions: result.state.transactions,
    leaderboard: result.state.leaderboard,
  };

  if (isOwnerIdentity(stampedResolvedUser) && isRegisteredPlayer) {
    nextStore = {
      ...nextStore,
      user: { ...nextStore.user, playWallet: stampedResolvedUser.playWallet },
    };
  }

  return {
    ok: true,
    store: nextStore,
    targetTx,
    resolvedUser: stampedResolvedUser,
    isRegisteredPlayer,
    isGuestPlayer,
  };
}

type SharedDepositExecutionResult =
  | {
      ok: true;
      autoApproved: boolean;
      creditAmount: number;
      txId: string;
      matchedAccount: string;
      tx: Transaction;
      player: UserProfile;
      store: PersistedStore;
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
    };

async function executeTelebirrDeposit(params: {
  store: PersistedStore;
  player: UserProfile;
  isTelegramSession: boolean;
  isGuestSession: boolean;
  rawInput: unknown;
  expectedAmount: number | null;
  allowUnreachablePendingFallback: boolean;
}): Promise<SharedDepositExecutionResult> {
  const txId = extractTelebirrTransactionId(params.rawInput);
  if (!txId) {
    return {
      ok: false,
      statusCode: 400,
      error:
        'እባክዎ ትክክለኛ የቴሌብር ደረሰኝ ሊንክ፣ Transaction ID ወይም SMS ያስገቡ። (Please paste a valid Telebirr Transaction ID, receipt link, or SMS.)',
    };
  }

  const usedTxIds = collectUsedDepositTxIds(
    params.store.usedDepositTxIds || [],
    params.store.transactions
  );
  if (usedTxIds.has(txId)) {
    return {
      ok: false,
      statusCode: 409,
      error:
        'ይህ Transaction ID ከዚህ በፊት ተጠቅሟል! (This Transaction ID has already been used.)',
    };
  }

  let receiptResponseText: string | null = null;
  let receiptNotFound = false;
  try {
    const receiptUrl = `https://transactioninfo.ethiotelecom.et/receipt/${encodeURIComponent(txId)}`;
    const verifyRes = await fetch(receiptUrl, {
      headers: {
        Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 (compatible; HeyBingo/1.0)',
      },
      signal: AbortSignal.timeout(7000),
    });
    if (verifyRes.status === 404) {
      receiptNotFound = true;
    } else if (verifyRes.ok) {
      receiptResponseText = await verifyRes.text();
    }
  } catch {
    // Network timeout/unreachable
  }

  if (receiptNotFound) {
    return {
      ok: false,
      statusCode: 400,
      error:
        'ስህተት፡ የቴሌብር ደረሰኙ አልተገኘም! (Telebirr receipt was not found.)',
    };
  }

  if (receiptResponseText !== null) {
    const scraped = parseTelebirrReceipt(receiptResponseText);
    const outcome = verifyTelebirrReceiptData({
      txId,
      scrapedData: scraped,
      expectedAmount: params.expectedAmount ?? MIN_DEPOSIT_BIRR,
      usedTxIds,
    });

    if (!outcome.ok) {
      return {
        ok: false,
        statusCode: outcome.reason === 'duplicate' ? 409 : 400,
        error: outcome.error,
      };
    }

    const approvedPlayer: UserProfile = {
      ...params.player,
      playWallet: Number((params.player.playWallet + outcome.creditAmount).toFixed(2)),
      updatedAtMs: Date.now(),
    };
    const approvedTx: Transaction = {
      id: `dep-${crypto.randomBytes(5).toString('hex')}`,
      userId: params.player.id,
      userName: params.player.name,
      ...(params.player.phone ? { userPhone: params.player.phone } : {}),
      type: 'deposit',
      amount: outcome.creditAmount,
      timestamp: `Today, ${formatNow()}`,
      status: 'success',
      method: 'Telebirr',
      accountNumber: outcome.matchedAccount,
      screenshotUrl: txId,
    };

    const nextUsedIds = Array.from(
      new Set([txId, ...Array.from(usedTxIds)])
    ).slice(0, 5000);
    let nextStore = persistPlayerUpdate(
      { ...params.store, usedDepositTxIds: nextUsedIds },
      approvedPlayer,
      params.isTelegramSession,
      [approvedTx, ...params.store.transactions],
      undefined,
      params.isGuestSession
    );
    if (isOwnerIdentity(approvedPlayer) && params.isTelegramSession) {
      nextStore = {
        ...nextStore,
        user: { ...nextStore.user, playWallet: approvedPlayer.playWallet },
      };
    }
    writeStore(nextStore);
    await Promise.all([
      params.isTelegramSession
        ? pushPlayersToRemote(nextStore.players || {})
        : Promise.resolve(),
      pushLedgerToRemote(nextStore),
    ]);

    return {
      ok: true,
      autoApproved: true,
      creditAmount: outcome.creditAmount,
      txId,
      matchedAccount: outcome.matchedAccount,
      tx: approvedTx,
      player: approvedPlayer,
      store: nextStore,
    };
  }

  if (
    params.allowUnreachablePendingFallback &&
    params.expectedAmount !== null &&
    params.expectedAmount >= MIN_DEPOSIT_BIRR
  ) {
    const updated = createDepositTransaction(
      {
        user: params.player,
        transactions: params.store.transactions,
        leaderboard: params.store.leaderboard,
      },
      {
        id: `dep-${crypto.randomBytes(5).toString('hex')}`,
        amount: params.expectedAmount,
        method: 'Telebirr',
        transactionId: txId,
        timestamp: `Today, ${formatNow()}`,
      }
    );
    const nextUsedIds = Array.from(
      new Set([txId, ...Array.from(usedTxIds)])
    ).slice(0, 5000);
    const nextStore = persistPlayerUpdate(
      { ...params.store, usedDepositTxIds: nextUsedIds },
      updated.user,
      params.isTelegramSession,
      updated.transactions,
      undefined,
      params.isGuestSession
    );
    writeStore(nextStore);
    await Promise.all([
      params.isTelegramSession
        ? pushPlayersToRemote(nextStore.players || {})
        : Promise.resolve(),
      pushLedgerToRemote(nextStore),
    ]);
    return {
      ok: true,
      autoApproved: false,
      creditAmount: params.expectedAmount,
      txId,
      matchedAccount: DEPOSIT_ACCOUNTS.Telebirr.accountNumber,
      tx: updated.transactions[0],
      player: updated.user,
      store: nextStore,
    };
  }

  return {
    ok: false,
    statusCode: 503,
    error:
      '⏳ የቴሌብር ደረሰኝ ማረጋገጫ ሰርቨር ለጊዜው አልተገኘም። እባክዎ ከጥቂት ሰከንዶች በኋላ ደግመው ይሞክሩ ወይም በ Mini App ያስገቡ።',
  };
}

const DEFAULT_WEBAPP_URL =
  'https://heybingo.vercel.app';

function normalizeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname.endsWith('.local')
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function resolveWebAppUrl(req: Request): string {
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
  if (host && proto === 'https') {
    const fromHost = normalizeHttpsUrl(`https://${host}`);
    if (fromHost) return fromHost;
  }

  const fromEnv = normalizeHttpsUrl(process.env.WEBAPP_URL);
  if (
    fromEnv &&
    fromEnv !== 'https://shegabingo-htitegwc8-lijmakbel2018-7539.vercel.app' &&
    fromEnv !== 'https://shegabingo-lijmakbel2018-7539.vercel.app'
  ) {
    return fromEnv;
  }

  return DEFAULT_WEBAPP_URL;
}

function getWebhookSecret(botToken: string): string {
  const explicit = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (explicit && /^[A-Za-z0-9_-]{1,256}$/.test(explicit)) {
    return explicit;
  }
  return crypto
    .createHmac('sha256', explicit || botToken)
    .update('shega-tg-webhook-v1')
    .digest('hex')
    .slice(0, 32);
}

export function createApiApp(): express.Express {
  const app = express();
  for (const method of ['get', 'post', 'put', 'delete'] as const) {
    const orig = app[method].bind(app) as (...args: unknown[]) => express.Express;
    (app as unknown as Record<string, (...args: unknown[]) => unknown>)[method] = (
      ...args: unknown[]
    ) => {
      if (method === 'get' && args.length === 1) {
        return orig(...args);
      }
      const wrapped = args.map((arg) => {
        if (typeof arg !== 'function' || arg.length >= 4) return arg;
        const fn = arg as (req: Request, res: Response, next: NextFunction) => unknown;
        return (req: Request, res: Response, next: NextFunction) => {
          try {
            return Promise.resolve(fn(req, res, next)).catch(next);
          } catch (err) {
            next(err);
          }
        };
      });
      return orig(...wrapped);
    };
  }
  app.use((req, _res, next) => {
    const anyReq = req as Request & { _body?: boolean };
    if (
      anyReq.body !== undefined &&
      anyReq.body !== null &&
      typeof anyReq.body === 'object' &&
      !Buffer.isBuffer(anyReq.body)
    ) {
      anyReq._body = true;
    }
    next();
  });
  app.use(express.json({ limit: '8mb' }));
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin || '*';
    res.setHeader('Access-Control-Allow-Origin', origin);
    if (origin !== '*') {
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, x-client-id, x-telegram-init-data, x-telegram-session, x-wallet-token, x-telegram-bot-api-secret-token'
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  // Hydrate from remote database first on boot (never overwrite remote DB with cold seed data)
  if (process.env.NODE_ENV !== 'test') {
    void (async () => {
      try {
        const rawInitial = readStore();
        const synced = await syncFullStoreFromRemote(rawInitial);
        const activeStore = synced.store;
        if (synced.changed) {
          writeStore(activeStore);
        }
        if (!IS_VERCEL) {
          const allPlayers = collectAllPlayersForFirestore(activeStore);
          await Promise.all([
            pushLeaderboardToRemote(activeStore.leaderboard),
            pushPlayersToRemote(allPlayers),
            pushLedgerToRemote(activeStore),
            pushRoomsToRemote(activeStore.rooms || createInitialRooms(Date.now())),
          ]);
        }
      } catch {
        // non-blocking
      }
    })();
  }

  // Healthcheck
  app.get('/api/health', (_req, res) => {
    const remoteCfg = getRemoteStoreConfig();
    res.json({
      ok: true,
      platform: IS_VERCEL ? 'vercel' : 'server',
      database: remoteCfg ? remoteCfg.type : 'local-only',
      databaseUrl: remoteCfg?.type === 'firebase' ? remoteCfg.url : undefined,
    });
  });

  // Vercel Daily Cron Maintenance (0 0 * * *)
  app.get('/api/cron', async (req, res) => {
    const cronSecret = (process.env.CRON_SECRET || '').trim();
    if (cronSecret) {
      const authHeader = String(req.headers.authorization || '');
      const expectedHeader = `Bearer ${cronSecret}`;
      const providedBuf = Buffer.from(authHeader);
      const expectedBuf = Buffer.from(expectedHeader);
      if (
        providedBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(providedBuf, expectedBuf)
      ) {
        res.status(401).json({ ok: false, error: 'Unauthorized cron invocation.' });
        return;
      }
    }

    try {
      await withMutationLock(getStorePath(), async () => {
        const rawStore = readStore();
        const synced = await syncFullStoreFromRemote(rawStore);
        const nowMs = Date.now();
        const maxSessionAgeMs = 24 * 60 * 60 * 1000;
        const currentBotStates = synced.store.botChatStates || {};
        const nextBotStates: Record<string, BotChatSessionState> = {};
        let prunedBotSessions = 0;

        for (const [uid, st] of Object.entries(currentBotStates)) {
          if (st && nowMs - (st.updatedAt || 0) <= maxSessionAgeMs) {
            nextBotStates[uid] = st;
          } else {
            prunedBotSessions += 1;
          }
        }

        const nextStore: PersistedStore = {
          ...synced.store,
          ...(prunedBotSessions > 0 ? { botChatStates: nextBotStates } : {}),
        };

        if (synced.changed || prunedBotSessions > 0) {
          writeStore(nextStore);
        }

        const [fsResult] = await Promise.all([
          syncStoreToFirestore(nextStore.players || {}, nextStore.transactions || [], {
            maxPlayers: 50,
            maxTransactions: 50,
          }),
          pushPlayersToRemote(nextStore.players || {}),
          pushLedgerToRemote(nextStore),
          syncRoomsFromRemote(nextStore.rooms || createInitialRooms(nowMs), true),
        ]);

        let webhookUrl = '';
        const botToken = getTelegramBotToken();
        if (botToken && process.env.NODE_ENV !== 'test') {
          try {
            const whRes = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`, {
              signal: AbortSignal.timeout(3000),
            });
            const whData = (await whRes.json()) as { result?: { url?: string } };
            webhookUrl = whData.result?.url || '';
          } catch {
            // non-fatal webhook status check
          }
        }

        res.json({
          ok: true,
          cron: true,
          timestamp: new Date(nowMs).toISOString(),
          prunedBotSessions,
          syncedPlayers: fsResult.syncedPlayers,
          syncedTransactions: fsResult.syncedTransactions,
          totalPlayers: Object.keys(nextStore.players || {}).length,
          ...(webhookUrl ? { webhookUrl } : {}),
        });
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Cron maintenance failed',
      });
    }
  });

  // Telegram Bot API endpoints (token read from server environment)
  app.get('/api/bot/info', async (_req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({
        success: false,
        error: 'TELEGRAM_BOT_TOKEN is not configured in server secrets.',
      });
      return;
    }
    try {
      const response = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, {
        signal: AbortSignal.timeout(5000),
      });
      const data = await response.json();
      res.json({ success: true, botInfo: data });
    } catch {
      res.status(502).json({
        success: false,
        error: 'Failed to reach Telegram API.',
      });
    }
  });

  app.post('/api/bot/sendMessage', requireAdmin, async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({
        success: false,
        error: 'TELEGRAM_BOT_TOKEN is not configured in server secrets.',
      });
      return;
    }
    const { chatId, text } = req.body as { chatId?: string; text?: string };
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ success: false, error: 'Message text is required.' });
      return;
    }
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: typeof chatId === 'string' && chatId.trim() ? chatId.trim() : `@${DEFAULT_TELEGRAM_BOT_USERNAME}`,
            text: text.trim(),
          }),
        }
      );
      const data = await response.json();
      res.json(data);
    } catch {
      res.status(500).json({ success: false, error: 'Failed to send message via bot' });
    }
  });

  // Telegram Bot Webhook (receives updates from Telegram on Vercel/server)
  app.post('/api/telegram/webhook', async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({ ok: false, error: 'TELEGRAM_BOT_TOKEN missing.' });
      return;
    }

    const explicitSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
    const secretHeader = String(
      req.headers['x-telegram-bot-api-secret-token'] || ''
    );
    const expectedSecret = getWebhookSecret(botToken);
    if (explicitSecret) {
      if (!secretHeader || !constantTimeMatch(secretHeader, expectedSecret)) {
        res.status(403).json({ ok: false, error: 'Invalid webhook secret.' });
        return;
      }
    } else if (secretHeader && !constantTimeMatch(secretHeader, expectedSecret)) {
      res.status(403).json({ ok: false, error: 'Invalid webhook secret.' });
      return;
    }

    const update = req.body as {
      callback_query?: {
        id?: string;
        data?: string;
        from?: {
          id?: number | string;
          first_name?: string;
          last_name?: string;
          username?: string;
        };
        message?: {
          message_id?: number;
          text?: string;
          chat?: { id?: number | string };
        };
      };
      message?: {
        chat?: { id?: number | string };
        from?: {
          id?: number | string;
          first_name?: string;
          last_name?: string;
          username?: string;
        };
        text?: string;
        contact?: {
          phone_number?: string;
          user_id?: number | string;
          first_name?: string;
          last_name?: string;
        };
      };
    };

    // Handle inline Approve / Reject callbacks from Admin in Telegram Bot
    const cb = update?.callback_query;
    if (cb && cb.id && typeof cb.data === 'string') {
      const match = /^adm_(app|rej):([A-Za-z0-9_-]+)$/.exec(cb.data);
      if (match) {
        await withMutationLock(getStorePath(), async () => {
          const decision: 'approve' | 'reject' = match[1] === 'app' ? 'approve' : 'reject';
          const targetTxId = match[2];
          const rawStore = readStore();
          const synced = await syncFullStoreFromRemote(rawStore);
          const store = synced.store;
          const callerId = cb.from?.id ? String(cb.from.id) : '';
          const callerPlayer = callerId ? store.players?.[callerId] : undefined;
          const isCallerOwner =
            isOwnerIdentity({ username: cb.from?.username }) ||
            isOwnerIdentity(callerPlayer);

          if (!isCallerOwner) {
            await sendTelegramBotApi(botToken, 'answerCallbackQuery', {
              callback_query_id: cb.id,
              text: '❌ Owner admin only.',
              show_alert: true,
            });
            res.json({ ok: true });
            return;
          }

          const resolved = resolveStoreTransactionById(
            store,
            targetTxId,
            decision,
            'Resolved via Telegram Bot'
          );
          if (!resolved.ok) {
            await sendTelegramBotApi(botToken, 'answerCallbackQuery', {
              callback_query_id: cb.id,
              text:
                resolved.error === 'Transaction has already been processed.'
                  ? '⚠️ ይህ ግብይት አስቀድሞ ተስተናግዷል! (Already processed in Admin)'
                  : resolved.error,
              show_alert: true,
            });
            if (cb.message?.chat?.id && cb.message?.message_id) {
              await sendTelegramBotApi(botToken, 'editMessageReplyMarkup', {
                chat_id: cb.message.chat.id,
                message_id: cb.message.message_id,
                reply_markup: { inline_keyboard: [] },
              });
            }
            res.json({ ok: true });
            return;
          }

          const withAdminChat =
            callerId && /^\d+$/.test(callerId)
              ? { ...resolved.store, adminChatId: callerId }
              : resolved.store;
          writeStore(withAdminChat);
          await Promise.all([
            resolved.isRegisteredPlayer
              ? pushPlayersToRemote(withAdminChat.players || {})
              : Promise.resolve(),
            pushLedgerToRemote(withAdminChat),
          ]);

          await sendTelegramBotApi(botToken, 'answerCallbackQuery', {
            callback_query_id: cb.id,
            text: decision === 'approve' ? '✅ Approved!' : '❌ Rejected!',
          });

          const statusBadge =
            decision === 'approve'
              ? '✅ APPROVED BY ADMIN (በአድሚን ጸድቋል)'
              : '❌ REJECTED BY ADMIN (በአድሚን ተመልሷል)';
          if (cb.message?.chat?.id && cb.message?.message_id) {
            await sendTelegramBotApi(botToken, 'editMessageText', {
              chat_id: cb.message.chat.id,
              message_id: cb.message.message_id,
              text: `${cb.message.text || ''}\n\n${statusBadge}`,
              reply_markup: { inline_keyboard: [] },
            });
          }

          await notifyPlayerDecision({
            botToken,
            store: withAdminChat,
            tx: resolved.targetTx,
            decision,
            updatedWallet: resolved.resolvedUser.playWallet,
          });

          res.json({ ok: true });
        });
        return;
      }
    }

    const msg = update?.message;
    const chatId = msg?.chat?.id;
    if (chatId !== undefined && chatId !== null) {
      await withMutationLock(getStorePath(), async () => {
        const from = msg?.from;
        const webAppUrl = resolveWebAppUrl(req);
        const tgUserId = from?.id ?? msg?.contact?.user_id ?? chatId;
        const identity: TelegramIdentity = {
          id: String(tgUserId),
          name: formatTelegramDisplayName({
            first_name: from?.first_name ?? msg?.contact?.first_name,
            last_name: from?.last_name ?? msg?.contact?.last_name,
            username: from?.username,
          }),
          username: from?.username || '',
        };

        const rawStore = readStore();
        const synced = await syncFullStoreFromRemote(rawStore);
        const fbHydrated = await hydrateTelegramPlayerFromFirestore(
          synced.store,
          identity.id
        );
        const store = fbHydrated.store;

      const escapeMd = escapeTelegramMarkdown;

      const sendBotMessage = async (payload: Record<string, unknown>) => {
        const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
        const bodyObj: Record<string, unknown> = { chat_id: chatId, ...payload };
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyObj),
          });
          if (!res.ok && bodyObj.parse_mode) {
            const { parse_mode: _ignored, ...plainPayload } = bodyObj;
            await fetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(plainPayload),
            });
          }
        } catch {
          // Ignore transient Telegram sendMessage errors after DB state persistence
        }
      };

      const signedPlayUrl = appendTgSessionToUrl(webAppUrl, identity);

      const getDefaultReplyKeyboard = (phoneVerified?: boolean) => ({
        keyboard: [
          [
            phoneVerified
              ? {
                  text: 'ይጫወቱ 🎲',
                  web_app: { url: signedPlayUrl },
                }
              : {
                  text: 'ይጫወቱ 🎲',
                },
          ],
          [
            { text: 'ይመዝገቡ 📄' },
            { text: 'ቀሪ ሂሳብ 💰' },
          ],
          [
            { text: 'ወጪ ለማድረግ 📤' },
            { text: 'ገቢ ለማድረግ 📥' },
          ],
          [
            { text: 'የማሸነፊያ ህጎች 🏆' },
            { text: 'ፕሮፋይል 👤' },
          ],
          [
            { text: 'እርዳታ 📞' },
            { text: 'ለጓደኛ ለመላክ 🔗' },
          ],
          ...(!phoneVerified
            ? [
                [
                  {
                    text: '📱 ስልክዎን ያጋሩ (Share Phone)',
                    request_contact: true,
                  },
                ],
              ]
            : []),
        ],
        resize_keyboard: true,
        is_persistent: true,
      });

      const sharePhoneKeyboard = getDefaultReplyKeyboard(false);

      const setBotSessionState = (
        targetStore: PersistedStore,
        playerId: string,
        nextState: BotChatSessionState | null
      ): PersistedStore => {
        const currentStates = { ...(targetStore.botChatStates || {}) };
        if (nextState) {
          currentStates[playerId] = nextState;
        } else {
          delete currentStates[playerId];
        }
        return {
          ...targetStore,
          botChatStates: currentStates,
        };
      };

      try {
        if (msg?.contact) {
          const contactOwnerId = msg.contact.user_id;
          if (
            contactOwnerId !== undefined &&
            from?.id !== undefined &&
            String(contactOwnerId) !== String(from.id)
          ) {
            await sendBotMessage({
              text: '⚠️ እባክዎ የራስዎን ስልክ ቁጥር ብቻ ከታች ያለውን አዝራር በመጫን ያጋሩ።',
              reply_markup: sharePhoneKeyboard,
            });
            res.json({ ok: true });
            return;
          }

          const normalizedPhone = normalizePhoneNumber(
            msg.contact.phone_number || ''
          );
          if (!normalizedPhone) {
            res.json({ ok: true });
            return;
          }

          const upserted = upsertTelegramPlayer(
            store,
            identity,
            normalizedPhone,
            { fromBotStart: true }
          );
          writeStore(upserted.store);
          await Promise.all([
            pushSinglePlayerToRemote(upserted.player),
            pushPlayersToRemote(upserted.store.players || {}),
            pushLedgerToRemote(upserted.store),
          ]);

          const defaultReplyKeyboard = getDefaultReplyKeyboard(upserted.player.phoneVerified);
          const sharedUsername =
            upserted.player.username && !upserted.player.username.startsWith('tg_')
              ? `@${upserted.player.username}`
              : 'የለም';
          await sendBotMessage({
            text: `✅ ምዝገባዎ በቋሚነት ተጠናቋል!\n\n👤 ስም: ${upserted.player.name}\n🔖 Username: ${sharedUsername}\n📱 ስልክ: ${upserted.player.phone}\n💰 የመጫወቻ ሂሳብ: ${upserted.player.playWallet} Birr\n\n🎮 አሁን ከታች «ይጫወቱ 🎲» የሚለውን በመጫን መጫወት ይችላሉ!`,
            reply_markup: defaultReplyKeyboard,
          });
        } else {
          const rawText = (msg?.text || '').trim();
          const detected = detectBotMenuCommand(rawText);
          const existingBeforeStart = store.players?.[identity.id];
          const eligibleForReferral =
            !existingBeforeStart ||
            (!existingBeforeStart.referredBy &&
              !existingBeforeStart.referralBonusPaid &&
              !existingBeforeStart.phoneVerified);

          let upserted = upsertTelegramPlayer(store, identity, undefined, {
            fromBotStart: true,
          });
          let workingStore = upserted.store;
          let activePlayer = upserted.player;
          const defaultReplyKeyboard = getDefaultReplyKeyboard(activePlayer.phoneVerified);
          let storeMutated = upserted.changed || synced.changed || fbHydrated.changed;

          // Credit referrer when a new / unverified user joins via /start hb_<code> or ref_<code>
          if (eligibleForReferral && detected.referralCode) {
            const refCode = detected.referralCode;
            const matchesReferralToken = (
              pl: Pick<UserProfile, 'id' | 'inviteCode' | 'phone'>
            ): boolean => {
              if (pl.inviteCode === refCode) return true;
              if (toTelegramStartToken(pl.inviteCode, pl.id) === refCode) return true;
              if (toTelegramStartToken(pl.inviteCode) === refCode) return true;
              if (toTelegramStartToken(generateHeyBingoInviteCode(pl.id)) === refCode) return true;
              if (`ref_${pl.id.slice(-6)}` === refCode || `hb_${pl.id}` === refCode) return true;
              const digits = (pl.phone || '').replace(/\D/g, '');
              if (digits && `hb_${digits}` === refCode) return true;
              return false;
            };
            const matchedPlayer = Object.values(workingStore.players || {}).find(
              (pl) =>
                matchesReferralToken(pl) &&
                pl.id !== activePlayer.id &&
                !(isOwnerPhone(pl.phone) && isOwnerPhone(activePlayer.phone))
            );
            const matchedOwnerUser =
              !matchedPlayer &&
              workingStore.user &&
              matchesReferralToken(workingStore.user) &&
              workingStore.user.id !== activePlayer.id &&
              !isOwnerPhone(activePlayer.phone)
                ? workingStore.user
                : undefined;
            const matchedGuestEntry =
              !matchedPlayer && !matchedOwnerUser
                ? Object.entries(workingStore.guestSessions || {}).find(
                    ([, guest]) =>
                      matchesReferralToken(guest) && guest.id !== activePlayer.id
                  )
                : undefined;

            const referrer = matchedPlayer || matchedOwnerUser || matchedGuestEntry?.[1];
            if (referrer && referrer.inviteCode !== activePlayer.inviteCode) {
              const nowTs = Date.now();
              const updatedReferrer: UserProfile = {
                ...referrer,
                friendsJoined: (referrer.friendsJoined || 0) + 1,
                earnedFromRefs: Number(((referrer.earnedFromRefs || 0) + 5).toFixed(2)),
                playWallet: Number(((referrer.playWallet || 0) + 5).toFixed(2)),
                updatedAtMs: nowTs,
              };
              const updatedNewPlayer: UserProfile = {
                ...activePlayer,
                referredBy: refCode,
                referralBonusPaid: true,
                updatedAtMs: nowTs,
              };
              const refTx: Transaction = {
                id: `ref-${crypto.randomBytes(4).toString('hex')}`,
                userId: updatedReferrer.id,
                userName: updatedReferrer.name,
                ...(updatedReferrer.phone ? { userPhone: updatedReferrer.phone } : {}),
                type: 'bonus',
                amount: 5,
                timestamp: `Today, ${formatNow()}`,
                status: 'success',
                method: `Referral Bonus (${activePlayer.name})`,
              };

              let nextPlayers: Record<string, UserProfile> = {
                ...(workingStore.players || {}),
                [updatedNewPlayer.id]: updatedNewPlayer,
              };
              let nextUser = workingStore.user;
              let nextGuests = workingStore.guestSessions;

              if (matchedPlayer) {
                nextPlayers[matchedPlayer.id] = updatedReferrer;
                if (
                  isOwnerPhone(updatedReferrer.phone) ||
                  workingStore.user?.id === updatedReferrer.id
                ) {
                  nextUser = { ...workingStore.user, ...updatedReferrer };
                }
              } else if (matchedOwnerUser) {
                nextUser = updatedReferrer;
                for (const [pid, pl] of Object.entries(nextPlayers)) {
                  if (isOwnerPhone(pl.phone) || matchesReferralToken(pl)) {
                    nextPlayers[pid] = {
                      ...pl,
                      friendsJoined: updatedReferrer.friendsJoined,
                      earnedFromRefs: updatedReferrer.earnedFromRefs,
                      playWallet: Number(((pl.playWallet || 0) + 5).toFixed(2)),
                      updatedAtMs: nowTs,
                    };
                  }
                }
              } else if (matchedGuestEntry) {
                nextGuests = {
                  ...(workingStore.guestSessions || {}),
                  [matchedGuestEntry[0]]: updatedReferrer,
                };
              }

              workingStore = {
                ...workingStore,
                user: nextUser,
                players: nextPlayers,
                guestSessions: nextGuests,
                transactions: [refTx, ...workingStore.transactions],
              };
              activePlayer = updatedNewPlayer;
              storeMutated = true;
            }
          }

          if (storeMutated) {
            writeStore(workingStore);
            await Promise.all([
              pushSinglePlayerToRemote(activePlayer),
              pushPlayersToRemote(workingStore.players || {}),
              pushLedgerToRemote(workingStore),
            ]);
          }

          const currentSession = workingStore.botChatStates?.[activePlayer.id];
          const hasReceiptUrl = /transactioninfo\.ethiotelecom\.et\/receipt\//i.test(rawText);

          // 1. Handle Explicit Menu Commands (clear prior chat sub-state first)
          if (detected.action === 'play') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            if (!activePlayer.phoneVerified) {
              await sendBotMessage({
                text: `📱 *ለመጀመሪያ ጊዜ ለመጫወት ስልክዎን ያጋሩ!*\n\nጨዋታውን ለመጀመር እና የ10 ብር ቦነስ ለማግኘት ከታች ያለውን «📱 ስልክዎን ያጋሩ (Share Phone)» አዝራር ይጫኑ።\n\n✅ አንዴ ስልክዎን ካጋሩ በኋላ በቋሚነት ስለሚመዘገብ ድጋሚ አይጠየቁም!`,
                parse_mode: 'Markdown',
                reply_markup: defaultReplyKeyboard,
              });
            } else {
              await sendBotMessage({
                text: `🎮 *Hey! Bingo (ሄይ ቢንጎ)ን ለመጫወት ከታች ያለውን «ይጫወቱ 🎲» አዝራር ይጫኑ!*\n\n💰 ቀሪ ሂሳብዎ: *${activePlayer.playWallet} Birr*`,
                parse_mode: 'Markdown',
                reply_markup: {
                  inline_keyboard: [
                    [
                      {
                        text: 'ይጫወቱ 🎲 (Open Hey! Bingo)',
                        web_app: { url: signedPlayUrl },
                      },
                    ],
                  ],
                },
              });
            }
          } else if (detected.action === 'balance') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            await sendBotMessage({
              text: `💰 *የእርስዎ ቀሪ ሂሳብ (Wallet Balance)*\n\n🎲 *የመጫወቻ ሂሳብ (Play Wallet):* ${activePlayer.playWallet} Birr\n💵 *ዋና ሂሳብ (Main Wallet):* ${activePlayer.mainWallet} Birr\n🎁 *በሪፈራል የተገኘ:* ${activePlayer.earnedFromRefs} Birr`,
              parse_mode: 'Markdown',
              reply_markup: defaultReplyKeyboard,
            });
          } else if (detected.action === 'profile') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            await sendBotMessage({
              text: buildBotProfileReply(activePlayer, 'profile'),
              parse_mode: 'Markdown',
              reply_markup: defaultReplyKeyboard,
            });
          } else if (detected.action === 'deposit') {
            if (!activePlayer.phoneVerified) {
              await sendBotMessage({
                text: '📱 ገቢ ከማድረግዎ በፊት እባክዎ መጀመሪያ ከታች ያለውን «📱 ስልክዎን ያጋሩ (Share Phone)» አዝራር በመጫን ስልክ ቁጥርዎን ያጋሩ።',
                reply_markup: defaultReplyKeyboard,
              });
            } else {
              workingStore = setBotSessionState(workingStore, activePlayer.id, {
                mode: 'deposit_awaiting_receipt',
                updatedAt: Date.now(),
              });
              writeStore(workingStore);
              await sendBotMessage({
                text: `📥 *ገንዘብ ገቢ ማድረጊያ (Telebirr Auto-Verify)*\n\n📱 *Telebirr ቁጥር:* \`${DEPOSIT_ACCOUNTS.Telebirr.accountNumber}\`\n👤 *ስም:* Makbel Maregu Mengstie\n💵 *አነስተኛ ገቢ:* ${MIN_DEPOSIT_BIRR} ብር\n\n📌 *አሁን የሚከተለውን ያድርጉ:*\n1. በቴሌብር ከላይ ወዳለው ቁጥር ገንዘብ ይላኩ።\n2. የደረሰዎትን የቴሌብር ደረሰኝ ሊንክ (\`https://transactioninfo.ethiotelecom.et/receipt/...\`)፣ Transaction ID ወይም ሙሉ SMS በቀጥታ እዚህ ይላኩ!`,
                parse_mode: 'Markdown',
                reply_markup: defaultReplyKeyboard,
              });
            }
          } else if (detected.action === 'withdraw') {
            if (!activePlayer.phoneVerified) {
              await sendBotMessage({
                text: '📱 ገንዘብ ከማውጣትዎ በፊት እባክዎ መጀመሪያ ከታች ያለውን «📱 ስልክዎን ያጋሩ (Share Phone)» አዝራር በመጫን ስልክ ቁጥርዎን ያጋሩ።',
                reply_markup: defaultReplyKeyboard,
              });
            } else if (activePlayer.playWallet < MIN_WITHDRAW_BIRR) {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              await sendBotMessage({
                text: `📤 *ገንዘብ ማውጣት (Withdraw)*\n\n⚠️ አነስተኛው የማውጫ መጠን *${MIN_WITHDRAW_BIRR} ብር* ነው።\n💰 የእርስዎ ቀሪ ሂሳብ: *${activePlayer.playWallet} Birr*\n\nጨዋታ በማሸነፍ ወይም ገቢ በማድረግ ሂሳብዎ 100 ብር ሲሞላ በቀጥታ ማውጣት ይችላሉ።`,
                parse_mode: 'Markdown',
                reply_markup: defaultReplyKeyboard,
              });
            } else {
              workingStore = setBotSessionState(workingStore, activePlayer.id, {
                mode: 'withdraw_awaiting_amount',
                updatedAt: Date.now(),
              });
              writeStore(workingStore);
              await sendBotMessage({
                text: `📤 *ገንዘብ ማውጣት (Withdraw)*\n\n💰 *ያለዎት ሂሳብ:* ${activePlayer.playWallet} Birr\n💵 *አነስተኛ ወጪ:* ${MIN_WITHDRAW_BIRR} ብር\n\n📌 *ማውጣት የሚፈልጉትን የብር መጠን ይጻፉ* (ለምሳሌ \`150\` ወይም ከስልክዎ ጋር \`150 0911223344\`)፡`,
                parse_mode: 'Markdown',
                reply_markup: defaultReplyKeyboard,
              });
            }
          } else if (detected.action === 'rules') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            await sendBotMessage({
              text: `🏆 *የHey! Bingo የማሸነፊያ ህጎች*\n\n1. *የጨዋታ ክፍሎች:* 10 ብር እና 20 ብር ክፍሎች አሉ።\n2. *ካርቴላ መምረጥ:* በእያንዳንዱ ዙር 30 ሰኮንድ የመምረጫ ጊዜ አለዎት፤ እስከ 2 ካርቴላ መያዝ ይቻላል።\n3. *አሸናፊ መሆን:* በካርቴላዎ ላይ አንድ ሙሉ *አግድም (Row)*፣ *ቀጥታ (Column)* ወይም *ሰያፍ (Diagonal)* መስመር ሲዘጋ *BINGO!* ቁልፍን ይጫኑ።\n4. *ሽልማት (Derash):* የጠቅላላው ካርቴላ ድምር ብር (Pot) ለአሸናፊው ይሰጣል (ከ1 በላይ አሸናፊ ካለ እኩል ይካፈላሉ)።`,
              parse_mode: 'Markdown',
              reply_markup: defaultReplyKeyboard,
            });
          } else if (detected.action === 'transactions') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            const userTxs = (workingStore.transactions || [])
              .filter(
                (t) =>
                  t.userId === activePlayer.id ||
                  (activePlayer.phone && t.userPhone === activePlayer.phone)
              )
              .slice(0, 8);
            const txLines =
              userTxs.length > 0
                ? userTxs
                    .map((t, idx) => {
                      const badge =
                        t.status === 'success'
                          ? '✅'
                          : t.status === 'failed'
                          ? '❌'
                          : '⏳';
                      return `${idx + 1}. ${badge} *${escapeMd(t.type.toUpperCase())}* — *${t.amount} Birr* (${escapeMd(t.method || '-')})\n   🕒 ${escapeMd(t.timestamp || '')}`;
                    })
                    .join('\n')
                : '📭 እስካሁን ምንም የተመዘገበ ግብይት የለዎትም።';
            await sendBotMessage({
              text: `🧾 *የቅርብ ጊዜ ግብይቶች (Transactions)*\n\n💰 ቀሪ ሂሳብ: *${activePlayer.playWallet} Birr*\n\n${txLines}`,
              parse_mode: 'Markdown',
              reply_markup: defaultReplyKeyboard,
            });
          } else if (detected.action === 'invite') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            const resolvedBot = await resolveTelegramBotUsername(botToken);
            const inviteLink = buildTelegramInviteLink(
              activePlayer.inviteCode,
              resolvedBot,
              activePlayer.id
            );
            const shareUrl = buildTelegramShareUrl(inviteLink);
            await sendBotMessage({
              text: `🔗 *ጓደኛዎን ጋብዘው በነፃ ብር ያግኙ!*\n\n🎁 በእርስዎ ሊንክ የተመዘገበ ጓደኛዎ ሲቀላቀል *5 ብር* ወዲያውኑ ወደ ሂሳብዎ ይገባል!\n\n🎟️ *Invite Code:* \`${escapeMd(activePlayer.inviteCode)}\`\n🔗 *የእርስዎ መጋበዣ ሊንክ:*\n\`${inviteLink}\`\n\n👥 *የተጋበዙ:* ${activePlayer.friendsJoined} | 💰 *የተገኘ:* ${activePlayer.earnedFromRefs} Birr`,
              parse_mode: 'Markdown',
              reply_markup: {
                inline_keyboard: [
                  [
                    {
                      text: '📤 ለጓደኛ ለመላክ (Share Invite Link)',
                      url: shareUrl,
                    },
                  ],
                ],
              },
            });
          } else if (detected.action === 'support') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            await sendBotMessage({
              text: '📞 ለእርዳታ @lij_makbel ላይ ያነጋግሩን።',
              reply_markup: defaultReplyKeyboard,
            });
          } else if (detected.action === 'register') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            await sendBotMessage({
              text: buildBotProfileReply(activePlayer, 'register'),
              parse_mode: 'Markdown',
              reply_markup: defaultReplyKeyboard,
            });
          } else if (
            detected.action === null &&
            (currentSession?.mode === 'deposit_awaiting_receipt' || hasReceiptUrl)
          ) {
            // 2. Deposit receipt / TX ID / SMS submission in Bot chat
            if (!activePlayer.phoneVerified) {
              await sendBotMessage({
                text: '📱 ገቢ ከማድረግዎ በፊት እባክዎ መጀመሪያ ከታች ያለውን «📱 ስልክዎን ያጋሩ (Share Phone)» አዝራር በመጫን ስልክ ቁጥርዎን ያጋሩ።',
                reply_markup: defaultReplyKeyboard,
              });
            } else {
              const depResult = await executeTelebirrDeposit({
                store: workingStore,
                player: activePlayer,
                isTelegramSession: true,
                isGuestSession: false,
                rawInput: rawText,
                expectedAmount: null,
                allowUnreachablePendingFallback: false,
              });

              if (!depResult.ok) {
                await sendBotMessage({
                  text: `❌ ${depResult.error}`,
                  reply_markup: defaultReplyKeyboard,
                });
              } else {
                const cleared = setBotSessionState(
                  depResult.store,
                  depResult.player.id,
                  null
                );
                writeStore(cleared);
                await notifyAdminTransaction({
                  botToken,
                  store: cleared,
                  tx: depResult.tx,
                  player: depResult.player,
                  autoApproved: depResult.autoApproved,
                });
                await sendBotMessage({
                  text: `✅ *ክፍያዎ በትክክል ተረጋግጧል!*\n\n💵 *ገቢ የሆነ ብር:* ${depResult.creditAmount} Birr\n🧾 *Transaction ID:* \`${escapeMd(depResult.txId)}\`\n💰 *አዲሱ ቀሪ ሂሳብ:* ${depResult.player.playWallet} Birr\n\nአሁን «ይጫወቱ 🎲» ተጭነው መጫወት ይችላሉ — ሂሳብዎ በ Mini App ላይም ወዲያውኑ ታድሷል!`,
                  parse_mode: 'Markdown',
                  reply_markup: defaultReplyKeyboard,
                });
              }
            }
          } else if (
            detected.action === null &&
            (currentSession?.mode === 'withdraw_awaiting_amount' ||
              currentSession?.mode === 'withdraw_awaiting_account')
          ) {
            // 3. Conversational Withdrawal in Bot chat (synced with Mini App + Admin)
            const parsedWd = parseBotWithdrawMessage(rawText);
            const resolvedAmount =
              parsedWd.amount ??
              (currentSession.mode === 'withdraw_awaiting_account'
                ? currentSession.amount
                : undefined);

            if (!resolvedAmount || !Number.isFinite(resolvedAmount) || resolvedAmount < MIN_WITHDRAW_BIRR) {
              await sendBotMessage({
                text: `⚠️ እባክዎ ትክክለኛ የብር መጠን ያስገቡ (አነስተኛ *${MIN_WITHDRAW_BIRR} ብር*፣ ከፍተኛ *${activePlayer.playWallet} ብር*)።`,
                parse_mode: 'Markdown',
                reply_markup: defaultReplyKeyboard,
              });
            } else if (resolvedAmount > activePlayer.playWallet) {
              await sendBotMessage({
                text: `⚠️ ያለዎት ሂሳብ (${activePlayer.playWallet} Birr) አይበቃም! እባክዎ ${activePlayer.playWallet} ብር ወይም ከዚያ በታች ይጻፉ።`,
                reply_markup: defaultReplyKeyboard,
              });
            } else if (!parsedWd.method || !parsedWd.accountNumber) {
              workingStore = setBotSessionState(workingStore, activePlayer.id, {
                mode: 'withdraw_awaiting_account',
                amount: resolvedAmount,
                updatedAt: Date.now(),
              });
              writeStore(workingStore);
              await sendBotMessage({
                text: `✅ *${resolvedAmount} ብር* ለማውጣት አሁን ብሩ የሚላክበትን *የቴሌብር ስልክ ቁጥር* (ለምሳሌ \`0911223344\`) ወይም *የ CBE ሂሳብ ቁጥር* (ለምሳሌ \`CBE 1000321337124\`) ይጻፉ፡`,
                parse_mode: 'Markdown',
                reply_markup: defaultReplyKeyboard,
              });
            } else {
              const wdValidation = validateWithdrawInput({
                amount: resolvedAmount,
                method: parsedWd.method,
                accountNumber: parsedWd.accountNumber,
                playWallet: activePlayer.playWallet,
              });
              if (!wdValidation.valid) {
                await sendBotMessage({
                  text: `⚠️ ${wdValidation.error}`,
                  reply_markup: defaultReplyKeyboard,
                });
              } else {
                const wdUpdated = createWithdrawalTransaction(
                  {
                    user: activePlayer,
                    transactions: workingStore.transactions,
                    leaderboard: workingStore.leaderboard,
                  },
                  {
                    id: `wd-${crypto.randomBytes(5).toString('hex')}`,
                    amount: resolvedAmount,
                    method: parsedWd.method,
                    accountNumber: parsedWd.accountNumber,
                    timestamp: `Today, ${formatNow()}`,
                  }
                );
                let nextStore = persistPlayerUpdate(
                  workingStore,
                  wdUpdated.user,
                  true,
                  wdUpdated.transactions,
                  undefined,
                  false
                );
                nextStore = setBotSessionState(nextStore, wdUpdated.user.id, null);
                if (isOwnerIdentity(wdUpdated.user)) {
                  nextStore = {
                    ...nextStore,
                    user: { ...nextStore.user, playWallet: wdUpdated.user.playWallet },
                  };
                }
                writeStore(nextStore);
                await Promise.all([
                  pushPlayersToRemote(nextStore.players || {}),
                  pushLedgerToRemote(nextStore),
                ]);
                await notifyAdminTransaction({
                  botToken,
                  store: nextStore,
                  tx: wdUpdated.transactions[0],
                  player: wdUpdated.user,
                });
                await sendBotMessage({
                  text: `✅ *የገንዘብ ማውጫ ጥያቄዎ ተልኳል!*\n\n💸 *መጠን:* ${resolvedAmount} Birr\n🏦 *መንገድ:* ${parsedWd.method}\n📱 *አካውንት:* \`${escapeMd(parsedWd.accountNumber)}\`\n💰 *ቀሪ ሂሳብ:* ${wdUpdated.user.playWallet} Birr\n\n⏳ አድሚኑ እንዳረጋገጠ ገንዘቡ ወደ አካውንትዎ ይላካል (በ Mini App Wallet ውስጥም ታድሷል)።`,
                  parse_mode: 'Markdown',
                  reply_markup: defaultReplyKeyboard,
                });
              }
            }
          } else if (detected.action === 'start') {
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            if (activePlayer.phoneVerified) {
              await sendBotMessage({
                text: `ሰላም ${escapeMd(activePlayer.name)}! 👋\n\nወደ *Hey! Bingo (ሄይ ቢንጎ)* በደህና መጡ!\nከታች ያሉትን የሜኑ አዝራሮች በመጠቀም ጨዋታ መጀመር፣ ቀሪ ሂሳብ ማየት፣ ገንዘብ ማስገባትና ማውጣት ይችላሉ 🎲`,
                parse_mode: 'Markdown',
                reply_markup: defaultReplyKeyboard,
              });
            } else {
              await sendBotMessage({
                text: `ሰላም ${escapeMd(activePlayer.name)}! 👋\n\nወደ *Hey! Bingo (ሄይ ቢንጎ)* በደህና መጡ!\n\n📱 ጨዋታውን ለመጀመር እና የ10 ብር ቦነስ ለማግኘት ከታች ያለውን *«📱 ስልክዎን ያጋሩ (Share Phone)»* የሚለውን አዝራር ይጫኑ። እንዲሁም የቢንጎ ሜኑዎችን መጠቀም ይችላሉ 🎲`,
                parse_mode: 'Markdown',
                reply_markup: defaultReplyKeyboard,
              });
            }
          } else {
            // fallback greeting
            workingStore = setBotSessionState(workingStore, activePlayer.id, null);
            writeStore(workingStore);
            await sendBotMessage({
              text: `ሰላም ${escapeMd(activePlayer.name)}! 👋\n\nወደ *Hey! Bingo (ሄይ ቢንጎ)* በደህና መጡ!\nከታች ያሉትን የሜኑ አዝራሮች በመጠቀም ጨዋታ መጀመር፣ ቀሪ ሂሳብ ማየት፣ ገንዘብ ማስገባትና ማውጣት ይችላሉ 🎲`,
              parse_mode: 'Markdown',
              reply_markup: defaultReplyKeyboard,
            });
          }
        }
        } catch {
          // acknowledge webhook so Telegram does not loop retries
        }
      });
      if (res.headersSent) return;
    }

    res.json({ ok: true });
  });

  app.get('/api/telegram/status', requireAdmin, async (req, res) => {
    const botToken = getTelegramBotToken();
    const defaultWebAppUrl = resolveWebAppUrl(req);
    if (!botToken) {
      res.json({
        configured: false,
        defaultWebAppUrl,
        error: 'TELEGRAM_BOT_TOKEN is not set in server environment variables.',
      });
      return;
    }

    try {
      const [meRes, whRes] = await Promise.all([
        fetch(`https://api.telegram.org/bot${botToken}/getMe`),
        fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`),
      ]);
      const meData = (await meRes.json()) as {
        ok?: boolean;
        result?: { username?: string };
      };
      const whData = (await whRes.json()) as {
        ok?: boolean;
        result?: {
          url?: string;
          pending_update_count?: number;
          last_error_message?: string;
        };
      };

      res.json({
        configured: true,
        botUsername: meData.result?.username || '',
        webhookUrl: whData.result?.url || '',
        pendingUpdateCount: whData.result?.pending_update_count || 0,
        lastErrorMessage: whData.result?.last_error_message || '',
        defaultWebAppUrl,
      });
    } catch {
      res.status(502).json({
        configured: true,
        defaultWebAppUrl,
        error: 'Failed to reach Telegram Bot API.',
      });
    }
  });

  app.post('/api/telegram/setup-webhook', requireAdmin, async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({
        error: 'TELEGRAM_BOT_TOKEN is not configured in Vercel/Server secrets.',
      });
      return;
    }

    const bodyUrl = (req.body as { webAppUrl?: unknown })?.webAppUrl;
    const targetUrl = normalizeHttpsUrl(bodyUrl) || resolveWebAppUrl(req);
    if (!targetUrl) {
      res.status(400).json({
        error: 'Please enter a valid public HTTPS URL (for example https://your-app.vercel.app).',
      });
      return;
    }

    let warning = '';
    try {
      const probe = await fetch(`${targetUrl}/api/health`, {
        method: 'GET',
        redirect: 'manual',
      });
      const location = probe.headers.get('location') || '';
      if (
        (probe.status >= 300 && probe.status < 400 && location.includes('vercel.com/sso')) ||
        probe.status === 401 ||
        probe.status === 403
      ) {
        warning =
          'Telegram bot is now pointed to this URL, but Vercel Deployment Protection (SSO Login) is currently blocking public access. Turn OFF Vercel Authentication in Project Settings -> Deployment Protection so Telegram users can open it.';
      }
    } catch {
      res.status(400).json({
        error: `Could not reach ${targetUrl}/api/health. Make sure the latest code is deployed to Vercel.`,
      });
      return;
    }

    const webhookUrl = `${targetUrl}/api/telegram/webhook`;
    const secretToken = getWebhookSecret(botToken);

    try {
      const [whRes, menuRes, cmdRes, meRes] = await Promise.all([
        fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: webhookUrl,
            secret_token: secretToken,
            allowed_updates: ['message', 'callback_query'],
          }),
        }),
        fetch(`https://api.telegram.org/bot${botToken}/setChatMenuButton`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            menu_button: {
              type: 'web_app',
              text: '🎮 Play Bingo',
              web_app: { url: targetUrl },
            },
          }),
        }),
        fetch(`https://api.telegram.org/bot${botToken}/setMyCommands`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            commands: [
              { command: 'play', description: 'ይጫወቱ 🎲 (Play Hey! Bingo)' },
              { command: 'register', description: 'ይመዝገቡ 📄 (Register Phone)' },
              { command: 'balance', description: 'ቀሪ ሂሳብ 💰 (Wallet Balance)' },
              { command: 'withdraw', description: 'ወጪ ለማድረግ 📤 (Withdraw Birr)' },
              { command: 'deposit', description: 'ገቢ ለማድረግ 📥 (Deposit Birr)' },
              { command: 'rules', description: 'የማሸነፊያ ህጎች 🏆 (Winning Rules)' },
              { command: 'profile', description: 'ፕሮፋይል 👤 (My Profile)' },
              { command: 'support', description: 'እርዳታ 📞 (Support)' },
              { command: 'invite', description: 'ለጓደኛ ለመላክ 🔗 (Invite Friends)' },
            ],
          }),
        }),
        fetch(`https://api.telegram.org/bot${botToken}/getMe`),
      ]);

      const whData = (await whRes.json()) as { ok?: boolean; description?: string };
      const menuData = (await menuRes.json()) as { ok?: boolean; description?: string };
      const meData = (await meRes.json()) as { result?: { username?: string } };

      if (!whData.ok || !menuData.ok) {
        res.status(502).json({
          error:
            whData.description ||
            menuData.description ||
            'Telegram rejected webhook or menu button update.',
        });
        return;
      }

      res.json({
        ok: true,
        botUsername: meData.result?.username || '',
        webhookUrl,
        webAppUrl: targetUrl,
        warning: warning || undefined,
      });
    } catch {
      res.status(502).json({ error: 'Failed to connect with Telegram Bot API.' });
    }
  });

  // Verify Telegram WebApp requestContact() payload and permanently register phone + Telegram name
  app.post('/api/telegram/verify-contact', async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({ error: 'TELEGRAM_BOT_TOKEN is not configured on server.' });
      return;
    }

    const rawInitData = req.headers['x-telegram-init-data'];
    const initData = Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || '';
    const tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (!tgIdentity) {
      res.status(401).json({ error: 'Invalid Telegram session.' });
      return;
    }

    const { contactResponse } = req.body as { contactResponse?: unknown };
    if (typeof contactResponse !== 'string' || !contactResponse.trim()) {
      res.status(400).json({ error: 'Missing Telegram contact payload.' });
      return;
    }

    const contact = extractVerifiedTelegramContact(contactResponse, botToken);
    if (!contact) {
      res.status(400).json({ error: 'Could not verify shared Telegram phone number.' });
      return;
    }

    if (contact.userId !== tgIdentity.id) {
      res.status(403).json({ error: 'You must share your own Telegram phone number.' });
      return;
    }

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const mergedPlayers = await syncPlayersFromRemote(rawStore.players || {});
      const store: PersistedStore =
        mergedPlayers !== rawStore.players
          ? { ...rawStore, players: mergedPlayers }
          : rawStore;
      const mergedIdentity: TelegramIdentity = {
        id: tgIdentity.id,
        name: tgIdentity.name || contact.name,
        username: tgIdentity.username,
      };
      const upserted = upsertTelegramPlayer(store, mergedIdentity, contact.phone);
      writeStore(upserted.store);
      await pushPlayersToRemote(upserted.store.players || {});
      res.json(publicStateForPlayer(upserted.store, upserted.player, true));
    });
  });

  // Direct phone registration/verification endpoint for the active session in Mini App
  app.post('/api/telegram/register-phone', async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: 'Active player session required.' });
      return;
    }

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const synced = await syncFullStoreFromRemote(rawStore);
      const fbHydrated = await hydrateRequestTelegramFromFirestore(synced.store, req);
      const ctx = resolveActiveContext(fbHydrated.store, req);

      // Once a phone is registered & verified, keep it permanently verified
      if (ctx.player.phone && ctx.player.phoneVerified) {
        res.json(
          publicStateForPlayer(
            ctx.store,
            ctx.player,
            ctx.isTelegramSession || ctx.isGuestSession
          )
        );
        return;
      }

      const { phone } = (req.body || {}) as { phone?: string };
      if (!isValidEthiopianPhone(phone || '')) {
        res.status(400).json({ error: 'ትክክለኛ የኢትዮጵያ ስልክ ቁጥር ያስገቡ (ለምሳሌ 0911223344)።' });
        return;
      }
      const canonicalPhone = canonicalTelegramPhone(phone || '');
      if (isOwnerPhone(canonicalPhone) && !isOwnerUsername(ctx.player.username)) {
        res.status(403).json({
          error: 'This phone number belongs to the verified platform owner and requires Telegram contact verification.',
        });
        return;
      }
      const nowMs = Date.now();
      const nowStamp = `${new Date(nowMs).toLocaleDateString()} ${formatNow()}`;

      if (ctx.isTelegramSession) {
        const identity: TelegramIdentity = {
          id: ctx.player.id,
          name: ctx.player.name,
          username: ctx.player.username || '',
        };
        const upserted = upsertTelegramPlayer(ctx.store, identity, canonicalPhone, {
          fromBotStart: true,
        });
        writeStore(upserted.store);
        await Promise.all([
          pushSinglePlayerToRemote(upserted.player),
          pushPlayersToRemote(upserted.store.players || {}),
          pushLedgerToRemote(upserted.store),
        ]);
        res.json(publicStateForPlayer(upserted.store, upserted.player, true));
        return;
      }

      const updatedPlayer: UserProfile = {
        ...ctx.player,
        phone: canonicalPhone,
        phoneVerified: true,
        phoneSharedAt: ctx.player.phoneSharedAt || nowStamp,
        phoneSharedAtMs: ctx.player.phoneSharedAtMs || nowMs,
        inviteCode: formatVerifiedInviteCode(ctx.player.name, canonicalPhone),
        updatedAtMs: nowMs,
      };
      const nextStore = persistPlayerUpdate(
        ctx.store,
        updatedPlayer,
        false,
        ctx.store.transactions,
        undefined,
        ctx.isGuestSession
      );
      writeStore(nextStore);
      await Promise.all([
        pushLedgerToRemote(nextStore),
        syncBotPlayerToFirestore(updatedPlayer),
      ]);
      res.json(publicStateForPlayer(nextStore, updatedPlayer, ctx.isGuestSession));
    });
  });

  // Shared Player & Wallet State
  app.get('/api/state', async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

    const rawStore = readStore();
    if (!authCheck.isAuthenticatedPlayer) {
      const [mergedLeaderboard, botUsername] = await Promise.all([
        syncLeaderboardFromRemote(rawStore.leaderboard),
        resolveTelegramBotUsername(getTelegramBotToken()),
      ]);
      res.json({
        user: {
          id: 'guest:anonymous',
          name: 'Guest Player',
          username: 'guest',
          mainWallet: 0,
          playWallet: 0,
          friendsJoined: 0,
          earnedFromRefs: 0,
          inviteCode: '',
          avatar: 'G',
        },
        transactions: [],
        leaderboard: mergedLeaderboard,
        isServerless: IS_VERCEL,
        isOwner: false,
        authenticated: false,
        botUsername,
      });
      return;
    }

    const remoteSync = await syncFullStoreFromRemote(rawStore);
    const fbHydrated = await hydrateRequestTelegramFromFirestore(remoteSync.store, req);
    let hydratedStore = fbHydrated.store;
    let ctx = resolveActiveContext(hydratedStore, req);
    let guestHydrated = false;
    if (!ctx.isTelegramSession && ctx.player.id && !ctx.player.phoneVerified) {
      const fbGuest = await hydrateTelegramPlayerFromFirestore(ctx.store, ctx.player.id);
      if (fbGuest.changed) {
        hydratedStore = fbGuest.store;
        ctx = resolveActiveContext(hydratedStore, req);
        guestHydrated = true;
      }
    }
    const [mergedLeaderboard, botUsername] = await Promise.all([
      syncLeaderboardFromRemote(ctx.store.leaderboard),
      resolveTelegramBotUsername(getTelegramBotToken()),
    ]);
    const syncedStore =
      mergedLeaderboard !== ctx.store.leaderboard
        ? { ...ctx.store, leaderboard: mergedLeaderboard }
        : ctx.store;
    if (ctx.changed || remoteSync.changed || fbHydrated.changed || guestHydrated || mergedLeaderboard !== ctx.store.leaderboard) {
      writeStore(syncedStore);
    }
    const playerSyncKey = `${ctx.player.id}:${ctx.player.playWallet}:${ctx.player.phone || ''}:${Boolean(ctx.player.phoneVerified)}:${syncedStore.transactions.length}`;
    const needsInitialFirestoreSync = !syncedPlayersThisProcess.has(playerSyncKey);
    if (ctx.changed || needsInitialFirestoreSync) {
      syncedPlayersThisProcess.add(playerSyncKey);
      if (syncedPlayersThisProcess.size > 500) {
        syncedPlayersThisProcess.clear();
      }
      if (IS_VERCEL) {
        if (ctx.changed) {
          await Promise.all([
            ctx.isTelegramSession ? pushSinglePlayerToRemote(ctx.player) : Promise.resolve(),
            pushLedgerToRemote(syncedStore),
          ]);
        }
      } else {
        if (ctx.changed && ctx.isTelegramSession) {
          void pushSinglePlayerToRemote(ctx.player);
        }
        void pushLedgerToRemote(syncedStore);
      }
    }
    res.json(
      publicStateForPlayer(
        syncedStore,
        ctx.player,
        ctx.isTelegramSession || ctx.isGuestSession,
        botUsername
      )
    );
  });

  app.post('/api/deposit', async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: 'Active player session required to deposit.' });
      return;
    }

    const { amount, method, transactionId } = req.body as {
      amount?: unknown;
      method?: unknown;
      transactionId?: unknown;
    };
    const numericAmount = Number(amount);
    const validation = validateDepositInput({
      amount: numericAmount,
      method,
      transactionId,
    });
    if (!validation.valid) {
      res.status(400).json({ error: validation.error });
      return;
    }

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const fbHydrated = await hydrateRequestTelegramFromFirestore(remoteSync.store, req);
      if (remoteSync.changed || fbHydrated.changed) {
        writeStore(fbHydrated.store);
      }
      const ctx = resolveActiveContext(fbHydrated.store, req);
      if (ctx.isTelegramSession && !ctx.player.phoneVerified) {
        res.status(403).json({
          error: 'Please share your phone number first to register your account.',
        });
        return;
      }

      const result = await executeTelebirrDeposit({
        store: ctx.store,
        player: ctx.player,
        isTelegramSession: ctx.isTelegramSession,
        isGuestSession: ctx.isGuestSession,
        rawInput: transactionId,
        expectedAmount: numericAmount,
        allowUnreachablePendingFallback: true,
      });

      if (!result.ok) {
        res.status(result.statusCode).json({ error: result.error });
        return;
      }

      await notifyAdminTransaction({
        botToken: getTelegramBotToken(),
        store: result.store,
        tx: result.tx,
        player: result.player,
        autoApproved: result.autoApproved,
      });

      if (!result.autoApproved) {
        await notifyPlayerPending({
          botToken: getTelegramBotToken(),
          store: result.store,
          tx: result.tx,
        });
      }

      res.status(201).json({
        ...publicStateForPlayer(
          result.store,
          result.player,
          ctx.isTelegramSession || ctx.isGuestSession
        ),
        autoApproved: result.autoApproved,
        ...(result.autoApproved ? { verifiedAmount: result.creditAmount } : {}),
      });
    });
  });

  app.post('/api/transfer', async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: 'Active player session required to transfer funds.' });
      return;
    }

    const { fromPhone, toPhone, amount } = req.body as {
      fromPhone?: unknown;
      toPhone?: unknown;
      amount?: unknown;
    };
    const numericAmount = Number(amount);

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const fbHydrated = await hydrateRequestTelegramFromFirestore(remoteSync.store, req);
      if (remoteSync.changed || fbHydrated.changed) {
        writeStore(fbHydrated.store);
      }
      const ctx = resolveActiveContext(fbHydrated.store, req);

      if (!ctx.isTelegramSession && !ctx.isGuestSession) {
        res.status(401).json({
          error: 'Active player session required to transfer funds.',
        });
        return;
      }

      if (ctx.isTelegramSession && !ctx.player.phoneVerified) {
        res.status(403).json({
          error: 'Please share your phone number first to transfer from your wallet.',
        });
        return;
      }

      if (
        typeof fromPhone === 'string' &&
        fromPhone.trim() &&
        ctx.player.phone &&
        normalizeEthiopianPhone(fromPhone) !== normalizeEthiopianPhone(ctx.player.phone)
      ) {
        res.status(403).json({
          error: 'Sender phone must match your own verified wallet phone.',
        });
        return;
      }

      const validation = validateTransferInput({
        senderPhone: ctx.player.phone,
        toPhone,
        amount: numericAmount,
        playWallet: ctx.player.playWallet,
      });
      if (!validation.valid) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const targetPhone = validation.normalizedToPhone;
      type RecipientTarget =
        | { kind: 'player'; key: string; profile: UserProfile }
        | { kind: 'user'; key: string; profile: UserProfile }
        | { kind: 'guest'; key: string; profile: UserProfile };

      let recipientTarget: RecipientTarget | null = null;
      for (const [pid, pl] of Object.entries(ctx.store.players || {})) {
        if (normalizeEthiopianPhone(pl.phone) === targetPhone) {
          recipientTarget = { kind: 'player', key: pid, profile: pl };
          break;
        }
      }
      if (
        !recipientTarget &&
        normalizeEthiopianPhone(ctx.store.user.phone || ctx.store.user.id) === targetPhone
      ) {
        recipientTarget = { kind: 'user', key: ctx.store.user.id, profile: ctx.store.user };
      }
      if (!recipientTarget) {
        for (const [gid, gl] of Object.entries(ctx.store.guestSessions || {})) {
          if (normalizeEthiopianPhone(gl.phone) === targetPhone) {
            recipientTarget = { kind: 'guest', key: gid, profile: gl };
            break;
          }
        }
      }

      if (!recipientTarget) {
        res.status(404).json({
          error: 'Recipient phone number is not registered in Hey Bingo yet.',
        });
        return;
      }

      if (recipientTarget.profile.id === ctx.player.id) {
        res.status(400).json({ error: 'Cannot transfer to your own wallet.' });
        return;
      }

      const senderAfter: UserProfile = {
        ...ctx.player,
        playWallet: Number((ctx.player.playWallet - numericAmount).toFixed(2)),
      };
      const recipientAfter: UserProfile = {
        ...recipientTarget.profile,
        playWallet: Number((recipientTarget.profile.playWallet + numericAmount).toFixed(2)),
      };

      const nowTime = `Today, ${formatNow()}`;
      const senderTx: Transaction = {
        id: `trf-out-${crypto.randomBytes(4).toString('hex')}`,
        userId: ctx.player.id,
        userName: ctx.player.name,
        ...(ctx.player.phone ? { userPhone: ctx.player.phone } : {}),
        type: 'transfer_out',
        amount: numericAmount,
        timestamp: nowTime,
        status: 'success',
        method: `To ${recipientAfter.name}`,
        accountNumber: targetPhone,
      };
      const recipientTx: Transaction = {
        id: `trf-in-${crypto.randomBytes(4).toString('hex')}`,
        userId: recipientAfter.id,
        userName: recipientAfter.name,
        ...(recipientAfter.phone ? { userPhone: recipientAfter.phone } : {}),
        type: 'transfer_in',
        amount: numericAmount,
        timestamp: nowTime,
        status: 'success',
        method: `From ${ctx.player.name}`,
        accountNumber: normalizeEthiopianPhone(ctx.player.phone || '') || ctx.player.name,
      };

      const nextTransactions = [senderTx, recipientTx, ...ctx.store.transactions];
      let nextStore = persistPlayerUpdate(
        ctx.store,
        senderAfter,
        ctx.isTelegramSession,
        nextTransactions,
        undefined,
        ctx.isGuestSession
      );

      if (recipientTarget.kind === 'player') {
        nextStore = {
          ...nextStore,
          players: {
            ...(nextStore.players || {}),
            [recipientTarget.key]: recipientAfter,
          },
          ...(isOwnerPhone(targetPhone)
            ? { user: { ...nextStore.user, playWallet: recipientAfter.playWallet } }
            : {}),
        };
      } else if (recipientTarget.kind === 'user') {
        nextStore = {
          ...nextStore,
          user: recipientAfter,
        };
      } else {
        nextStore = {
          ...nextStore,
          guestSessions: {
            ...(nextStore.guestSessions || {}),
            [recipientTarget.key]: recipientAfter,
          },
        };
      }

      // Keep store.user synced when owner sends via Telegram session
      if (isOwnerPhone(senderAfter.phone) && ctx.isTelegramSession) {
        nextStore = {
          ...nextStore,
          user: { ...nextStore.user, playWallet: senderAfter.playWallet },
        };
      }

      writeStore(nextStore);
      await Promise.all([
        ctx.isTelegramSession || recipientTarget.kind === 'player'
          ? pushPlayersToRemote(nextStore.players || {})
          : Promise.resolve(),
        pushLedgerToRemote(nextStore),
      ]);
      res.json({
        ...publicStateForPlayer(
          nextStore,
          senderAfter,
          ctx.isTelegramSession || ctx.isGuestSession
        ),
        transfer: {
          amount: numericAmount,
          toPhone: targetPhone,
          recipientName: recipientAfter.name,
        },
      });
    });
  });

  app.post('/api/withdraw', async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: 'Active player session required to withdraw.' });
      return;
    }

    const { amount, method, accountNumber, fullName } = req.body as {
      amount?: unknown;
      method?: unknown;
      accountNumber?: unknown;
      fullName?: unknown;
    };
    const numericAmount = Number(amount);

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const fbHydrated = await hydrateRequestTelegramFromFirestore(remoteSync.store, req);
      if (remoteSync.changed || fbHydrated.changed) {
        writeStore(fbHydrated.store);
      }
      const ctx = resolveActiveContext(fbHydrated.store, req);
      if (ctx.isTelegramSession && !ctx.player.phoneVerified) {
        res.status(403).json({
          error: 'Please share your phone number first to register your account.',
        });
        return;
      }

      const validation = validateWithdrawInput({
        amount: numericAmount,
        method,
        accountNumber,
        fullName,
        playWallet: ctx.player.playWallet,
      });
      if (!validation.valid) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const updated = createWithdrawalTransaction(
        {
          user: ctx.player,
          transactions: ctx.store.transactions,
          leaderboard: ctx.store.leaderboard,
        },
        {
          id: `wd-${crypto.randomBytes(5).toString('hex')}`,
          amount: numericAmount,
          method: method as 'Telebirr' | 'CBE',
          accountNumber: accountNumber as string,
          accountName:
            typeof fullName === 'string' && fullName.trim()
              ? fullName.trim()
              : ctx.player.name,
          timestamp: `Today, ${formatNow()}`,
        }
      );

      let nextStore = persistPlayerUpdate(
        ctx.store,
        updated.user,
        ctx.isTelegramSession,
        updated.transactions,
        undefined,
        ctx.isGuestSession
      );
      if (isOwnerIdentity(updated.user) && ctx.isTelegramSession) {
        nextStore = {
          ...nextStore,
          user: { ...nextStore.user, playWallet: updated.user.playWallet },
        };
      }
      writeStore(nextStore);
      await Promise.all([
        ctx.isTelegramSession
          ? pushPlayersToRemote(nextStore.players || {})
          : Promise.resolve(),
        pushLedgerToRemote(nextStore),
      ]);
      await Promise.all([
        notifyAdminTransaction({
          botToken: getTelegramBotToken(),
          store: nextStore,
          tx: updated.transactions[0],
          player: updated.user,
        }),
        notifyPlayerPending({
          botToken: getTelegramBotToken(),
          store: nextStore,
          tx: updated.transactions[0],
        }),
      ]);
      res
        .status(201)
        .json(
          publicStateForPlayer(
            nextStore,
            updated.user,
            ctx.isTelegramSession || ctx.isGuestSession
          )
        );
    });
  });

  app.post('/api/game/stake', async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: 'Active player session required.' });
      return;
    }

    const { stake, roomName } = req.body as { stake?: unknown; roomName?: unknown };
    const numericStake = Number(stake);
    if (!Number.isFinite(numericStake) || ![10, 20, 40].includes(numericStake)) {
      res.status(400).json({ error: 'Invalid stake amount.' });
      return;
    }

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      if (remoteSync.changed) {
        writeStore(remoteSync.store);
      }
      const ctx = resolveActiveContext(remoteSync.store, req);

      if (ctx.player.playWallet < numericStake) {
        res.status(400).json({ error: 'Insufficient play wallet balance.' });
        return;
      }

      const updatedPlayer: UserProfile = {
        ...ctx.player,
        playWallet: Number((ctx.player.playWallet - numericStake).toFixed(2)),
      };
      const cleanRoomName = typeof roomName === 'string' && roomName.trim() ? roomName.trim().slice(0, 60) : 'Bingo Card';
      const updatedTransactions: Transaction[] = [
        {
          id: `stk-${crypto.randomBytes(5).toString('hex')}`,
          userId: ctx.player.id,
          userName: ctx.player.name,
          ...(ctx.player.phone ? { userPhone: ctx.player.phone } : {}),
          type: 'stake',
          amount: numericStake,
          timestamp: `Today, ${formatNow()}`,
          status: 'success',
          method: cleanRoomName,
        },
        ...ctx.store.transactions,
      ];

      const prevPending = ctx.store.playerTokenMeta?.[ctx.player.id]?.pendingLocalStakes || [];
      const nextPending = [
        ...prevPending,
        { stake: numericStake, roomName: cleanRoomName, ts: Date.now() },
      ].slice(-4);

      const nextStore = persistPlayerUpdate(
        ctx.store,
        updatedPlayer,
        ctx.isTelegramSession,
        updatedTransactions,
        undefined,
        ctx.isGuestSession,
        { pendingLocalStakes: nextPending }
      );
      writeStore(nextStore);
      await Promise.all([
        ctx.isTelegramSession
          ? pushPlayersToRemote(nextStore.players || {})
          : Promise.resolve(),
        pushLedgerToRemote(nextStore),
      ]);
      res.json(
        publicStateForPlayer(
          nextStore,
          updatedPlayer,
          ctx.isTelegramSession || ctx.isGuestSession
        )
      );
    });
  });

  app.post('/api/game/win', async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: 'Active player session required.' });
      return;
    }

    const { prize, roomName } = req.body as { prize?: unknown; roomName?: unknown };
    const numericPrize = Number(prize);
    if (!Number.isFinite(numericPrize) || numericPrize <= 0) {
      res.status(400).json({ error: 'Invalid prize amount.' });
      return;
    }

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      if (remoteSync.changed) {
        writeStore(remoteSync.store);
      }
      const ctx = resolveActiveContext(remoteSync.store, req);
      const pendingStakes =
        ctx.store.playerTokenMeta?.[ctx.player.id]?.pendingLocalStakes || [];
      if (pendingStakes.length === 0) {
        res.status(403).json({ error: 'No active local game stake found for this win claim.' });
        return;
      }

      const [consumedStake, ...remainingStakes] = pendingStakes;
      const maxAllowedLocalPrize = Math.min(240, consumedStake.stake * 12);
      if (numericPrize > maxAllowedLocalPrize) {
        res.status(400).json({ error: 'Claimed prize exceeds maximum round pot.' });
        return;
      }

      const baseLeaderboard = await syncLeaderboardFromRemote(ctx.store.leaderboard);

      const existing = baseLeaderboard.find((u) => u.name === ctx.player.name);
      const updatedLeaderboard = (
        existing
          ? baseLeaderboard.map((u) =>
              u.name === ctx.player.name
                ? {
                    ...u,
                    wonAmount: u.wonAmount + numericPrize,
                    gamesPlayed: u.gamesPlayed + 1,
                  }
                : u
            )
          : [
              ...baseLeaderboard,
              {
                rank: 1,
                name: ctx.player.name,
                avatar: ctx.player.avatar,
                wonAmount: numericPrize,
                gamesPlayed: 1,
              },
            ]
      )
        .sort((a, b) => b.wonAmount - a.wonAmount)
        .map((u, idx) => ({ ...u, rank: idx + 1 }));

      const updatedPlayer: UserProfile = {
        ...ctx.player,
        playWallet: Number((ctx.player.playWallet + numericPrize).toFixed(2)),
      };
      const updatedTransactions: Transaction[] = [
        {
          id: `win-${crypto.randomBytes(5).toString('hex')}`,
          userId: ctx.player.id,
          userName: ctx.player.name,
          ...(ctx.player.phone ? { userPhone: ctx.player.phone } : {}),
          type: 'win',
          amount: numericPrize,
          timestamp: `Today, ${formatNow()}`,
          status: 'success',
          method: typeof roomName === 'string' ? `${roomName} Win` : 'Bingo Win',
        },
        ...ctx.store.transactions,
      ];

      const nextStore = persistPlayerUpdate(
        ctx.store,
        updatedPlayer,
        ctx.isTelegramSession,
        updatedTransactions,
        updatedLeaderboard,
        ctx.isGuestSession,
        { pendingLocalStakes: remainingStakes }
      );
      writeStore(nextStore);
      await Promise.all([
        pushLeaderboardToRemote(nextStore.leaderboard),
        ctx.isTelegramSession
          ? pushPlayersToRemote(nextStore.players || {})
          : Promise.resolve(),
        pushLedgerToRemote(nextStore),
      ]);
      res.json(
        publicStateForPlayer(
          nextStore,
          updatedPlayer,
          ctx.isTelegramSession || ctx.isGuestSession
        )
      );
    });
  });

  // Shared Multi-User Room Synchronization Endpoints & Real-Time Hub
  const roomSubscribers = new Set<(roomId: string, now: number) => void>();

  const notifyRoomSubscribers = (roomId: string, now: number) => {
    for (const listener of roomSubscribers) {
      try {
        listener(roomId, now);
      } catch {
        // ignore listener errors
      }
    }
  };

  const findStorePlayerByRoomId = (
    store: PersistedStore,
    roomPlayerId: string
  ): {
    player: UserProfile | null;
    isTelegramSession: boolean;
    isGuestSession: boolean;
  } => {
    if (roomPlayerId.startsWith('tg:')) {
      const id = roomPlayerId.slice(3);
      return {
        player: store.players?.[id] || null,
        isTelegramSession: true,
        isGuestSession: false,
      };
    }
    if (roomPlayerId.startsWith('client:')) {
      const cid = roomPlayerId.slice(7);
      return {
        player: store.guestSessions?.[cid] || null,
        isTelegramSession: false,
        isGuestSession: true,
      };
    }
    return {
      player: store.user,
      isTelegramSession: false,
      isGuestSession: false,
    };
  };

  const settleRoomEffects = (
    initialStore: PersistedStore,
    initialRoom: SharedRoomState
  ): { store: PersistedStore; room: SharedRoomState; changed: boolean } => {
    let nextStore = initialStore;
    let nextRoom = initialRoom;
    let changed = false;

    // 1. Atomic server-side stake deduction when room enters playing
    if (nextRoom.phase === 'playing') {
      const roundKey = `${nextRoom.id}:${nextRoom.roundNumber}`;
      const stakedSet = new Set(nextRoom.stakedPlayerIds || []);
      const groupedCartelas: Record<string, string[]> = {};
      for (const [cartelaKey, owner] of Object.entries(nextRoom.takenCartelas)) {
        if (!groupedCartelas[owner.playerId]) groupedCartelas[owner.playerId] = [];
        groupedCartelas[owner.playerId].push(cartelaKey);
      }

      for (const [pid, cartelaKeys] of Object.entries(groupedCartelas)) {
        if (stakedSet.has(pid)) continue;
        const found = findStorePlayerByRoomId(nextStore, pid);
        const alreadyStakedInMeta = Boolean(
          found.player &&
            nextStore.playerTokenMeta?.[found.player.id]?.stakedKeys?.includes(roundKey)
        );
        if (found.player && !alreadyStakedInMeta) {
          const stakeCost = cartelaKeys.length * nextRoom.stake;
          if (stakeCost > 0) {
            const updatedPlayer: UserProfile = {
              ...found.player,
              playWallet: Math.max(
                0,
                Number((found.player.playWallet - stakeCost).toFixed(2))
              ),
            };
            const stakeTx: Transaction = {
              id: `stk-${crypto.randomBytes(5).toString('hex')}`,
              userId: found.player.id,
              userName: found.player.name,
              ...(found.player.phone ? { userPhone: found.player.phone } : {}),
              type: 'stake',
              amount: stakeCost,
              timestamp: `Today, ${formatNow()}`,
              status: 'success',
              method: nextRoom.name,
            };
            const prevMeta = nextStore.playerTokenMeta?.[found.player.id];
            nextStore = persistPlayerUpdate(
              nextStore,
              updatedPlayer,
              found.isTelegramSession,
              [stakeTx, ...nextStore.transactions],
              undefined,
              found.isGuestSession,
              {
                stakedKeys: Array.from(
                  new Set([...(prevMeta?.stakedKeys || []), roundKey])
                ).slice(-10),
              }
            );
          }
        }
        stakedSet.add(pid);
        changed = true;
      }

      if (changed) {
        nextRoom = {
          ...nextRoom,
          stakedPlayerIds: Array.from(stakedSet),
        };
      }
    }

    // 2. Atomic server-side win payout & delta reconciliation for simultaneous co-winners
    const winnerList = (
      nextRoom.winners && nextRoom.winners.length > 0
        ? nextRoom.winners
        : nextRoom.winner && nextRoom.winner.playerId !== 'system'
        ? [nextRoom.winner]
        : []
    ).filter((w) => Boolean(w && w.playerId !== 'system' && w.prize > 0));

    if (
      nextRoom.phase === 'winner' &&
      !nextRoom.payoutSettled &&
      winnerList.length > 0
    ) {
      const roundKey = `${nextRoom.id}:${nextRoom.roundNumber}`;
      const settledMap: Record<string, number> = {
        ...(nextRoom.settledWinnerPayouts || {}),
      };

      for (const w of winnerList) {
        const winnerPid = w.playerId;
        const targetShare = Number(w.prize.toFixed(2));
        const alreadyPaid = Number((settledMap[winnerPid] || 0).toFixed(2));
        const delta = Number((targetShare - alreadyPaid).toFixed(2));
        const found = findStorePlayerByRoomId(nextStore, winnerPid);
        const alreadyWonInMeta = Boolean(
          found.player &&
            nextStore.playerTokenMeta?.[found.player.id]?.wonKeys?.includes(roundKey)
        );

        if (alreadyPaid === 0 && alreadyWonInMeta) {
          settledMap[winnerPid] = targetShare;
          continue;
        }

        if (found.player && delta !== 0) {
          const existingLb = nextStore.leaderboard.find(
            (u) => u.name === found.player!.name
          );
          const updatedLeaderboard = (
            existingLb
              ? nextStore.leaderboard.map((u) =>
                  u.name === found.player!.name
                    ? {
                        ...u,
                        wonAmount: Math.max(
                          0,
                          Number((u.wonAmount + delta).toFixed(2))
                        ),
                        gamesPlayed:
                          alreadyPaid === 0 ? u.gamesPlayed + 1 : u.gamesPlayed,
                      }
                    : u
                )
              : delta > 0
              ? [
                  ...nextStore.leaderboard,
                  {
                    rank: 1,
                    name: found.player.name,
                    avatar: found.player.avatar,
                    wonAmount: targetShare,
                    gamesPlayed: 1,
                  },
                ]
              : nextStore.leaderboard
          )
            .sort((a, b) => b.wonAmount - a.wonAmount)
            .map((u, idx) => ({ ...u, rank: idx + 1 }));

          const updatedWinner: UserProfile = {
            ...found.player,
            playWallet: Math.max(
              0,
              Number((found.player.playWallet + delta).toFixed(2))
            ),
          };
          const winTxId = `win-${nextRoom.id}-r${nextRoom.roundNumber}-${sanitizeDocId(
            winnerPid,
            'pl'
          )}`;
          const hasExistingTx = nextStore.transactions.some(
            (tx) => tx.id === winTxId
          );
          const nextTransactions = hasExistingTx
            ? nextStore.transactions.map((tx) =>
                tx.id === winTxId
                  ? {
                      ...tx,
                      amount: targetShare,
                      timestamp: `Today, ${formatNow()}`,
                    }
                  : tx
              )
            : [
                {
                  id: winTxId,
                  userId: found.player.id,
                  userName: found.player.name,
                  ...(found.player.phone
                    ? { userPhone: found.player.phone }
                    : {}),
                  type: 'win' as const,
                  amount: targetShare,
                  timestamp: `Today, ${formatNow()}`,
                  status: 'success' as const,
                  method: `${nextRoom.name} Win`,
                },
                ...nextStore.transactions,
              ];

          const prevMeta = nextStore.playerTokenMeta?.[found.player.id];
          nextStore = persistPlayerUpdate(
            nextStore,
            updatedWinner,
            found.isTelegramSession,
            nextTransactions,
            updatedLeaderboard,
            found.isGuestSession,
            {
              wonKeys: Array.from(
                new Set([...(prevMeta?.wonKeys || []), roundKey])
              ).slice(-10),
            }
          );
        }

        settledMap[winnerPid] = targetShare;
      }

      nextRoom = {
        ...nextRoom,
        settledWinnerPayouts: settledMap,
        payoutSettled: true,
      };
      changed = true;
    }

    return { store: nextStore, room: nextRoom, changed };
  };

  const mergeCartelaTicket = (
    room: SharedRoomState,
    req: Request,
    playerId: string,
    playerName: string,
    now: number
  ): SharedRoomState => {
    const rawHeader = req.headers['x-cartela-ticket'];
    const token = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || '';
    const ticket = verifyCartelaTicket(token, now);
    if (
      !ticket ||
      ticket.roomId !== room.id ||
      ticket.roundNumber !== room.roundNumber ||
      ticket.playerId !== playerId
    ) {
      return room;
    }
    const mergedTaken = { ...room.takenCartelas };
    let mutated = false;
    for (const cNum of ticket.cartelas) {
      const key = String(cNum);
      if (!mergedTaken[key]) {
        mergedTaken[key] = {
          playerId,
          playerName: ticket.playerName || playerName,
        };
        mutated = true;
      }
    }
    return mutated ? { ...room, takenCartelas: mergedTaken } : room;
  };

  const syncAllRooms = (
    store: PersistedStore,
    now: number,
    ticketHydrator?: {
      roomId: 'room-10' | 'room-20';
      req: Request;
      playerId: string;
      playerName: string;
    }
  ) => {
    let workingStore = store;
    const baseRooms = workingStore.rooms || createInitialRooms(now);
    const nextRooms: Record<string, SharedRoomState> = { ...baseRooms };
    const nextSelectingAtMap: Record<string, number> = {};
    let changed = !workingStore.rooms;
    const changedRoomIds: string[] = [];

    for (const id of ['room-10', 'room-20'] as const) {
      const roomName =
        id === 'room-10'
          ? 'Stake 10 Birr'
          : 'Stake 20 Birr';
      const stake = id === 'room-10' ? 10 : 20;
      let existing =
        nextRooms[id] ||
        createInitialSharedRoom({
          id,
          name: roomName,
          stake,
          now: getAlignedRoomStart(now),
        });

      let targetRoom: SharedRoomState;
      let roomAdvanced = false;
      if (IS_VERCEL) {
        if (ticketHydrator && ticketHydrator.roomId === id) {
          existing = mergeCartelaTicket(
            existing,
            ticketHydrator.req,
            ticketHydrator.playerId,
            ticketHydrator.playerName,
            now
          );
        }
        const computed = computeServerlessRoomState({
          id,
          name: roomName,
          stake,
          now,
          previousRoom: existing,
        });
        targetRoom = computed.room;
        nextSelectingAtMap[id] = computed.nextSelectingAt;
        roomAdvanced =
          existing.roundNumber !== targetRoom.roundNumber ||
          existing.phase !== targetRoom.phase ||
          existing.calledNumbers.length !== targetRoom.calledNumbers.length;
      } else {
        if (ticketHydrator && ticketHydrator.roomId === id) {
          existing = mergeCartelaTicket(
            existing,
            ticketHydrator.req,
            ticketHydrator.playerId,
            ticketHydrator.playerName,
            now
          );
        }
        const advanced = advanceSharedRoomState(existing, now);
        targetRoom = advanced.room;
        roomAdvanced = advanced.changed;
      }

      const settled = settleRoomEffects(workingStore, targetRoom);
      workingStore = settled.store;
      nextRooms[id] = settled.room;
      if (roomAdvanced || settled.changed) {
        changed = true;
        changedRoomIds.push(id);
      }
    }

    return {
      store: changed ? { ...workingStore, rooms: nextRooms } : workingStore,
      rooms: nextRooms,
      nextSelectingAtMap,
      changed,
      changedRoomIds,
    };
  };

  const formatRoomSummary = (r: SharedRoomState): Room => ({
    id: r.id,
    name: r.name,
    stake: r.stake,
    pot: computeRoomPot(r.takenCartelas, r.stake),
    playersCount: countTakenPlayers(r.takenCartelas),
    status: r.phase === 'selecting' ? 'waiting' : r.phase === 'winner' ? 'ended' : 'playing',
    calledCount: r.calledNumbers.length,
    totalNumbers: 75,
  });

  const formatRoomDetail = (
    r: SharedRoomState,
    playerId: string,
    playerName: string,
    now: number,
    player?: UserProfile,
    meta?: PlayerTokenMeta,
    nextSelectingAt?: number,
    allowEmptyTicket: boolean = false
  ) => {
    const myCartelas = findPlayerSelectedCartelas(r.takenCartelas, playerId);
    const ticket = signCartelaTicket({
      roomId: r.id,
      roundNumber: r.roundNumber,
      playerId,
      playerName,
      cartelas: myCartelas,
      now,
      allowEmpty: allowEmptyTicket,
    });
    const redactedTakenCartelas: TakenCartelasMap = {};
    for (const [key, owner] of Object.entries(r.takenCartelas || {})) {
      if (!owner) continue;
      if (owner.playerId === playerId) {
        redactedTakenCartelas[key] = {
          playerId: owner.playerId,
          playerName: owner.playerName,
        };
      } else {
        redactedTakenCartelas[key] = {
          playerId: '__other__',
          playerName: '',
        };
      }
    }
    return {
      id: r.id,
      name: r.name,
      stake: r.stake,
      roundNumber: r.roundNumber,
      phase: r.phase,
      phaseStartedAt: r.phaseStartedAt,
      phaseEndsAt: r.phaseEndsAt,
      takenCartelas: redactedTakenCartelas,
      calledNumbers: r.calledNumbers,
      currentNumber: r.currentNumber,
      recentCalls: r.recentCalls,
      winner: r.winner,
      winners: r.winners,
      playerId,
      ...(player ? { playerPlayWallet: player.playWallet, walletToken: signWalletToken(player, meta) } : {}),
      isServerless: IS_VERCEL,
      playersCount: countTakenPlayers(r.takenCartelas),
      pot: computeRoomPot(r.takenCartelas, r.stake),
      mySelectedCartela: findPlayerSelectedCartela(r.takenCartelas, playerId),
      mySelectedCartelas: myCartelas,
      myLockedCartelas: getLockedCartelasForPlayer(r.lockedCartelas, playerId),
      cartelaTicket: ticket,
      ...(nextSelectingAt ? { nextSelectingAt } : {}),
      secondsRemaining:
        r.phaseEndsAt > 0 ? Math.max(0, Math.ceil((r.phaseEndsAt - now) / 1000)) : 0,
      serverNow: now,
    };
  };

  app.locals.roomHub = {
    tick: () => {
      const now = Date.now();
      const store = readStore();
      const synced = syncAllRooms(store, now);
      if (synced.changed) {
        writeStore(synced.store);
        if (synced.store.transactions.length !== store.transactions.length) {
          void pushLedgerToRemote(synced.store);
        }
        for (const id of synced.changedRoomIds) {
          notifyRoomSubscribers(id, now);
        }
      }
      return synced.changed;
    },
    subscribe: (listener: (roomId: string, now: number) => void) => {
      roomSubscribers.add(listener);
      return () => {
        roomSubscribers.delete(listener);
      };
    },
    getRoomDetailForSession: (
      roomId: 'room-10' | 'room-20',
      session: { initData?: string; tgSession?: string; clientId?: string }
    ) => {
      const now = Date.now();
      const store = readStore();
      const rawInit = (session.initData || '').trim();
      const botToken = getTelegramBotToken();
      if (rawInit && (!botToken || !extractVerifiedTelegramUser(rawInit, botToken))) {
        return { error: 'Invalid Telegram initData signature.' };
      }
      const rawTgSess = (session.tgSession || '').trim();
      if (!rawInit && rawTgSess && !verifyTelegramSessionToken(rawTgSess)) {
        return { error: 'Invalid Telegram session token.' };
      }
      const ctx = resolveSessionContext(store, session);
      const synced = syncAllRooms(ctx.store, now);
      if (ctx.changed || synced.changed) {
        writeStore(synced.store);
      }
      if (ctx.isAnonymousSession) {
        return formatRoomDetail(
          synced.rooms[roomId],
          ctx.roomPlayerId,
          ctx.player.name,
          now
        );
      }
      const updatedPlayer =
        findStorePlayerByRoomId(synced.store, ctx.roomPlayerId).player ||
        ctx.player;
      return formatRoomDetail(
        synced.rooms[roomId],
        ctx.roomPlayerId,
        updatedPlayer.name,
        now,
        updatedPlayer,
        synced.store.playerTokenMeta?.[updatedPlayer.id],
        synced.nextSelectingAtMap[roomId]
      );
    },
  };

  app.get('/api/rooms', async (_req, res) => {
    const now = Date.now();
    await withMutationLock(getStorePath(), async () => {
      let store = readStore();
      if (IS_VERCEL && getRemoteStoreConfig()) {
        const remoteRooms = await syncRoomsFromRemote(store.rooms || createInitialRooms(now));
        if (remoteRooms.changed) {
          store = { ...store, rooms: remoteRooms.rooms };
        }
      }
      const synced = syncAllRooms(store, now);
      if (synced.changed) {
        writeStore(synced.store);
        for (const id of synced.changedRoomIds) {
          notifyRoomSubscribers(id, now);
        }
      }
      res.json([
        formatRoomSummary(synced.rooms['room-10']),
        formatRoomSummary(synced.rooms['room-20']),
      ]);
    });
  });

  app.get('/api/rooms/:roomId', async (req, res) => {
    const { roomId } = req.params;
    if (
      roomId !== 'room-10' &&
      roomId !== 'room-20'
    ) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

    const now = Date.now();
    await withMutationLock(getStorePath(), async () => {
      let store = readStore();
      if (IS_VERCEL && getRemoteStoreConfig()) {
        const remoteRooms = await syncRoomsFromRemote(store.rooms || createInitialRooms(now), true);
        if (remoteRooms.changed) {
          store = { ...store, rooms: remoteRooms.rooms };
        }
      }
      const ctx = resolveActiveContext(store, req);
      const synced = syncAllRooms(
        ctx.store,
        now,
        ctx.isAnonymousSession
          ? undefined
          : {
              roomId,
              req,
              playerId: ctx.roomPlayerId,
              playerName: ctx.player.name,
            }
      );

      const hydratedRoom = ctx.isAnonymousSession
        ? synced.rooms[roomId]
        : mergeCartelaTicket(
            synced.rooms[roomId],
            req,
            ctx.roomPlayerId,
            ctx.player.name,
            now
          );
      const resettled = settleRoomEffects(synced.store, hydratedRoom);
      const finalStore: PersistedStore =
        resettled.room !== synced.rooms[roomId] || resettled.changed
          ? {
              ...resettled.store,
              rooms: {
                ...synced.rooms,
                [roomId]: resettled.room,
              },
            }
          : resettled.store;

      if (ctx.changed || synced.changed || resettled.changed || hydratedRoom !== synced.rooms[roomId]) {
        writeStore(finalStore);
        if (IS_VERCEL && (synced.changed || resettled.changed || hydratedRoom !== synced.rooms[roomId])) {
          await Promise.all([
            pushRoomsToRemote(finalStore.rooms),
            resettled.changed ? pushLedgerToRemote(finalStore) : Promise.resolve(),
          ]);
        } else if (resettled.changed) {
          void pushLedgerToRemote(finalStore);
        }
        for (const id of synced.changedRoomIds) {
          notifyRoomSubscribers(id, now);
        }
      }
      if (ctx.isAnonymousSession) {
        res.json(
          formatRoomDetail(
            resettled.room,
            ctx.roomPlayerId,
            ctx.player.name,
            now,
            undefined,
            undefined,
            synced.nextSelectingAtMap[roomId]
          )
        );
        return;
      }
      const latestPlayer =
        findStorePlayerByRoomId(finalStore, ctx.roomPlayerId).player || ctx.player;
      res.json(
        formatRoomDetail(
          resettled.room,
          ctx.roomPlayerId,
          latestPlayer.name,
          now,
          latestPlayer,
          finalStore.playerTokenMeta?.[latestPlayer.id],
          synced.nextSelectingAtMap[roomId]
        )
      );
    });
  });

  app.post('/api/rooms/:roomId/select', async (req, res) => {
    const { roomId } = req.params;
    if (
      roomId !== 'room-10' &&
      roomId !== 'room-20'
    ) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: 'Active player session required to select a cartela.' });
      return;
    }

    const now = Date.now();
    await withMutationLock(getStorePath(), async () => {
      let store = readStore();
      if (IS_VERCEL && getRemoteStoreConfig()) {
        const [remoteSync, remoteRooms] = await Promise.all([
          syncFullStoreFromRemote(store),
          syncRoomsFromRemote(store.rooms || createInitialRooms(now), true),
        ]);
        store = remoteSync.store;
        if (remoteRooms.changed) {
          store = { ...store, rooms: remoteRooms.rooms };
        }
      }
      const ctx = resolveActiveContext(store, req);
      const rawCartela = (req.body as { cartelaNumber?: unknown })?.cartelaNumber;
      const cartelaNumber =
        rawCartela === null || rawCartela === undefined ? null : Number(rawCartela);

      const atomic = await mutateRemoteRoomsAtomic(
        ctx.store.rooms || createInitialRooms(now),
        (remoteRooms) => {
          const synced = syncAllRooms(
            { ...ctx.store, rooms: remoteRooms },
            now,
            {
              roomId,
              req,
              playerId: ctx.roomPlayerId,
              playerName: ctx.player.name,
            }
          );
          const targetRoom = mergeCartelaTicket(
            synced.rooms[roomId],
            req,
            ctx.roomPlayerId,
            ctx.player.name,
            now
          );

          if (targetRoom.phase !== 'selecting') {
            return {
              ok: false,
              status: 409,
              error: 'Cartela selection has already closed for this round.',
              rooms: synced.rooms,
            };
          }

          const currentMine = findPlayerSelectedCartelas(
            targetRoom.takenCartelas,
            ctx.roomPlayerId
          );
          if (cartelaNumber === null) {
            if (currentMine.length > 0) {
              return {
                ok: false,
                status: 409,
                error: `Selected cartela (${currentMine.join(', ')}) cannot be changed or removed.`,
                rooms: synced.rooms,
              };
            }
          } else {
            const existingOwner = targetRoom.takenCartelas[String(cartelaNumber)];
            if (existingOwner?.playerId === ctx.roomPlayerId) {
              return {
                ok: false,
                status: 409,
                error: `Cartela ${cartelaNumber} is already selected and cannot be changed.`,
                rooms: synced.rooms,
              };
            }
            if (currentMine.length >= MAX_CARTELAS_PER_PLAYER) {
              return {
                ok: false,
                status: 400,
                error: `Maximum ${MAX_CARTELAS_PER_PLAYER} cartelas allowed per round.`,
                rooms: synced.rooms,
              };
            }
            const otherRoomId: 'room-10' | 'room-20' =
              roomId === 'room-10' ? 'room-20' : 'room-10';
            const otherRoom = synced.rooms[otherRoomId];
            const otherSelectingCost =
              otherRoom && otherRoom.phase === 'selecting'
                ? findPlayerSelectedCartelas(
                    otherRoom.takenCartelas,
                    ctx.roomPlayerId
                  ).length * otherRoom.stake
                : 0;
            const neededBalance =
              (currentMine.length + 1) * targetRoom.stake + otherSelectingCost;
            const latestBal =
              findStorePlayerByRoomId(synced.store, ctx.roomPlayerId).player
                ?.playWallet ?? ctx.player.playWallet;
            if (latestBal < neededBalance) {
              return {
                ok: false,
                status: 400,
                error: `Need ${neededBalance} Birr balance to hold ${currentMine.length + 1} cartelas.`,
                rooms: synced.rooms,
              };
            }
          }

          const selection = selectOrReleaseCartela({
            takenCartelas: targetRoom.takenCartelas,
            cartelaNumber,
            playerId: ctx.roomPlayerId,
            playerName: ctx.player.name,
          });
          if (!selection.ok) {
            return {
              ok: false,
              status: 409,
              error: selection.error,
              rooms: synced.rooms,
            };
          }

          const wasEmptyRound = countTakenCartelas(targetRoom.takenCartelas) === 0;
          const remainingWindowMs = targetRoom.phaseEndsAt - now;
          const needsFreshSelectionWindow =
            wasEmptyRound &&
            cartelaNumber !== null &&
            remainingWindowMs < (SELECTION_DURATION_SECONDS - 5) * 1000;
          const nextPhaseStartedAt = needsFreshSelectionWindow
            ? now
            : targetRoom.phaseStartedAt;
          const nextPhaseEndsAt = needsFreshSelectionWindow
            ? now + SELECTION_DURATION_SECONDS * 1000
            : targetRoom.phaseEndsAt > now
            ? targetRoom.phaseEndsAt
            : now + SELECTION_DURATION_SECONDS * 1000;

          const updatedRoom: SharedRoomState = {
            ...targetRoom,
            phase: 'selecting',
            phaseStartedAt: nextPhaseStartedAt,
            phaseEndsAt: nextPhaseEndsAt,
            takenCartelas: selection.takenCartelas,
          };
          const nextRooms: Record<string, SharedRoomState> = {
            ...synced.rooms,
            [roomId]: updatedRoom,
          };
          return {
            ok: true,
            rooms: nextRooms,
            result: { synced, updatedRoom, selection },
          };
        }
      );

      if (!atomic.ok) {
        const failedRoom = atomic.rooms[roomId];
        res.status(atomic.status).json({
          error: atomic.error,
          ...(failedRoom
            ? {
                room: formatRoomDetail(
                  failedRoom,
                  ctx.roomPlayerId,
                  ctx.player.name,
                  now,
                  ctx.player,
                  ctx.store.playerTokenMeta?.[ctx.player.id]
                ),
              }
            : {}),
        });
        return;
      }

      const { synced, updatedRoom, selection } = atomic.result;
      const nextStore: PersistedStore = {
        ...synced.store,
        rooms: atomic.rooms,
      };
      writeStore(nextStore);
      notifyRoomSubscribers(roomId, now);
      res.json(
        formatRoomDetail(
          updatedRoom,
          ctx.roomPlayerId,
          ctx.player.name,
          now,
          ctx.player,
          nextStore.playerTokenMeta?.[ctx.player.id],
          synced.nextSelectingAtMap[roomId],
          Boolean(req.headers['x-cartela-ticket']) || selection.selectedCartelas.length === 0
        )
      );
    });
  });

  app.post('/api/rooms/:roomId/claim-win', async (req, res) => {
    const { roomId } = req.params;
    if (
      roomId !== 'room-10' &&
      roomId !== 'room-20'
    ) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: 'Active player session required to claim BINGO.' });
      return;
    }

    const now = Date.now();
    await withMutationLock(getStorePath(), async () => {
      let store = readStore();
      if (IS_VERCEL && getRemoteStoreConfig()) {
        const [remoteSync, remoteRooms] = await Promise.all([
          syncFullStoreFromRemote(store),
          syncRoomsFromRemote(store.rooms || createInitialRooms(now), true),
        ]);
        store = remoteSync.store;
        if (remoteRooms.changed) {
          store = { ...store, rooms: remoteRooms.rooms };
        }
      }
      const ctx = resolveActiveContext(store, req);
      const rawBody = (req.body as {
        cartelaNumber?: unknown;
        currentBall?: unknown;
        currentCalledCount?: unknown;
      }) || {};
      const rawTarget = rawBody.cartelaNumber;
      const targetCartela =
        rawTarget !== undefined && rawTarget !== null && !Number.isNaN(Number(rawTarget))
          ? Number(rawTarget)
          : undefined;

      type ClaimFailureExtras = {
        notClosed?: boolean;
        cartelaNumber?: number | null;
        includeRoom?: boolean;
      };
      let failureMeta: ClaimFailureExtras = {};

      const atomic = await mutateRemoteRoomsAtomic(
        ctx.store.rooms || createInitialRooms(now),
        (remoteRooms) => {
          const synced = syncAllRooms(
            { ...ctx.store, rooms: remoteRooms },
            now,
            {
              roomId,
              req,
              playerId: ctx.roomPlayerId,
              playerName: ctx.player.name,
            }
          );
          const targetRoom = mergeCartelaTicket(
            synced.rooms[roomId],
            req,
            ctx.roomPlayerId,
            ctx.player.name,
            now
          );

          const canClaimPlaying = targetRoom.phase === 'playing';
          const canClaimCoWinner =
            targetRoom.phase === 'winner' &&
            targetRoom.winner?.playerId !== 'system' &&
            targetRoom.phaseEndsAt > now;

          if (!canClaimPlaying && !canClaimCoWinner) {
            failureMeta = { includeRoom: true };
            return {
              ok: false,
              status: 409,
              error: 'Game is not currently in play.',
              rooms: synced.rooms,
            };
          }

          const playerCartelas = findPlayerSelectedCartelas(
            targetRoom.takenCartelas,
            ctx.roomPlayerId
          );
          const outcome = evaluateBingoClaim({
            playerCartelas,
            calledNumbers: targetRoom.calledNumbers,
            targetCartela,
          });

          if (outcome.status === 'no_cartelas') {
            failureMeta = {};
            return {
              ok: false,
              status: 403,
              error: 'You do not have an active cartela in this round.',
              rooms: synced.rooms,
            };
          }

          if (outcome.status !== 'won') {
            failureMeta = {
              notClosed: true,
              cartelaNumber: targetCartela ?? playerCartelas[0] ?? null,
            };
            return {
              ok: false,
              status: 400,
              error: 'Cartela does not have a valid Bingo line yet.',
              rooms: synced.rooms,
            };
          }

          const added = addCoWinnerToRoom({
            room: targetRoom,
            playerId: ctx.roomPlayerId,
            playerName: ctx.player.name,
            cartelaNumber: outcome.winningCartela,
            now,
            phaseEndsAt: now + WINNER_DISPLAY_SECONDS * 1000,
          });

          if (!added.ok) {
            failureMeta = { includeRoom: true };
            return {
              ok: false,
              status: 409,
              error: added.error,
              rooms: synced.rooms,
            };
          }

          const nextRooms = {
            ...synced.rooms,
            [roomId]: added.room,
          };
          return {
            ok: true,
            rooms: nextRooms,
            result: { synced, winningRoom: added.room },
          };
        }
      );

      if (!atomic.ok) {
        const failedRoom = atomic.rooms[roomId];
        res.status(atomic.status).json({
          ...(failureMeta.notClosed
            ? {
                notClosed: true,
                cartelaNumber: failureMeta.cartelaNumber ?? null,
              }
            : {}),
          error: atomic.error,
          ...(failureMeta.includeRoom && failedRoom
            ? {
                room: formatRoomDetail(
                  failedRoom,
                  ctx.roomPlayerId,
                  ctx.player.name,
                  now,
                  ctx.player,
                  ctx.store.playerTokenMeta?.[ctx.player.id]
                ),
              }
            : {}),
        });
        return;
      }

      const { synced, winningRoom } = atomic.result;
      const remoteMergedLb = await syncLeaderboardFromRemote(
        synced.store.leaderboard
      );
      const storeWithMergedLb: PersistedStore =
        remoteMergedLb !== synced.store.leaderboard
          ? { ...synced.store, leaderboard: remoteMergedLb }
          : synced.store;

      const settled = settleRoomEffects(storeWithMergedLb, winningRoom);
      const nextStore: PersistedStore = {
        ...settled.store,
        rooms: {
          ...atomic.rooms,
          [roomId]: settled.room,
        },
      };
      writeStore(nextStore);
      await Promise.all([
        pushLeaderboardToRemote(nextStore.leaderboard),
        IS_VERCEL && getRemoteStoreConfig() ? pushRoomsToRemote(nextStore.rooms) : Promise.resolve(),
        pushLedgerToRemote(nextStore),
        ctx.isTelegramSession
          ? pushPlayersToRemote(nextStore.players || {})
          : Promise.resolve(),
      ]);
      notifyRoomSubscribers(roomId, now);
      const latestPlayer =
        findStorePlayerByRoomId(nextStore, ctx.roomPlayerId).player || ctx.player;
      res.json({
        ...formatRoomDetail(
          settled.room,
          ctx.roomPlayerId,
          latestPlayer.name,
          now,
          latestPlayer,
          nextStore.playerTokenMeta?.[latestPlayer.id],
          synced.nextSelectingAtMap[roomId]
        ),
        leaderboard: nextStore.leaderboard,
      });
    });
  });

  // Separate Admin Portal Auth & Monitoring API (Restricted strictly to Owner 0910961881 / @lij_makbel)
  app.get('/api/admin/status', async (req, res) => {
    const store = readStore();
    if (await isBlockedNonOwnerSessionAsync(store, req)) {
      res.status(403).json({
        configured: true,
        needsSetup: false,
        allowed: false,
        error: 'Admin panel is restricted to owner 0910961881 only.',
      });
      return;
    }
    const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    const hasClaimed = Boolean(store.adminAuth?.hash);
    res.json({
      configured: Boolean(envPasscode) || hasClaimed,
      needsSetup: !envPasscode && !hasClaimed,
      allowed: true,
      ownerOnly: true,
    });
  });

  app.post('/api/admin/setup', async (req, res) => {
    const store = readStore();
    if (await isBlockedNonOwnerSessionAsync(store, req)) {
      res.status(403).json({ error: 'Admin panel is restricted to verified owner 0910961881 only.' });
      return;
    }
    const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    if (envPasscode || store.adminAuth?.hash) {
      res.status(409).json({ error: 'Admin password is already configured.' });
      return;
    }

    const { password } = req.body as { password?: unknown };
    if (typeof password !== 'string' || password.trim().length < 4) {
      res.status(400).json({ error: 'PIN/Password must be at least 4 characters.' });
      return;
    }

    const adminAuth = hashPassword(password.trim());
    const nextStore: PersistedStore = { ...store, adminAuth };
    writeStore(nextStore);
    res.status(201).json({ token: issueAdminToken() });
  });

  app.post('/api/admin/login', async (req, res) => {
    const store = readStore();
    if (await isBlockedNonOwnerSessionAsync(store, req)) {
      res.status(403).json({ error: 'Admin panel is restricted to verified owner 0910961881 only.' });
      return;
    }

    const { password } = req.body as { password?: unknown };
    if (typeof password !== 'string' || !password) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }

    const trimmedPassword = password.trim();
    const expectedPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    if (expectedPasscode && constantTimeMatch(trimmedPassword, expectedPasscode)) {
      res.json({ token: issueAdminToken() });
      return;
    }

    if (!process.env.ADMIN_PASSCODE && store.adminAuth?.hash) {
      if (verifyPassword(trimmedPassword, store.adminAuth)) {
        res.json({ token: issueAdminToken() });
        return;
      }
    }

    res.status(401).json({ error: 'Invalid admin password.' });
  });

  app.get('/api/admin/dashboard', requireAdmin, async (_req, res) => {
    const rawStore = readStore();
    const remoteSync = await syncFullStoreFromRemote(rawStore);
    const store = remoteSync.store;
    if (remoteSync.changed) {
      writeStore(store);
    }
    const pendingDeposits = store.transactions.filter(
      (t) => t.type === 'deposit' && t.status === 'pending'
    );
    const pendingWithdrawals = store.transactions.filter(
      (t) => t.type === 'withdraw' && t.status === 'pending'
    );
    const totalApprovedDeposits = store.transactions
      .filter((t) => t.type === 'deposit' && t.status === 'success')
      .reduce((acc, t) => acc + t.amount, 0);
    const totalApprovedWithdrawals = store.transactions
      .filter((t) => t.type === 'withdraw' && t.status === 'success')
      .reduce((acc, t) => acc + t.amount, 0);

    const combinedPlayersMap: Record<string, UserProfile> = { ...(store.players || {}) };
    for (const gp of Object.values(store.guestSessions || {})) {
      if (gp && gp.id && gp.phoneVerified && gp.phone && !combinedPlayersMap[gp.id]) {
        combinedPlayersMap[gp.id] = gp;
      }
    }
    const players = sortRegisteredPlayers(Object.values(combinedPlayersMap));

    res.json({
      ...publicState(store),
      players,
      stats: {
        pendingDepositsCount: pendingDeposits.length,
        pendingWithdrawalsCount: pendingWithdrawals.length,
        totalApprovedDeposits,
        totalApprovedWithdrawals,
      },
    });
  });

  app.post('/api/admin/restore-players', requireAdmin, async (req, res) => {
    const { players: incomingPlayers } = (req.body || {}) as { players?: unknown };
    if (!Array.isArray(incomingPlayers)) {
      res.status(400).json({ error: 'players array is required.' });
      return;
    }

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const baseStore = remoteSync.store;

      const incomingMap: Record<string, UserProfile> = {};
      for (const item of incomingPlayers.slice(0, 200)) {
        if (!item || typeof item !== 'object') continue;
        const p = item as Partial<UserProfile>;
        if (typeof p.id !== 'string' || !p.id.trim()) continue;
        const phone = p.phone ? canonicalTelegramPhone(p.phone) : undefined;
        incomingMap[p.id] = {
          id: p.id.trim(),
          name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 120) : 'Player',
          username: typeof p.username === 'string' ? p.username.slice(0, 80) : '',
          ...(phone ? { phone } : {}),
          phoneVerified: Boolean(p.phoneVerified && phone),
          ...(typeof p.phoneSharedAt === 'string' ? { phoneSharedAt: p.phoneSharedAt } : {}),
          playWallet: typeof p.playWallet === 'number' && Number.isFinite(p.playWallet) ? Math.max(0, p.playWallet) : 10,
          mainWallet: typeof p.mainWallet === 'number' && Number.isFinite(p.mainWallet) ? Math.max(0, p.mainWallet) : 0,
          friendsJoined: typeof p.friendsJoined === 'number' && Number.isFinite(p.friendsJoined) ? Math.max(0, Math.floor(p.friendsJoined)) : 0,
          earnedFromRefs: typeof p.earnedFromRefs === 'number' && Number.isFinite(p.earnedFromRefs) ? Math.max(0, p.earnedFromRefs) : 0,
          botStarted: Boolean(p.botStarted),
          ...(typeof p.registeredAt === 'string' ? { registeredAt: p.registeredAt } : {}),
          avatar: typeof p.avatar === 'string' && p.avatar ? p.avatar.slice(0, 8) : 'S',
          inviteCode: resolvePlayerInviteCode({
            id: p.id.trim(),
            name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 120) : 'Player',
            phone,
            phoneVerified: Boolean(p.phoneVerified && phone),
            inviteCode: typeof p.inviteCode === 'string' ? p.inviteCode : undefined,
          }),
        };
      }

      const mergedPlayers = mergeRegisteredPlayers(baseStore.players || {}, incomingMap);
      const nextStore: PersistedStore = {
        ...baseStore,
        players: mergedPlayers,
      };
      writeStore(nextStore);
      await Promise.all([
        pushPlayersToRemote(mergedPlayers),
        pushLedgerToRemote(nextStore),
      ]);

      res.json({
        ok: true,
        players: sortRegisteredPlayers(Object.values(mergedPlayers)),
      });
    });
  });

  app.post('/api/admin/transactions/:id/resolve', requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { decision, note } = req.body as {
      decision?: unknown;
      note?: unknown;
    };

    if (decision !== 'approve' && decision !== 'reject') {
      res.status(400).json({ error: 'Decision must be approve or reject.' });
      return;
    }

    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const store = remoteSync.store;
      const resolved = resolveStoreTransactionById(
        store,
        id,
        decision,
        typeof note === 'string' ? note : undefined
      );

      if (!resolved.ok) {
        res.status(400).json({ error: resolved.error });
        return;
      }

      writeStore(resolved.store);
      await Promise.all([
        resolved.isRegisteredPlayer
          ? pushPlayersToRemote(resolved.store.players || {})
          : Promise.resolve(),
        pushLedgerToRemote(resolved.store),
      ]);
      await notifyPlayerDecision({
        botToken: getTelegramBotToken(),
        store: resolved.store,
        tx: resolved.targetTx,
        decision,
        updatedWallet: resolved.resolvedUser.playWallet,
      });
      res.json(publicState(resolved.store));
    });
  });

  app.use(
    (
      err: { status?: number; message?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      const status = typeof err?.status === 'number' && err.status >= 400 ? err.status : 500;
      if (!res.headersSent) {
        res.status(status).json({
          error:
            typeof err?.message === 'string' && status < 500
              ? err.message
              : 'Temporary server error. Please retry.',
        });
      }
    }
  );

  return app;
}
