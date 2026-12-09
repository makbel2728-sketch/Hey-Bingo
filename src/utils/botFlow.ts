import { PaymentMethod, Transaction } from '../types';
import { extractTelebirrTransactionId } from './telebirrVerifier';
import { isValidEthiopianPhone, normalizeEthiopianPhone } from './paymentRules';

export const DEFAULT_TELEGRAM_BOT_USERNAME = 'heybingo_bot';

export function toTelegramStartToken(
  inviteCode: string,
  playerId?: string
): string {
  const cleanCode = String(inviteCode || '').trim();
  if (/^(?:ref|hb)_[A-Za-z0-9_-]{1,60}$/.test(cleanCode)) {
    return cleanCode;
  }
  const heyBingoMatch = /^Hey!\s*Bingo\s+(\d{6})$/i.exec(cleanCode);
  if (heyBingoMatch) {
    return `hb_${heyBingoMatch[1]}`;
  }
  const cleanId = String(playerId || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '');
  if (cleanId) {
    return `hb_${cleanId}`.slice(0, 60);
  }
  const phoneDigitsMatch = /(\d{9,15})$/.exec(cleanCode.replace(/\s+/g, ''));
  if (phoneDigitsMatch) {
    return `hb_${phoneDigitsMatch[1]}`;
  }
  const fallbackSlug = cleanCode.replace(/[^A-Za-z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 56);
  return fallbackSlug ? `hb_${fallbackSlug}` : '';
}

export function buildTelegramInviteLink(
  inviteCode: string,
  botUsername?: string,
  playerId?: string
): string {
  const cleanBot =
    (botUsername || DEFAULT_TELEGRAM_BOT_USERNAME).replace(/^@/, '').trim() ||
    DEFAULT_TELEGRAM_BOT_USERNAME;
  const startToken = toTelegramStartToken(inviteCode, playerId);
  return startToken
    ? `https://t.me/${cleanBot}?start=${encodeURIComponent(startToken)}`
    : `https://t.me/${cleanBot}`;
}

export function buildTelegramShareUrl(
  inviteLink: string,
  shareText: string = '🎲 Hey! Bingo (ሄይ ቢንጎ)ን ይቀላቀሉ እና በብር ይጫወቱ! 🎁 10 ብር የእንኳን ደህና መጡ ቦነስ ይጠብቅዎታል!'
): string {
  const params = new URLSearchParams({
    url: inviteLink,
    text: shareText,
  });
  return `https://t.me/share/url?${params.toString()}`;
}

export type BotMenuAction =
  | 'start'
  | 'play'
  | 'balance'
  | 'profile'
  | 'deposit'
  | 'withdraw'
  | 'rules'
  | 'transactions'
  | 'invite'
  | 'support'
  | 'register'
  | null;

export interface BotChatSessionState {
  mode: 'deposit_awaiting_receipt' | 'withdraw_awaiting_amount' | 'withdraw_awaiting_account';
  amount?: number;
  updatedAt: number;
}

export function detectBotMenuCommand(rawText: string): {
  action: BotMenuAction;
  referralCode?: string;
} {
  const trimmed = rawText.trim();
  const lower = trimmed.toLowerCase();

  if (lower.startsWith('/start')) {
    const parts = trimmed.split(/\s+/);
    const maybeRef = parts[1]?.trim();
    return {
      action: 'start',
      ...(maybeRef && /^(?:ref|hb)_[A-Za-z0-9_-]{1,60}$/.test(maybeRef)
        ? { referralCode: maybeRef }
        : {}),
    };
  }

  if (lower.startsWith('/play') || trimmed.includes('ይጫወቱ') || lower.includes('ተጫወት')) {
    return { action: 'play' };
  }
  if (
    lower.startsWith('/register') ||
    trimmed.includes('ይመዝገቡ') ||
    lower.includes('መመዝገቢያ') ||
    lower.includes('register')
  ) {
    return { action: 'register' };
  }
  if (
    lower.startsWith('/balance') ||
    trimmed.includes('ቀሪ ሂሳብ') ||
    lower.includes('balance')
  ) {
    return { action: 'balance' };
  }
  if (
    lower.startsWith('/profile') ||
    trimmed.includes('ፕሮፋይል') ||
    lower.includes('profile')
  ) {
    return { action: 'profile' };
  }
  if (
    lower.startsWith('/deposit') ||
    trimmed.includes('ገቢ ለማድረግ') ||
    lower.includes('ገቢ') ||
    lower.includes('deposit')
  ) {
    return { action: 'deposit' };
  }
  if (
    lower.startsWith('/withdraw') ||
    trimmed.includes('ወጪ ለማድረግ') ||
    trimmed.includes('ውጪ ለማድረግ') ||
    lower.includes('ውጪ') ||
    lower.includes('ወጪ') ||
    lower.includes('withdraw')
  ) {
    return { action: 'withdraw' };
  }
  if (
    lower.startsWith('/rules') ||
    trimmed.includes('የማሸነፊያ ህጎች') ||
    trimmed.includes('የማሸነፊያ ዋንጫ') ||
    trimmed.includes('ህጎች') ||
    lower.includes('rules')
  ) {
    return { action: 'rules' };
  }
  if (
    lower.startsWith('/transactions') ||
    trimmed.includes('ግብይቶች') ||
    lower.includes('transactions') ||
    lower.includes('history')
  ) {
    return { action: 'transactions' };
  }
  if (
    lower.startsWith('/invite') ||
    trimmed.includes('ለጓደኛ ለመላክ') ||
    trimmed.includes('ጓደኛን ለመላክ') ||
    trimmed.includes('ጋብዝ') ||
    lower.includes('invite') ||
    lower.includes('ሪፈራል')
  ) {
    return { action: 'invite' };
  }
  if (
    lower.startsWith('/support') ||
    lower.startsWith('/help') ||
    trimmed.includes('እርዳታ') ||
    trimmed.includes('ድጋፍ') ||
    lower.includes('help') ||
    lower.includes('support')
  ) {
    return { action: 'support' };
  }

  return { action: null };
}

export function collectUsedDepositTxIds(
  usedDepositTxIds: string[] = [],
  transactions: Transaction[] = []
): Set<string> {
  const used = new Set<string>();
  for (const rawId of usedDepositTxIds) {
    const normalized = String(rawId || '').trim().toUpperCase();
    if (normalized) used.add(normalized);
  }
  for (const tx of transactions) {
    if (tx.type === 'deposit' && tx.status !== 'failed') {
      const extracted = extractTelebirrTransactionId(tx.screenshotUrl || '');
      if (extracted) used.add(extracted);
    }
  }
  return used;
}

export function mergeSharedLedger(
  localTransactions: Transaction[] = [],
  localUsedIds: string[] = [],
  remoteTransactions: Transaction[] = [],
  remoteUsedIds: string[] = []
): { transactions: Transaction[]; usedDepositTxIds: string[]; changed: boolean } {
  const txMap = new Map<string, Transaction>();
  for (const tx of [...remoteTransactions, ...localTransactions]) {
    if (!tx || typeof tx.id !== 'string' || !tx.id) continue;
    const prev = txMap.get(tx.id);
    if (!prev) {
      txMap.set(tx.id, tx);
    } else if (prev.status === 'pending' && tx.status !== 'pending') {
      txMap.set(tx.id, tx);
    }
  }

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const tx of [...localTransactions, ...remoteTransactions]) {
    if (tx && typeof tx.id === 'string' && tx.id && !seen.has(tx.id)) {
      seen.add(tx.id);
      orderedIds.push(tx.id);
    }
  }
  const mergedTransactions = orderedIds
    .map((id) => txMap.get(id))
    .filter((tx): tx is Transaction => Boolean(tx))
    .slice(0, 500);

  const usedSet = collectUsedDepositTxIds(
    [...localUsedIds, ...remoteUsedIds],
    mergedTransactions
  );
  const mergedUsedIds = Array.from(usedSet).slice(0, 5000);

  const changed =
    mergedTransactions.length !== localTransactions.length ||
    mergedUsedIds.length !== localUsedIds.length ||
    mergedTransactions.some((t, i) => localTransactions[i]?.id !== t.id || localTransactions[i]?.status !== t.status);

  return {
    transactions: mergedTransactions,
    usedDepositTxIds: mergedUsedIds,
    changed,
  };
}

