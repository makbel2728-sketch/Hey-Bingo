import { PaymentMethod, PlatformState, Transaction } from '../types';

export const MIN_DEPOSIT_BIRR = 10;
export const MIN_WITHDRAW_BIRR = 100;
export const MIN_TRANSFER_BIRR = 5;
export const MAX_TRANSFER_BIRR = 5000;
export const OWNER_PHONE = '0910961881';
export const OWNER_SEED_BALANCE = 500;
export const MAX_SCREENSHOT_CHARS = 6 * 1024 * 1024; // ~4.5 MB base64 image

export function normalizeEthiopianPhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let digits = raw.trim().replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00251') && digits.length >= 13) {
    digits = `0${digits.slice(5)}`;
  } else if (digits.startsWith('251') && digits.length >= 12) {
    digits = `0${digits.slice(3)}`;
  } else if ((digits.startsWith('9') || digits.startsWith('7')) && digits.length === 9) {
    digits = `0${digits}`;
  }
  return digits;
}

export function isValidEthiopianPhone(raw: unknown): boolean {
  return /^0[79]\d{8}$/.test(normalizeEthiopianPhone(raw));
}

export function isOwnerPhone(raw: unknown): boolean {
  return normalizeEthiopianPhone(raw) === OWNER_PHONE;
}

export const OWNER_USERNAMES = ['lij_makbel', 'makbel'] as const;

export function isOwnerUsername(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const clean = raw.trim().replace(/^@/, '').toLowerCase();
  return OWNER_USERNAMES.includes(clean as any);
}

export function isOwnerIdentity(user?: { phone?: string; username?: string; name?: string } | null): boolean {
  if (!user) return false;
  return isOwnerPhone(user.phone) || isOwnerUsername(user.username);
}

export function validateTransferInput(input: {
  senderPhone?: string;
  toPhone: unknown;
  amount: number;
  playWallet: number;
}): { valid: true; normalizedToPhone: string } | { valid: false; error: string } {
  const normalizedToPhone = normalizeEthiopianPhone(input.toPhone);
  if (!/^0[79]\d{8}$/.test(normalizedToPhone)) {
    return {
      valid: false,
      error: 'Please enter a valid Ethiopian phone number (e.g. 0910961881).',
    };
  }
  const normalizedSender = normalizeEthiopianPhone(input.senderPhone || '');
  if (normalizedSender && normalizedSender === normalizedToPhone) {
    return {
      valid: false,
      error: 'Cannot transfer to your own phone number.',
    };
  }
  if (!Number.isFinite(input.amount) || input.amount < MIN_TRANSFER_BIRR) {
    return {
      valid: false,
      error: `Minimum transfer amount is ${MIN_TRANSFER_BIRR} Birr.`,
    };
  }
  if (input.amount > MAX_TRANSFER_BIRR) {
    return {
      valid: false,
      error: `Maximum transfer limit per transaction is ${MAX_TRANSFER_BIRR} Birr.`,
    };
  }
  if (input.amount > input.playWallet) {
    return {
      valid: false,
      error: 'Insufficient play wallet balance for this transfer!',
    };
  }
  return { valid: true, normalizedToPhone };
}

export const TELEBIRR_RECEIVER_FULL_NAME = 'MAKBEL MAREGU MENGSTIE';
export const TELEBIRR_DEPOSIT_NUMBERS = ['0910961881'] as const;

export const DEPOSIT_ACCOUNTS: Record<
  PaymentMethod,
  {
    label: string;
    accountNumber: string;
    alternateAccountNumbers?: string[];
    fullName: string;
  }
> = {
  Telebirr: {
    label: 'Telebirr',
    accountNumber: '0910961881',
    fullName: 'Makbel Maregu Mengstie',
  },
  CBE: {
    label: 'CBE',
    accountNumber: '1000321337124',
    fullName: 'Makbel Maregu',
  },
};

const VALID_IMAGE_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;

export function isAllowedPaymentMethod(method: unknown): method is PaymentMethod {
  return method === 'Telebirr' || method === 'CBE';
}

export function isValidScreenshotDataUrl(url: unknown): url is string {
  return (
    typeof url === 'string' &&
    url.length > 0 &&
    url.length <= MAX_SCREENSHOT_CHARS &&
    VALID_IMAGE_DATA_URL_RE.test(url)
  );
}

export function validateDepositInput(input: {
  amount: number;
  method: unknown;
  transactionId: unknown;
}): { valid: true } | { valid: false; error: string } {
  if (input.method !== 'Telebirr') {
    return {
      valid: false,
      error: 'ገቢ ማድረግ የሚቻለው በቴሌብር (Telebirr) ብቻ ነው። (Deposits are accepted via Telebirr only).',
    };
  }
  if (!Number.isFinite(input.amount) || input.amount < MIN_DEPOSIT_BIRR) {
    return {
      valid: false,
      error: `Minimum deposit is ${MIN_DEPOSIT_BIRR} Birr.`,
    };
  }
  if (
    typeof input.transactionId !== 'string' ||
    input.transactionId.trim().length < 6 ||
    input.transactionId.trim().length > 600
  ) {
    return {
      valid: false,
      error: 'Please paste a valid Telebirr transaction ID, receipt link, or SMS text.',
    };
  }
  return { valid: true };
}

