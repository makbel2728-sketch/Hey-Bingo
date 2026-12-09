import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  UserProfile,
  Room,
  LeaderboardUser,
  Transaction,
  PaymentMethod,
  PlatformState,
  TabType,
} from './types';
import { MiniApp } from './components/MiniApp';
import { AdminPortal } from './components/AdminPortal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { soundManager } from './utils/audio';
import {
  getSessionHeaders,
  getTelegramUserHintFromSession,
  saveWalletToken,
} from './utils/clientSession';
import { isOwnerIdentity } from './utils/paymentRules';
import { DEFAULT_TELEGRAM_BOT_USERNAME } from './utils/botFlow';
import { useFirebase } from './contexts/FirebaseContext';
import { doc, onSnapshot } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { sanitizeFirestoreId, syncUserProfileToFirestore } from './utils/firebaseSync';

interface TelegramWebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramWebAppInstance {
  initData?: string;
  ready?: () => void;
  expand?: () => void;
  close?: () => void;
  requestFullscreen?: () => void;
  disableVerticalSwipes?: () => void;
  enableClosingConfirmation?: () => void;
  isFullscreen?: boolean;
  isVersionAtLeast?: (version: string) => boolean;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  openTelegramLink?: (url: string) => void;
  initDataUnsafe?: {
    user?: TelegramWebAppUser;
  };
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppInstance;
    };
  }
}

const CACHE_USER_KEY = 'shega_bingo_cached_user_v3';
const CACHE_TXS_KEY = 'shega_bingo_cached_txs_v3';
const CACHE_LB_KEY = 'shega_bingo_cached_lb_v1';

const INITIAL_USER: UserProfile = {
  id: 'guest:pending',
  name: 'Guest Player',
  username: 'guest',
  mainWallet: 0,
  playWallet: 0,
  friendsJoined: 0,
  earnedFromRefs: 0,
  inviteCode: '',
  avatar: 'G',
};

function getInitialUser(): UserProfile {
  let baseUser: UserProfile = { ...INITIAL_USER };
  if (typeof window !== 'undefined') {
    const tgHint = getTelegramUserHintFromSession();
    try {
      const cached = localStorage.getItem(CACHE_USER_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as Partial<UserProfile>;
        const matchesHint =
          !tgHint || (parsed && String(parsed.id || '') === String(tgHint.id));
        if (parsed && (parsed.id || parsed.name) && matchesHint) {
          baseUser = { ...baseUser, ...parsed };
        }
      }
    } catch {}

    if (tgHint) {
      const displayName =
        (tgHint.name || '').trim() || tgHint.username || baseUser.name || 'Player';
      baseUser = {
        ...baseUser,
        id: String(tgHint.id),
        name: displayName === 'Guest Player' ? 'Player' : displayName,
        username: tgHint.username || baseUser.username,
        avatar: (displayName === 'Guest Player' ? 'S' : displayName.charAt(0).toUpperCase()) || 'S',
      };
    }
  }
  return baseUser;
}