export function parseWithdrawAccountToken(raw: string): {
  method: PaymentMethod;
  accountNumber: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  if (lower.includes('cbe')) {
    const digits = trimmed.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 20) {
      return { method: 'CBE', accountNumber: digits };
    }
    return null;
  }

  if (isValidEthiopianPhone(trimmed)) {
    return {
      method: 'Telebirr',
      accountNumber: normalizeEthiopianPhone(trimmed),
    };
  }

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 11 && digits.length <= 20 && !isValidEthiopianPhone(digits)) {
    return { method: 'CBE', accountNumber: digits };
  }

  return null;
}

export function parseBotWithdrawMessage(raw: string): {
  amount?: number;
  method?: PaymentMethod;
  accountNumber?: string;
} {
  const trimmed = raw.trim();
  const tokens = trimmed.split(/\s+/);
  const firstNum = Number(tokens[0]);

  if (tokens.length === 1) {
    const accOnly = parseWithdrawAccountToken(trimmed);
    if (accOnly) {
      return { method: accOnly.method, accountNumber: accOnly.accountNumber };
    }
    if (Number.isFinite(firstNum) && firstNum > 0) {
      return { amount: firstNum };
    }
    return {};
  }

  if (Number.isFinite(firstNum) && firstNum > 0 && tokens.length >= 2) {
    const rest = tokens.slice(1).join(' ');
    const acc = parseWithdrawAccountToken(rest);
    return acc
      ? { amount: firstNum, method: acc.method, accountNumber: acc.accountNumber }
      : { amount: firstNum };
  }

  const accOnly = parseWithdrawAccountToken(trimmed);
  if (accOnly) {
    return { method: accOnly.method, accountNumber: accOnly.accountNumber };
  }

  return {};
}

