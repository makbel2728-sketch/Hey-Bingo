import crypto from 'crypto';
import firebaseConfig from '../../firebase-applet-config.json';
import { Transaction, UserProfile } from '../types';
import { canonicalTelegramPhone, resolvePlayerInviteCode } from './playerRegistry';

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
const VALID_PLAYER_ID_RE = /^[a-zA-Z0-9_:-]+$/;
const VALID_PHONE_RE = /^(\+?251|0)?[79]\d{8}$|^\+[1-9]\d{6,14}$|^$/;

interface ServiceAccountConfig {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

let cachedServiceToken: { token: string; expiresAt: number } | null = null;

function parseServiceAccount(): ServiceAccountConfig | null {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccountConfig>;
    if (
      typeof parsed.client_email === 'string' &&
      parsed.client_email &&
      typeof parsed.private_key === 'string' &&
      parsed.private_key
    ) {
      return {
        client_email: parsed.client_email,
        private_key: parsed.private_key.replace(/\\n/g, '\n'),
        token_uri:
          typeof parsed.token_uri === 'string' && parsed.token_uri
            ? parsed.token_uri
            : 'https://oauth2.googleapis.com/token',
      };
    }
  } catch {
    // ignore malformed service account JSON
  }
  return null;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getFirestoreAccessToken(): Promise<string | null> {
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_REMOTE_IN_TEST !== '1') {
    return null;
  }
  const now = Date.now();
  if (cachedServiceToken && cachedServiceToken.expiresAt > now + 30_000) {
    return cachedServiceToken.token;
  }
  const sa = parseServiceAccount();
  if (!sa) return null;

  try {
    const iat = Math.floor(now / 1000);
    const exp = iat + 3600;
    const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        iss: sa.client_email,
        sub: sa.client_email,
        aud: tokenUri,
        scope: 'https://www.googleapis.com/auth/datastore',
        iat,
        exp,
      })
    );
    const unsigned = `${header}.${payload}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    const signature = base64UrlEncode(signer.sign(sa.private_key));
    const assertion = `${unsigned}.${signature}`;

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
    const res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    cachedServiceToken = {
      token: data.access_token,
      expiresAt: now + Math.max(60, Number(data.expires_in || 3600)) * 1000,
    };
    return cachedServiceToken.token;
  } catch {
    return null;
  }
}

export function sanitizeDocId(raw: string, fallbackPrefix: string = 'id'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 110);
  if (!cleaned || !VALID_ID_RE.test(cleaned)) {
    return `${fallbackPrefix}_${Date.now()}`;
  }
  return cleaned;
}

function clampStr(val: unknown, maxLen: number, fallback: string = ''): string {
  const s = typeof val === 'string' ? val.trim() : fallback;
  return s.slice(0, maxLen);
}

function clampNum(val: unknown, fallback: number = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(10000000, Number(n.toFixed(2)));
}

function clampPhone(val: unknown): string {
  if (typeof val !== 'string' || !val.trim()) return '';
  const canonical = canonicalTelegramPhone(val).slice(0, 20);
  return VALID_PHONE_RE.test(canonical) ? canonical : '';
}

function getFirestoreBaseUrl(): string {
  const proj = firebaseConfig.projectId;
  const db = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${proj}/databases/${db}/documents`;
}

function getApiKey(): string {
  return firebaseConfig.apiKey || '';
}

interface FirestoreDocResponse {
  fields?: Record<
    string,
    {
      stringValue?: string;
      booleanValue?: boolean;
      doubleValue?: number;
      integerValue?: string | number;
      timestampValue?: string;
    }
  >;
}

export function getSafeServerNowIso(nowMs: number = Date.now()): string {
  // Subtract 3s so local/Vercel clock skew never triggers <= request.time rule rejections
  return new Date(nowMs - 3000).toISOString();
}

