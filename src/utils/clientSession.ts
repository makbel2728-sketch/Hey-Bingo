const TAB_CLIENT_ID_KEY = 'shega_tab_client_id_v1';
const WALLET_TOKEN_PREFIX = 'shega_wallet_token_v1_';
const TG_SESSION_STORAGE_KEY = 'shega_tg_session_token_v1';

function decodeBase64UrlJson<T>(segment: string): T | null {
  if (!segment || typeof window === 'undefined') return null;
  try {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((segment.length + 3) % 4);
    const json = window.atob(padded);
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

export function getTelegramSessionToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = (params.get('tg_auth') || '').trim();
    if (fromUrl) {
      try {
        window.sessionStorage.setItem(TG_SESSION_STORAGE_KEY, fromUrl);
      } catch {}
      return fromUrl;
    }
    return window.sessionStorage.getItem(TG_SESSION_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function getTelegramUserHintFromSession(): {
  id: string;
  name?: string;
  username?: string;
} | null {
  if (typeof window === 'undefined') return null;
  const tgUser = (
    window as unknown as {
      Telegram?: {
        WebApp?: {
          initDataUnsafe?: {
            user?: { id?: number | string; first_name?: string; last_name?: string; username?: string };
          };
        };
      };
    }
  ).Telegram?.WebApp?.initDataUnsafe?.user;
  if (tgUser?.id !== undefined && tgUser?.id !== null) {
    const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ').trim();
    return {
      id: String(tgUser.id),
      ...(name ? { name } : {}),
      ...(tgUser.username ? { username: tgUser.username } : {}),
    };
  }
  const token = getTelegramSessionToken();
  if (!token) return null;
  const [payloadSeg] = token.split('.');
  const parsed = decodeBase64UrlJson<{
    kind?: string;
    id?: string;
    name?: string;
    username?: string;
  }>(payloadSeg || '');
  if (parsed?.kind === 'tg_session' && parsed.id) {
    return {
      id: String(parsed.id),
      ...(parsed.name ? { name: parsed.name } : {}),
      ...(parsed.username ? { username: parsed.username } : {}),
    };
  }
  return null;
}

export function getOrCreateTabClientId(): string {
  if (typeof window === 'undefined') return 'server';
  try {
    const existingLocal = window.localStorage.getItem(TAB_CLIENT_ID_KEY);
    if (existingLocal) return existingLocal;
    const existingSession = window.sessionStorage.getItem(TAB_CLIENT_ID_KEY);
    if (existingSession) {
      try {
        window.localStorage.setItem(TAB_CLIENT_ID_KEY, existingSession);
      } catch {}
      return existingSession;
    }
    const generated =
      typeof window.crypto?.randomUUID === 'function'
        ? window.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    try {
      window.localStorage.setItem(TAB_CLIENT_ID_KEY, generated);
    } catch {}
    try {
      window.sessionStorage.setItem(TAB_CLIENT_ID_KEY, generated);
    } catch {}
    return generated;
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

function getWalletStorageInfo(): { key: string; useLocal: boolean } {
  const tgHint = getTelegramUserHintFromSession();
  if (tgHint?.id) {
    return { key: `${WALLET_TOKEN_PREFIX}tg_${tgHint.id}`, useLocal: true };
  }
  return {
    key: `${WALLET_TOKEN_PREFIX}guest_${getOrCreateTabClientId()}`,
    useLocal: true,
  };
}

export function saveWalletToken(token: unknown): void {
  if (typeof window === 'undefined' || typeof token !== 'string' || !token) return;
  try {
    const { key, useLocal } = getWalletStorageInfo();
    if (useLocal) {
      window.localStorage.setItem(key, token);
    } else {
      window.sessionStorage.setItem(key, token);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function getWalletToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    const { key, useLocal } = getWalletStorageInfo();
    return (useLocal ? window.localStorage.getItem(key) : window.sessionStorage.getItem(key)) || '';
  } catch {
    return '';
  }
}

const CARTELA_TICKET_PREFIX = 'shega_cartela_ticket_v1_';

function getRoomTicketStorageKey(roomId: string): string {
  const tgHint = getTelegramUserHintFromSession();
  const scope = tgHint?.id
    ? `tg_${tgHint.id}`
    : `guest_${getOrCreateTabClientId()}`;
  return `${CARTELA_TICKET_PREFIX}${scope}_${roomId}`;
}

export function saveRoomCartelaTicket(roomId: string, token: unknown): void {
  if (typeof window === 'undefined' || !roomId || typeof token !== 'string' || !token) return;
  try {
    window.localStorage.setItem(getRoomTicketStorageKey(roomId), token);
  } catch {
    // ignore storage quota errors
  }
}

export function getRoomCartelaTicket(roomId: string): string {
  if (typeof window === 'undefined' || !roomId) return '';
  try {
    return window.localStorage.getItem(getRoomTicketStorageKey(roomId)) || '';
  } catch {
    return '';
  }
}

export function clearRoomCartelaTicket(roomId: string): void {
  if (typeof window === 'undefined' || !roomId) return;
  try {
    window.localStorage.removeItem(getRoomTicketStorageKey(roomId));
  } catch {
    // ignore storage quota errors
  }
}

export function getSessionHeaders(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  const headers: Record<string, string> = {
    'x-client-id': getOrCreateTabClientId(),
  };
  const initData = (
    window as unknown as {
      Telegram?: { WebApp?: { initData?: string } };
    }
  ).Telegram?.WebApp?.initData;
  if (initData) {
    headers['x-telegram-init-data'] = initData;
  }
  const tgSession = getTelegramSessionToken();
  if (tgSession) {
    headers['x-telegram-session'] = tgSession;
  }
  const walletToken = getWalletToken();
  if (walletToken) {
    headers['x-wallet-token'] = walletToken;
  }
  return headers;
}
