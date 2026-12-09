import crypto from 'crypto';

export interface TelegramIdentity {
  id: string;
  name: string;
  username: string;
}

export interface TelegramContactPayload {
  userId: string;
  phone: string;
  name: string;
}

export function normalizePhoneNumber(phone: string): string {
  const cleaned = phone.trim().replace(/[^\d+]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('00')) {
    return `+${cleaned.slice(2)}`;
  }
  return cleaned;
}

export function formatTelegramDisplayName(user: {
  first_name?: string;
  last_name?: string;
  username?: string;
}): string {
  const full = [user.first_name, user.last_name]
    .filter((p) => typeof p === 'string' && p.trim().length > 0)
    .join(' ')
    .trim();
  if (full) return full;
  if (user.username && user.username.trim()) return user.username.trim();
  return 'Player';
}

export function verifyTelegramWebAppData(
  rawQueryString: string,
  botToken: string
): Record<string, string> | null {
  if (!rawQueryString || !botToken) return null;
  try {
    const params = new URLSearchParams(rawQueryString);
    const hash = params.get('hash');
    if (!hash) return null;

    const entries: Array<[string, string]> = [];
    const parsed: Record<string, string> = {};
    params.forEach((value, key) => {
      parsed[key] = value;
      if (key !== 'hash') {
        entries.push([key, value]);
      }
    });

    entries.sort(([a], [b]) => a.localeCompare(b));
    const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(botToken)
      .digest();
    const computedHex = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const hashBuf = Buffer.from(hash, 'utf-8');
    const compBuf = Buffer.from(computedHex, 'utf-8');
    if (
      hashBuf.length !== compBuf.length ||
      !crypto.timingSafeEqual(hashBuf, compBuf)
    ) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export function extractVerifiedTelegramUser(
  initData: string,
  botToken: string
): TelegramIdentity | null {
  const verified = verifyTelegramWebAppData(initData, botToken);
  if (!verified || !verified.user) return null;
  try {
    const u = JSON.parse(verified.user) as {
      id?: number | string;
      first_name?: string;
      last_name?: string;
      username?: string;
    };
    if (!u || (typeof u.id !== 'number' && typeof u.id !== 'string')) {
      return null;
    }
    return {
      id: String(u.id),
      name: formatTelegramDisplayName(u),
      username: typeof u.username === 'string' ? u.username : '',
    };
  } catch {
    return null;
  }
}

export function extractVerifiedTelegramContact(
  contactResponse: string,
  botToken: string
): TelegramContactPayload | null {
  const verified = verifyTelegramWebAppData(contactResponse, botToken);
  if (!verified || !verified.contact) return null;
  try {
    const c = JSON.parse(verified.contact) as {
      user_id?: number | string;
      phone_number?: string;
      first_name?: string;
      last_name?: string;
    };
    if (!c || !c.user_id || !c.phone_number) return null;
    const phone = normalizePhoneNumber(c.phone_number);
    if (!phone) return null;
    return {
      userId: String(c.user_id),
      phone,
      name: formatTelegramDisplayName(c),
    };
  } catch {
    return null;
  }
}
