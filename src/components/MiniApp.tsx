import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  Trophy,
  Wallet as WalletIcon,
  User as UserIcon,
} from 'lucide-react';
import { UserProfile, Room, LeaderboardUser, Transaction, TabType, PaymentMethod } from '../types';
import { PlayTab } from './tabs/PlayTab';
import { RanksTab } from './tabs/RanksTab';
import { WalletTab } from './tabs/WalletTab';
import { ProfileTab } from './tabs/ProfileTab';
import { LiveGameModal } from './LiveGameModal';
import { soundManager } from '../utils/audio';

interface MiniAppProps {
  user: UserProfile;
  rooms: Room[];
  leaderboard: LeaderboardUser[];
  transactions: Transaction[];
  onBackToBot: () => void;
  onDeposit: (
    amount: number,
    method: PaymentMethod,
    screenshotUrl: string
  ) => Promise<{ ok: boolean; error?: string; autoApproved?: boolean; verifiedAmount?: number }>;
  onWithdraw: (
    amount: number,
    method: PaymentMethod,
    accountNumber: string,
    fullName?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  onTransfer: (
    toPhone: string,
    amount: number
  ) => Promise<{ ok: boolean; error?: string; recipientName?: string; toPhone?: string }>;
  onStakeCard: (stake: number, roomName: string) => void;
  onClaimWin: (prize: number, roomName: string) => void;
  onRefreshState?: () => void;
  onLeaderboardUpdate?: (leaderboard: LeaderboardUser[]) => void;
  onOpenAdmin?: () => void;
  isOwner?: boolean;
  botUsername?: string;
  initialTab?: TabType;
}

export const MiniApp: React.FC<MiniAppProps> = ({
  user,
  rooms,
  leaderboard,
  transactions,
  onBackToBot,
  onDeposit,
  onWithdraw,
  onTransfer,
  onStakeCard,
  onClaimWin,
  onRefreshState,
  onLeaderboardUpdate,
  onOpenAdmin,
  botUsername,
  initialTab,
}) => {
  const [adminTapHint, setAdminTapHint] = useState(0);
  const adminTapCountRef = useRef(0);
  const adminTapTimerRef = useRef<number | null>(null);
  const handleHeaderTitleTap = () => {
    if (!onOpenAdmin) {
      adminTapCountRef.current = 0;
      setAdminTapHint(0);
      return;
    }
    adminTapCountRef.current += 1;
    if (adminTapTimerRef.current) {
      window.clearTimeout(adminTapTimerRef.current);
    }
    if (adminTapCountRef.current >= 5) {
      adminTapCountRef.current = 0;
      setAdminTapHint(0);
      soundManager.stop();
      onOpenAdmin();
      return;
    }
    setAdminTapHint(adminTapCountRef.current);
    adminTapTimerRef.current = window.setTimeout(() => {
      adminTapCountRef.current = 0;
      setAdminTapHint(0);
    }, 4500);
  };
  const [activeTab, setActiveTab] = useState<TabType>(() => {
    if (initialTab) return initialTab;
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const t = params.get('tab') as TabType;
      if (t === 'wallet' || t === 'ranks' || t === 'profile' || t === 'play') {
        return t;
      }
    }
    return 'play';
  });

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);
  const [activeRoom, setActiveRoom] = useState<Room | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1' && rooms.length > 0) {
        return rooms[0];
      }
    }
    return null;
  });
  const [lang, setLang] = useState<'en' | 'am'>('en');
  const [callerAudio, setCallerAudio] = useState<boolean>(true);

  // Ensure sound stays off whenever outside an active game room
  useEffect(() => {
    if (!activeRoom) {
      soundManager.stop();
      soundManager.enabled = false;
    }
  }, [activeRoom]);

  if (activeRoom) {
    return (
      <LiveGameModal
        room={activeRoom}
        user={user}
        initialSoundOn={callerAudio}
        onLeave={() => {
          soundManager.stop();
          soundManager.enabled = false;
          setActiveRoom(null);
        }}
        onStakeCard={onStakeCard}
        onClaimWin={onClaimWin}
        onRefreshState={onRefreshState}
        onLeaderboardUpdate={onLeaderboardUpdate}
        lang={lang}
      />
    );
  }

  return (
    <div className="flex flex-col h-full w-full bg-gradient-to-b from-[#0f172a] via-[#111827] to-[#090d16] text-slate-100 shadow-2xl relative overflow-hidden">
      {/* Telegram Mini App Header */}
      <div className="bg-gradient-to-b from-[#1e293b] to-[#172033] border-b border-amber-400/20 px-4 pt-[max(0.65rem,calc(var(--tg-safe-area-inset-top,0px)+0.4rem))] pb-1.5 flex flex-col items-center justify-end z-20 shadow-lg relative">
        <button
          type="button"
          data-testid="shega-header-title"
          onClick={handleHeaderTitleTap}
          className={`text-center select-none touch-manipulation cursor-pointer bg-transparent border-0 px-5 py-1 rounded-xl focus:outline-none flex flex-col items-center relative z-30 transition-transform active:scale-95 ${
            adminTapHint >= 3 ? 'ring-1 ring-amber-400/30 bg-amber-500/5' : ''
          }`}
        >
          <span className="font-black text-base tracking-[0.22em] bg-gradient-to-r from-amber-200 via-amber-400 to-yellow-300 bg-clip-text text-transparent drop-shadow-[0_2px_10px_rgba(251,191,36,0.25)]">
            HEY BINGO
          </span>
          <span className="mt-1 w-14 h-[2px] rounded-full bg-gradient-to-r from-transparent via-amber-400/70 to-transparent" />
        </button>
      </div>



      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto no-scrollbar p-4 z-10">
        {activeTab === 'play' && (
          <PlayTab
            rooms={rooms}
            user={user}
            onSelectRoom={(room) => setActiveRoom(room)}
            onTransfer={onTransfer}
            lang={lang}
          />
        )}
        {activeTab === 'ranks' && <RanksTab leaderboard={leaderboard} lang={lang} />}
        {activeTab === 'wallet' && (
          <WalletTab
            user={user}
            transactions={transactions}
            onDeposit={onDeposit}
            onWithdraw={onWithdraw}
            lang={lang}
          />
        )}
        {activeTab === 'profile' && (
          <ProfileTab
            user={user}
            botUsername={botUsername}
            lang={lang}
            callerAudio={callerAudio}
            onToggleCallerAudio={() => setCallerAudio((prev) => !prev)}
            onToggleLang={() => setLang(lang === 'en' ? 'am' : 'en')}
            onOpenWallet={() => setActiveTab('wallet')}
          />
        )}
      </div>

      {/* Telegram Bottom Navigation Bar */}
      <nav
        aria-label="Primary Navigation"
        className="absolute bottom-0 left-0 right-0 bg-[#1e293b]/95 backdrop-blur-md border-t border-slate-700/60 px-2 py-2 flex items-center justify-around z-30 shadow-2xl"
      >
        {[
          { id: 'play' as const, label: lang === 'am' ? 'ጨዋታ' : 'Play', icon: Play },
          { id: 'ranks' as const, label: lang === 'am' ? 'ደረጃ' : 'Ranks', icon: Trophy },
          { id: 'wallet' as const, label: lang === 'am' ? 'ሳንቲም' : 'Wallet', icon: WalletIcon },
          { id: 'profile' as const, label: lang === 'am' ? 'መገለጫ' : 'Profile', icon: UserIcon },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === 'ranks') {
                  onRefreshState?.();
                }
              }}
              className={`flex flex-col items-center py-1.5 px-4 rounded-2xl transition-all duration-200 ${
                isActive
                  ? 'text-amber-400 bg-amber-500/10 font-bold scale-105'
                  : 'text-slate-400 hover:text-slate-200 font-medium'
              }`}
            >
              <Icon
                className={`w-5 h-5 mb-1 ${isActive ? 'fill-amber-400/20 text-amber-400' : ''}`}
              />
              <span className="text-[10px] tracking-wide">{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
