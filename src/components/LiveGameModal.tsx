import React, { useState, useEffect, useRef, useCallback } from 'react';
import { LeaderboardUser, Room, UserProfile } from '../types';
import { soundManager } from '../utils/audio';
import { formatBingoCall, getBingoColumnLetter } from '../utils/bingoAudioMap';
import {
  clearRoomCartelaTicket,
  getOrCreateTabClientId,
  getRoomCartelaTicket,
  getSessionHeaders,
  getTelegramSessionToken,
  saveRoomCartelaTicket,
  saveWalletToken,
} from '../utils/clientSession';
import {
  ActivePlayerCartela,
  GamePhase,
  MAX_CARTELAS_PER_PLAYER,
  SELECTION_DURATION_SECONDS,
  TOTAL_CARTELAS,
  TakenCartelasMap,
  WINNER_DISPLAY_SECONDS,
  computeClockOffsetMs,
  computeRemainingSecondsFromServer,
  computeRoomPot,
  countTakenCartelas,
  countTakenPlayers,
  evaluateBingoClaim,
  getCartelaCard,
  pickNextUncalledNumber,
  resolveMultiSelectionPhaseEnd,
  selectOrReleaseCartela,
} from '../utils/bingoRules';
import {
  LogOut,
  Clock,
  RefreshCw,
  Volume2,
  VolumeX,
  Zap,
  Users,
  Flame,
  Tag,
  Ticket,
  Wallet,
  Eye,
} from 'lucide-react';

interface LiveGameModalProps {
  room: Room;
  user: UserProfile;
  initialSoundOn: boolean;
  onLeave: () => void;
  onStakeCard: (stake: number, roomName: string) => void;
  onClaimWin: (prize: number, roomName: string) => void;
  onRefreshState?: () => void;
  onLeaderboardUpdate?: (leaderboard: LeaderboardUser[]) => void;
  lang: 'en' | 'am';
}

interface WinnerEntry {
  name: string;
  cartelaNumber: number | null;
  prize: number;
  isSelf: boolean;
}

interface WinnerInfo {
  name: string;
  cartelaNumber: number | null;
  prize: number;
  totalPot: number;
  isSelf: boolean;
  winners: WinnerEntry[];
}

interface ServerRoomDetail {
  id: string;
  name: string;
  stake: number;
  roundNumber: number;
  phase: GamePhase;
  phaseStartedAt: number;
  phaseEndsAt: number;
  takenCartelas: TakenCartelasMap;
  calledNumbers: number[];
  currentNumber: number | null;
  recentCalls: Array<{ letter: 'B' | 'I' | 'N' | 'G' | 'O'; num: number }>;
  winner: {
    name: string;
    playerId: string;
    cartelaNumber: number | null;
    prize: number;
  } | null;
  winners?: Array<{
    name: string;
    playerId: string;
    cartelaNumber: number | null;
    prize: number;
  }>;
  playerId: string;
  isServerless?: boolean;
  playersCount: number;
  pot: number;
  mySelectedCartela: number | null;
  mySelectedCartelas?: number[];
  myLockedCartelas?: Record<number, { closingBall: number; lockedAtBall: number | null }>;
  cartelaTicket?: string | null;
  walletToken?: string;
  nextSelectingAt?: number;
  secondsRemaining: number;
}

function buildWinnerInfo(detail: ServerRoomDetail, pid: string): WinnerInfo {
  const rawList = (
    Array.isArray(detail.winners) && detail.winners.length > 0
      ? detail.winners
      : detail.winner && detail.winner.playerId !== 'system'
      ? [detail.winner]
      : []
  ).filter((w) => Boolean(w && w.playerId !== 'system'));

  if (rawList.length === 0) {
    return {
      name: detail.winner?.name || 'No BINGO Claimed',
      cartelaNumber: detail.winner?.cartelaNumber ?? null,
      prize: detail.winner?.prize ?? 0,
      totalPot: detail.pot || 0,
      isSelf: false,
      winners: [],
    };
  }

  const entries: WinnerEntry[] = rawList.map((w) => ({
    name: w.name,
    cartelaNumber: w.cartelaNumber,
    prize: w.prize,
    isSelf: w.playerId === pid,
  }));
  const primary = entries.find((e) => e.isSelf) || entries[0];
  const totalPot =
    typeof detail.pot === 'number' && detail.pot > 0
      ? detail.pot
      : Number(entries.reduce((sum, e) => sum + e.prize, 0).toFixed(2));

  return {
    name: primary.name,
    cartelaNumber: primary.cartelaNumber,
    prize: primary.prize,
    totalPot,
    isSelf: entries.some((e) => e.isSelf),
    winners: entries,
  };
}

const BINGO_COLUMNS: ReadonlyArray<'B' | 'I' | 'N' | 'G' | 'O'> = ['B', 'I', 'N', 'G', 'O'];

const COLOR_MAP: Record<'B' | 'I' | 'N' | 'G' | 'O', string> = {
  B: 'bg-[#2563eb] text-white',
  I: 'bg-[#dc2626] text-white',
  N: 'bg-[#f59e0b] text-slate-950',
  G: 'bg-[#16a34a] text-white',
  O: 'bg-[#9333ea] text-white',
};

function readSelectionOverride(): number | null {
  if (typeof window !== 'undefined') {
    const raw = new URLSearchParams(window.location.search).get('selectionSeconds');
    const parsed = raw ? parseInt(raw, 10) : NaN;
    if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= 60) {
      return parsed;
    }
  }
  return null;
}

