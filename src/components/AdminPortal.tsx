import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  ShieldCheck,
  Lock,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  LogOut,
  Eye,
  Wallet,
  ArrowDownRight,
  ArrowUpRight,
  Users,
  X,
  Copy,
  Check,
  Search,
  Phone,
  Download,
  Cloud,
} from 'lucide-react';
import { LeaderboardUser, Transaction, UserProfile } from '../types';
import { getSessionHeaders } from '../utils/clientSession';
import { OWNER_PHONE, isOwnerIdentity, isOwnerPhone, isOwnerUsername } from '../utils/paymentRules';
import { buildPlayersCsv } from '../utils/playerRegistry';
import { useFirebase } from '../contexts/FirebaseContext';
import { syncAdminRegistryWithFirestore } from '../utils/firebaseSync';



interface AdminDashboardData {
  user: UserProfile;
  players?: UserProfile[];
  transactions: Transaction[];
  leaderboard: LeaderboardUser[];
  stats: {
    pendingDepositsCount: number;
    pendingWithdrawalsCount: number;
    totalApprovedDeposits: number;
    totalApprovedWithdrawals: number;
  };
}

interface AdminPortalProps {
  onBackToGame?: () => void;
  ownerPhone?: string;
}

export const AdminPortal: React.FC<AdminPortalProps> = ({ onBackToGame, ownerPhone }) => {
  const [token, setToken] = useState<string | null>(null);
  const [needsSetup, setNeedsSetup] = useState<boolean>(false);
  const [statusLoading] = useState<boolean>(false);
  const [accessDenied, setAccessDenied] = useState<boolean>(false);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [actionError, setActionError] = useState('');
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'deposit' | 'withdraw'>('all');
  const [playerSearch, setPlayerSearch] = useState('');
  const [playerFilter, setPlayerFilter] = useState<'all' | 'verified' | 'pending'>('all');
  const [copiedPhoneId, setCopiedPhoneId] = useState<string | null>(null);
  const [fbSyncBusy, setFbSyncBusy] = useState(false);
  const [fbSyncStatus, setFbSyncStatus] = useState<string>('');
  const lastFbSyncKeyRef = useRef<string>('');
  const {
    firebaseUser,
    isFirebaseAdmin,
    signingIn: fbSigningIn,
    signInWithGoogle,
    authError: fbAuthError,
  } = useFirebase();

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);
    fetch('/api/admin/status', {
      headers: getSessionHeaders(),
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = (await res.json()) as { needsSetup?: boolean; allowed?: boolean };
        if (res.status === 403 || data.allowed === false) {
          setAccessDenied(true);
          return;
        }
        setNeedsSetup(Boolean(data.needsSetup));
      })
      .catch(() => {})
      .finally(() => {
        window.clearTimeout(timer);
      });
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const fetchDashboard = useCallback(async (authToken: string) => {
    try {
      const res = await fetch('/api/admin/dashboard', {
        headers: {
          ...getSessionHeaders(),
          Authorization: `Bearer ${authToken}`,
        },
      });
      if (res.status === 403) {
        setToken(null);
        setDashboard(null);
        setAccessDenied(true);
        return;
      }
      if (res.status === 401) {
        setToken(null);
        setDashboard(null);
        setAuthError('Session expired. Please sign in again.');
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as AdminDashboardData;
      setDashboard(data);
    } catch {
      // ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    void fetchDashboard(token);
    const id = window.setInterval(() => {
      void fetchDashboard(token);
    }, 4000);
    return () => clearInterval(id);
  }, [token, fetchDashboard]);

  const handleSyncWithFirebase = useCallback(
    async (force: boolean = false) => {
      if (!token || !dashboard || !isFirebaseAdmin || !firebaseUser?.uid) return;
      const playersList = dashboard.players ?? [];
      const txList = dashboard.transactions ?? [];
      const syncKey = `${firebaseUser.uid}:${playersList.length}:${playersList
        .map((p) => `${p.id}:${p.phone || ''}:${Boolean(p.phoneVerified)}:${p.playWallet}`)
        .join('|')}:${txList.length}`;
      if (!force && lastFbSyncKeyRef.current === syncKey) return;
      lastFbSyncKeyRef.current = syncKey;

      setFbSyncBusy(true);
      try {
        const { cloudPlayers, syncedCount } = await syncAdminRegistryWithFirestore(
          playersList,
          txList,
          firebaseUser.uid
        );
        if (cloudPlayers.length > 0) {
          const restoreRes = await fetch('/api/admin/restore-players', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getSessionHeaders(),
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ players: cloudPlayers }),
          });
          if (restoreRes.ok) {
            const restored = (await restoreRes.json()) as { players?: UserProfile[] };
            if (Array.isArray(restored.players)) {
              setDashboard((prev) => (prev ? { ...prev, players: restored.players } : prev));
            }
          }
        }
        const totalCloud = Math.max(cloudPlayers.length, playersList.length);
        setFbSyncStatus(
          syncedCount > 0
            ? `Saved ${syncedCount} updates (${totalCloud} total in Firebase)`
            : `Firebase synced (${totalCloud} players)`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        setFbSyncStatus(
          !msg || /failed to fetch|networkerror/i.test(msg)
            ? 'Network interrupted while syncing with Firebase — will retry automatically.'
            : msg
        );
      } finally {
        setFbSyncBusy(false);
      }
    },
    [token, dashboard, isFirebaseAdmin, firebaseUser?.uid]
  );

  useEffect(() => {
    if (token && dashboard && isFirebaseAdmin) {
      void handleSyncWithFirebase(false);
    }
  }, [token, dashboard, isFirebaseAdmin, handleSyncWithFirebase]);



  const isAcceptedOwnerLoginInput = (val: string) =>
    isOwnerPhone(val) || isOwnerUsername(val) || isOwnerIdentity({ phone: val, username: val });

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setAuthError('Please enter a password.');
      return;
    }
    if (password.trim().length < 4) {
      setAuthError('PIN/Password must be at least 4 digits.');
      return;
    }
    if (password !== confirmPassword) {
      setAuthError('PINs do not match.');
      return;
    }

    setAuthBusy(true);
    setAuthError('');
    try {
      const res = await fetch('/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSessionHeaders(),
        },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Setup failed.');
        return;
      }
      setNeedsSetup(false);
      setToken(data.token);
      setPassword('');
      setConfirmPassword('');
    } catch {
      setAuthError('Network error during setup.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setAuthError('Please enter your admin PIN.');
      return;
    }

    setAuthBusy(true);
    setAuthError('');
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSessionHeaders(),
        },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Invalid credentials.');
        return;
      }
      setToken(data.token);
      setPassword('');
    } catch {
      setAuthError('Network error during sign in.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleResolve = async (txId: string, decision: 'approve' | 'reject') => {
    if (!token) return;
    setResolvingId(txId);
    setActionError('');
    try {
      const res = await fetch(`/api/admin/transactions/${encodeURIComponent(txId)}/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSessionHeaders(),
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ decision }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setActionError(data.error || 'Could not resolve transaction.');
        return;
      }
      await fetchDashboard(token);
    } catch {
      setActionError('Network error while updating transaction.');
    } finally {
      setResolvingId(null);
    }
  };

  if (statusLoading) {
    return (
      <div className="fixed inset-0 z-50 w-full min-h-[100dvh] bg-slate-950 text-slate-200 flex items-center justify-center p-4">
        <div className="text-sm font-bold text-amber-400">Loading Hey Bingo Admin...</div>
      </div>
    );
  }

  if (accessDenied) {
    return (
      <div className="fixed inset-0 z-50 w-full min-h-[100dvh] bg-slate-950 text-slate-100 flex items-center justify-center p-4 overflow-y-auto pt-[max(0.75rem,calc(var(--tg-safe-area-inset-top,0px)+0.45rem))]">
        <div className="w-full max-w-md bg-slate-900 border border-rose-500/40 rounded-3xl p-7 shadow-2xl space-y-4 text-center">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-black text-rose-400">Owner Access Only</h1>
          <p className="text-xs text-slate-300">
            Admin Panel works strictly for the owner account (0910961881 / @lij_makbel).
          </p>
          {onBackToGame && (
            <button
              type="button"
              onClick={onBackToGame}
              className="w-full bg-amber-500 hover:bg-amber-400 text-slate-950 font-black py-3 rounded-xl text-sm"
            >
              ← Back to Hey Bingo
            </button>
          )}
        </div>
      </div>
    );
  }

  // Separate Admin Login / First-Run Setup Screen
  if (!token) {
    return (
      <div className="fixed inset-0 z-50 w-full min-h-[100dvh] bg-slate-950 text-slate-100 flex items-center justify-center p-4 overflow-y-auto pt-[max(0.75rem,calc(var(--tg-safe-area-inset-top,0px)+0.45rem))]">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-7 shadow-2xl space-y-6 my-auto">
          <div className="flex items-center space-x-3">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-black text-amber-400">Hey Bingo Admin</h1>
            </div>
          </div>

          {needsSetup ? (
            <form onSubmit={handleSetupSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="admin-setup-pass"
                  className="text-xs font-semibold text-slate-300 block mb-1.5"
                >
                  Create Admin Password (min 6 chars)
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5" />
                  <input
                    id="admin-setup-pass"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter new admin password"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-3 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="admin-setup-confirm"
                  className="text-xs font-semibold text-slate-300 block mb-1.5"
                >
                  Confirm Admin Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5" />
                  <input
                    id="admin-setup-confirm"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat admin password"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-3 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              {authError && (
                <p role="alert" className="text-xs text-rose-400 font-semibold">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-black py-3 rounded-xl text-sm shadow-lg shadow-amber-500/20"
              >
                {authBusy ? 'Creating Admin...' : 'Set Password & Enter Admin'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="admin-login-pass"
                  className="text-xs font-semibold text-slate-300 block mb-1.5"
                >
                  Admin PIN
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5" />
                  <input
                    id="admin-login-pass"
                    data-testid="admin-login-pass"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter admin PIN"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-3 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              {authError && (
                <p role="alert" className="text-xs text-rose-400 font-semibold">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-black py-3 rounded-xl text-sm shadow-lg shadow-amber-500/20"
              >
                {authBusy ? 'Verifying...' : 'Sign In to Admin Portal'}
              </button>
            </form>
          )}

          {onBackToGame && (
            <button
              type="button"
              onClick={onBackToGame}
              className="w-full text-center text-xs text-slate-400 hover:text-slate-200 pt-1 font-semibold"
            >
              ← Back to Hey Bingo
            </button>
          )}
        </div>
      </div>
    );
  }

  const transactions = dashboard?.transactions ?? [];
  const players = dashboard?.players ?? [];
  const verifiedPlayersCount = players.filter((p) => Boolean(p?.phoneVerified && p?.phone)).length;
  const searchLower = playerSearch.trim().toLowerCase();
  const filteredPlayers = players.filter((p) => {
    if (!p) return false;
    if (playerFilter === 'verified' && !p.phoneVerified) return false;
    if (playerFilter === 'pending' && p.phoneVerified) return false;
    if (!searchLower) return true;
    return (
      (p.name || '').toLowerCase().includes(searchLower) ||
      (p.username || '').toLowerCase().includes(searchLower) ||
      (p.phone || '').toLowerCase().includes(searchLower) ||
      (p.id || '').toLowerCase().includes(searchLower)
    );
  });

  const pendingDeposits = transactions.filter(
    (t) => t?.type === 'deposit' && t?.status === 'pending'
  );
  const pendingWithdrawals = transactions.filter(
    (t) => t?.type === 'withdraw' && t?.status === 'pending'
  );

  const filteredTransactions = transactions.filter((t) => {
    if (!t) return false;
    if (filter === 'pending') return t.status === 'pending';
    if (filter === 'deposit') return t.type === 'deposit';
    if (filter === 'withdraw') return t.type === 'withdraw';
    return true;
  });

  return (
    <div className="fixed inset-0 z-50 w-full min-h-[100dvh] bg-slate-950 text-slate-100 overflow-y-auto">
      {/* Top Admin Navbar */}
      <header className="bg-slate-900 border-b border-slate-800 px-4 pb-2.5 pt-[max(0.65rem,calc(var(--tg-safe-area-inset-top,0px)+0.45rem))] sm:px-6 sm:py-4 flex flex-wrap items-center justify-between gap-3 sticky top-0 z-20">
        <div className="flex items-center space-x-3 min-w-0">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-amber-500 text-slate-950 font-black flex items-center justify-center shadow flex-shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="font-black text-sm sm:text-base text-amber-400 leading-tight">
              Hey Bingo — Admin Control Center
            </h1>
            <p className="text-[11px] sm:text-xs text-slate-400">
              Manage deposits, verify screenshots, approve/refund withdrawals
            </p>
          </div>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          {onBackToGame && (
            <button
              type="button"
              onClick={onBackToGame}
              className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl text-xs font-bold border border-slate-700 whitespace-nowrap"
            >
              Back to Game
            </button>
          )}
          <button
            type="button"
            onClick={() => token && void fetchDashboard(token)}
            className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 border border-slate-700 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5 text-amber-400" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setToken(null);
              setDashboard(null);
            }}
            className="bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 border border-rose-500/30 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-6 space-y-6">
        {actionError && (
          <div
            role="alert"
            className="bg-rose-500/20 border border-rose-500/40 text-rose-200 px-4 py-3 rounded-2xl text-xs font-semibold"
          >
            {actionError}
          </div>
        )}

        {/* Stats Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div className="text-xs text-slate-400 flex items-center justify-between">
              <span>Pending Deposits</span>
              <ArrowDownRight className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-2xl font-black text-amber-400 mt-1">
              {dashboard?.stats.pendingDepositsCount ?? 0}
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div className="text-xs text-slate-400 flex items-center justify-between">
              <span>Pending Withdrawals</span>
              <ArrowUpRight className="w-4 h-4 text-sky-400" />
            </div>
            <div className="text-2xl font-black text-sky-400 mt-1">
              {dashboard?.stats.pendingWithdrawalsCount ?? 0}
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div className="text-xs text-slate-400 flex items-center justify-between">
              <span>Player Play Wallet</span>
              <Wallet className="w-4 h-4 text-emerald-400" />
            </div>
            <div data-testid="admin-player-balance" className="text-2xl font-black text-emerald-400 mt-1">
              {dashboard?.user?.playWallet ?? 0} Birr
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div className="text-xs text-slate-400 flex items-center justify-between">
              <span>Registered Players</span>
              <Users className="w-4 h-4 text-slate-300" />
            </div>
            <div className="text-lg font-black text-slate-100 mt-1">
              {players.length > 0
                ? `${players.length} Players`
                : `${dashboard?.user?.name || 'Owner'} (${dashboard?.user?.id || '0910961881'})`}
            </div>
          </div>
        </div>

        {/* Firebase Permanent Cloud Sync Card */}
        <div className="bg-slate-900 border border-emerald-500/30 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
              <Cloud className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-black text-emerald-300">
                Firebase Cloud Registry (Wallet, Phone &amp; Name)
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                {isFirebaseAdmin
                  ? fbSyncStatus || `Connected as ${firebaseUser?.email}`
                  : firebaseUser
                  ? `Signed in as ${firebaseUser.email} — sign in with makbel2728@gmail.com or ma1992.27.28@gmail.com to sync`
                  : 'Connect Google (makbel2728@gmail.com / ma1992.27.28@gmail.com) to sync & restore all players permanently'}
              </div>
              {fbAuthError && <div className="text-[11px] text-rose-400">{fbAuthError}</div>}
            </div>
          </div>
          {isFirebaseAdmin ? (
            <button
              type="button"
              disabled={fbSyncBusy}
              onClick={() => void handleSyncWithFirebase(true)}
              className="px-3.5 py-2 rounded-xl text-xs font-black bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 shrink-0"
            >
              {fbSyncBusy ? 'Syncing...' : 'Sync Firebase Now'}
            </button>
          ) : (
            <button
              type="button"
              disabled={fbSigningIn}
              onClick={() => void signInWithGoogle()}
              className="px-3.5 py-2 rounded-xl text-xs font-black bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 shrink-0"
            >
              {fbSigningIn ? 'Connecting...' : 'Connect Firebase Google'}
            </button>
          )}
        </div>



        {/* Registered Telegram Players List */}
        <section
          data-testid="admin-registered-players"
          className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-black text-base text-slate-100 flex items-center flex-wrap gap-2">
                <Users className="w-4 h-4 text-emerald-400" />
                <span>
                  Telegram Bot Players ({players.length})
                </span>
                <span className="text-xs font-bold text-emerald-400 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-lg">
                  {verifiedPlayersCount} Phone Verified
                </span>
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Every user who clicks /start or shares their phone on @Shega_bingo1_bot is recorded here immediately
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={playerSearch}
                  onChange={(e) => setPlayerSearch(e.target.value)}
                  placeholder="Search name or phone..."
                  className="bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-500 w-48"
                />
              </div>
              {(['all', 'verified', 'pending'] as const).map((pf) => (
                <button
                  key={pf}
                  type="button"
                  onClick={() => setPlayerFilter(pf)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize border ${
                    playerFilter === pf
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {pf}
                </button>
              ))}
              {players.length > 0 && (
                <button
                  type="button"
                  data-testid="export-players-csv"
                  onClick={() => {
                    const csv = buildPlayersCsv(filteredPlayers);
                    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `shega-bingo-players-${new Date().toISOString().slice(0, 10)}.csv`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 flex items-center space-x-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV</span>
                </button>
              )}
            </div>
          </div>

          {filteredPlayers.length === 0 ? (
            <div className="text-xs text-slate-500 py-6 text-center border border-dashed border-slate-800 rounded-2xl">
              {players.length === 0
                ? 'No Telegram players registered yet. Once a player shares their phone number on the bot (/start → Share Phone), their Telegram name and phone will be listed here.'
                : 'No players match your search/filter.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs" data-testid="admin-players-table">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-2 px-3 w-10">#</th>
                    <th className="py-2 px-3">Telegram Name</th>
                    <th className="py-2 px-3">Username</th>
                    <th className="py-2 px-3">Phone Number</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Started / Registered</th>
                    <th className="py-2 px-3">Play Wallet</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredPlayers.map((p, idx) => (
                    <tr key={p.id} className="hover:bg-slate-950/60">
                      <td className="py-2.5 px-3 font-mono text-slate-500 font-bold">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-slate-100">
                        {p.name}
                        <span className="text-[10px] text-slate-500 font-mono block">
                          ID: {p.id}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300">
                        {p.username ? `@${p.username}` : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-mono">
                        {p.phone ? (
                          <div className="flex items-center space-x-2">
                            <span className="text-emerald-400 font-bold inline-flex items-center space-x-1">
                              <Phone className="w-3 h-3" />
                              <span>{p.phone}</span>
                            </span>
                            <button
                              type="button"
                              aria-label={`Copy phone ${p.phone}`}
                              onClick={() => {
                                navigator.clipboard.writeText(p.phone || '').catch(() => {});
                                setCopiedPhoneId(p.id);
                                window.setTimeout(() => setCopiedPhoneId(null), 2000);
                              }}
                              className="text-slate-400 hover:text-emerald-300 p-1 rounded-lg bg-slate-800/70"
                            >
                              {copiedPhoneId === p.id ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="text-amber-400">Pending share</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase border ${
                            p.phoneVerified && p.phone
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                          }`}
                        >
                          {p.phoneVerified && p.phone ? 'Verified' : p.botStarted ? 'Bot Started' : 'Pending'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-400 text-[11px]">
                        {p.phoneSharedAt || p.botStartedAt || p.registeredAt || '—'}
                      </td>
                      <td className="py-2.5 px-3 font-black text-amber-400">
                        {p.playWallet} Birr
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Pending Approvals Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Pending Deposits Queue */}
          <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-black text-base text-amber-400 flex items-center space-x-2">
                <Clock className="w-4 h-4" />
                <span>Pending Deposits ({pendingDeposits.length})</span>
              </h2>
            </div>

            {pendingDeposits.length === 0 ? (
              <div className="text-xs text-slate-500 py-8 text-center border border-dashed border-slate-800 rounded-2xl">
                No pending deposit requests right now.
              </div>
            ) : (
              <div className="space-y-3">
                {pendingDeposits.map((tx) => (
                  <div
                    key={tx.id}
                    data-testid={`pending-deposit-${tx.id}`}
                    className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="font-black text-base text-emerald-400">
                          +{tx.amount} Birr
                        </div>
                        <div className="text-xs text-slate-300 font-semibold mt-0.5">
                          {tx.userName || 'Player'}
                          {tx.userPhone ? ` (${tx.userPhone})` : ''} • {tx.method} ({tx.accountNumber})
                        </div>
                        <div className="text-[11px] text-slate-500">{tx.timestamp}</div>
                      </div>

                      {tx.screenshotUrl && (
                        <button
                          type="button"
                          onClick={() => setPreviewImage(tx.screenshotUrl || null)}
                          className="group relative w-16 h-16 rounded-xl overflow-hidden border border-amber-500/40 flex-shrink-0"
                          title="View Full Screenshot"
                        >
                          <img
                            src={tx.screenshotUrl}
                            alt="Deposit screenshot"
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                            <Eye className="w-4 h-4 text-amber-400" />
                          </div>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        disabled={resolvingId === tx.id}
                        onClick={() => void handleResolve(tx.id, 'approve')}
                        className="bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-black py-2 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Approve Deposit</span>
                      </button>
                      <button
                        type="button"
                        disabled={resolvingId === tx.id}
                        onClick={() => void handleResolve(tx.id, 'reject')}
                        className="bg-rose-500/20 hover:bg-rose-500/30 disabled:opacity-60 text-rose-300 border border-rose-500/40 font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5"
                      >
                        <XCircle className="w-4 h-4" />
                        <span>Reject</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Pending Withdrawals Queue */}
          <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-black text-base text-sky-400 flex items-center space-x-2">
                <Clock className="w-4 h-4" />
                <span>Pending Withdrawals ({pendingWithdrawals.length})</span>
              </h2>
            </div>

            {pendingWithdrawals.length === 0 ? (
              <div className="text-xs text-slate-500 py-8 text-center border border-dashed border-slate-800 rounded-2xl">
                No pending withdrawal requests right now.
              </div>
            ) : (
              <div className="space-y-3">
                {pendingWithdrawals.map((tx) => (
                  <div
                    key={tx.id}
                    data-testid={`pending-withdraw-${tx.id}`}
                    className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="font-black text-base text-rose-400">
                          -{tx.amount} Birr
                        </div>
                        <div className="text-xs text-slate-300 font-semibold mt-0.5">
                          {tx.userName || 'Player'}
                          {tx.userPhone ? ` (${tx.userPhone})` : ''} • {tx.method}
                        </div>
                        <div className="text-xs font-mono text-amber-400 mt-0.5">
                          Send to: {tx.accountNumber} {tx.accountName ? `(${tx.accountName})` : ''}
                        </div>
                        <div className="text-[11px] text-slate-500">{tx.timestamp}</div>
                      </div>
                      <span className="text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30 px-2.5 py-1 rounded-full font-bold">
                        Already Deducted
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        disabled={resolvingId === tx.id}
                        onClick={() => void handleResolve(tx.id, 'approve')}
                        className="bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-black py-2 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Approve Payout</span>
                      </button>
                      <button
                        type="button"
                        disabled={resolvingId === tx.id}
                        onClick={() => void handleResolve(tx.id, 'reject')}
                        className="bg-rose-500/20 hover:bg-rose-500/30 disabled:opacity-60 text-rose-300 border border-rose-500/40 font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5"
                      >
                        <XCircle className="w-4 h-4" />
                        <span>Reject &amp; Refund</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* All Transactions Log */}
        <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-black text-base text-slate-100">
              All Ledger Transactions ({filteredTransactions.length})
            </h2>
            <div className="flex items-center space-x-2">
              {(['all', 'pending', 'deposit', 'withdraw'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize border ${
                    filter === f
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800">
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Player</th>
                  <th className="py-2.5 px-3">Method / Account</th>
                  <th className="py-2.5 px-3">Amount</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Time</th>
                  <th className="py-2.5 px-3">Proof</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredTransactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-950/60">
                    <td className="py-3 px-3 font-bold capitalize text-slate-200">
                      {tx.type}
                    </td>
                    <td className="py-3 px-3 text-slate-300">
                      <div className="font-semibold">{tx.userName || 'Player'}</div>
                      {tx.userPhone && (
                        <div className="text-[10px] font-mono text-emerald-400">
                          {tx.userPhone}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-slate-300">
                      {tx.method || '-'} {tx.accountNumber ? `(${tx.accountNumber})` : ''}
                    </td>
                    <td className="py-3 px-3 font-black text-amber-400">{tx.amount} Birr</td>
                    <td className="py-3 px-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          tx.status === 'pending'
                            ? 'bg-amber-500/20 text-amber-300'
                            : tx.status === 'failed'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-emerald-500/20 text-emerald-300'
                        }`}
                      >
                        {tx.status === 'failed' ? 'Rejected' : tx.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-slate-400">{tx.timestamp}</td>
                    <td className="py-3 px-3">
                      {tx.screenshotUrl ? (
                        <button
                          type="button"
                          onClick={() => setPreviewImage(tx.screenshotUrl || null)}
                          className="text-amber-400 hover:underline font-semibold"
                        >
                          View Image
                        </button>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {/* Full Screenshot Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative max-w-lg w-full bg-slate-900 border border-slate-700 rounded-3xl p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Close image preview"
              onClick={() => setPreviewImage(null)}
              className="absolute top-3 right-3 bg-slate-800 hover:bg-slate-700 text-slate-200 p-2 rounded-full"
            >
              <X className="w-4 h-4" />
            </button>
            <h3 className="text-sm font-bold text-amber-400 mb-3">
              Payment Screenshot Proof
            </h3>
            <img
              src={previewImage}
              alt="Full payment screenshot proof"
              className="w-full max-h-[70vh] object-contain rounded-2xl bg-slate-950"
            />
          </div>
        </div>
      )}
    </div>
  );
};