export function escapeTelegramMarkdown(val: unknown): string {
  return String(val ?? '').replace(/([_*`\[])/g, '\\$1');
}

export function buildBotProfileReply(
  player: {
    id: string;
    name: string;
    username?: string;
    phone?: string;
    phoneVerified?: boolean;
    playWallet: number;
    mainWallet: number;
    friendsJoined: number;
    earnedFromRefs: number;
  },
  mode: 'register' | 'profile'
): string {
  const displayUsername =
    player.username && !player.username.startsWith('tg_')
      ? `@${escapeTelegramMarkdown(player.username)}`
      : 'የለም';
  const verified = Boolean(player.phoneVerified && player.phone);

  if (!verified) {
    if (mode === 'register') {
      return `📄 *ስልክ መመዝገቢያ (Register)*\n\nእባክዎ ስልክ ቁጥርዎን አላጋሩም፤ ለመመዝገብ እና የ10 ብር የእንኳን ደህና መጡ ቦነስ ለማግኘት ከታች ያለውን «📱 ስልክዎን ያጋሩ (Share Phone)» አዝራር ይጫኑ።`;
    }
    return `👤 *የእርስዎ ፕሮፋይል (Profile)*\n\n📛 *ስም:* ${escapeTelegramMarkdown(player.name)}\n🔖 *Username:* ${displayUsername}\n📱 *ስልክ ቁጥር:* ❌ አልተመዘገበም\n\nእባክዎ መጀመሪያ ከታች ያለውን «📱 ስልክዎን ያጋሩ (Share Phone)» አዝራር በመጫን ስልክ ቁጥርዎን ያጋሩ።`;
  }

  if (mode === 'register') {
    return `✅ *በቋሚነት ተመዝግቧል!*\n\n📛 *ስም:* ${escapeTelegramMarkdown(player.name)}\n🔖 *Username:* ${displayUsername}\n📱 *ስልክ ቁጥር:* ${escapeTelegramMarkdown(player.phone)}\n🆔 *Telegram ID:* \`${player.id}\``;
  }

  return `👤 *የእርስዎ ሙሉ ፕሮፋይል (Profile)*\n📛 *ስም:* ${escapeTelegramMarkdown(player.name)}\n🔖 *Username:* ${displayUsername}\n📱 *ስልክ ቁጥር:* ${escapeTelegramMarkdown(player.phone)} (✅ የተረጋገጠ)\n🆔 *Telegram ID:* \`${player.id}\`\n🎲 *Play Wallet:* ${player.playWallet} Birr\n💵 *Main Wallet:* ${player.mainWallet} Birr\n👥 *የተጋበዙ ጓደኞች:* ${player.friendsJoined} (የተገኘ: ${player.earnedFromRefs} Birr)`;
}