function getInitialTransactions(): Transaction[] {
  if (typeof window !== 'undefined') {
    try {
      const cached = localStorage.getItem(CACHE_TXS_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
  }
  return [];
}

function getInitialLeaderboard(): LeaderboardUser[] {
  if (typeof window !== 'undefined') {
    try {
      const cached = localStorage.getItem(CACHE_LB_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
  }
  return [];
}

const INITIAL_ROOMS: Room[] = [
  { id: 'room-10', name: 'Stake 10 Birr', stake: 10, pot: 0, playersCount: 0, status: 'waiting', calledCount: 0, totalNumbers: 75 },
  { id: 'room-20', name: 'Stake 20 Birr', stake: 20, pot: 0, playersCount: 0, status: 'waiting', calledCount: 0, totalNumbers: 75 },
];

function checkIsAdminRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const hash = window.location.hash;
  return (
    path.startsWith('/admin') ||
    params.get('admin') === '1' ||
    params.get('page') === 'admin' ||
    hash === '#admin' ||
    hash.startsWith('#/admin')
  );
}

function getTelegramHeaders(): Record<string, string> {
  return getSessionHeaders();
}

export default function App() {
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(checkIsAdminRoute);

  useEffect(() => {
    const onRouteChange = () => setIsAdminRoute(checkIsAdminRoute());
    window.addEventListener('hashchange', onRouteChange);
    window.addEventListener('popstate', onRouteChange);
    return () => {
      window.removeEventListener('hashchange', onRouteChange);
      window.removeEventListener('popstate', onRouteChange);
    };
  }, []);

  const [user, setUser] = useState<UserProfile>(getInitialUser);
  const [isOwner, setIsOwner] = useState<boolean>(false);
  const [botUsername, setBotUsername] = useState<string>(DEFAULT_TELEGRAM_BOT_USERNAME);
  const [rooms, setRooms] = useState<Room[]>(INITIAL_ROOMS);
  const [leaderboard, setLeaderboard] = useState<LeaderboardUser[]>(getInitialLeaderboard);
  const [transactions, setTransactions] = useState<Transaction[]>(getInitialTransactions);
  const [hasTelegramSession, setHasTelegramSession] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return Boolean(
      window.Telegram?.WebApp?.initData ||
      window.Telegram?.WebApp?.initDataUnsafe?.user ||
      getTelegramUserHintFromSession()
    );
  });
  const [initialAppTab] = useState<TabType>('play');

  const tgUserRef = useRef<{ id: string; name: string; username: string; avatar: string } | null>(null);
  const isSyncingRef = useRef<boolean>(false);
  const lastFirebaseSyncRef = useRef<string>('');
  const restoredPhoneFromCloudRef = useRef<string>('');
  const { firebaseUser, authReady } = useFirebase();

  const applyServerState = useCallback(
    (state: PlatformState & { walletToken?: string; isServerless?: boolean; isOwner?: boolean }) => {
      if (state.walletToken) {
        saveWalletToken(state.walletToken);
      }
      if (typeof state.botUsername === 'string' && state.botUsername.trim()) {
        setBotUsername(state.botUsername.trim().replace(/^@/, ''));
      }
      if (typeof state.isOwner === 'boolean') {
        setIsOwner(state.isOwner || isOwnerIdentity(state.user));
      } else if (state.user) {
        setIsOwner(isOwnerIdentity(state.user));
      }
      if (state.user) {
      setUser((prev) => {
        const sameId = prev.id === state.user.id;
        const keepVerified =
          sameId && Boolean(prev.phone && prev.phoneVerified) && !state.user.phoneVerified;
        const serverHasRealName =
          Boolean(state.user.name) &&
          state.user.name !== 'Player' &&
          state.user.name !== 'Guest Player' &&
          state.user.name !== 'MAKBEL';
        const baseForMerge: UserProfile = sameId ? prev : { ...INITIAL_USER };
        const merged: UserProfile = {
          ...baseForMerge,
          ...state.user,
          name: serverHasRealName
            ? state.user.name
            : sameId && prev.name && prev.name !== 'MAKBEL' && prev.name !== 'Guest Player'
            ? prev.name
            : state.user.name,
          username: state.user.username || (sameId ? prev.username : ''),
          avatar: state.user.avatar || (sameId ? prev.avatar : 'S'),
          ...(keepVerified ? { phone: prev.phone, phoneVerified: true } : {}),
        };
        try {
          localStorage.setItem(CACHE_USER_KEY, JSON.stringify(merged));
        } catch {}
        return merged;
      });
    }
    if (Array.isArray(state.transactions)) {
      setTransactions(state.transactions);
      try {
        localStorage.setItem(CACHE_TXS_KEY, JSON.stringify(state.transactions));
      } catch {}
    }
    if (Array.isArray(state.leaderboard)) {
      const incoming = state.leaderboard;
      setLeaderboard((prev) => {
        const next =
          state.isServerless && incoming.length === 0 && prev.length > 0
            ? prev
            : incoming;
        try {
          localStorage.setItem(CACHE_LB_KEY, JSON.stringify(next));
        } catch {}
        return next;
      });
    }
  }, []);

  const handleLeaderboardUpdate = useCallback((nextLeaderboard: LeaderboardUser[]) => {
    if (!Array.isArray(nextLeaderboard)) return;
    setLeaderboard(nextLeaderboard);
    try {
      localStorage.setItem(CACHE_LB_KEY, JSON.stringify(nextLeaderboard));
    } catch {}
  }, []);

  const syncState = useCallback(async (force: boolean = false) => {
    if (isSyncingRef.current && !force) return;
    isSyncingRef.current = true;
    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 12000);
      const [stateRes, roomsRes] = await Promise.all([
        fetch('/api/state', {
          cache: 'no-store',
          headers: getTelegramHeaders(),
          signal: controller.signal,
        }),
        fetch('/api/rooms', {
          cache: 'no-store',
          headers: getTelegramHeaders(),
          signal: controller.signal,
        }),
      ]);
      clearTimeout(timeoutId);
      if (stateRes.ok) {
        const data = (await stateRes.json()) as PlatformState & {
          walletToken?: string;
          isServerless?: boolean;
        };
        applyServerState(data);
      }
      if (roomsRes.ok) {
        const roomsData = (await roomsRes.json()) as Room[];
        if (Array.isArray(roomsData) && roomsData.length > 0) {
          setRooms(roomsData);
        }
      }
    } catch {
      // ignore transient network errors on slow data
    } finally {
      isSyncingRef.current = false;
    }
  }, [applyServerState]);

  useEffect(() => {
    if (isAdminRoute) return;
    const tg = window.Telegram?.WebApp;
    if (tg) {
      tg.ready?.();
      tg.expand?.();
      if (!tg.isVersionAtLeast || tg.isVersionAtLeast('7.7')) {
        tg.disableVerticalSwipes?.();
      }
      if (!tg.isVersionAtLeast || tg.isVersionAtLeast('8.0')) {
        try {
          tg.requestFullscreen?.();
        } catch {}
      }
      if (!tg.isVersionAtLeast || tg.isVersionAtLeast('6.1')) {
        tg.setHeaderColor?.('#0f172a');
        tg.setBackgroundColor?.('#020617');
      }
      const tgHint = getTelegramUserHintFromSession();
      if (tg.initData || tg.initDataUnsafe?.user || tgHint) {
        setHasTelegramSession(true);
      }
      const tgUser = tg.initDataUnsafe?.user;
      const resolvedHint = tgUser
        ? {
            id: String(tgUser.id),
            name:
              [tgUser.first_name, tgUser.last_name]
                .filter(Boolean)
                .join(' ')
                .trim() ||
              tgUser.username ||
              'Player',
            username: tgUser.username || '',
          }
        : tgHint
        ? {
            id: String(tgHint.id),
            name: tgHint.name || tgHint.username || 'Player',
            username: tgHint.username || '',
          }
        : null;
      if (resolvedHint) {
        const override = {
          id: resolvedHint.id,
          name: resolvedHint.name,
          username: resolvedHint.username || '',
          avatar: resolvedHint.name.charAt(0).toUpperCase() || 'S',
        };
        tgUserRef.current = override;
        setUser((prev) => {
          const sameId = prev.id === override.id;
          const next = sameId ? { ...prev, ...override } : { ...INITIAL_USER, ...override };
          try {
            localStorage.setItem(CACHE_USER_KEY, JSON.stringify(next));
          } catch {}
          return next;
        });
      }
    } else {
      const tgHint = getTelegramUserHintFromSession();
      if (tgHint) {
        setHasTelegramSession(true);
      }
    }
    void syncState();
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void syncState();
    }, 4000);
    const onResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void syncState(true);
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('online', onResume);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('online', onResume);
    };
  }, [isAdminRoute, syncState]);

  const firebaseUid = firebaseUser?.emailVerified ? firebaseUser.uid : '';

  // Live Firestore private wallet listener when user connects Firebase backup
  useEffect(() => {
    if (!authReady || !firebaseUid) return;
    const cleanUid = sanitizeFirestoreId(firebaseUid, 'u');
    const walletPath = `users/${cleanUid}/private/wallet`;
    const walletRef = doc(db, 'users', cleanUid, 'private', 'wallet');
    const unsubscribe = onSnapshot(
      walletRef,
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data();
        const cloudPhone = typeof data.phone === 'string' ? data.phone : '';
        const cloudVerified = Boolean(data.phoneVerified && cloudPhone);
        setUser((prev) => {
          const nextName =
            typeof data.name === 'string' && data.name.trim() && (!prev.name || prev.name === 'MAKBEL')
              ? data.name.trim()
              : prev.name;
          const keepLocalVerified = Boolean(prev.phone && prev.phoneVerified);
          const merged: UserProfile = {
            ...prev,
            name: nextName,
            ...(keepLocalVerified
              ? {}
              : cloudVerified
              ? {
                  phone: cloudPhone,
                  phoneVerified: true,
                  ...(typeof data.phoneSharedAt === 'string' ? { phoneSharedAt: data.phoneSharedAt } : {}),
                }
              : {}),
            ...(typeof data.playWallet === 'number' && prev.playWallet === 10 && data.playWallet > 10
              ? { playWallet: data.playWallet }
              : {}),
          };
          try {
            localStorage.setItem(CACHE_USER_KEY, JSON.stringify(merged));
          } catch {}
          return merged;
        });

        if (cloudVerified && cloudPhone && restoredPhoneFromCloudRef.current !== cloudPhone) {
          restoredPhoneFromCloudRef.current = cloudPhone;
          void fetch('/api/telegram/register-phone', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getTelegramHeaders(),
            },
            body: JSON.stringify({ phone: cloudPhone }),
          })
            .then(async (res) => {
              if (res.ok) {
                const state = (await res.json()) as PlatformState & { walletToken?: string };
                if (state.walletToken) saveWalletToken(state.walletToken);
              }
            })
            .catch(() => {});
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, walletPath);
      }
    );
    return unsubscribe;
  }, [authReady, firebaseUid]);

  // Debounced permanent Firestore persistence for wallet, verified phone, name & transactions
  useEffect(() => {
    if (!authReady || !firebaseUid) return;
    const syncKey = `${firebaseUid}|${user.id}|${user.name}|${user.phone || ''}|${Boolean(
      user.phoneVerified
    )}|${user.playWallet}|${user.mainWallet}|${user.friendsJoined}|${transactions.length}`;
    if (lastFirebaseSyncRef.current === syncKey) return;
    const timer = window.setTimeout(() => {
      lastFirebaseSyncRef.current = syncKey;
      void syncUserProfileToFirestore(firebaseUid, user, transactions).catch(() => {});
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [authReady, firebaseUid, user, transactions]);

  const handleDeposit = async (
    amount: number,
    method: PaymentMethod,
    screenshotUrl: string
  ): Promise<{ ok: boolean; error?: string; autoApproved?: boolean; verifiedAmount?: number }> => {
    try {
      const res = await fetch('/api/deposit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getTelegramHeaders(),
        },
        body: JSON.stringify({ amount, method, transactionId: screenshotUrl }),
      });
      const data = (await res.json()) as PlatformState & {
        error?: string;
        autoApproved?: boolean;
        verifiedAmount?: number;
      };
      if (!res.ok) {
        return { ok: false, error: data.error || 'Deposit submission failed.' };
      }
      applyServerState(data);
      return {
        ok: true,
        autoApproved: data.autoApproved,
        verifiedAmount: data.verifiedAmount,
      };
    } catch {
      return { ok: false, error: 'Network error submitting deposit.' };
    }
  };

  const handleWithdraw = async (
    amount: number,
    method: PaymentMethod,
    accountNumber: string,
    fullName?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await fetch('/api/withdraw', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getTelegramHeaders(),
        },
        body: JSON.stringify({ amount, method, accountNumber, fullName }),
      });
      const data = (await res.json()) as PlatformState & { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || 'Withdrawal request failed.' };
      }
      applyServerState(data);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Network error submitting withdrawal.' };
    }
  };

  const handleStakeCard = useCallback(
    (stake: number, roomName: string) => {
      void (async () => {
        try {
          const res = await fetch('/api/game/stake', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getTelegramHeaders(),
            },
            body: JSON.stringify({ stake, roomName }),
          });
          if (res.ok) {
            const data = (await res.json()) as PlatformState;
            applyServerState(data);
          }
        } catch {
          // ignore transient network errors
        }
      })();
    },
    [applyServerState]
  );

  const handleClaimWin = useCallback(
    (prize: number, roomName: string) => {
      void (async () => {
        try {
          const res = await fetch('/api/game/win', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getTelegramHeaders(),
            },
            body: JSON.stringify({ prize, roomName }),
          });
          if (res.ok) {
            const data = (await res.json()) as PlatformState;
            applyServerState(data);
          }
        } catch {
          // ignore transient network errors
        }
      })();
    },
    [applyServerState]
  );

  const handleTransfer = async (
    toPhone: string,
    amount: number
  ): Promise<{ ok: boolean; error?: string; recipientName?: string; toPhone?: string }> => {
    try {
      const res = await fetch('/api/transfer', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getTelegramHeaders(),
        },
        body: JSON.stringify({
          fromPhone: user.phone || '',
          toPhone,
          amount,
        }),
      });
      const data = (await res.json()) as PlatformState & {
        error?: string;
        transfer?: { recipientName?: string; toPhone?: string };
      };
      if (!res.ok) {
        return { ok: false, error: data.error || 'Transfer failed.' };
      }
      applyServerState(data);
      return {
        ok: true,
        recipientName: data.transfer?.recipientName,
        toPhone: data.transfer?.toPhone,
      };
    } catch {
      return { ok: false, error: 'Network error submitting transfer.' };
    }
  };

  if (isAdminRoute) {
    return (
      <ErrorBoundary
        onReset={() => {
          window.location.hash = '';
          setIsAdminRoute(false);
        }}
      >
        <AdminPortal
          ownerPhone={
            isOwner || isOwnerIdentity(user)
              ? user.phone || (user.username ? `@${user.username}` : '0910961881')
              : undefined
          }
          onBackToGame={() => {
            if (window.location.hash) {
              window.location.hash = '';
            }
            if (
              window.location.pathname.startsWith('/admin') ||
              window.location.search.includes('admin')
            ) {
              window.history.replaceState({}, '', '/');
            }
            setIsAdminRoute(false);
          }}
        />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <div
        className={
          hasTelegramSession
            ? 'w-full h-[100dvh] bg-slate-950 flex flex-col overflow-hidden'
            : 'w-full min-h-[100dvh] bg-slate-950 flex items-center justify-center p-0 sm:p-4'
        }
      >
        <div
          className={
            hasTelegramSession
              ? 'w-full h-full bg-slate-950 flex flex-col overflow-hidden relative'
              : 'w-full h-[100dvh] sm:max-w-md sm:h-[844px] sm:rounded-3xl sm:border sm:border-slate-800/80 shadow-2xl bg-slate-950 flex flex-col overflow-hidden relative'
          }
        >
          <MiniApp
            user={user}
            rooms={rooms}
            leaderboard={leaderboard}
            transactions={transactions}
            initialTab={initialAppTab}
            botUsername={botUsername}
            isOwner={isOwner || isOwnerIdentity(user)}
            onBackToBot={() => {
              soundManager.stop();
              window.Telegram?.WebApp?.close?.();
            }}
            onDeposit={handleDeposit}
            onWithdraw={handleWithdraw}
            onTransfer={handleTransfer}
            onStakeCard={handleStakeCard}
            onClaimWin={handleClaimWin}
            onRefreshState={() => void syncState(true)}
            onLeaderboardUpdate={handleLeaderboardUpdate}
            onOpenAdmin={() => {
              window.location.hash = '#/admin';
              setIsAdminRoute(true);
            }}
          />
        </div>
      </div>
    </ErrorBoundary>
  );
}