async function readRegisteredPlayerDoc(
  playerKey: string,
  accessToken?: string | null
): Promise<FirestoreDocResponse | null> {
  const token = accessToken === undefined ? await getFirestoreAccessToken() : accessToken;
  if (!token) return null;
  try {
    const url = `${getFirestoreBaseUrl()}/registered_players/${playerKey}?key=${getApiKey()}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    return (await res.json()) as FirestoreDocResponse;
  } catch {
    return null;
  }
}

export async function fetchBotPlayerFromFirestore(
  playerId: string
): Promise<UserProfile | null> {
  if (!playerId) return null;
  const accessToken = await getFirestoreAccessToken();
  if (!accessToken) return null;
  const playerKey = sanitizeDocId(playerId, 'pl');
  const doc = await readRegisteredPlayerDoc(playerKey, accessToken);
  const f = doc?.fields;
  if (!f || !f.name?.stringValue) return null;

  const phone = clampPhone(f.phone?.stringValue);
  const phoneVerified = Boolean(f.phoneVerified?.booleanValue && phone);
  const playWallet = clampNum(f.playWallet?.doubleValue ?? f.playWallet?.integerValue, 0);
  const mainWallet = clampNum(f.mainWallet?.doubleValue ?? f.mainWallet?.integerValue, 0);
  const friendsJoined = Math.max(
    0,
    Math.floor(clampNum(f.friendsJoined?.integerValue ?? f.friendsJoined?.doubleValue, 0))
  );
  const earnedFromRefs = clampNum(
    f.earnedFromRefs?.doubleValue ?? f.earnedFromRefs?.integerValue,
    0
  );
  const updatedMs = f.updatedAt?.timestampValue
    ? Date.parse(f.updatedAt.timestampValue)
    : Date.now();

  return {
    id: f.playerId?.stringValue || playerId,
    name: f.name.stringValue,
    username: f.username?.stringValue || '',
    ...(phone ? { phone } : {}),
    phoneVerified,
    ...(f.phoneSharedAt?.stringValue ? { phoneSharedAt: f.phoneSharedAt.stringValue } : {}),
    playWallet,
    mainWallet,
    friendsJoined,
    earnedFromRefs,
    ...(f.botStarted?.booleanValue ? { botStarted: true } : {}),
    ...(f.registeredAt?.stringValue ? { registeredAt: f.registeredAt.stringValue } : {}),
    avatar: f.avatar?.stringValue || f.name.stringValue.charAt(0).toUpperCase() || 'P',
    inviteCode: resolvePlayerInviteCode({
      id: f.playerId?.stringValue || playerId,
      name: f.name.stringValue,
      phone,
      phoneVerified,
      inviteCode: f.inviteCode?.stringValue,
    }),
    updatedAtMs: Number.isFinite(updatedMs) ? updatedMs : Date.now(),
  };
}

export async function syncBotPlayerToFirestore(
  player: UserProfile
): Promise<{ ok: boolean; error?: string }> {
  try {
    const accessToken = await getFirestoreAccessToken();
    if (!accessToken) {
      return { ok: false, error: 'FIREBASE_SERVICE_ACCOUNT_JSON not configured.' };
    }
    const rawId = player.id || player.name || 'player';
    const playerKey = sanitizeDocId(rawId, 'pl');
    const pid = VALID_PLAYER_ID_RE.test(rawId) ? rawId : playerKey;

    const existingDoc = await readRegisteredPlayerDoc(playerKey, accessToken);
    const existingFields = existingDoc?.fields;
    const existingCreatedAt = existingFields?.createdAt?.timestampValue;
    const existingVerifiedPhone =
      existingFields?.phoneVerified?.booleanValue && existingFields?.phone?.stringValue
        ? clampPhone(existingFields.phone.stringValue)
        : '';

    const name = clampStr(player.name, 120, 'Player') || 'Player';
    const username = clampStr(player.username, 80);
    const incomingPhone = clampPhone(player.phone);
    const phone = existingVerifiedPhone || incomingPhone;
    const phoneVerified = Boolean(
      (existingVerifiedPhone && existingFields?.phoneVerified?.booleanValue) ||
        (player.phoneVerified && phone)
    );
    const phoneSharedAt = clampStr(
      player.phoneSharedAt || existingFields?.phoneSharedAt?.stringValue,
      64
    );
    const playWallet = clampNum(player.playWallet, 0);
    const mainWallet = clampNum(player.mainWallet, 0);
    const friendsJoined = Math.max(0, Math.floor(clampNum(player.friendsJoined, 0)));
    const earnedFromRefs = clampNum(player.earnedFromRefs, 0);
    const botStarted = Boolean(player.botStarted || existingFields?.botStarted?.booleanValue);
    const registeredAt = clampStr(
      player.registeredAt || existingFields?.registeredAt?.stringValue,
      64,
      new Date().toISOString()
    );
    const avatar = clampStr(player.avatar || name.charAt(0), 16, 'P');
    const inviteCode = clampStr(
      resolvePlayerInviteCode({
        id: pid,
        name,
        phone,
        phoneVerified,
        inviteCode: player.inviteCode || existingFields?.inviteCode?.stringValue,
      }),
      64
    );

    if (existingFields) {
      const prevPlay = clampNum(
        existingFields.playWallet?.doubleValue ?? existingFields.playWallet?.integerValue,
        0
      );
      const prevMain = clampNum(
        existingFields.mainWallet?.doubleValue ?? existingFields.mainWallet?.integerValue,
        0
      );
      const prevFriends = Math.max(
        0,
        Math.floor(
          clampNum(
            existingFields.friendsJoined?.integerValue ?? existingFields.friendsJoined?.doubleValue,
            0
          )
        )
      );
      const prevEarned = clampNum(
        existingFields.earnedFromRefs?.doubleValue ?? existingFields.earnedFromRefs?.integerValue,
        0
      );
      const unchanged =
        (existingFields.playerId?.stringValue || '') === pid &&
        (existingFields.name?.stringValue || '') === name &&
        (existingFields.username?.stringValue || '') === username &&
        clampPhone(existingFields.phone?.stringValue) === phone &&
        Boolean(existingFields.phoneVerified?.booleanValue) === phoneVerified &&
        prevPlay === playWallet &&
        prevMain === mainWallet &&
        prevFriends === friendsJoined &&
        prevEarned === earnedFromRefs &&
        Boolean(existingFields.botStarted?.booleanValue) === botStarted &&
        clampStr(existingFields.inviteCode?.stringValue, 64) === inviteCode;
      if (unchanged) {
        return { ok: true };
      }
    }

    const safeNowIso = getSafeServerNowIso();

    const fields: Record<string, unknown> = {
      playerId: { stringValue: pid },
      name: { stringValue: name },
      phoneVerified: { booleanValue: phoneVerified },
      playWallet: { doubleValue: playWallet },
      mainWallet: { doubleValue: mainWallet },
      createdAt: { timestampValue: existingCreatedAt || safeNowIso },
      updatedAt: { timestampValue: safeNowIso },
    };

    if (username) fields.username = { stringValue: username };
    if (phone) fields.phone = { stringValue: phone };
    if (phoneSharedAt) fields.phoneSharedAt = { stringValue: phoneSharedAt };
    if (friendsJoined > 0) fields.friendsJoined = { integerValue: String(friendsJoined) };
    if (earnedFromRefs > 0) fields.earnedFromRefs = { doubleValue: earnedFromRefs };
    if (botStarted) fields.botStarted = { booleanValue: true };
    if (registeredAt) fields.registeredAt = { stringValue: registeredAt };
    if (avatar) fields.avatar = { stringValue: avatar };
    if (inviteCode) fields.inviteCode = { stringValue: inviteCode };

    const url = `${getFirestoreBaseUrl()}/registered_players/${playerKey}?key=${getApiKey()}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) {
      const err = await res.text();
      return { ok: false, error: err };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function syncBotTransactionToFirestore(
  tx: Transaction
): Promise<{ ok: boolean; error?: string }> {
  try {
    const accessToken = await getFirestoreAccessToken();
    if (!accessToken) {
      return { ok: false, error: 'FIREBASE_SERVICE_ACCOUNT_JSON not configured.' };
    }
    const rawId = tx.id || `tx_${Date.now()}`;
    const cleanTxId = sanitizeDocId(rawId, 'tx');
    const cleanUid = sanitizeDocId(tx.userId || 'bot_player', 'u');

    const safeNowIso = getSafeServerNowIso();

    const allowedTypes = [
      'deposit',
      'withdraw',
      'win',
      'stake',
      'bet',
      'bonus',
      'transfer_in',
      'transfer_out',
    ];
    const txType = allowedTypes.includes(tx.type) ? tx.type : 'bonus';
    const status = ['pending', 'success', 'failed'].includes(tx.status)
      ? tx.status
      : 'pending';

    const fields: Record<string, unknown> = {
      txId: { stringValue: cleanTxId },
      uid: { stringValue: cleanUid },
      type: { stringValue: txType },
      amount: { doubleValue: clampNum(tx.amount, 0) },
      status: { stringValue: status },
      timestamp: { stringValue: clampStr(tx.timestamp, 64, safeNowIso) },
      createdAt: { timestampValue: safeNowIso },
      updatedAt: { timestampValue: safeNowIso },
    };

    if (tx.userId) fields.userId = { stringValue: clampStr(tx.userId, 128) };
    if (tx.userName) fields.userName = { stringValue: clampStr(tx.userName, 120) };
    const phone = clampPhone(tx.userPhone);
    if (phone) fields.userPhone = { stringValue: phone };
    if (tx.method) fields.method = { stringValue: clampStr(tx.method, 80) };
    if (tx.accountNumber) fields.accountNumber = { stringValue: clampStr(tx.accountNumber, 120) };

    const url = `${getFirestoreBaseUrl()}/transactions?documentId=${encodeURIComponent(cleanTxId)}&key=${getApiKey()}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(4000),
    });

    if (res.status === 409) {
      return { ok: true };
    }
    if (!res.ok) {
      const err = await res.text();
      if (err.includes('ALREADY_EXISTS')) {
        return { ok: true };
      }
      return { ok: false, error: err };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function syncStoreToFirestore(
  players: Record<string, UserProfile>,
  transactions: Transaction[] = [],
  options?: { maxPlayers?: number; maxTransactions?: number }
): Promise<{ syncedPlayers: number; syncedTransactions: number }> {
  const maxPlayers = options?.maxPlayers ?? 12;
  const maxTransactions = options?.maxTransactions ?? 12;

  const playerList = Object.values(players || {})
    .filter((pl) => Boolean(pl?.name || pl?.phone))
    .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))
    .slice(0, maxPlayers);

  const txList = (transactions || [])
    .filter((tx) => Boolean(tx?.id))
    .slice(0, maxTransactions);

  const [playerResults, txResults] = await Promise.all([
    Promise.all(playerList.map((pl) => syncBotPlayerToFirestore(pl))),
    Promise.all(txList.map((tx) => syncBotTransactionToFirestore(tx))),
  ]);

  return {
    syncedPlayers: playerResults.filter((r) => r.ok).length,
    syncedTransactions: txResults.filter((r) => r.ok).length,
  };
}