export const LiveGameModal: React.FC<LiveGameModalProps> = ({
  room,
  user,
  initialSoundOn,
  onLeave,
  onStakeCard,
  onClaimWin,
  onRefreshState,
  onLeaderboardUpdate,
  lang,
}) => {
  const overrideSeconds = useRef<number | null>(readSelectionOverride()).current;
  const selectionDuration = overrideSeconds ?? SELECTION_DURATION_SECONDS;

  const [myPlayerId, setMyPlayerId] = useState<string>(
    () => `client:${getOrCreateTabClientId()}`
  );
  const [phase, setPhase] = useState<GamePhase>(() =>
    room.status === 'playing' ? 'playing' : 'selecting'
  );
  const [selectionSeconds, setSelectionSeconds] = useState<number>(selectionDuration);
  const [winnerSeconds, setWinnerSeconds] = useState<number>(WINNER_DISPLAY_SECONDS);

  const [roundNumber, setRoundNumber] = useState(0);
  const [takenCartelas, setTakenCartelas] = useState<TakenCartelasMap>({});
  const [pot, setPot] = useState<number>(room.pot || 0);
  const [playersCount, setPlayersCount] = useState<number>(room.playersCount || 0);
  const [calledNumbers, setCalledNumbers] = useState<number[]>([]);
  const [currentNumber, setCurrentNumber] = useState<number | null>(null);
  const [recentCalls, setRecentCalls] = useState<
    Array<{ letter: 'B' | 'I' | 'N' | 'G' | 'O'; num: number; color: string }>
  >([]);

  const [autoMark, setAutoMark] = useState(true);
  const [soundOn, setSoundOn] = useState(initialSoundOn);

  const [selectedCartelas, setSelectedCartelas] = useState<number[]>([]);
  const [selectionError, setSelectionError] = useState<string>('');

  const [activeCartelas, setActiveCartelas] = useState<ActivePlayerCartela[]>([]);
  const [markedNumbers, setMarkedNumbers] = useState<Set<number>>(new Set());
  const [claimingCartela, setClaimingCartela] = useState<number | null>(null);
  const [winnerInfo, setWinnerInfo] = useState<WinnerInfo | null>(null);

  const [localFallbackActive, setLocalFallbackActive] = useState(false);
  const [nextSelectionSeconds, setNextSelectionSeconds] = useState<number>(0);
  const [isRefreshingBoard, setIsRefreshingBoard] = useState(false);
  const [isEnteringRoomLoading, setIsEnteringRoomLoading] = useState(false);

  const phaseRef = useRef<GamePhase>(phase);
  const roundNumberRef = useRef<number>(-1);
  const cartelaTicketRef = useRef<string | null>(getRoomCartelaTicket(room.id) || null);
  const nextSelectingAtRef = useRef<number>(0);
  const pendingSelectCountRef = useRef<number>(0);
  const selectEpochRef = useRef<number>(0);
  const lockedRoundPicksRef = useRef<{ roundNumber: number; cartelas: number[] } | null>(null);
  const selectChainRef = useRef<Promise<void>>(Promise.resolve());
  const winnerRefreshedSignatureRef = useRef<string>('');
  const winnerShownForRoundRef = useRef<number>(-1);
  const winnerHoldUntilRef = useRef<number>(0);
  const pendingServerSelectingRef = useRef<ServerRoomDetail | null>(null);
  const pendingPlayingDetailRef = useRef<ServerRoomDetail | null>(null);
  const isEnteringRoomLoadingRef = useRef<boolean>(false);
  const enteringRoomTimerRef = useRef<number | null>(null);
  const calledRef = useRef<number[]>(calledNumbers);
  const currentNumberRef = useRef<number | null>(currentNumber);
  const lastSpokenBallRef = useRef<number | null>(null);
  const stakedRoundRef = useRef<number | null>(null);
  const soundOnRef = useRef<boolean>(soundOn);
  const autoMarkRef = useRef<boolean>(autoMark);
  const activeCartelasRef = useRef<ActivePlayerCartela[]>(activeCartelas);
  const selectedCartelasRef = useRef<number[]>(selectedCartelas);
  const takenCartelasRef = useRef<TakenCartelasMap>(takenCartelas);
  const potRef = useRef<number>(pot);
  const walletRef = useRef<number>(user.playWallet);
  const userNameRef = useRef<string>(user.name);
  const myPlayerIdRef = useRef<string>(myPlayerId);
  const clockOffsetMsRef = useRef<number>(0);
  const phaseEndsAtRef = useRef<number>(0);
  const localDeadlineRef = useRef<number>(Date.now() + selectionDuration * 1000);
  const localFallbackModeRef = useRef<boolean>(false);
  const transitionTimerRef = useRef<number | null>(null);
  const startPlayingLocalRef = useRef<() => void>(() => {});
  const manualRefreshRef = useRef<() => Promise<void>>(async () => {});
  const applyServerRoomRef = useRef<
    (
      detail: ServerRoomDetail,
      options?: { fromSelectAction?: boolean; fromClaimAction?: boolean; bypassEnteringGate?: boolean }
    ) => void
  >(() => {});

  const getRoomHeaders = useCallback((): Record<string, string> => {
    const headers = getSessionHeaders();
    if (cartelaTicketRef.current) {
      headers['x-cartela-ticket'] = cartelaTicketRef.current;
    }
    return headers;
  }, []);

  phaseRef.current = phase;
  isEnteringRoomLoadingRef.current = isEnteringRoomLoading;
  calledRef.current = calledNumbers;
  currentNumberRef.current = currentNumber;
  soundOnRef.current = soundOn;
  autoMarkRef.current = autoMark;
  activeCartelasRef.current = activeCartelas;
  selectedCartelasRef.current = selectedCartelas;
  takenCartelasRef.current = takenCartelas;
  potRef.current = pot;
  walletRef.current = user.playWallet;
  userNameRef.current = user.name;
  myPlayerIdRef.current = myPlayerId;

  useEffect(() => {
    soundManager.enabled = initialSoundOn;
    if (initialSoundOn) {
      soundManager.unlock();
    }
    return () => {
      soundManager.stop();
      soundManager.enabled = false;
    };
  }, [initialSoundOn]);

  const applyServerRoom = useCallback(
    (
      detail: ServerRoomDetail,
      options?: {
        fromSelectAction?: boolean;
        fromClaimAction?: boolean;
        bypassEnteringGate?: boolean;
      }
    ) => {
      if (detail.walletToken) {
        saveWalletToken(detail.walletToken);
      }

      const isNewRound =
        roundNumberRef.current !== -1 &&
        detail.roundNumber !== roundNumberRef.current;

      const pid = detail.playerId || myPlayerIdRef.current;
      const serverNow = (detail as unknown as { serverNow?: number }).serverNow;
      if (typeof serverNow === 'number') {
        clockOffsetMsRef.current = computeClockOffsetMs(serverNow, Date.now());
      }

      // Do not overwrite an active local fallback game with server selecting state
      if (localFallbackModeRef.current && detail.phase === 'selecting') {
        return;
      }

      // Never jump straight from an active 'playing' game back to 'selecting':
      // - If same round: ignore transient selecting glitches completely.
      // - If new round (missed winner window between polls): show the winner screen first!
      if (phaseRef.current === 'playing' && detail.phase === 'selecting') {
        if (!isNewRound) {
          return;
        }
        if (winnerShownForRoundRef.current !== roundNumberRef.current) {
          pendingServerSelectingRef.current = detail;
          winnerShownForRoundRef.current = roundNumberRef.current;
          winnerHoldUntilRef.current = Date.now() + WINNER_DISPLAY_SECONDS * 1000;
          phaseEndsAtRef.current = winnerHoldUntilRef.current;
          setWinnerSeconds(WINNER_DISPLAY_SECONDS);
          setNextSelectionSeconds(WINNER_DISPLAY_SECONDS);
          const nextWinner = buildWinnerInfo(detail, pid);
          setWinnerInfo(nextWinner);
          const winSig = `${roundNumberRef.current}:${nextWinner.winners.length}:${nextWinner.prize}:${nextWinner.totalPot}`;
          if (winnerRefreshedSignatureRef.current !== winSig) {
            winnerRefreshedSignatureRef.current = winSig;
            onRefreshState?.();
          }
          setPhase('winner');
          phaseRef.current = 'winner';
          return;
        }
      }

      // Keep the winner announcement visible until the winner hold expires
      if (phaseRef.current === 'winner' && detail.phase === 'selecting') {
        if (Date.now() < winnerHoldUntilRef.current) {
          pendingServerSelectingRef.current = detail;
          return;
        }
      }

      // Never regress a confirmed winner celebration back into 'playing' during the same round or hold
      if (
        phaseRef.current === 'winner' &&
        detail.phase === 'playing' &&
        !options?.fromClaimAction &&
        (!isNewRound || Date.now() < winnerHoldUntilRef.current)
      ) {
        return;
      }

      if (myPlayerIdRef.current && pid && myPlayerIdRef.current !== pid) {
        lockedRoundPicksRef.current = null;
        selectedCartelasRef.current = [];
        setSelectedCartelas([]);
      }
      myPlayerIdRef.current = pid;
      setMyPlayerId(pid);
      roundNumberRef.current = detail.roundNumber;
      setRoundNumber(detail.roundNumber);

      if (typeof detail.cartelaTicket === 'string' && detail.cartelaTicket.length > 0) {
        cartelaTicketRef.current = detail.cartelaTicket;
        saveRoomCartelaTicket(room.id, detail.cartelaTicket);
      } else if (isNewRound && detail.phase === 'selecting') {
        cartelaTicketRef.current = null;
        clearRoomCartelaTicket(room.id);
      }

      if (isNewRound && detail.phase === 'selecting') {
        lockedRoundPicksRef.current = null;
      }

      const prevPhaseEndsAt = phaseEndsAtRef.current;
      if (typeof detail.phaseEndsAt === 'number') {
        phaseEndsAtRef.current = detail.phaseEndsAt;
      }
      nextSelectingAtRef.current =
        typeof detail.nextSelectingAt === 'number' ? detail.nextSelectingAt : 0;

      const serverPicks = Array.isArray(detail.mySelectedCartelas)
        ? detail.mySelectedCartelas
        : detail.mySelectedCartela !== null && detail.mySelectedCartela !== undefined
        ? [detail.mySelectedCartela]
        : [];

      const lockedForThisRound =
        lockedRoundPicksRef.current &&
        lockedRoundPicksRef.current.roundNumber === detail.roundNumber
          ? lockedRoundPicksRef.current.cartelas
          : [];

      const mergedConfirmedPicks = Array.from(
        new Set([...serverPicks, ...lockedForThisRound])
      )
        .slice(0, MAX_CARTELAS_PER_PLAYER)
        .sort((a, b) => a - b);

      if (mergedConfirmedPicks.length > 0) {
        lockedRoundPicksRef.current = {
          roundNumber: detail.roundNumber,
          cartelas: mergedConfirmedPicks,
        };
      }

      const shouldHoldOptimisticPicks =
        !isNewRound &&
        !options?.fromSelectAction &&
        pendingSelectCountRef.current > 0 &&
        detail.phase === 'selecting';

      let effectivePicks = mergedConfirmedPicks;
      if (shouldHoldOptimisticPicks) {
        effectivePicks = selectedCartelasRef.current;
      } else {
        const serverTaken: TakenCartelasMap = { ...(detail.takenCartelas || {}) };
        for (const lockedNum of mergedConfirmedPicks) {
          const key = String(lockedNum);
          if (!serverTaken[key]) {
            serverTaken[key] = {
              playerId: pid,
              playerName: userNameRef.current || 'Player',
            };
          }
        }
        takenCartelasRef.current = serverTaken;
        setTakenCartelas(serverTaken);

        setPlayersCount(countTakenPlayers(serverTaken));
        setPot(computeRoomPot(serverTaken, room.stake));

        selectedCartelasRef.current = mergedConfirmedPicks;
        setSelectedCartelas(mergedConfirmedPicks);
      }

      const prevPhase = phaseRef.current;
      const nextPhase = detail.phase;
      const serverRestartedCountdown =
        nextPhase === 'selecting' &&
        typeof detail.phaseEndsAt === 'number' &&
        detail.phaseEndsAt > prevPhaseEndsAt + 1000;

      if (nextPhase === 'selecting') {
        if (enteringRoomTimerRef.current !== null) {
          clearTimeout(enteringRoomTimerRef.current);
          enteringRoomTimerRef.current = null;
        }
        pendingPlayingDetailRef.current = null;
        if (isEnteringRoomLoadingRef.current) {
          isEnteringRoomLoadingRef.current = false;
          setIsEnteringRoomLoading(false);
        }
        pendingServerSelectingRef.current = null;
        winnerHoldUntilRef.current = 0;

        const computedRem =
          typeof detail.phaseEndsAt === 'number' && detail.phaseEndsAt > 0
            ? computeRemainingSecondsFromServer(
                detail.phaseEndsAt,
                clockOffsetMsRef.current,
                Date.now()
              )
            : Math.max(0, detail.secondsRemaining || 0);

        if (transitionTimerRef.current !== null && computedRem > 0) {
          clearTimeout(transitionTimerRef.current);
          transitionTimerRef.current = null;
        }

        if (prevPhase !== 'selecting' || isNewRound || serverRestartedCountdown) {
          localFallbackModeRef.current = false;
          setLocalFallbackActive(false);
          setActiveCartelas([]);
          activeCartelasRef.current = [];
          setMarkedNumbers(new Set());
          setCalledNumbers([]);
          setCurrentNumber(null);
          setRecentCalls([]);
          setWinnerInfo(null);
          setSelectionError('');
          setNextSelectionSeconds(0);
          lastSpokenBallRef.current = null;
          setSelectionSeconds(computedRem);
        } else {
          setNextSelectionSeconds(0);
          setSelectionSeconds((prev) =>
            computedRem <= prev || prev === 0 || Math.abs(computedRem - prev) > 3
              ? computedRem
              : prev
          );
        }
      } else if (nextPhase === 'playing') {
        if (transitionTimerRef.current !== null) {
          clearTimeout(transitionTimerRef.current);
          transitionTimerRef.current = null;
        }
        if (prevPhase === 'selecting' && !options?.bypassEnteringGate) {
          pendingPlayingDetailRef.current = detail;
          setSelectionSeconds(0);
          if (!isEnteringRoomLoadingRef.current) {
            isEnteringRoomLoadingRef.current = true;
            setIsEnteringRoomLoading(true);
            enteringRoomTimerRef.current = window.setTimeout(() => {
              enteringRoomTimerRef.current = null;
              const buffered = pendingPlayingDetailRef.current || detail;
              pendingPlayingDetailRef.current = null;
              isEnteringRoomLoadingRef.current = false;
              setIsEnteringRoomLoading(false);
              applyServerRoomRef.current(buffered, { bypassEnteringGate: true });
            }, 1000);
          }
          return;
        }
        const calls = detail.calledNumbers || [];
        if (calls.length > 0) {
          localFallbackModeRef.current = false;
          setLocalFallbackActive(false);
        }
        setCalledNumbers(calls);
        setCurrentNumber(detail.currentNumber);
        setRecentCalls(
          (detail.recentCalls || []).map((rc) => ({
            ...rc,
            color: COLOR_MAP[rc.letter],
          }))
        );

        if (nextSelectingAtRef.current > 0) {
          setNextSelectionSeconds(
            computeRemainingSecondsFromServer(
              nextSelectingAtRef.current,
              clockOffsetMsRef.current,
              Date.now()
            )
          );
        }

        if (effectivePicks.length > 0) {
          const cardsList: ActivePlayerCartela[] = effectivePicks.map((num) => ({
            cartelaNumber: num,
            card: getCartelaCard(num),
          }));
          setActiveCartelas(cardsList);
          activeCartelasRef.current = cardsList;

          if (stakedRoundRef.current !== detail.roundNumber) {
            stakedRoundRef.current = detail.roundNumber;
            onRefreshState?.();
          }

          if (autoMarkRef.current && cardsList.length > 0) {
            const callSet = new Set(calls);
            const autoSet = new Set<number>();
            for (const c of cardsList) {
              for (const val of c.card.flat()) {
                if (typeof val === 'number' && callSet.has(val)) {
                  autoSet.add(val);
                }
              }
            }
            setMarkedNumbers((prev) => {
              const merged = new Set(prev);
              autoSet.forEach((n) => merged.add(n));
              return merged;
            });
          }
        } else if (!isNewRound && activeCartelasRef.current.length > 0) {
          // Keep current round active cartelas if server payload transiently omitted picks
        } else {
          setActiveCartelas([]);
          activeCartelasRef.current = [];
        }

        if (
          detail.currentNumber !== null &&
          detail.currentNumber !== lastSpokenBallRef.current
        ) {
          lastSpokenBallRef.current = detail.currentNumber;
          if (soundOnRef.current) {
            soundManager.playNumberCall(detail.currentNumber);
          }
        }
      } else if (nextPhase === 'winner') {
        if (enteringRoomTimerRef.current !== null) {
          clearTimeout(enteringRoomTimerRef.current);
          enteringRoomTimerRef.current = null;
        }
        pendingPlayingDetailRef.current = null;
        if (isEnteringRoomLoadingRef.current) {
          isEnteringRoomLoadingRef.current = false;
          setIsEnteringRoomLoading(false);
        }
        if (transitionTimerRef.current !== null) {
          clearTimeout(transitionTimerRef.current);
          transitionTimerRef.current = null;
        }
        if (Array.isArray(detail.calledNumbers) && detail.calledNumbers.length > 0) {
          setCalledNumbers(detail.calledNumbers);
        }
        if (detail.currentNumber !== null && detail.currentNumber !== undefined) {
          setCurrentNumber(detail.currentNumber);
        }
        const remWinnerFromServer =
          typeof detail.phaseEndsAt === 'number' && detail.phaseEndsAt > 0
            ? computeRemainingSecondsFromServer(
                detail.phaseEndsAt,
                clockOffsetMsRef.current,
                Date.now()
              )
            : detail.secondsRemaining || WINNER_DISPLAY_SECONDS;

        const isFirstWinnerForRound = winnerShownForRoundRef.current !== detail.roundNumber;
        if (isFirstWinnerForRound) {
          winnerShownForRoundRef.current = detail.roundNumber;
          const holdSeconds =
            prevPhase === 'playing' || options?.fromClaimAction
              ? Math.max(WINNER_DISPLAY_SECONDS, remWinnerFromServer)
              : Math.max(2, Math.min(WINNER_DISPLAY_SECONDS, remWinnerFromServer));
          winnerHoldUntilRef.current = Date.now() + holdSeconds * 1000;
          setWinnerSeconds(holdSeconds);
          setNextSelectionSeconds(holdSeconds);
        } else {
          const effectiveLocalEnd = Math.max(
            typeof detail.phaseEndsAt === 'number' && detail.phaseEndsAt > 0
              ? detail.phaseEndsAt - clockOffsetMsRef.current
              : 0,
            winnerHoldUntilRef.current
          );
          const rem =
            effectiveLocalEnd > 0
              ? Math.max(0, Math.ceil((effectiveLocalEnd - Date.now()) / 1000))
              : remWinnerFromServer;
          setWinnerSeconds(rem);
          setNextSelectionSeconds(rem);
        }

        const nextWinner = buildWinnerInfo(detail, pid);
        setWinnerInfo(nextWinner);
        const winSig = `${detail.roundNumber}:${nextWinner.winners.length}:${nextWinner.prize}:${nextWinner.totalPot}`;
        if (winnerRefreshedSignatureRef.current !== winSig) {
          winnerRefreshedSignatureRef.current = winSig;
          onRefreshState?.();
        }
      }

      setPhase(nextPhase);
      phaseRef.current = nextPhase;
    },
    [onRefreshState, room.id, room.stake]
  );

  applyServerRoomRef.current = applyServerRoom;

  useEffect(() => {
    if (overrideSeconds !== null) return;
    let active = true;
    let inFlight = false;
    let ws: WebSocket | null = null;
    let wsClosed = false;
    let wsOpened = false;
    let wsFailures = 0;
    let wsInitialized = false;

    const fetchRoomState = async (force = false) => {
      if (!active || (inFlight && !force)) return;
      inFlight = true;
      const startEpoch = selectEpochRef.current;
      try {
        const controller = new AbortController();
        const tid = window.setTimeout(() => controller.abort(), 8000);
        const res = await fetch(`/api/rooms/${room.id}`, {
          cache: 'no-store',
          headers: getRoomHeaders(),
          signal: controller.signal,
        });
        clearTimeout(tid);
        if (active && res.ok && startEpoch === selectEpochRef.current) {
          const data = (await res.json()) as ServerRoomDetail;
          applyServerRoom(data);
          if (!wsInitialized) {
            wsInitialized = true;
            const isVercelHost =
              typeof window !== 'undefined' &&
              (window.location.hostname.endsWith('.vercel.app') || Boolean(data.isServerless));
            if (!isVercelHost) {
              connectWebSocket();
            }
          }
        }
      } catch {
        // Tolerate network drops and allow local timer/fallback to progress cleanly
      } finally {
        inFlight = false;
      }
    };

    manualRefreshRef.current = async () => {
      setIsRefreshingBoard(true);
      await fetchRoomState(true);
      window.setTimeout(() => setIsRefreshingBoard(false), 250);
    };

    const connectWebSocket = () => {
      if (!active || wsClosed || typeof window === 'undefined') return;
      if (!wsOpened && wsFailures >= 2) return;
      try {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const clientId = getOrCreateTabClientId();
        const wsUrl = `${protocol}//${window.location.host}/ws?roomId=${room.id}&clientId=${encodeURIComponent(clientId)}`;
        ws = new WebSocket(wsUrl);

        ws.onopen = () => {
          if (!active || ws?.readyState !== WebSocket.OPEN) return;
          wsOpened = true;
          wsFailures = 0;
          const tgInit = getSessionHeaders()['x-telegram-init-data'] || '';
          const tgSession = getTelegramSessionToken();
          ws.send(
            JSON.stringify({
              type: 'subscribe',
              roomId: room.id,
              initData: tgInit,
              tgSession,
              clientId,
            })
          );
        };

        ws.onmessage = (event) => {
          if (!active) return;
          try {
            const msg = JSON.parse(event.data) as {
              type?: string;
              detail?: ServerRoomDetail;
            };
            if (msg.type === 'room:state' && msg.detail) {
              applyServerRoom(msg.detail);
            }
          } catch {
            // Ignore malformed WS frames
          }
        };

        ws.onclose = () => {
          if (!wsOpened) {
            wsFailures += 1;
          }
          if (active && !wsClosed && (wsOpened || wsFailures < 2)) {
            setTimeout(connectWebSocket, 2000);
          }
        };

        ws.onerror = () => {
          // Fall back gracefully to polling
        };
      } catch {
        // Fall back gracefully to polling
      }
    };

    void fetchRoomState();

    const handleResume = () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchRoomState(true);
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleResume);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleResume);
      window.addEventListener('focus', handleResume);
    }

    const pollId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchRoomState();
    }, 2500);

    const tickId = window.setInterval(() => {
      const serverEndsAt = phaseEndsAtRef.current;

      if (phaseRef.current === 'selecting' && !localFallbackModeRef.current) {
        if (isEnteringRoomLoadingRef.current) return;
        const effectiveEndsAt =
          serverEndsAt > 0 ? serverEndsAt : localDeadlineRef.current;
        const offset = serverEndsAt > 0 ? clockOffsetMsRef.current : 0;
        const remaining = computeRemainingSecondsFromServer(
          effectiveEndsAt,
          offset,
          Date.now()
        );
        setSelectionSeconds((prev) =>
          remaining <= prev || remaining > prev + 3 ? remaining : prev
        );
        if (remaining <= 0) {
          void fetchRoomState(true);
          if (transitionTimerRef.current === null) {
            transitionTimerRef.current = window.setTimeout(() => {
              transitionTimerRef.current = null;
              if (phaseRef.current === 'selecting' && !isEnteringRoomLoadingRef.current) {
                const hasAnyCartela =
                  countTakenCartelas(takenCartelasRef.current) > 0 ||
                  selectedCartelasRef.current.length > 0;
                if (!hasAnyCartela) {
                  phaseEndsAtRef.current = 0;
                  localDeadlineRef.current = Date.now() + selectionDuration * 1000;
                  setSelectionSeconds(selectionDuration);
                  return;
                }
                localFallbackModeRef.current = true;
                setLocalFallbackActive(true);
                startPlayingLocalRef.current();
              }
            }, 5000);
          }
        }
      } else if (phaseRef.current === 'playing' && !localFallbackModeRef.current) {
        if (nextSelectingAtRef.current > 0) {
          const toNext = computeRemainingSecondsFromServer(
            nextSelectingAtRef.current,
            clockOffsetMsRef.current,
            Date.now()
          );
          setNextSelectionSeconds(toNext);
          if (toNext <= 0) {
            void fetchRoomState(true);
          }
        }
      } else if (phaseRef.current === 'winner' && !localFallbackModeRef.current) {
        const localServerWinnerEnd =
          serverEndsAt > 0 ? serverEndsAt - clockOffsetMsRef.current : 0;
        const effectiveLocalEnd = Math.max(
          localServerWinnerEnd,
          winnerHoldUntilRef.current
        );
        if (effectiveLocalEnd > 0) {
          const remaining = Math.max(
            0,
            Math.ceil((effectiveLocalEnd - Date.now()) / 1000)
          );
          setWinnerSeconds(remaining);
          setNextSelectionSeconds(remaining);
          if (remaining <= 0) {
            winnerHoldUntilRef.current = 0;
            if (pendingServerSelectingRef.current) {
              const pending = pendingServerSelectingRef.current;
              pendingServerSelectingRef.current = null;
              applyServerRoom(pending);
            }
            void fetchRoomState(true);
          }
        }
      }
    }, 250);

    return () => {
      active = false;
      wsClosed = true;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleResume);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleResume);
        window.removeEventListener('focus', handleResume);
      }
      if (transitionTimerRef.current !== null) {
        clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }
      if (enteringRoomTimerRef.current !== null) {
        clearTimeout(enteringRoomTimerRef.current);
        enteringRoomTimerRef.current = null;
      }
      if (ws) {
        try {
          ws.close();
        } catch {}
      }
      clearInterval(pollId);
      clearInterval(tickId);
    };
  }, [applyServerRoom, getRoomHeaders, overrideSeconds, room.id, selectionDuration]);

  const startPlayingPhaseLocal = useCallback(() => {
    const firstBall = Math.floor(Math.random() * 75) + 1;
    const basePot = computeRoomPot(takenCartelasRef.current, room.stake);
    const resolution = resolveMultiSelectionPhaseEnd({
      selectedCartelas: selectedCartelasRef.current,
      playWallet: walletRef.current,
      stake: room.stake,
      firstBall,
      autoMark: autoMarkRef.current,
    });

    calledRef.current = [firstBall];
    currentNumberRef.current = firstBall;

    setCalledNumbers([firstBall]);
    setCurrentNumber(firstBall);
    setRecentCalls([]);
    setPot(basePot);
    setActiveCartelas(resolution.cartelas);
    activeCartelasRef.current = resolution.cartelas;
    setMarkedNumbers(resolution.markedNumbers);
    setWinnerInfo(null);
    setSelectionError('');
    setPhase('playing');
    phaseRef.current = 'playing';

    if (resolution.shouldStake && resolution.totalStake > 0) {
      onStakeCard(resolution.totalStake, room.name);
    }

    if (soundOnRef.current) {
      soundManager.playNumberCall(firstBall);
    }
  }, [onStakeCard, room.name, room.stake]);

  startPlayingLocalRef.current = startPlayingPhaseLocal;

  const isLocalLoopActive = overrideSeconds !== null || localFallbackActive;

  useEffect(() => {
    if (!isLocalLoopActive) return;
    if (phase === 'selecting' && overrideSeconds !== null) {
      let localHoldTimer: number | null = null;
      const timer = window.setInterval(() => {
        setSelectionSeconds((prev) => {
          if (prev <= 1) {
            const hasAnyCartela =
              countTakenCartelas(takenCartelasRef.current) > 0 ||
              selectedCartelasRef.current.length > 0;
            if (!hasAnyCartela) {
              localDeadlineRef.current = Date.now() + selectionDuration * 1000;
              return selectionDuration;
            }
            window.clearInterval(timer);
            isEnteringRoomLoadingRef.current = true;
            setIsEnteringRoomLoading(true);
            localHoldTimer = window.setTimeout(() => {
              localHoldTimer = null;
              isEnteringRoomLoadingRef.current = false;
              setIsEnteringRoomLoading(false);
              if (phaseRef.current === 'selecting') {
                startPlayingPhaseLocal();
              }
            }, 1000);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
      return () => {
        clearInterval(timer);
        if (localHoldTimer !== null) {
          clearTimeout(localHoldTimer);
          isEnteringRoomLoadingRef.current = false;
          setIsEnteringRoomLoading(false);
        }
      };
    }

    if (phase === 'winner') {
      const timer = window.setInterval(() => {
        setWinnerSeconds((prev) => {
          if (prev <= 1) {
            window.clearInterval(timer);
            localFallbackModeRef.current = false;
            setLocalFallbackActive(false);
            winnerHoldUntilRef.current = 0;
            pendingServerSelectingRef.current = null;
            phaseEndsAtRef.current = 0;
            localDeadlineRef.current = Date.now() + selectionDuration * 1000;
            lockedRoundPicksRef.current = null;
            cartelaTicketRef.current = null;
            clearRoomCartelaTicket(room.id);
            setRoundNumber((r) => r + 1);
            setTakenCartelas({});
            setPlayersCount(0);
            setPot(0);
            setCalledNumbers([]);
            setCurrentNumber(null);
            setRecentCalls([]);
            setActiveCartelas([]);
            activeCartelasRef.current = [];
            setMarkedNumbers(new Set());
            setSelectedCartelas([]);
            selectedCartelasRef.current = [];
            setSelectionError('');
            setWinnerInfo(null);
            setSelectionSeconds(selectionDuration);
            setPhase('selecting');
            phaseRef.current = 'selecting';
            return WINNER_DISPLAY_SECONDS;
          }
          return prev - 1;
        });
      }, 1000);
      return () => clearInterval(timer);
    }
  }, [isLocalLoopActive, overrideSeconds, phase, selectionDuration, startPlayingPhaseLocal]);

  useEffect(() => {
    if (!isLocalLoopActive || phase !== 'playing') return;

    const timer = window.setInterval(() => {
      if (phaseRef.current !== 'playing') return;

      const nextNum = pickNextUncalledNumber(calledRef.current);
      if (nextNum === null) {
        setWinnerSeconds(WINNER_DISPLAY_SECONDS);
        setWinnerInfo({
          name: 'No BINGO Claimed',
          cartelaNumber: null,
          prize: 0,
          totalPot: potRef.current,
          isSelf: false,
          winners: [],
        });
        setPhase('winner');
        phaseRef.current = 'winner';
        return;
      }

      const prevCurrent = currentNumberRef.current;
      const updated = [...calledRef.current, nextNum];
      calledRef.current = updated;
      currentNumberRef.current = nextNum;

      setCalledNumbers(updated);
      setCurrentNumber(nextNum);
      if (prevCurrent !== null) {
        const prevLetter = getBingoColumnLetter(prevCurrent);
        setRecentCalls((prev) => [
          { letter: prevLetter, num: prevCurrent, color: COLOR_MAP[prevLetter] },
          ...prev.slice(0, 2),
        ]);
      }

      if (autoMarkRef.current && activeCartelasRef.current.length > 0) {
        const hitsAny = activeCartelasRef.current.some((c) =>
          c.card.flat().includes(nextNum)
        );
        if (hitsAny) {
          setMarkedNumbers((prev) => {
            const next = new Set(prev);
            next.add(nextNum);
            return next;
          });
        }
      }

      if (soundOnRef.current) {
        soundManager.playNumberCall(nextNum);
      }
    }, 3000);

    return () => clearInterval(timer);
  }, [isLocalLoopActive, phase]);

  const toggleAutoMark = () => {
    setAutoMark((prev) => {
      const next = !prev;
      autoMarkRef.current = next;
      if (next && activeCartelasRef.current.length > 0 && calledRef.current.length > 0) {
        const callSet = new Set(calledRef.current);
        setMarkedNumbers((prevMarked) => {
          const merged = new Set(prevMarked);
          for (const c of activeCartelasRef.current) {
            for (const val of c.card.flat()) {
              if (typeof val === 'number' && callSet.has(val)) {
                merged.add(val);
              }
            }
          }
          return merged;
        });
      }
      return next;
    });
  };

  const toggleSound = () => {
    const newState = !soundOn;
    setSoundOn(newState);
    soundOnRef.current = newState;
    soundManager.enabled = newState;

    if (newState) {
      soundManager.unlock();
      if (currentNumber !== null && phase === 'playing') {
        soundManager.playNumberCall(currentNumber);
      }
    } else {
      soundManager.stop();
    }
  };

  const handleLeaveRoom = () => {
    soundManager.stop();
    soundManager.enabled = false;
    onLeave();
  };

  const handleSelectCartela = async (num: number) => {
    if (phaseRef.current !== 'selecting') return;

    const currentTaken = takenCartelasRef.current;
    const currentSelected = selectedCartelasRef.current;
    const pid = myPlayerIdRef.current;

    const owner = currentTaken[String(num)];
    if (owner && owner.playerId !== pid) {
      setSelectionError(
        lang === 'am'
          ? `ካርቴላ ${num} በሌላ ተጫዋች ተይዟል።`
          : `Cartela ${num} is already taken by another player.`
      );
      return;
    }

    const isAlreadyMine = owner?.playerId === pid || currentSelected.includes(num);
    if (isAlreadyMine) {
      setSelectionError(
        lang === 'am'
          ? `ካርቴላ ${num} አንዴ ተመርጧል፤ መቀየር አይቻልም።`
          : `Cartela ${num} is already selected and cannot be changed.`
      );
      return;
    }

    if (currentSelected.length >= MAX_CARTELAS_PER_PLAYER) {
      setSelectionError(
        lang === 'am'
          ? `ከ${MAX_CARTELAS_PER_PLAYER} ካርቴላ በላይ መያዝ አይቻልም።`
          : `You can select at most ${MAX_CARTELAS_PER_PLAYER} cartelas per round.`
      );
      return;
    }

    const neededBalance = (currentSelected.length + 1) * room.stake;
    if (user.playWallet < neededBalance) {
      setSelectionError(
        lang === 'am'
          ? `${currentSelected.length + 1} ካርቴላ ለመምረጥ ${neededBalance} ብር ያስፈልጋል።`
          : `Need ${neededBalance} Birr balance to select ${currentSelected.length + 1} cartela(s).`
      );
      return;
    }

    setSelectionError('');

    const optimistic = selectOrReleaseCartela({
      takenCartelas: currentTaken,
      cartelaNumber: num,
      playerId: pid,
      playerName: user.name,
    });

    if (optimistic.ok) {
      selectEpochRef.current += 1;
      const activeRound = roundNumberRef.current >= 0 ? roundNumberRef.current : roundNumber;
      lockedRoundPicksRef.current = {
        roundNumber: activeRound,
        cartelas: optimistic.selectedCartelas,
      };
      setTakenCartelas(optimistic.takenCartelas);
      takenCartelasRef.current = optimistic.takenCartelas;
      setSelectedCartelas(optimistic.selectedCartelas);
      selectedCartelasRef.current = optimistic.selectedCartelas;
      setPlayersCount(countTakenPlayers(optimistic.takenCartelas));
      setPot(computeRoomPot(optimistic.takenCartelas, room.stake));
    }

    if (overrideSeconds !== null) return;

    pendingSelectCountRef.current += 1;
    const runSelect = async () => {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(`/api/rooms/${room.id}/select`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getRoomHeaders(),
          },
          body: JSON.stringify({ cartelaNumber: num }),
          signal: controller.signal,
        });

        if (res.ok) {
          selectEpochRef.current += 1;
          const data = (await res.json()) as ServerRoomDetail;
          applyServerRoom(data, { fromSelectAction: true });
        } else {
          selectEpochRef.current += 1;
          const err = (await res.json()) as {
            error?: string;
            room?: ServerRoomDetail;
          };
          if (err.room) {
            lockedRoundPicksRef.current = {
              roundNumber: err.room.roundNumber,
              cartelas: Array.isArray(err.room.mySelectedCartelas)
                ? err.room.mySelectedCartelas
                : [],
            };
            applyServerRoom(err.room, { fromSelectAction: true });
          } else {
            lockedRoundPicksRef.current =
              currentSelected.length > 0
                ? {
                    roundNumber: roundNumberRef.current >= 0 ? roundNumberRef.current : roundNumber,
                    cartelas: currentSelected,
                  }
                : null;
            setTakenCartelas(currentTaken);
            takenCartelasRef.current = currentTaken;
            setSelectedCartelas(currentSelected);
            selectedCartelasRef.current = currentSelected;
            setPlayersCount(countTakenPlayers(currentTaken));
            setPot(computeRoomPot(currentTaken, room.stake));
          }
          setSelectionError(
            err.error ||
              (lang === 'am'
                ? `ካርቴላ ${num} መምረጥ አልተቻለም።`
                : `Cartela ${num} could not be selected.`)
          );
        }
      } catch {
        // Keep optimistic state on transient network jitter
      } finally {
        clearTimeout(timeoutId);
        pendingSelectCountRef.current = Math.max(
          0,
          pendingSelectCountRef.current - 1
        );
      }
    };

    const nextTask = selectChainRef.current.then(runSelect, runSelect);
    selectChainRef.current = nextTask;
    await nextTask;
  };

  const handleToggleCell = (cell: number | 'FREE') => {
    if (cell === 'FREE' || phase !== 'playing') return;
    if (!calledNumbers.includes(cell)) return;
    setMarkedNumbers((prev) => {
      const next = new Set(prev);
      if (next.has(cell)) next.delete(cell);
      else next.add(cell);
      return next;
    });
  };

  const handleClaimBingo = async (cartelaNumber: number) => {
    if (phase !== 'playing' || claimingCartela !== null || activeCartelas.length === 0) {
      return;
    }

    const playerCartelaNumbers = activeCartelas.map((c) => c.cartelaNumber);
    const localOutcome = evaluateBingoClaim({
      playerCartelas: playerCartelaNumbers,
      calledNumbers,
      targetCartela: cartelaNumber,
    });

    // If cartela is NOT closed yet, BINGO button stays completely silent (no message, no sound, no lock).
    if (localOutcome.status !== 'won') {
      return;
    }

    if (isLocalLoopActive) {
      if (soundOn) soundManager.playWin();
      winnerShownForRoundRef.current = roundNumberRef.current;
      winnerHoldUntilRef.current = Date.now() + WINNER_DISPLAY_SECONDS * 1000;
      setWinnerSeconds(WINNER_DISPLAY_SECONDS);
      setWinnerInfo({
        name: user.name,
        cartelaNumber: localOutcome.winningCartela,
        prize: pot,
        totalPot: pot,
        isSelf: true,
        winners: [
          {
            name: user.name,
            cartelaNumber: localOutcome.winningCartela,
            prize: pot,
            isSelf: true,
          },
        ],
      });
      setPhase('winner');
      phaseRef.current = 'winner';
      onClaimWin(pot, room.name);
      return;
    }

    setClaimingCartela(cartelaNumber);
    const claimController = new AbortController();
    const claimTimeoutId = window.setTimeout(() => claimController.abort(), 8000);
    try {
      const res = await fetch(`/api/rooms/${room.id}/claim-win`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getRoomHeaders(),
        },
        body: JSON.stringify({
          cartelaNumber,
          currentBall: currentNumber,
          currentCalledCount: calledNumbers.length,
        }),
        signal: claimController.signal,
      });
      const data = (await res.json()) as ServerRoomDetail & {
        notClosed?: boolean;
        room?: ServerRoomDetail;
        leaderboard?: LeaderboardUser[];
      };

      if (res.ok) {
        if (soundOn) soundManager.playWin();
        applyServerRoom(data, { fromClaimAction: true });
        if (Array.isArray(data.leaderboard)) {
          onLeaderboardUpdate?.(data.leaderboard);
        }
        const claimedPid = data.playerId || myPlayerIdRef.current;
        const resolvedWinner = buildWinnerInfo(data, claimedPid);
        winnerShownForRoundRef.current = data.roundNumber ?? roundNumberRef.current;
        winnerHoldUntilRef.current = Date.now() + WINNER_DISPLAY_SECONDS * 1000;
        setWinnerSeconds(WINNER_DISPLAY_SECONDS);
        setWinnerInfo(
          resolvedWinner.winners.length > 0
            ? resolvedWinner
            : {
                name: data.winner?.name || user.name,
                cartelaNumber: data.winner?.cartelaNumber ?? cartelaNumber,
                prize: data.winner?.prize ?? pot,
                totalPot: data.pot ?? pot,
                isSelf: true,
                winners: [
                  {
                    name: data.winner?.name || user.name,
                    cartelaNumber: data.winner?.cartelaNumber ?? cartelaNumber,
                    prize: data.winner?.prize ?? pot,
                    isSelf: true,
                  },
                ],
              }
        );
        setPhase('winner');
        phaseRef.current = 'winner';
        onRefreshState?.();
      }
      // If server returned data.notClosed, remain completely silent.
    } catch {
      // Remain silent on transient network error
    } finally {
      clearTimeout(claimTimeoutId);
      setClaimingCartela(null);
    }
  };

  const handleRefreshBoard = () => {
    if (overrideSeconds !== null) {
      setIsRefreshingBoard(true);
      window.setTimeout(() => setIsRefreshingBoard(false), 250);
      return;
    }
    void manualRefreshRef.current();
  };

  const calledSet = new Set(calledNumbers);

  return (
    <div
      data-testid="live-game-room"
      data-phase={phase}
      data-sound-on={soundOn ? 'true' : 'false'}
      className="flex flex-col h-full w-full bg-gradient-to-b from-[#0f172a] via-[#111827] to-[#090d16] text-slate-100 shadow-2xl select-none overflow-hidden"
    >
      {/* Top Bar */}
      <div className="bg-gradient-to-b from-[#1e293b] to-[#172033] border-b border-amber-400/20 px-4 pt-[max(0.65rem,calc(var(--tg-safe-area-inset-top,0px)+0.4rem))] pb-1.5 flex flex-col items-center justify-center shrink-0 shadow-lg">
        <div className="font-black text-base tracking-[0.22em] bg-gradient-to-r from-amber-200 via-amber-400 to-yellow-300 bg-clip-text text-transparent drop-shadow-[0_2px_10px_rgba(251,191,36,0.25)]">
          HEY BINGO
        </div>
        <span className="mt-1 w-14 h-[2px] rounded-full bg-gradient-to-r from-transparent via-amber-400/70 to-transparent" />
      </div>

      {/* 5 Stats Header Bar (hidden on full-screen winner screen) */}
      {phase !== 'winner' && (
        <div className="mx-2.5 mt-1.5 bg-[#1e293b] border border-slate-700/60 rounded-2xl px-1.5 py-2 grid grid-cols-5 gap-1 text-center shrink-0 shadow-lg">
          <div className="flex flex-col items-center justify-center px-0.5">
            <div className="text-[8px] text-slate-400 font-bold uppercase tracking-wider">PLAYERS</div>
            <div data-testid="room-players-count" className="text-slate-100 font-black text-[11px] mt-0.5 flex items-center gap-0.5">
              <Users className="w-3 h-3 text-sky-400 shrink-0" />
              <span>{playersCount}</span>
            </div>
          </div>

          <div className="flex flex-col items-center justify-center px-0.5 border-l border-slate-700/60">
            <div className="text-[8px] text-slate-400 font-bold uppercase tracking-wider">DERASH</div>
            <div data-testid="room-pot-amount" className="text-amber-400 font-black text-[11px] mt-0.5 flex items-center gap-0.5">
              <Flame className="w-3 h-3 text-orange-400 shrink-0" />
              <span>{pot}</span>
            </div>
          </div>

          {phase === 'selecting' ? (
            <div
              data-testid="selection-countdown"
              className="flex flex-col items-center justify-center px-0.5 border-l border-slate-700/60"
            >
              <div className="text-[8px] text-slate-400 font-bold uppercase tracking-wider">TIME</div>
              <div className="text-amber-400 font-black text-[11px] mt-0.5 flex items-center gap-0.5">
                <Clock className="w-3 h-3 text-amber-400 shrink-0" />
                <span>{selectionSeconds > 0 ? `${selectionSeconds}s` : '...'}</span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center px-0.5 border-l border-slate-700/60">
              <div className="text-[8px] text-slate-400 font-bold uppercase tracking-wider">CALLED</div>
              <div data-testid="phase-stat-value" className="text-slate-100 font-black text-[11px] mt-0.5 flex items-center gap-0.5">
                <Tag className="w-3 h-3 text-rose-400 shrink-0" />
                <span>{calledNumbers.length}/75</span>
              </div>
            </div>
          )}

          <div className="flex flex-col items-center justify-center px-0.5 border-l border-slate-700/60">
            <div className="text-[8px] text-slate-400 font-bold uppercase tracking-wider">
              {activeCartelas.length === 0 && phase === 'playing' ? 'MODE' : 'ENTRY'}
            </div>
            <div className="text-slate-100 font-black text-[11px] mt-0.5 flex items-center gap-0.5">
              {activeCartelas.length === 0 && phase === 'playing' ? (
                <>
                  <Eye className="w-3 h-3 text-amber-400 shrink-0" />
                  <span className="text-amber-400">{lang === 'am' ? 'ተመልካች' : 'Watch'}</span>
                </>
              ) : (
                <>
                  <Ticket className="w-3 h-3 text-emerald-400 shrink-0" />
                  <span>{room.stake}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-col items-center justify-center px-0.5 border-l border-slate-700/60">
            <div className="text-[8px] text-slate-400 font-bold uppercase tracking-wider">WALLET</div>
            <div data-testid="room-wallet-amount" className="text-amber-400 font-black text-[11px] mt-0.5 flex items-center gap-0.5">
              <Wallet className="w-3 h-3 text-amber-400 shrink-0" />
              <span>{user.playWallet}</span>
            </div>
          </div>
        </div>
      )}

      {/* PHASE 1: 30-SECOND CARTELA SELECTION */}
      {phase === 'selecting' && (
        <div className="flex-1 flex flex-col overflow-hidden p-2.5 space-y-2 relative">
          {(selectionSeconds <= 0 || isEnteringRoomLoading) && (
            <div
              data-testid="room-entering-loading"
              className="absolute inset-0 bg-[#0f172a]/94 backdrop-blur-md z-50 flex flex-col items-center justify-center space-y-3 p-4 text-center"
            >
              <div className="w-10 h-10 border-4 border-amber-400 border-t-transparent rounded-full animate-spin"></div>
              <div className="text-amber-400 font-black text-sm">
                {lang === 'am' ? 'ወደ ጨዋታው በመግባት ላይ... Loading' : 'Entering Room... Loading'}
              </div>
            </div>
          )}
          {selectionError && (
            <div
              role="alert"
              className="bg-rose-600 border border-rose-400 text-white text-xs font-bold px-3 py-2 rounded-xl text-center shrink-0 shadow-lg"
            >
              {selectionError}
            </div>
          )}

          <div className="flex-1 overflow-y-auto no-scrollbar bg-[#1e293b] border border-slate-700/60 rounded-2xl p-2 shadow-xl">
            <div data-testid="cartela-grid-600" className="grid grid-cols-8 gap-1">
              {Array.from({ length: TOTAL_CARTELAS }, (_, i) => i + 1).map((num) => {
                const owner = takenCartelas[String(num)];
                const isTaken = Boolean(owner);
                const isMine =
                  selectedCartelas.includes(num) ||
                  Boolean(owner?.playerId && owner.playerId === myPlayerId);
                const isTakenByOther = isTaken && !isMine;
                return (
                  <button
                    key={num}
                    type="button"
                    data-testid={`cartela-btn-${num}`}
                    data-taken={isTaken || isMine ? 'true' : 'false'}
                    data-taken-by={isMine ? 'self' : isTakenByOther ? 'other' : 'none'}
                    aria-pressed={isMine}
                    aria-disabled={isMine || isTakenByOther}
                    disabled={isMine || isTakenByOther}
                    onClick={() => void handleSelectCartela(num)}
                    className={`py-1.5 rounded-lg text-[11px] font-black border transition-all ${
                      isMine
                        ? 'bg-amber-400 text-slate-950 border-white ring-2 ring-amber-200 shadow-lg shadow-amber-400/30 cursor-not-allowed'
                        : isTakenByOther
                        ? 'bg-slate-800/80 text-slate-500 border-slate-700/70 opacity-60 cursor-not-allowed'
                        : 'bg-white text-slate-950 hover:bg-slate-100 border-slate-300 shadow-sm'
                    }`}
                  >
                    {num}
                  </button>
                );
              })}
            </div>
          </div>

          {selectedCartelas.length > 0 && (
            <div className="bg-[#1e293b] border border-slate-700/60 rounded-2xl p-2.5 shadow-2xl shrink-0">
              <div className="flex items-center justify-between text-[11px] mb-1.5 px-1">
                <span
                  data-testid="preview-cartela-title"
                  className="font-black text-amber-400"
                >
                  {selectedCartelas.length === 1
                    ? `CARTELA #${selectedCartelas[0]} • ${lang === 'am' ? 'ተቆልፏል' : 'LOCKED'}`
                    : `${selectedCartelas.length}/${MAX_CARTELAS_PER_PLAYER} CARTELAS (${selectedCartelas.join(', ')}) • ${lang === 'am' ? 'ተቆልፏል' : 'LOCKED'}`}
                </span>
                <span className="text-emerald-400 font-bold">
                  {selectedCartelas.length * room.stake} Br • {selectionSeconds}s
                </span>
              </div>

              <div
                className={`max-h-[195px] overflow-y-auto no-scrollbar ${
                  selectedCartelas.length >= 2
                    ? 'grid grid-cols-2 gap-2.5'
                    : 'max-w-[195px] mx-auto'
                }`}
              >
                {selectedCartelas.map((cNum) => (
                  <div
                    key={cNum}
                    className="bg-slate-900/75 border border-slate-700/80 rounded-xl p-1.5 shadow-md"
                  >
                    {selectedCartelas.length >= 2 && (
                      <div className="flex items-center justify-between px-0.5 mb-1">
                        <span className="text-[9px] font-black text-amber-400">
                          Cartela #{cNum}
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-5 gap-0.5">
                      {BINGO_COLUMNS.map((col) => (
                        <div
                          key={col}
                          className={`text-center text-[8px] font-black rounded py-[1px] ${COLOR_MAP[col]}`}
                        >
                          {col}
                        </div>
                      ))}
                      {getCartelaCard(cNum).map((row, rIdx) =>
                        row.map((cell, cIdx) => (
                          <div
                            key={`${rIdx}-${cIdx}`}
                            className={`h-[19px] rounded text-[11px] font-black flex items-center justify-center leading-none ${
                              cell === 'FREE'
                                ? 'bg-amber-400 text-slate-950'
                                : 'bg-white text-slate-950 shadow-sm'
                            }`}
                          >
                            {cell === 'FREE' ? '★' : cell}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* PHASE 2: LIVE PLAYING SCREEN */}
      {phase === 'playing' && (
        <div className="flex-1 min-h-0 overflow-hidden px-2.5 py-2 grid grid-cols-12 gap-2.5 relative">
          {calledNumbers.length === 0 && (
            <div className="col-span-12 bg-amber-400 text-slate-950 font-black text-xs py-2 px-3 rounded-xl flex items-center justify-center space-x-2 shadow-lg animate-pulse">
              <div className="w-3.5 h-3.5 border-2 border-slate-950 border-t-transparent rounded-full animate-spin"></div>
              <span>{lang === 'am' ? 'ወደ ጨዋታው በመውሰድ ላይ (Loading...)' : 'Loading Game...'}</span>
            </div>
          )}

          {/* Left Column: 1-75 Board + REFRESH BOARD button */}
          <div
            data-testid="bingo-master-board"
            className="col-span-5 min-h-0 h-full bg-[#1e293b] border border-slate-700/60 rounded-2xl p-1.5 shadow-xl flex flex-col overflow-hidden"
          >
            <div className="grid grid-cols-5 gap-1 mb-1 text-center shrink-0">
              {BINGO_COLUMNS.map((letter) => (
                <div
                  key={letter}
                  className={`${COLOR_MAP[letter]} font-black text-[10px] py-1 rounded-md shadow-sm`}
                >
                  {letter}
                </div>
              ))}
            </div>

            <div className="flex-1 min-h-0 flex flex-col gap-[2px]">
              {Array.from({ length: 15 }).map((_, rowIndex) => {
                const rowNums = [
                  rowIndex + 1,
                  rowIndex + 16,
                  rowIndex + 31,
                  rowIndex + 46,
                  rowIndex + 61,
                ];

                return (
                  <div key={rowIndex} className="flex-1 min-h-0 grid grid-cols-5 gap-1">
                    {rowNums.map((num) => {
                      const isCalled = calledSet.has(num);
                      const isCurrent = currentNumber === num;
                      return (
                        <div
                          key={num}
                          data-called={isCalled ? 'true' : 'false'}
                          data-current={isCurrent ? 'true' : 'false'}
                          className={`h-full rounded flex items-center justify-center text-[10px] font-black transition-all ${
                            isCurrent
                              ? 'bg-emerald-500 text-white border border-emerald-300 ring-2 ring-emerald-300/80 shadow-md'
                              : isCalled
                              ? 'bg-white text-slate-950 border border-white shadow-sm'
                              : 'bg-slate-900/80 text-slate-400 border border-slate-700/70'
                          }`}
                        >
                          {num}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleRefreshBoard}
              className="mt-1.5 w-full bg-slate-800 hover:bg-slate-700 border border-slate-600/80 text-amber-400 font-black text-[9px] py-2 rounded-xl flex items-center justify-center gap-1 shrink-0 shadow transition-colors"
            >
              <RefreshCw className={`w-3 h-3 ${isRefreshingBoard ? 'animate-spin' : ''}`} />
              <span>REFRESH BOARD</span>
            </button>
          </div>

          {/* Right Column: Recent Calls + Big Current Ball + Active Cartela / Watching Only */}
          <div className="col-span-7 min-h-0 h-full flex flex-col gap-2 overflow-hidden">
            {/* Caller Strip: 3 Recent Call Circles + Big Current Ball */}
            <div className="flex items-center gap-1.5 shrink-0 min-w-0">
              <div className="flex-1 min-w-0 bg-[#1e293b] border border-slate-700/60 rounded-2xl px-1.5 py-1.5 flex items-center justify-around gap-1 shadow-lg">
                {[0, 1, 2].map((idx) => {
                  const rc = recentCalls[idx];
                  if (!rc) {
                    return (
                      <div
                        key={`empty-${idx}`}
                        className="w-8 h-8 rounded-full border border-dashed border-slate-600 text-slate-500 text-[10px] font-bold flex items-center justify-center shrink-0"
                      >
                        -
                      </div>
                    );
                  }
                  return (
                    <div
                      key={`${rc.num}-${idx}`}
                      className={`w-8 h-8 rounded-full border border-white/25 ${rc.color} font-black text-[10px] flex items-center justify-center shadow shrink-0`}
                    >
                      {rc.letter}
                      {rc.num}
                    </div>
                  );
                })}
              </div>

              <div
                data-testid="current-call"
                className="w-14 h-14 rounded-full bg-gradient-to-tr from-red-600 via-rose-500 to-red-500 text-white font-black text-sm flex items-center justify-center shadow-xl border-[3px] border-white ring-2 ring-amber-400/70 shrink-0"
              >
                {currentNumber !== null ? formatBingoCall(currentNumber) : '--'}
              </div>
            </div>

            {activeCartelas.length > 0 ? (
              <div className="flex-1 min-h-0 flex flex-col gap-1.5 overflow-hidden">
                <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col gap-2">
                  {activeCartelas.map(({ cartelaNumber, card }) => {
                    return (
                      <div
                        key={cartelaNumber}
                        data-testid={`active-cartela-card-${cartelaNumber}`}
                        className="rounded-2xl border p-2 shrink-0 flex flex-col gap-1.5 shadow-xl border-slate-700/60 bg-[#1e293b]"
                      >
                        <div className="grid grid-cols-5 gap-1 text-center">
                          {BINGO_COLUMNS.map((col) => (
                            <div
                              key={col}
                              className={`${COLOR_MAP[col]} font-black text-[10px] py-1 rounded-md shadow-sm`}
                            >
                              {col}
                            </div>
                          ))}
                        </div>

                        <div className="grid grid-cols-5 gap-1">
                          {card.map((row, rIdx) =>
                            row.map((cell, cIdx) => {
                              const colLetter = BINGO_COLUMNS[cIdx];
                              const cellLabel = cell === 'FREE' ? 'FREE' : `${colLetter}${cell}`;
                              const isMarked =
                                cell === 'FREE' || markedNumbers.has(cell);
                              return (
                                <button
                                  key={`${rIdx}-${cIdx}`}
                                  type="button"
                                  data-cell={cellLabel}
                                  aria-label={cellLabel}
                                  aria-pressed={isMarked}
                                  onClick={() => handleToggleCell(cell)}
                                  className={`rounded-lg font-black flex items-center justify-center leading-none transition-all ${
                                    activeCartelas.length > 1
                                      ? 'h-[30px] text-[13px]'
                                      : 'aspect-square text-[14px]'
                                  } ${
                                    isMarked
                                      ? 'bg-amber-400 text-slate-950 shadow-md ring-1 ring-amber-300'
                                      : 'bg-white text-slate-950 border border-slate-200 shadow-sm hover:bg-slate-100'
                                  }`}
                                >
                                  {cell === 'FREE' ? '★' : cell}
                                </button>
                              );
                            })
                          )}
                        </div>

                        <button
                          type="button"
                          data-testid={`claim-bingo-btn-${cartelaNumber}`}
                          disabled={claimingCartela !== null}
                          onClick={() => void handleClaimBingo(cartelaNumber)}
                          className="w-full py-2 px-3 rounded-xl font-black text-xs flex items-center justify-between transition-transform bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 hover:from-amber-300 hover:to-yellow-300 text-slate-950 shadow-lg shadow-amber-400/35 active:scale-95"
                        >
                          <span className="w-8" aria-hidden="true" />
                          <span>{claimingCartela === cartelaNumber ? '...' : 'BINGO!'}</span>
                          <span
                            data-testid={`active-cartela-label-${cartelaNumber}`}
                            className="text-[11px] font-black text-slate-900/90"
                          >
                            #{cartelaNumber}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              /* Watch-Only Panel */
              <div
                data-testid="watch-only-notice"
                className="flex-1 min-h-0 border-2 border-dashed border-amber-400/40 bg-[#1e293b]/90 rounded-2xl p-4 text-center flex flex-col items-center justify-center space-y-2.5 shadow-xl"
              >
                <div className="text-amber-400 font-black text-base tracking-wide flex items-center justify-center gap-1.5">
                  <Eye className="w-5 h-5 text-amber-400 animate-pulse" />
                  <span>
                    {lang === 'am' ? 'ተመልካች ብቻ (Watching Only)' : 'Watching Only'}
                  </span>
                </div>
                <p className="text-xs text-slate-300 font-bold leading-snug max-w-xs">
                  {lang === 'am'
                    ? 'ጨዋታው በሂደት ላይ ነው። ይህ ዙር ሲያልቅ ለሚቀጥለው ዙር ካርቴላ መምረጥ ይችላሉ!'
                    : 'Game is currently in progress. You can pick your cartela once this round finishes!'}
                </p>
                {nextSelectionSeconds > 0 ? (
                  <div
                    data-testid="next-selection-countdown"
                    className="bg-slate-900 border border-slate-700 text-amber-400 px-3 py-1.5 rounded-xl text-[11px] font-black flex items-center justify-center gap-1.5"
                  >
                    <Clock className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      {lang === 'am'
                        ? `ቀጣይ ዙር ካርቴላ መረጣ በ ${nextSelectionSeconds}s`
                        : `Next round in ${nextSelectionSeconds}s`}
                    </span>
                  </div>
                ) : (
                  <div className="bg-slate-900 border border-slate-700 text-amber-400 px-3 py-1.5 rounded-xl text-[11px] font-black flex items-center justify-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 animate-spin text-amber-400" />
                    <span>
                      {lang === 'am' ? 'ቀጣዩ ዙር በቅርቡ ይጀምራል...' : 'Next round starts soon...'}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* PHASE 3: FULL-SCREEN WINNER CELEBRATION */}
      {phase === 'winner' && winnerInfo && (
        <div
          data-testid="round-winner-card"
          className="flex-1 min-h-0 flex flex-col overflow-hidden"
        >
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 py-3 flex flex-col items-center space-y-3">
            <div className="w-full relative flex flex-col items-center pt-1 shrink-0">
              <div className="flex items-center justify-center gap-1 mb-1">
                {BINGO_COLUMNS.map((letter) => (
                  <span
                    key={letter}
                    className={`${COLOR_MAP[letter]} w-7 h-7 rounded-full border-2 border-white/80 font-black text-xs flex items-center justify-center shadow-lg`}
                  >
                    {letter}
                  </span>
                ))}
              </div>
              <h2 className="text-2xl font-black tracking-tight text-amber-300 drop-shadow">
                {winnerInfo.winners.length > 1
                  ? lang === 'am'
                    ? 'የጋራ አሸናፊዎች'
                    : 'Co-Winners'
                  : 'The Winner'}
              </h2>
            </div>

            {winnerInfo.cartelaNumber !== null ? (
              <>
                <div className="w-full bg-[#1e293b] border border-amber-400/40 rounded-2xl p-3.5 text-center space-y-1.5 shadow-xl shrink-0">
                  <div className="text-base font-black text-amber-400">
                    {winnerInfo.isSelf
                      ? '🎉 እንኳን ደስ ያለህ! 🎉'
                      : '💪 ለትንሽ 💪'}
                  </div>
                  {currentNumber !== null && (
                    <div className="text-xs font-bold text-slate-200">
                      የመጨረሻ ጥሪ: {formatBingoCall(currentNumber)}
                    </div>
                  )}
                  {winnerInfo.winners.length > 1 ? (
                    <div data-testid="shared-winners-summary" className="space-y-1.5 pt-1">
                      <div className="text-xs font-black text-amber-300">
                        {lang === 'am'
                          ? `🤝 ${winnerInfo.winners.length} አሸናፊዎች — ድራሹ (${winnerInfo.totalPot} ETB) እኩል ተካፍሏል!`
                          : `🤝 ${winnerInfo.winners.length} Co-Winners — ${winnerInfo.totalPot} ETB Pot Split Equally`}
                      </div>
                      <div className="text-sm font-black text-emerald-400">
                        {lang === 'am'
                          ? `የእያንዳንዱ ድርሻ: ${winnerInfo.prize} ETB`
                          : `Each Share: ${winnerInfo.prize} ETB`}
                      </div>
                      <div className="space-y-1 pt-1 text-left">
                        {winnerInfo.winners.map((w, idx) => (
                          <div
                            key={`${w.name}-${w.cartelaNumber}-${idx}`}
                            data-testid={`co-winner-row-${idx}`}
                            className={`flex items-center justify-between px-3 py-1.5 rounded-xl border text-xs font-bold ${
                              w.isSelf
                                ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-200'
                                : 'bg-slate-900/70 border-slate-700/70 text-slate-200'
                            }`}
                          >
                            <span className="truncate">
                              {idx + 1}ኛ {w.name}
                              {w.cartelaNumber !== null ? ` (#${w.cartelaNumber})` : ''}
                            </span>
                            <span className="shrink-0 font-black text-emerald-400 ml-2">
                              +{w.prize} ETB
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="text-[11px] font-bold text-slate-300">
                        Cartela No: {winnerInfo.cartelaNumber}
                      </div>
                      <div className="text-sm font-black text-emerald-400">
                        Share: {winnerInfo.prize} ETB
                      </div>
                      <div className="text-base font-black text-white pt-0.5">
                        1ኛ አሸናፊ {winnerInfo.name}
                      </div>
                    </>
                  )}
                </div>

                {(winnerInfo.winners.length > 0
                  ? winnerInfo.winners.filter(
                      (w): w is WinnerEntry & { cartelaNumber: number } =>
                        w.cartelaNumber !== null
                    )
                  : [
                      {
                        name: winnerInfo.name,
                        cartelaNumber: winnerInfo.cartelaNumber,
                        prize: winnerInfo.prize,
                        isSelf: winnerInfo.isSelf,
                      },
                    ]
                ).map((w, idx) => (
                  <div
                    key={`winner-card-${w.cartelaNumber}-${idx}`}
                    className="w-full bg-[#1e293b] border border-slate-700/60 rounded-2xl p-3 shadow-xl shrink-0"
                  >
                    {winnerInfo.winners.length > 1 && (
                      <div className="flex items-center justify-between text-[11px] font-black text-amber-300 mb-2">
                        <span>
                          {idx + 1}ኛ {w.name}
                        </span>
                        <span className="text-emerald-400">{w.prize} ETB</span>
                      </div>
                    )}
                    <div className="grid grid-cols-5 gap-1.5 mb-2 text-center">
                      {BINGO_COLUMNS.map((col) => (
                        <div
                          key={col}
                          className={`${COLOR_MAP[col]} font-black text-xs py-1 rounded-lg shadow-sm`}
                        >
                          {col}
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {getCartelaCard(w.cartelaNumber).map((row, rIdx) =>
                        row.map((cell, cIdx) => {
                          const isCalled = typeof cell === 'number' && calledSet.has(cell);
                          const isWinningBall = typeof cell === 'number' && cell === currentNumber;
                          return (
                            <div
                              key={`${rIdx}-${cIdx}`}
                              className={`h-8 rounded-lg text-xs font-black flex items-center justify-center shadow-sm leading-none ${
                                cell === 'FREE'
                                  ? 'bg-emerald-500 text-white'
                                  : isWinningBall
                                  ? 'bg-rose-600 text-white ring-2 ring-amber-300'
                                  : isCalled
                                  ? 'bg-amber-400 text-slate-950'
                                  : 'bg-white text-slate-950'
                              }`}
                            >
                              {cell === 'FREE' ? '★' : cell}
                            </div>
                          );
                        })
                      )}
                    </div>
                    <div className="text-right text-[11px] font-black text-amber-400 mt-1.5">
                      #{w.cartelaNumber}
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <div className="w-full bg-[#1e293b] border border-slate-700/60 rounded-2xl p-6 text-center space-y-2 shadow-xl my-auto">
                <div className="text-lg font-black text-amber-400">
                  {lang === 'am' ? 'ዙሩ አልቋል' : 'ROUND ENDED'}
                </div>
                <div className="text-xs font-bold text-slate-200">
                  {lang === 'am'
                    ? 'በዚህ ዙር ማንም ቢንጎ አልተጫነም።'
                    : 'No player claimed BINGO this round.'}
                </div>
              </div>
            )}
          </div>

          {/* Pinned Bottom Countdown Progress Bar */}
          <div className="px-4 py-2.5 shrink-0 bg-[#090d16]/95 border-t border-slate-800/80">
            <div className="w-full bg-slate-800 border border-slate-700/80 rounded-full h-10 overflow-hidden relative flex items-center justify-center shadow-lg">
              <div
                className="absolute left-0 top-0 bottom-0 bg-gradient-to-r from-amber-500 to-amber-400 transition-all duration-500"
                style={{
                  width: `${Math.max(
                    10,
                    Math.min(100, Math.round((winnerSeconds / WINNER_DISPLAY_SECONDS) * 100))
                  )}%`,
                }}
              />
              <span className="relative z-10 text-xs font-black text-white drop-shadow">
                {lang === 'am'
                  ? `ቀጣዩ ጨዋታ በ ${winnerSeconds}s...`
                  : `Next round in ${winnerSeconds}s...`}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Bottom 3-Part Control Bar: Sound | Leave | Automatic */}
      {phase !== 'winner' && (
        <div className="bg-[#1e293b] border-t border-slate-700/60 px-3 py-2.5 flex items-center justify-between gap-2 shrink-0 shadow-lg">
          <div className="flex items-center gap-1.5">
            {soundOn ? (
              <Volume2 className="w-4 h-4 text-amber-400 shrink-0" />
            ) : (
              <VolumeX className="w-4 h-4 text-slate-400 shrink-0" />
            )}
            <span className="text-[11px] font-bold text-slate-200">Sound</span>
            <button
              type="button"
              aria-label="Toggle Sound"
              aria-pressed={soundOn}
              onClick={toggleSound}
              className={`w-10 h-5 flex items-center rounded-full p-0.5 transition-colors shrink-0 ${
                soundOn ? 'bg-amber-400' : 'bg-slate-700'
              }`}
            >
              <div
                className={`w-4 h-4 rounded-full shadow transform transition-transform ${
                  soundOn ? 'translate-x-5 bg-slate-950' : 'translate-x-0 bg-white'
                }`}
              />
            </button>
          </div>

          <button
            type="button"
            onClick={handleLeaveRoom}
            className="bg-rose-600 hover:bg-rose-700 text-white font-black py-2 px-5 rounded-2xl border border-rose-400/60 flex items-center justify-center gap-1.5 text-xs shadow-lg transition-transform active:scale-95"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{lang === 'am' ? 'ውጣ (Leave)' : 'Leave'}</span>
          </button>

          <div className="flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="text-[11px] font-bold text-slate-200">Automatic</span>
            <button
              type="button"
              data-testid="auto-mark-toggle"
              aria-label="Toggle Auto Mark"
              aria-pressed={autoMark}
              onClick={toggleAutoMark}
              className={`w-10 h-5 flex items-center rounded-full p-0.5 transition-colors shrink-0 ${
                autoMark ? 'bg-amber-400' : 'bg-slate-700'
              }`}
            >
              <div
                className={`w-4 h-4 rounded-full shadow transform transition-transform ${
                  autoMark ? 'translate-x-5 bg-slate-950' : 'translate-x-0 bg-white'
                }`}
              />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
