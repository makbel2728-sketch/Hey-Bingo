import React, { useState, useEffect } from 'react';
import { ArrowRightLeft, CheckCircle2, Lock, Phone } from 'lucide-react';
import { Room, UserProfile } from '../../types';
import { soundManager } from '../../utils/audio';
import {
  MAX_TRANSFER_BIRR,
  MIN_TRANSFER_BIRR,
  validateTransferInput,
} from '../../utils/paymentRules';

interface PlayTabProps {
  rooms: Room[];
  user: UserProfile;
  onSelectRoom: (room: Room) => void;
  onTransfer: (
    toPhone: string,
    amount: number
  ) => Promise<{ ok: boolean; error?: string; recipientName?: string; toPhone?: string }>;
  lang: 'en' | 'am';
}

export const PlayTab: React.FC<PlayTabProps> = ({
  rooms,
  user,
  onSelectRoom,
  onTransfer,
  lang,
}) => {
  const profilePhone = (user.phone || '').trim();
  const isFromLocked = Boolean(
    profilePhone && (user.phoneVerified || profilePhone.length >= 9)
  );
  const [fromPhone, setFromPhone] = useState(profilePhone);
  const [toPhone, setToPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferError, setTransferError] = useState('');
  const [transferSuccess, setTransferSuccess] = useState('');

  useEffect(() => {
    if (profilePhone) {
      setFromPhone(profilePhone);
    }
  }, [profilePhone]);

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError('');
    setTransferSuccess('');

    const effectiveFromPhone = isFromLocked ? profilePhone : fromPhone;
    const numericAmount = parseFloat(amount);
    const check = validateTransferInput({
      senderPhone: effectiveFromPhone || user.phone,
      toPhone,
      amount: numericAmount,
      playWallet: user.playWallet,
    });
    if (!check.valid) {
      setTransferError(check.error);
      return;
    }

    setTransferBusy(true);
    const result = await onTransfer(toPhone, numericAmount);
    setTransferBusy(false);

    if (!result.ok) {
      setTransferError(result.error || 'Transfer failed. Please try again.');
      return;
    }

    setTransferSuccess(
      lang === 'am'
        ? `✓ ${numericAmount} ብር ወደ ${result.toPhone || check.normalizedToPhone} በተሳካ ሁኔታ ተልኳል!`
        : `✓ Sent ${numericAmount} Birr to ${result.recipientName || result.toPhone || check.normalizedToPhone}!`
    );
    setToPhone('');
    setAmount('');
    window.setTimeout(() => setTransferSuccess(''), 5000);
  };

  return (
    <div className="space-y-4 pb-24 pt-3 animate-fade-in flex flex-col">
      {/* 10 / 20 / 30 Birr Stake Room Options */}
      <div className="space-y-3.5 pt-2">
        {rooms.map((room) => (
          <div
            key={room.id}
            data-testid={`room-card-${room.stake}`}
            className="bg-[#1e293b] border border-slate-700/60 rounded-3xl p-4 shadow-2xl relative overflow-hidden"
          >
            <div className="flex items-center justify-between mb-4">
              <div>
                <div className="font-black text-base text-slate-100">
                  Stake {room.stake} BIRR
                </div>
              </div>
            </div>

            <button
              type="button"
              data-testid={`enter-room-${room.stake}`}
              onClick={() => {
                soundManager.unlock();
                onSelectRoom(room);
              }}
              className="w-full bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 hover:from-amber-300 hover:to-yellow-300 text-slate-950 font-black py-3.5 px-4 rounded-2xl flex items-center justify-center space-x-2 shadow-xl shadow-amber-400/30 transition-all active:scale-98 text-sm"
            >
              <span>
                {lang === 'am' ? `በ ${room.stake} ብር ይግቡ (Enter Game)` : `Enter ${room.stake} Birr Game`}
              </span>
            </button>
          </div>
        ))}
      </div>

      {/* Wallet-to-Wallet Transfer Card */}
      <form
        onSubmit={handleTransferSubmit}
        data-testid="play-transfer-card"
        className="bg-[#1e293b] border border-slate-700/60 rounded-3xl p-4 shadow-2xl space-y-3"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center">
              <ArrowRightLeft className="w-4 h-4" />
            </div>
            <div>
              <div className="font-black text-sm text-slate-100">
                {lang === 'am' ? 'ገንዘብ ማስተላለፊያ (Transfer)' : 'Transfer'}
              </div>
              <div className="text-[10px] text-slate-400 font-semibold">
                {lang === 'am'
                  ? `ከ ${MIN_TRANSFER_BIRR} - ${MAX_TRANSFER_BIRR} ብር ገደብ`
                  : `Limit: ${MIN_TRANSFER_BIRR} - ${MAX_TRANSFER_BIRR} Birr`}
              </div>
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-700/80 px-2.5 py-1 rounded-xl text-[11px] font-black text-amber-400">
            {user.playWallet} Br
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label
              htmlFor="transfer-from-field"
              className="text-[11px] text-slate-400 font-bold flex items-center justify-between mb-1"
            >
              <span>{lang === 'am' ? 'ከ (From)' : 'From'}</span>
              {isFromLocked && (
                <span className="text-[10px] text-emerald-400 font-extrabold inline-flex items-center space-x-1">
                  <Lock className="w-2.5 h-2.5" />
                  <span>{lang === 'am' ? 'ቋሚ' : 'Locked'}</span>
                </span>
              )}
            </label>
            <div className="relative">
              <Phone
                className={`w-3.5 h-3.5 absolute left-3 top-3 ${
                  isFromLocked ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              <input
                id="transfer-from-field"
                data-testid="transfer-from-input"
                type="tel"
                inputMode="tel"
                value={isFromLocked ? profilePhone : fromPhone}
                readOnly={isFromLocked}
                aria-readonly={isFromLocked}
                onChange={(e) => {
                  if (isFromLocked) return;
                  setFromPhone(e.target.value);
                  if (transferError) setTransferError('');
                }}
                placeholder="09xxxxxxxx"
                className={`w-full rounded-xl pl-8 pr-7 py-2 text-xs font-bold font-mono focus:outline-none border ${
                  isFromLocked
                    ? 'bg-slate-900/90 border-emerald-500/40 text-emerald-300 cursor-not-allowed'
                    : 'bg-slate-950 border-slate-700 text-slate-100 focus:border-amber-400'
                }`}
              />
              {isFromLocked && (
                <Lock
                  aria-hidden="true"
                  className="w-3 h-3 text-emerald-400/80 absolute right-2.5 top-3 pointer-events-none"
                />
              )}
            </div>
          </div>

          <div>
            <label
              htmlFor="transfer-to-field"
              className="text-[11px] text-slate-400 font-bold block mb-1"
            >
              {lang === 'am' ? 'ወደ ስልክ (To)' : 'To'}
            </label>
            <input
              id="transfer-to-field"
              data-testid="transfer-to-input"
              type="tel"
              inputMode="tel"
              value={toPhone}
              onChange={(e) => {
                setToPhone(e.target.value);
                if (transferError) setTransferError('');
              }}
              placeholder="09xxxxxxxx"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-100 font-mono placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
            />
          </div>
        </div>

        <div className="flex items-end gap-2">
          <div className="flex-1">
            <label
              htmlFor="transfer-amount-field"
              className="text-[11px] text-slate-400 font-bold block mb-1"
            >
              {lang === 'am' ? 'የሚላክ መጠን (Amount Birr)' : 'Amount (Birr)'}
            </label>
            <input
              id="transfer-amount-field"
              data-testid="transfer-amount-input"
              type="number"
              min={MIN_TRANSFER_BIRR}
              max={MAX_TRANSFER_BIRR}
              step="any"
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                if (transferError) setTransferError('');
              }}
              placeholder={`${MIN_TRANSFER_BIRR} - ${MAX_TRANSFER_BIRR}`}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm font-black text-amber-400 placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
            />
          </div>

          <button
            type="submit"
            data-testid="transfer-submit-btn"
            aria-label="Transfer"
            disabled={transferBusy}
            className="bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 hover:from-amber-300 hover:to-yellow-300 disabled:opacity-60 text-slate-950 font-black py-2.5 px-4 rounded-xl flex items-center justify-center space-x-1.5 shadow-lg shadow-amber-400/25 transition-all active:scale-95 text-xs h-[42px] shrink-0"
          >
            <ArrowRightLeft className="w-4 h-4" />
            <span>{transferBusy ? '...' : lang === 'am' ? 'ላክ' : 'Transfer'}</span>
          </button>
        </div>

        {transferError && (
          <div
            role="alert"
            data-testid="transfer-error"
            className="text-[11px] font-bold text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2"
          >
            {transferError}
          </div>
        )}

        {transferSuccess && (
          <div
            role="status"
            data-testid="transfer-success"
            className="text-[11px] font-bold text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 rounded-xl px-3 py-2 flex items-center space-x-1.5"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>{transferSuccess}</span>
          </div>
        )}
      </form>
    </div>
  );
};