export function validateWithdrawInput(input: {
  amount: number;
  method: unknown;
  accountNumber: unknown;
  fullName?: unknown;
  playWallet: number;
}): { valid: true } | { valid: false; error: string } {
  if (!isAllowedPaymentMethod(input.method)) {
    return { valid: false, error: 'Only Telebirr or CBE are supported.' };
  }
  if (!Number.isFinite(input.amount) || input.amount < MIN_WITHDRAW_BIRR) {
    return {
      valid: false,
      error: `Minimum withdrawal is ${MIN_WITHDRAW_BIRR} Birr.`,
    };
  }
  if (input.amount > input.playWallet) {
    return { valid: false, error: 'Insufficient play wallet balance!' };
  }
  if (
    typeof input.accountNumber !== 'string' ||
    input.accountNumber.trim().length < 6 ||
    input.accountNumber.trim().length > 30
  ) {
    return {
      valid: false,
      error: 'Please enter a valid Telebirr phone or CBE account number.',
    };
  }
  if (input.fullName !== undefined) {
    if (typeof input.fullName !== 'string' || input.fullName.trim().length < 2) {
      return {
        valid: false,
        error: 'እባክዎ የአካውንቱን ሙሉ ስም ያስገቡ (Please enter account holder full name).',
      };
    }
    if (input.fullName.trim().length > 70) {
      return {
        valid: false,
        error: 'ስም በጣም ረጅም ነው (Name is too long).',
      };
    }
  }
  return { valid: true };
}

export function createDepositTransaction(
  state: PlatformState,
  input: {
    id: string;
    amount: number;
    method: PaymentMethod;
    transactionId: string;
    timestamp: string;
  }
): PlatformState {
  const tx: Transaction = {
    id: input.id,
    userId: state.user.id,
    userName: state.user.name,
    ...(state.user.phone ? { userPhone: state.user.phone } : {}),
    type: 'deposit',
    amount: input.amount,
    timestamp: input.timestamp,
    status: 'pending',
    method: input.method,
    accountNumber: DEPOSIT_ACCOUNTS[input.method].accountNumber,
    screenshotUrl: input.transactionId.trim(),
  };

  return {
    ...state,
    transactions: [tx, ...state.transactions],
  };
}

export function createWithdrawalTransaction(
  state: PlatformState,
  input: {
    id: string;
    amount: number;
    method: PaymentMethod;
    accountNumber: string;
    accountName?: string;
    timestamp: string;
  }
): PlatformState {
  const tx: Transaction = {
    id: input.id,
    userId: state.user.id,
    userName: state.user.name,
    ...(state.user.phone ? { userPhone: state.user.phone } : {}),
    type: 'withdraw',
    amount: input.amount,
    timestamp: input.timestamp,
    status: 'pending',
    method: input.method,
    accountNumber: input.accountNumber.trim(),
    ...(input.accountName?.trim() ? { accountName: input.accountName.trim() } : {}),
  };

  return {
    ...state,
    user: {
      ...state.user,
      playWallet: Number((state.user.playWallet - input.amount).toFixed(2)),
    },
    transactions: [tx, ...state.transactions],
  };
}

export function resolvePendingTransaction(
  state: PlatformState,
  txId: string,
  decision: 'approve' | 'reject',
  adminNote?: string
): { ok: true; state: PlatformState } | { ok: false; error: string } {
  const idx = state.transactions.findIndex((t) => t.id === txId);
  if (idx === -1) {
    return { ok: false, error: 'Transaction not found.' };
  }

  const target = state.transactions[idx];
  if (target.status !== 'pending') {
    return { ok: false, error: 'Transaction has already been processed.' };
  }

  let updatedUser = { ...state.user };
  const nextStatus: Transaction['status'] =
    decision === 'approve' ? 'success' : 'failed';

  if (target.type === 'deposit' && decision === 'approve') {
    updatedUser = {
      ...updatedUser,
      playWallet: Number((updatedUser.playWallet + target.amount).toFixed(2)),
    };
  } else if (target.type === 'withdraw' && decision === 'reject') {
    // Refund immediately deducted amount back to playWallet when admin rejects withdrawal
    updatedUser = {
      ...updatedUser,
      playWallet: Number((updatedUser.playWallet + target.amount).toFixed(2)),
    };
  }

  const updatedTransactions = state.transactions.map((t) =>
    t.id === txId
      ? {
          ...t,
          status: nextStatus,
          adminNote: adminNote?.trim() || undefined,
        }
      : t
  );

  return {
    ok: true,
    state: {
      ...state,
      user: updatedUser,
      transactions: updatedTransactions,
    },
  };
}
