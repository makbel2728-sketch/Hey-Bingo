import {
  TELEBIRR_DEPOSIT_NUMBERS,
  TELEBIRR_RECEIVER_FULL_NAME,
  normalizeEthiopianPhone,
} from './paymentRules';

export interface ScrapedTelebirrReceipt {
  creditedPartyName: string;
  creditedPartyAccount: string;
  transactionStatus: string;
  settledAmount: number | null;
  invoiceNo: string | null;
}

export type TelebirrVerificationOutcome =
  | {
      ok: true;
      matchedAccount: string;
      creditAmount: number;
      receipt: ScrapedTelebirrReceipt;
    }
  | {
      ok: false;
      reason: 'duplicate' | 'mismatch' | 'uncompleted' | 'amount_mismatch' | 'unparseable';
      error: string;
    };

/**
 * Extracts a sanitized Telebirr transaction/receipt ID from a pasted SMS, receipt URL, or raw ID.
 * Always restricts to safe alphanumeric/underscore/hyphen characters (no arbitrary URL pass-through).
 */
export function extractTelebirrTransactionId(rawInput: unknown): string | null {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // 1. Receipt link inside SMS or direct URL: transactioninfo.ethiotelecom.et/receipt/<ID>
  const urlMatch = trimmed.match(
    /transactioninfo\.ethiotelecom\.et\/receipt\/([A-Za-z0-9_-]{6,32})/i
  );
  if (urlMatch?.[1]) {
    return urlMatch[1].toUpperCase();
  }

  // 2. SMS text phrase like "transaction number is CH82ABC123" or "Transaction ID: CH82ABC123"
  const smsPhraseMatch = trimmed.match(
    /(?:transaction\s*(?:number|id|no\.?|ref(?:erence)?)\s*(?:is|:|#)?\s*)([A-Za-z0-9_-]{6,32})/i
  );
  if (smsPhraseMatch?.[1]) {
    return smsPhraseMatch[1].toUpperCase();
  }

  // 3. Standalone alphanumeric Transaction ID
  if (/^[A-Za-z0-9_-]{6,32}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  // 4. Fallback token that looks like a Telebirr tx code inside multi-line SMS (has both letters and digits)
  const tokenMatches = trimmed.match(/\b(?=[A-Za-z0-9]{8,24}\b)(?=.*[A-Z])(?=.*\d)[A-Z0-9]+\b/g);
  if (tokenMatches?.[0]) {
    return tokenMatches[0].toUpperCase();
  }

  return null;
}

/**
 * Checks whether a Telebirr receipt's Credited Party Account matches
 * 0910961881 (in full local, +251/251, or masked e.g. 2519****1881 forms).
 */
export function matchAcceptedTelebirrAccount(rawAccount: unknown): string | null {
  if (typeof rawAccount !== 'string') return null;
  const cleaned = rawAccount.trim().replace(/\s+/g, '');
  if (!cleaned) return null;

  // Full unmasked form
  if (!cleaned.includes('*')) {
    const norm = normalizeEthiopianPhone(cleaned);
    for (const allowed of TELEBIRR_DEPOSIT_NUMBERS) {
      if (norm === allowed) return allowed;
    }
    return null;
  }

  // Masked Telebirr account (e.g. 2519****1881, 251910**1881, 0910****81)
  const maskMatch = cleaned.match(/^\+?(\d{2,6})\*+(\d{2,6})$/);
  if (!maskMatch) return null;
  const [, prefix, suffix] = maskMatch;

  for (const allowed of TELEBIRR_DEPOSIT_NUMBERS) {
    const intl = `251${allowed.slice(1)}`; // 251910961881
    const matchesIntl = intl.startsWith(prefix) && intl.endsWith(suffix);
    const matchesLocal = allowed.startsWith(prefix) && allowed.endsWith(suffix);
    if (matchesIntl || matchesLocal) {
      return allowed;
    }
  }

  return null;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAmountNumber(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '');
  const m = cleaned.match(/(\d+(?:\.\d{1,2})?)/);
  if (!m?.[1]) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

/**
 * Parses an Ethio Telecom Telebirr receipt page HTML (or JSON API response) into structured fields.
 */
export function parseTelebirrReceipt(rawBody: string): ScrapedTelebirrReceipt | null {
  if (typeof rawBody !== 'string' || !rawBody.trim()) return null;

  // Support JSON payload if returned directly
  if (rawBody.trim().startsWith('{')) {
    try {
      const obj = JSON.parse(rawBody) as Record<string, unknown>;
      const data = (obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<
        string,
        unknown
      >;
      const name = String(data.creditedPartyName || '').trim();
      const account = String(data.creditedPartyAccount || data.creditedPartyAccountNo || '').trim();
      const status = String(data.transactionStatus || data.status || '').trim();
      const rawAmt = data.settledAmount ?? data.totalPaidAmount ?? data.amount;
      const amt = typeof rawAmt === 'number' ? rawAmt : parseAmountNumber(String(rawAmt || ''));
      const inv = data.invoiceNo ? String(data.invoiceNo).trim() : null;
      if (name || account || status) {
        return {
          creditedPartyName: name,
          creditedPartyAccount: account,
          transactionStatus: status,
          settledAmount: amt,
          invoiceNo: inv,
        };
      }
    } catch {
      // fall through to HTML parser
    }
  }

  // Extract <tr> pairs from HTML tables
  const rowValues: Array<[string, string]> = [];
  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRegex.exec(rawBody)) !== null) {
    const cellRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(trMatch[1])) !== null) {
      const txt = stripTags(cellMatch[1]);
      if (txt) cells.push(txt);
    }
    for (let i = 0; i < cells.length - 1; i++) {
      rowValues.push([cells[i].toLowerCase(), cells[i + 1]]);
    }
  }

  let creditedPartyName = '';
  let creditedPartyAccount = '';
  let transactionStatus = '';
  let settledAmount: number | null = null;
  let invoiceNo: string | null = null;

  for (const [label, value] of rowValues) {
    if (!creditedPartyName && (label.includes('credited party name') || label.includes('የገንዘብ ተቀባይ ስም'))) {
      creditedPartyName = value;
    } else if (
      !creditedPartyAccount &&
      (label.includes('credited party account') || label.includes('የገንዘብ ተቀባይ ሂሳብ'))
    ) {
      creditedPartyAccount = value;
    } else if (
      !transactionStatus &&
      (label.includes('transaction status') || label.includes('የግብይቱ ሁኔታ'))
    ) {
      transactionStatus = value;
    } else if (
      settledAmount === null &&
      (label.includes('settled amount') ||
        label.includes('total paid amount') ||
        label.includes('transferred amount') ||
        label.includes('የተከፈለው'))
    ) {
      settledAmount = parseAmountNumber(value);
    } else if (!invoiceNo && (label.includes('receipt no') || label.includes('invoice no'))) {
      invoiceNo = value;
    }
  }

  // Regex fallback on stripped plain text if rows didn't use standard 2-cell <tr>
  const plainText = stripTags(rawBody);
  if (!creditedPartyName) {
    const m = plainText.match(
      /Credited\s+Party\s+name[:\s]+([A-Za-z\s]{4,80}?)(?=\s+(?:Credited\s+party|Transaction|Bank|Settled|Payment|Invoice|$))/i
    );
    if (m?.[1]) creditedPartyName = m[1].trim();
  }
  if (!creditedPartyAccount) {
    const m = plainText.match(/Credited\s+party\s+account(?:\s+no\.?)?[:\s]+([+\d*\s]{6,20})/i);
    if (m?.[1]) creditedPartyAccount = m[1].trim();
  }
  if (!transactionStatus) {
    const m = plainText.match(/Transaction\s+Status[:\s]+([A-Za-z]+)/i);
    if (m?.[1]) transactionStatus = m[1].trim();
  }
  if (settledAmount === null) {
    const m = plainText.match(/(?:Settled\s+Amount|Total\s+Paid\s+Amount)[:\s]+([\d,.]+\s*Birr)/i);
    if (m?.[1]) settledAmount = parseAmountNumber(m[1]);
  }

  if (!creditedPartyName && !creditedPartyAccount && !transactionStatus) {
    return null;
  }

  return {
    creditedPartyName: creditedPartyName.trim(),
    creditedPartyAccount: creditedPartyAccount.trim(),
    transactionStatus: transactionStatus.trim(),
    settledAmount,
    invoiceNo,
  };
}

/**
 * Verifies scraped Telebirr receipt data against owner identity, accepted phone
 * (0910961881), status === "Completed", duplicate tx IDs, and deposit amount.
 */
export function verifyTelebirrReceiptData(params: {
  txId: string;
  scrapedData: ScrapedTelebirrReceipt | null;
  expectedAmount: number;
  usedTxIds: Set<string>;
}): TelebirrVerificationOutcome {
  const normalizedTxId = params.txId.trim().toUpperCase();
  if (params.usedTxIds.has(normalizedTxId)) {
    return {
      ok: false,
      reason: 'duplicate',
      error: 'ይህ Transaction ID ከዚህ በፊት ተጠቅሟል! (This Transaction ID has already been used.)',
    };
  }

  if (!params.scrapedData) {
    return {
      ok: false,
      reason: 'unparseable',
      error: 'ስህተት፡ የቴሌብር ደረሰኙን ማንበብ አልተቻለም። እባክዎ ትክክለኛ Transaction ID ወይም SMS ያስገቡ።',
    };
  }

  const receiptName = params.scrapedData.creditedPartyName
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
  const matchedAccount = matchAcceptedTelebirrAccount(
    params.scrapedData.creditedPartyAccount
  );
  const status = params.scrapedData.transactionStatus.trim();

  if (status.toLowerCase() !== 'completed') {
    return {
      ok: false,
      reason: 'uncompleted',
      error: 'ስህተት፡ ክፍያው አልተጠናቀቀም! (Transaction status is not Completed.)',
    };
  }

  if (receiptName !== TELEBIRR_RECEIVER_FULL_NAME || !matchedAccount) {
    return {
      ok: false,
      reason: 'mismatch',
      error:
        'ስህተት፡ ብሩ ወደ ትክክለኛው አካውንት አልገባም! (Receiver must be Makbel Maregu Mengstie on 0910961881.)',
    };
  }

  if (
    params.scrapedData.settledAmount !== null &&
    params.scrapedData.settledAmount + 0.01 < params.expectedAmount
  ) {
    return {
      ok: false,
      reason: 'amount_mismatch',
      error: `ስህተት፡ ደረሰኙ ላይ የተከፈለው መጠን (${params.scrapedData.settledAmount} Birr) ካስገቡት መጠን (${params.expectedAmount} Birr) ያንሳል።`,
    };
  }

  const creditAmount =
    params.scrapedData.settledAmount !== null && params.scrapedData.settledAmount > 0
      ? Number(params.scrapedData.settledAmount.toFixed(2))
      : params.expectedAmount;

  return {
    ok: true,
    matchedAccount,
    creditAmount,
    receipt: params.scrapedData,
  };
}
