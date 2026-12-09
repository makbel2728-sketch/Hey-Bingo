import React, { useState, useRef } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Phone,
  Copy,
  Check,
  Clock,
  XCircle,
  Building2,
  User,
} from 'lucide-react';
import { PaymentMethod, Transaction, UserProfile } from '../../types';
import {
  DEPOSIT_ACCOUNTS,
  MIN_DEPOSIT_BIRR,
  MIN_WITHDRAW_BIRR,
  TELEBIRR_DEPOSIT_NUMBERS,
  validateDepositInput,
  validateWithdrawInput,
} from '../../utils/paymentRules';

interface WalletTabProps {
  user: UserProfile;
  transactions: Transaction[];
  onDeposit: (
    amount: number,
    method: PaymentMethod,
    screenshotUrl: string
  ) => Promise<{ ok: boolean; error?: string; autoApproved?: boolean; verifiedAmount?: number }>;
  onWithdraw: (
    amount: number,
    method: PaymentMethod,
    accountNumber: string,
    fullName: string
  ) => Promise<{ ok: boolean; error?: string }>;
  lang: 'en' | 'am';
}

export const WalletTab: React.FC<WalletTabProps> = ({
  user,
  transactions,
  onDeposit,
  onWithdraw,
  lang,
}) => {
  const [showDepositModal, setShowDepositModal] = useState(false);
  const [showWithdrawModal, setShowWithdrawModal] = useState(false);

  const [depositAmount, setDepositAmount] = useState('50');
  const depositMethod: PaymentMethod = 'Telebirr';
  const [transactionId, setTransactionId] = useState('');
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);
  const [depositError, setDepositError] = useState('');
  const [depositBusy, setDepositBusy] = useState(false);

  const [withdrawAmount, setWithdrawAmount] = useState('100');
  const [withdrawMethod, setWithdrawMethod] = useState<PaymentMethod>('Telebirr');
  const [withdrawAccount, setWithdrawAccount] = useState('');
  const [withdrawFullName, setWithdrawFullName] = useState(
    user.name && user.name !== 'Player' && user.name !== 'Guest Player' ? user.name : ''
  );
  const [withdrawError, setWithdrawError] = useState('');
  const [withdrawBusy, setWithdrawBusy] = useState(false);

  const [successMsg, setSuccessMsg] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleCopyAccount = (phone: string) => {
    navigator.clipboard.writeText(phone).catch(() => {});
    setCopiedPhone(phone);
    window.setTimeout(() => setCopiedPhone(null), 2000);
  };

  const handleDepositSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(depositAmount);
    const check = validateDepositInput({
      amount: amt,
      method: depositMethod,
      transactionId,
    });
    if (!check.valid) {
      setDepositError(check.error);
      return;
    }

    setDepositBusy(true);
    setDepositError('');
    const result = await onDeposit(amt, depositMethod, transactionId);
    setDepositBusy(false);

    if (!result.ok) {
      setDepositError(result.error || 'Deposit failed. Please try again.');
      return;
    }

    const creditedAmt = result.verifiedAmount ?? amt;
    setSuccessMsg(
      result.autoApproved
        ? lang === 'am'
          ? `✓ ${creditedAmt} ብር በቴሌብር ተረጋግጦ ወደ Play Wallet ገብቷል!`
          : `✓ ${creditedAmt} Birr verified via Telebirr & added to Play Wallet!`
        : lang === 'am'
        ? `የ ${amt} ብር ጥያቄዎ ተልኳል! Admin ሲያረጋግጥ ሂሳብዎ ውስጥ ይገባል።`
        : `Deposit of ${amt} Birr submitted for Admin verification.`
    );
    setShowDepositModal(false);
    setTransactionId('');
    window.setTimeout(() => setSuccessMsg(''), 5000);
  };

  const handleWithdrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedFullName = withdrawFullName.trim();
    if (!trimmedFullName || trimmedFullName.length < 2) {
      setWithdrawError(
        lang === 'am'
          ? 'እባክዎ የአካውንቱን ሙሉ ስም ያስገቡ (Please enter account holder full name)።'
          : 'Please enter account holder full name.'
      );
      return;
    }
    const amt = parseFloat(withdrawAmount);
    const check = validateWithdrawInput({
      amount: amt,
      method: withdrawMethod,
      accountNumber: withdrawAccount,
      fullName: trimmedFullName,
      playWallet: user.playWallet,
    });
    if (!check.valid) {
      setWithdrawError(check.error);
      return;
    }

    setWithdrawBusy(true);
    setWithdrawError('');
    const result = await onWithdraw(amt, withdrawMethod, withdrawAccount, trimmedFullName);
    setWithdrawBusy(false);

    if (!result.ok) {
      setWithdrawError(result.error || 'Withdrawal failed.');
      return;
    }

    setSuccessMsg(
      lang === 'am'
        ? `${amt} ብር ከሂሳብዎ ተቀንሶ ለ Admin ቀርቧል።`
        : `Withdrawal of ${amt} Birr deducted & sent for Admin approval.`
    );
    setWithdrawAccount('');
    setShowWithdrawModal(false);
    window.setTimeout(() => setSuccessMsg(''), 5000);
  };

  return (
    <div className="space-y-4 pb-20 animate-fade-in">
      {successMsg && (
        <div
          role="status"
          className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 p-3 rounded-xl text-xs font-semibold flex items-center space-x-2 shadow-lg"
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Balance Card */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-amber-950/35 via-[#1e293b] to-[#111827] p-6 text-slate-100 shadow-xl border border-slate-700/70">
        <div className="absolute top-0 right-0 w-36 h-36 bg-amber-500/10 rounded-full blur-2xl"></div>
        <div className="relative z-10">
          <div className="text-xs uppercase tracking-wider text-slate-400 font-bold mb-1">
            {lang === 'am' ? 'ቀሪ ሂሳብ (Balance)' : 'Balance'}
          </div>
          <div className="text-3xl font-black mb-4 flex items-baseline space-x-2">
            <span data-testid="total-balance" className="text-amber-400">
              {(user.mainWallet + user.playWallet).toLocaleString()}
            </span>
            <span className="text-sm font-bold text-amber-400/90">BIRR</span>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-700/60">
            <div>
              <div className="text-[11px] text-slate-400 font-medium">Main Wallet</div>
              <div className="text-lg font-bold text-slate-100">{user.mainWallet} Birr</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400 font-medium">Play Wallet</div>
              <div data-testid="play-wallet-balance" className="text-lg font-bold text-emerald-400">
                {user.playWallet} Birr
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Action Buttons */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => {
            setDepositError('');
            setShowDepositModal(true);
          }}
          className="bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-extrabold py-3.5 px-4 rounded-2xl flex items-center justify-center shadow-lg shadow-amber-500/20 transition-all transform active:scale-95"
        >
          <span>{lang === 'am' ? 'ገንዘብ አስገባ (Deposit)' : 'Deposit'}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setWithdrawError('');
            setShowWithdrawModal(true);
          }}
          className="bg-slate-900 hover:bg-slate-800 text-slate-100 border border-slate-700 font-extrabold py-3.5 px-4 rounded-2xl flex items-center justify-center shadow-lg transition-all transform active:scale-95"
        >
          <span>{lang === 'am' ? 'አውጣ (Withdraw)' : 'Withdraw'}</span>
        </button>
      </div>

      {/* Transaction History */}
      <div className="pt-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3 px-1">
          {lang === 'am' ? 'የግብይት ታሪክ (Transaction History)' : 'Recent Transactions'}
        </h3>
        <div className="space-y-2">
          {transactions.map((tx) => {
            const isCredit =
              tx.type === 'deposit' ||
              tx.type === 'win' ||
              tx.type === 'bonus' ||
              tx.type === 'transfer_in';
            const typeLabel =
              tx.type === 'transfer_in'
                ? 'Transfer In'
                : tx.type === 'transfer_out'
                ? 'Transfer Out'
                : tx.type;
            return (
              <div
                key={tx.id}
                className="flex items-center justify-between bg-slate-900/90 border border-slate-800 p-3.5 rounded-2xl shadow-md"
              >
                <div className="flex items-center space-x-3">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                      tx.status === 'pending'
                        ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                        : tx.status === 'failed'
                        ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                        : isCredit
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                        : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                    }`}
                  >
                    {tx.status === 'pending' ? (
                      <Clock className="w-5 h-5" />
                    ) : tx.status === 'failed' ? (
                      <XCircle className="w-5 h-5" />
                    ) : isCredit ? (
                      <ArrowDownRight className="w-5 h-5" />
                    ) : (
                      <ArrowUpRight className="w-5 h-5" />
                    )}
                  </div>
                  <div>
                    <div className="font-bold text-sm text-slate-200 capitalize flex items-center space-x-1.5">
                      <span>
                        {typeLabel} {tx.method ? `(${tx.method})` : ''}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 flex items-center space-x-1.5">
                      <span>{tx.timestamp}</span>
                      <span>•</span>
                      <span
                        className={`font-bold uppercase text-[10px] ${
                          tx.status === 'pending'
                            ? 'text-amber-400'
                            : tx.status === 'failed'
                            ? 'text-rose-400'
                            : 'text-emerald-400'
                        }`}
                      >
                        {tx.status === 'failed' && tx.type === 'withdraw'
                          ? 'Rejected (Refunded)'
                          : tx.status === 'failed'
                          ? 'Rejected'
                          : tx.status}
                      </span>
                    </div>
                  </div>
                </div>
                <div
                  className={`text-sm font-black ${
                    tx.status === 'failed'
                      ? 'text-slate-400 line-through'
                      : isCredit
                      ? 'text-emerald-400'
                      : 'text-rose-400'
                  }`}
                >
                  {isCredit ? '+' : '-'}
                  {tx.amount} Birr
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Deposit Modal (Telebirr ONLY, min 10 Birr, automatic Telebirr verification) */}
      {showDepositModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto no-scrollbar"
          onClick={() => setShowDepositModal(false)}
        >
          <div
            className="bg-slate-900 border border-slate-800 rounded-3xl p-5 w-full max-w-sm shadow-2xl space-y-4 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-black text-amber-400">
                {lang === 'am' ? 'ገንዘብ አስገባ' : 'Deposit'}
              </h3>
              <button
                type="button"
                aria-label="Close deposit modal"
                onClick={() => setShowDepositModal(false)}
                className="text-slate-400 hover:text-slate-200 p-1 rounded-lg bg-slate-800/70"
              >
                <XCircle className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleDepositSubmit} className="space-y-3.5">

              {/* Account Details Card (Telebirr) with both receiver phone numbers & instructions */}
              <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <div className="w-6 h-6 rounded-lg bg-cyan-500/20 text-cyan-400 font-bold text-xs flex items-center justify-center">
                      📱
                    </div>
                    <span className="text-xs font-black text-slate-100">TELEBIRR ACCOUNT</span>
                  </div>
                  <span className="text-[10px] font-bold text-slate-400">
                    {DEPOSIT_ACCOUNTS.Telebirr.fullName}
                  </span>
                </div>

                <div className="space-y-2">
                  {TELEBIRR_DEPOSIT_NUMBERS.map((phoneNum, idx) => (
                    <div
                      key={phoneNum}
                      className="flex items-center justify-between bg-slate-900 rounded-xl border border-slate-800 px-3 py-1.5"
                    >
                      <span
                        data-testid={idx === 0 ? 'deposit-account-number' : `deposit-account-number-${idx + 1}`}
                        className="text-lg font-black font-mono text-amber-400 tracking-wider"
                      >
                        {phoneNum}
                      </span>
                      <button
                        type="button"
                        data-testid={`copy-telebirr-${phoneNum}`}
                        onClick={() => handleCopyAccount(phoneNum)}
                        className="text-[11px] text-amber-400 hover:text-amber-300 font-bold bg-amber-500/10 px-2.5 py-1 rounded-lg border border-amber-500/30 flex items-center space-x-1"
                      >
                        {copiedPhone === phoneNum ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  ))}
                </div>

                <div className="space-y-1 pt-1 text-[11px] text-slate-300 font-medium">
                  <div className="flex items-start space-x-1.5">
                    <span className="text-amber-400 font-bold">1.</span>
                    <span>Open telebirr and send the amount to either number above.</span>
                  </div>
                  <div className="flex items-start space-x-1.5">
                    <span className="text-amber-400 font-bold">2.</span>
                    <span>Copy the transaction ID or link from the confirmation SMS.</span>
                  </div>
                  <div className="flex items-start space-x-1.5">
                    <span className="text-amber-400 font-bold">3.</span>
                    <span>Paste it below — verification is automatic.</span>
                  </div>
                </div>
              </div>

              {/* Amount Input */}
              <div>
                <label
                  htmlFor="deposit-amount"
                  className="text-xs font-semibold text-slate-400 mb-1 block"
                >
                  {lang === 'am' ? 'መጠን (Amount)' : 'Amount'}
                </label>
                <input
                  id="deposit-amount"
                  type="number"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-slate-100 font-bold focus:outline-none focus:border-amber-500"
                  min={MIN_DEPOSIT_BIRR}
                  max="50000"
                  step="any"
                />
              </div>

              {/* Transaction ID Textarea / Input */}
              <div>
                <label
                  htmlFor="transaction-id-input"
                  className="text-xs font-semibold text-slate-400 mb-1 block"
                >
                  Transaction ID / SMS
                </label>
                <textarea
                  id="transaction-id-input"
                  rows={2}
                  value={transactionId}
                  onChange={(e) => setTransactionId(e.target.value)}
                  placeholder="Paste the transaction ID, link, or the whole SMS..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-slate-100 text-xs font-semibold focus:outline-none focus:border-amber-500 resize-none"
                />
              </div>

              {depositError && (
                <p role="alert" className="text-xs text-rose-400 font-semibold">
                  {depositError}
                </p>
              )}

              <div className="pt-1">
                <button
                  type="submit"
                  disabled={depositBusy}
                  className="w-full bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 disabled:opacity-60 text-slate-950 py-3 rounded-2xl font-black text-sm shadow-xl shadow-amber-500/25 flex items-center justify-center space-x-1.5"
                >
                  <span>{depositBusy ? 'Verifying...' : 'Verify'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Withdraw Modal (Telebirr & CBE ONLY, immediate wallet deduction) */}
      {showWithdrawModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 w-full max-w-sm shadow-2xl space-y-4">
            <h3 className="text-lg font-black text-amber-400">
              {lang === 'am' ? 'ገንዘብ አውጣ (Withdraw Birr)' : 'Withdraw Birr'}
            </h3>
            <form onSubmit={handleWithdrawSubmit} className="space-y-3.5">
              <div>
                <label className="text-xs font-semibold text-slate-400 mb-1.5 block">
                  Withdrawal Method
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['Telebirr', 'CBE'] as PaymentMethod[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setWithdrawMethod(m)}
                      className={`py-2.5 rounded-xl text-xs font-extrabold border transition-all ${
                        withdrawMethod === m
                          ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-md'
                          : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  htmlFor="withdraw-account"
                  className="text-xs font-semibold text-slate-400 mb-1 block"
                >
                  {withdrawMethod === 'Telebirr'
                    ? 'Your Telebirr Phone Number'
                    : 'Your CBE Account Number'}
                </label>
                <div className="relative">
                  {withdrawMethod === 'Telebirr' ? (
                    <Phone className="absolute left-3 top-3 w-4 h-4 text-slate-400" />
                  ) : (
                    <Building2 className="absolute left-3 top-3 w-4 h-4 text-slate-400" />
                  )}
                  <input
                    id="withdraw-account"
                    data-testid="withdraw-account-input"
                    type="text"
                    value={withdrawAccount}
                    onChange={(e) => setWithdrawAccount(e.target.value)}
                    placeholder={withdrawMethod === 'Telebirr' ? '09xxxxxxxx' : '1000xxxxxxxx'}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2.5 text-slate-100 font-bold focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="withdraw-fullname"
                  className="text-xs font-semibold text-slate-400 mb-1 block"
                >
                  {lang === 'am' ? 'የአካውንቱ ሙሉ ስም (Full Name)' : 'Account Holder Full Name'}
                </label>
                <div className="relative">
                  <User className="absolute left-3 top-3 w-4 h-4 text-slate-400" />
                  <input
                    id="withdraw-fullname"
                    data-testid="withdraw-fullname-input"
                    type="text"
                    value={withdrawFullName}
                    onChange={(e) => setWithdrawFullName(e.target.value)}
                    placeholder={lang === 'am' ? 'ለምሳሌ፡ አበበ ቢቂላ' : 'e.g. Abebe Bikila'}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2.5 text-slate-100 font-bold focus:outline-none focus:border-amber-500 text-sm"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="withdraw-amount"
                  className="text-xs font-semibold text-slate-400 mb-1 block"
                >
                  Amount (Min {MIN_WITHDRAW_BIRR} Birr)
                </label>
                <input
                  id="withdraw-amount"
                  type="number"
                  value={withdrawAmount}
                  onChange={(e) => setWithdrawAmount(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-slate-100 font-bold focus:outline-none focus:border-amber-500"
                  min={MIN_WITHDRAW_BIRR}
                  max={user.playWallet}
                  step="any"
                />
                <span className="text-[10px] text-slate-400 mt-1 block">
                  Available Play Wallet: {user.playWallet} Birr (deducted immediately upon request; refunded if rejected)
                </span>
                {withdrawError && (
                  <p className="text-xs text-rose-400 font-semibold mt-1.5" role="alert">
                    {withdrawError}
                  </p>
                )}
              </div>

              <div className="flex space-x-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setWithdrawError('');
                    setShowWithdrawModal(false);
                  }}
                  className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-300 py-3 rounded-xl font-bold text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={withdrawBusy}
                  className="flex-1 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 py-3 rounded-xl font-extrabold text-sm shadow-lg shadow-amber-500/20"
                >
                  {withdrawBusy ? 'Sending...' : 'Request Withdrawal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
