import { UserProfile } from '../types';
import { isValidEthiopianPhone, normalizeEthiopianPhone } from './paymentRules';

export function canonicalTelegramPhone(rawPhone: string): string {
  const cleaned = rawPhone.trim().replace(/[^\d+]/g, '');
  if (!cleaned) return '';
  if (isValidEthiopianPhone(cleaned)) {
    return normalizeEthiopianPhone(cleaned);
  }
  if (cleaned.startsWith('00')) {
    return `+${cleaned.slice(2)}`;
  }
  return cleaned;
}

export function generateHeyBingoInviteCode(seed?: string): string {
  const cleanSeed = String(seed || '').trim();
  if (cleanSeed) {
    let hash = 2166136261;
    for (let i = 0; i < cleanSeed.length; i += 1) {
      hash ^= cleanSeed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const sixDigit = 100000 + ((hash >>> 0) % 900000);
    return `Hey! Bingo ${sixDigit}`;
  }
  const randomSix = 100000 + Math.floor(Math.random() * 900000);
  return `Hey! Bingo ${randomSix}`;
}

export function formatVerifiedInviteCode(name: string, phone: string): string {
  const cleanPhone = canonicalTelegramPhone(phone || '').slice(0, 20);
  const rawName = String(name || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleanPhone) {
    return generateHeyBingoInviteCode(rawName || undefined);
  }
  if (!rawName || rawName === 'Player') {
    return cleanPhone.slice(0, 64);
  }
  const suffix = ` - ${cleanPhone}`;
  const maxNameLen = Math.max(1, 64 - suffix.length);
  return `${rawName.slice(0, maxNameLen).trim()}${suffix}`.slice(0, 64);
}

export function resolvePlayerInviteCode(player: {
  id?: string;
  name?: string;
  phone?: string;
  phoneVerified?: boolean;
  inviteCode?: string;
}): string {
  const canonicalPhone = player.phone ? canonicalTelegramPhone(player.phone) : '';
  if (player.phoneVerified && canonicalPhone) {
    return formatVerifiedInviteCode(player.name || 'Player', canonicalPhone);
  }
  const existing = String(player.inviteCode || '').trim();
  if (/^Hey! Bingo \d{6}$/.test(existing)) {
    return existing;
  }
  return generateHeyBingoInviteCode(player.id || player.name || undefined);
}

export function mergeSinglePlayer(
  local: UserProfile | undefined,
  remote: UserProfile | undefined
): UserProfile | undefined {
  if (!local) return remote;
  if (!remote) return local;

  const localPhone = local.phone ? canonicalTelegramPhone(local.phone) : '';
  const remotePhone = remote.phone ? canonicalTelegramPhone(remote.phone) : '';
  const localVerified = Boolean(local.phoneVerified && localPhone);
  const remoteVerified = Boolean(remote.phoneVerified && remotePhone);

  let chosenPhone = localPhone || remotePhone;
  let chosenPhoneSharedAt = local.phoneSharedAt || remote.phoneSharedAt;
  let chosenPhoneSharedAtMs = local.phoneSharedAtMs ?? remote.phoneSharedAtMs;

  if (remoteVerified && !localVerified) {
    chosenPhone = remotePhone;
    chosenPhoneSharedAt = remote.phoneSharedAt || local.phoneSharedAt;
    chosenPhoneSharedAtMs = remote.phoneSharedAtMs ?? local.phoneSharedAtMs;
  } else if (
    remoteVerified &&
    localVerified &&
    (remote.phoneSharedAtMs ?? 0) > 0 &&
    ((local.phoneSharedAtMs ?? 0) === 0 || (remote.phoneSharedAtMs ?? 0) < (local.phoneSharedAtMs ?? 0))
  ) {
    chosenPhone = remotePhone;
    chosenPhoneSharedAt = remote.phoneSharedAt || local.phoneSharedAt;
    chosenPhoneSharedAtMs = remote.phoneSharedAtMs;
  }

  const chosenVerified = Boolean(localVerified || remoteVerified);
  const localRegMs = local.registeredAtMs ?? 0;
  const remoteRegMs = remote.registeredAtMs ?? 0;
  const useRemoteTimestamp =
    remoteRegMs > 0 && (localRegMs === 0 || remoteRegMs < localRegMs);

  const mergedName =
    local.name && local.name !== 'Player'
      ? local.name
      : remote.name || local.name || 'Player';
  const mergedUsername = local.username || remote.username || `tg_${local.id}`;
  const candidateInvite =
    local.inviteCode && !local.inviteCode.startsWith('ref_')
      ? local.inviteCode
      : remote.inviteCode || local.inviteCode;
  const resolvedInviteCode = resolvePlayerInviteCode({
    id: local.id || remote.id,
    name: mergedName,
    phone: chosenPhone,
    phoneVerified: chosenVerified,
    inviteCode: candidateInvite,
  });

  return {
    ...remote,
    ...local,
    name: mergedName,
    username: mergedUsername,
    avatar: mergedName.charAt(0).toUpperCase() || local.avatar || remote.avatar || 'S',
    inviteCode: resolvedInviteCode,
    ...(chosenPhone ? { phone: chosenPhone } : {}),
    phoneVerified: chosenVerified,
    registeredAt: useRemoteTimestamp
      ? remote.registeredAt || local.registeredAt
      : local.registeredAt || remote.registeredAt,
    ...(localRegMs || remoteRegMs
      ? {
          registeredAtMs:
            localRegMs && remoteRegMs
              ? Math.min(localRegMs, remoteRegMs)
              : localRegMs || remoteRegMs,
        }
      : {}),
    ...(chosenPhoneSharedAt ? { phoneSharedAt: chosenPhoneSharedAt } : {}),
    ...(chosenPhoneSharedAtMs ? { phoneSharedAtMs: chosenPhoneSharedAtMs } : {}),
    botStarted: Boolean(local.botStarted || remote.botStarted),
    ...(local.botStartedAt || remote.botStartedAt
      ? { botStartedAt: local.botStartedAt || remote.botStartedAt }
      : {}),
    mainWallet: Math.max(local.mainWallet || 0, remote.mainWallet || 0),
    friendsJoined: Math.max(local.friendsJoined || 0, remote.friendsJoined || 0),
    earnedFromRefs: Math.max(local.earnedFromRefs || 0, remote.earnedFromRefs || 0),
    updatedAtMs: Math.max(local.updatedAtMs ?? 0, remote.updatedAtMs ?? 0) || undefined,
    playWallet:
      (remote.updatedAtMs ?? remote.phoneSharedAtMs ?? remote.registeredAtMs ?? 0) >
      (local.updatedAtMs ?? local.phoneSharedAtMs ?? local.registeredAtMs ?? 0)
        ? remote.playWallet
        : local.playWallet,
  };
}

export function mergeRegisteredPlayers(
  localPlayers: Record<string, UserProfile> = {},
  remotePlayers: Record<string, UserProfile> = {}
): Record<string, UserProfile> {
  const keys = new Set([
    ...Object.keys(localPlayers || {}),
    ...Object.keys(remotePlayers || {}),
  ]);
  const result: Record<string, UserProfile> = {};
  for (const key of keys) {
    const merged = mergeSinglePlayer(localPlayers[key], remotePlayers[key]);
    if (merged && merged.id) {
      result[key] = merged;
    }
  }
  return result;
}

export function sortRegisteredPlayers(players: UserProfile[]): UserProfile[] {
  return [...players].sort((a, b) => {
    if (Boolean(a.phoneVerified) !== Boolean(b.phoneVerified)) {
      return a.phoneVerified ? -1 : 1;
    }
    const timeA = a.phoneSharedAtMs || a.registeredAtMs || 0;
    const timeB = b.phoneSharedAtMs || b.registeredAtMs || 0;
    if (timeA !== timeB) {
      return timeB - timeA;
    }
    return (b.phoneSharedAt || b.registeredAt || '').localeCompare(
      a.phoneSharedAt || a.registeredAt || ''
    );
  });
}

export function escapeCsvCell(raw: unknown): string {
  const str = String(raw ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildPlayersCsv(players: UserProfile[]): string {
  const header = ['No', 'Telegram ID', 'Telegram Name', 'Username', 'Phone Number', 'Status', 'Registered At', 'Play Wallet (Birr)'];
  const rows = players.map((p, idx) => [
    idx + 1,
    p.id,
    p.name,
    p.username ? `@${p.username}` : '',
    p.phone || '',
    p.phoneVerified ? 'Verified' : p.botStarted ? 'Bot Started' : 'Pending',
    p.phoneSharedAt || p.botStartedAt || p.registeredAt || '',
    p.playWallet ?? 0,
  ]);
  return [header, ...rows]
    .map((cols) => cols.map(escapeCsvCell).join(','))
    .join('\n');
}
