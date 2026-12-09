export type BingoCardCell = number | 'FREE';
export type BingoCardGrid = BingoCardCell[][]; // 5 rows x 5 cols

const COLUMN_RANGES: Array<[number, number]> = [
  [1, 15],  // B
  [16, 30], // I
  [31, 45], // N
  [46, 60], // G
  [61, 75], // O
];

/**
 * Picks a random uncalled number between 1 and 75.
 * Returns null if all 75 numbers have been called.
 */
export function pickNextUncalledNumber(
  calledNumbers: number[],
  rng: () => number = Math.random
): number | null {
  const calledSet = new Set(calledNumbers);
  const remaining: number[] = [];
  for (let n = 1; n <= 75; n++) {
    if (!calledSet.has(n)) {
      remaining.push(n);
    }
  }
  if (remaining.length === 0) return null;
  const idx = Math.floor(rng() * remaining.length);
  return remaining[idx];
}

/**
 * Generates a valid deterministic or random 5x5 B-I-N-G-O card.
 * Center cell (row 2, col 2) is 'FREE'.
 */
export function generateBingoCard(rng: () => number = Math.random): BingoCardGrid {
  const columns: BingoCardCell[][] = COLUMN_RANGES.map(([min, max], colIdx) => {
    const pool: number[] = [];
    for (let n = min; n <= max; n++) pool.push(n);

    // Fisher-Yates shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    const colCells: BingoCardCell[] = pool.slice(0, 5);
    if (colIdx === 2) {
      colCells[2] = 'FREE';
    }
    return colCells;
  });

  // Transpose to 5 rows x 5 cols
  const grid: BingoCardGrid = [];
  for (let r = 0; r < 5; r++) {
    const row: BingoCardCell[] = [];
    for (let c = 0; c < 5; c++) {
      row.push(columns[c][r]);
    }
    grid.push(row);
  }
  return grid;
}

export const TOTAL_CARTELAS = 600;
export const SELECTION_DURATION_SECONDS = 30;
export const WINNER_DISPLAY_SECONDS = 5;

export type GamePhase = 'selecting' | 'playing' | 'winner';

/**
 * Deterministic 32-bit PRNG (Mulberry32) so every cartela 1..600 is reproducible.
 */
function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Returns the deterministic 5x5 Bingo grid for Cartela #1 through #600.
 */
export function getCartelaCard(cartelaNumber: number): BingoCardGrid {
  const num = Math.max(1, Math.min(TOTAL_CARTELAS, Math.floor(cartelaNumber)));
  const seed = ((num * 2654435761) ^ 0x9e3779b9) >>> 0;
  return generateBingoCard(createSeededRng(seed));
}

export interface SelectionResolution {
  joined: boolean;
  card: BingoCardGrid | null;
  cartelaNumber: number | null;
  markedNumbers: Set<number>;
  nextPot: number;
  shouldStake: boolean;
}

/**
 * Resolves the end of the 30-second cartela selection countdown.
 * Automatically transitions the player into the game with their selected cartela
 * (no manual confirmation button required), or into watch-only mode if none picked.
 */
export function resolveSelectionPhaseEnd(params: {
  selectedCartela: number | null;
  playWallet: number;
  stake: number;
  currentPot: number;
  firstBall: number;
  autoMark: boolean;
}): SelectionResolution {
  const { selectedCartela, playWallet, stake, currentPot, firstBall, autoMark } = params;
  if (
    selectedCartela !== null &&
    selectedCartela >= 1 &&
    selectedCartela <= TOTAL_CARTELAS &&
    playWallet >= stake
  ) {
    const card = getCartelaCard(selectedCartela);
    const markedNumbers = new Set<number>();
    if (autoMark && card.flat().includes(firstBall)) {
      markedNumbers.add(firstBall);
    }
    return {
      joined: true,
      card,
      cartelaNumber: selectedCartela,
      markedNumbers,
      nextPot: currentPot + stake,
      shouldStake: true,
    };
  }

  return {
    joined: false,
    card: null,
    cartelaNumber: null,
    markedNumbers: new Set<number>(),
    nextPot: currentPot,
    shouldStake: false,
  };
}

export interface ActivePlayerCartela {
  cartelaNumber: number;
  card: BingoCardGrid;
}

export interface MultiSelectionResolution {
  joined: boolean;
  cartelas: ActivePlayerCartela[];
  markedNumbers: Set<number>;
  totalStake: number;
  shouldStake: boolean;
}

export function resolveMultiSelectionPhaseEnd(params: {
  selectedCartelas: number[];
  playWallet: number;
  stake: number;
  firstBall: number;
  autoMark: boolean;
}): MultiSelectionResolution {
  const { selectedCartelas, playWallet, stake, firstBall, autoMark } = params;
  const valid = selectedCartelas
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= TOTAL_CARTELAS)
    .slice(0, MAX_CARTELAS_PER_PLAYER);
  const affordableCount =
    stake > 0 ? Math.min(valid.length, Math.floor(playWallet / stake)) : valid.length;
  const accepted = valid.slice(0, affordableCount);

  if (accepted.length === 0) {
    return {
      joined: false,
      cartelas: [],
      markedNumbers: new Set<number>(),
      totalStake: 0,
      shouldStake: false,
    };
  }

  const cartelas: ActivePlayerCartela[] = accepted.map((num) => ({
    cartelaNumber: num,
    card: getCartelaCard(num),
  }));
  const markedNumbers = new Set<number>();
  if (autoMark) {
    for (const c of cartelas) {
      if (c.card.flat().includes(firstBall)) {
        markedNumbers.add(firstBall);
      }
    }
  }

  return {
    joined: true,
    cartelas,
    markedNumbers,
    totalStake: cartelas.length * stake,
    shouldStake: true,
  };
}

export interface SimulatedOpponent {
  name: string;
  cartelaNumber: number;
  card: BingoCardGrid;
}

const OPPONENT_NAMES = [
  'Abebe B.',
  'Tigist M.',
  'Dawit K.',
  'Hanna T.',
  'Biniyam S.',
  'Selam A.',
];

export function pickRoomOpponents(
  excludeCartela: number | null,
  count = 5,
  rng: () => number = Math.random
): SimulatedOpponent[] {
  const used = new Set<number>();
  if (excludeCartela !== null) used.add(excludeCartela);
  const opponents: SimulatedOpponent[] = [];
  for (let i = 0; i < count; i++) {
    let candidate = Math.floor(rng() * TOTAL_CARTELAS) + 1;
    while (used.has(candidate)) {
      candidate = (candidate % TOTAL_CARTELAS) + 1;
    }
    used.add(candidate);
    opponents.push({
      name: OPPONENT_NAMES[i % OPPONENT_NAMES.length],
      cartelaNumber: candidate,
      card: getCartelaCard(candidate),
    });
  }
  return opponents;
}

/**
 * Checks whether a 5x5 Bingo card has any completed row, column, or main diagonal
 * given the set of marked cells (e.g. "r-c" or cell numbers).
 */
export function hasBingoWin(
  card: BingoCardGrid,
  markedNumbers: Set<number>
): boolean {
  const isMarked = (r: number, c: number) => {
    const cell = card[r][c];
    return cell === 'FREE' || markedNumbers.has(cell);
  };

  // Rows
  for (let r = 0; r < 5; r++) {
    if ([0, 1, 2, 3, 4].every((c) => isMarked(r, c))) return true;
  }

  // Columns
  for (let c = 0; c < 5; c++) {
    if ([0, 1, 2, 3, 4].every((r) => isMarked(r, c))) return true;
  }

  // Main diagonals
  if ([0, 1, 2, 3, 4].every((i) => isMarked(i, i))) return true;
  if ([0, 1, 2, 3, 4].every((i) => isMarked(i, 4 - i))) return true;

  return false;
}

export interface TakenCartelaOwner {
  playerId: string;
  playerName: string;
}

export type TakenCartelasMap = Record<string, TakenCartelaOwner>;

export interface SharedRoomWinner {
  name: string;
  playerId: string;
  cartelaNumber: number | null;
  prize: number;
}

export interface LockedCartelaEntry {
  playerId: string;
  cartelaNumber: number;
  closingBall: number;
  lockedAtBall: number | null;
}

export type LockedCartelasMap = Record<string, LockedCartelaEntry>;

export interface SharedRoomState {
  id: string;
  name: string;
  stake: number;
  roundNumber: number;
  phase: GamePhase;
  phaseStartedAt: number;
  phaseEndsAt: number;
  takenCartelas: TakenCartelasMap;
  lockedCartelas?: LockedCartelasMap;
  calledNumbers: number[];
  currentNumber: number | null;
  recentCalls: Array<{ letter: 'B' | 'I' | 'N' | 'G' | 'O'; num: number }>;
  nextCallAt: number;
  winner: SharedRoomWinner | null;
  winners?: SharedRoomWinner[];
  settledWinnerPayouts?: Record<string, number>;
  stakedPlayerIds?: string[];
  payoutSettled?: boolean;
}

export const MAX_CARTELAS_PER_PLAYER = 2;

export function computeClockOffsetMs(serverNow: number, clientNow: number = Date.now()): number {
  if (!Number.isFinite(serverNow)) return 0;
  return serverNow - clientNow;
}

export function computeRemainingSecondsFromServer(
  phaseEndsAt: number,
  clockOffsetMs: number,
  clientNow: number = Date.now()
): number {
  if (!Number.isFinite(phaseEndsAt) || phaseEndsAt <= 0) return 0;
  const estimatedServerNow = clientNow + clockOffsetMs;
  return Math.max(0, Math.ceil((phaseEndsAt - estimatedServerNow) / 1000));
}

export function createInitialSharedRoom(params: {
  id: string;
  name: string;
  stake: number;
  roundNumber?: number;
  now?: number;
}): SharedRoomState {
  const now = params.now ?? Date.now();
  return {
    id: params.id,
    name: params.name,
    stake: params.stake,
    roundNumber: params.roundNumber ?? 0,
    phase: 'selecting',
    phaseStartedAt: now,
    phaseEndsAt: now + SELECTION_DURATION_SECONDS * 1000,
    takenCartelas: {},
    lockedCartelas: {},
    calledNumbers: [],
    currentNumber: null,
    recentCalls: [],
    nextCallAt: 0,
    winner: null,
    winners: [],
    settledWinnerPayouts: {},
    stakedPlayerIds: [],
    payoutSettled: false,
  };
}

export function countTakenCartelas(takenCartelas: TakenCartelasMap): number {
  return Object.keys(takenCartelas).length;
}

export function countTakenPlayers(takenCartelas: TakenCartelasMap): number {
  return new Set(Object.values(takenCartelas).map((o) => o.playerId)).size;
}

export function computeRoomPot(
  takenCartelas: TakenCartelasMap,
  stake: number
): number {
  return countTakenCartelas(takenCartelas) * stake;
}

export function findPlayerSelectedCartelas(
  takenCartelas: TakenCartelasMap,
  playerId: string
): number[] {
  const result: number[] = [];
  for (const [key, owner] of Object.entries(takenCartelas)) {
    if (owner.playerId === playerId) {
      const parsed = parseInt(key, 10);
      if (!Number.isNaN(parsed)) {
        result.push(parsed);
      }
    }
  }
  return result.sort((a, b) => a - b);
}

export function findPlayerSelectedCartela(
  takenCartelas: TakenCartelasMap,
  playerId: string
): number | null {
  return findPlayerSelectedCartelas(takenCartelas, playerId)[0] ?? null;
}

export function selectOrReleaseCartela(params: {
  takenCartelas: TakenCartelasMap;
  cartelaNumber: number | null;
  playerId: string;
  playerName: string;
}):
  | {
      ok: true;
      takenCartelas: TakenCartelasMap;
      selectedCartela: number | null;
      selectedCartelas: number[];
    }
  | { ok: false; error: string } {
  const { takenCartelas, cartelaNumber, playerId, playerName } = params;
  const next: TakenCartelasMap = { ...takenCartelas };

  if (cartelaNumber === null) {
    const existingMine = findPlayerSelectedCartelas(next, playerId);
    if (existingMine.length > 0) {
      return {
        ok: false,
        error: `Selected cartela (${existingMine.join(', ')}) cannot be changed or removed.`,
      };
    }
    return {
      ok: true,
      takenCartelas: next,
      selectedCartela: null,
      selectedCartelas: [],
    };
  }

  if (
    !Number.isInteger(cartelaNumber) ||
    cartelaNumber < 1 ||
    cartelaNumber > TOTAL_CARTELAS
  ) {
    return { ok: false, error: 'Invalid cartela number.' };
  }

  const key = String(cartelaNumber);
  const existingOwner = next[key];

  if (existingOwner && existingOwner.playerId !== playerId) {
    return {
      ok: false,
      error: `Cartela ${cartelaNumber} is already taken.`,
    };
  }

  // Once a player selects a cartela, it cannot be changed or deselected for this round
  if (existingOwner && existingOwner.playerId === playerId) {
    return {
      ok: false,
      error: `Cartela ${cartelaNumber} is already selected and cannot be changed.`,
    };
  }

  const currentMine = findPlayerSelectedCartelas(next, playerId);
  if (currentMine.length >= MAX_CARTELAS_PER_PLAYER) {
    return {
      ok: false,
      error: `Maximum ${MAX_CARTELAS_PER_PLAYER} cartelas allowed per round.`,
    };
  }

  next[key] = {
    playerId,
    playerName: playerName || 'Player',
  };

  const updatedMine = findPlayerSelectedCartelas(next, playerId);
  return {
    ok: true,
    takenCartelas: next,
    selectedCartela: updatedMine[0] ?? cartelaNumber,
    selectedCartelas: updatedMine,
  };
}

function getColumnLetterForBall(num: number): 'B' | 'I' | 'N' | 'G' | 'O' {
  if (num <= 15) return 'B';
  if (num <= 30) return 'I';
  if (num <= 45) return 'N';
  if (num <= 60) return 'G';
  return 'O';
}

export function formatBingoBallLabel(num: number): string {
  return `${getColumnLetterForBall(num)}-${num}`;
}

export function getLockedCartelasForPlayer(
  lockedCartelas: LockedCartelasMap | undefined,
  playerId: string
): Record<number, { closingBall: number; lockedAtBall: number | null }> {
  const result: Record<number, { closingBall: number; lockedAtBall: number | null }> = {};
  if (!lockedCartelas) return result;
  for (const entry of Object.values(lockedCartelas)) {
    if (entry && entry.playerId === playerId && Number.isInteger(entry.cartelaNumber)) {
      result[entry.cartelaNumber] = {
        closingBall: entry.closingBall,
        lockedAtBall: entry.lockedAtBall ?? null,
      };
    }
  }
  return result;
}

/**
 * Finds the earliest called ball in chronological order that completed a winning
 * row, column, or diagonal on the given card.
 */
export function findFirstClosingBall(
  card: BingoCardGrid,
  calledNumbers: number[]
): { closingBall: number; closingBallIndex: number } | null {
  if (calledNumbers.length === 0) return null;
  const progressiveSet = new Set<number>();
  for (let i = 0; i < calledNumbers.length; i++) {
    const ball = calledNumbers[i];
    progressiveSet.add(ball);
    if (hasBingoWin(card, progressiveSet)) {
      return {
        closingBall: ball,
        closingBallIndex: i,
      };
    }
  }
  return null;
}

export type BingoClaimOutcome =
  | {
      status: 'won';
      winningCartela: number;
      closingBall: number;
      closingBallIndex: number;
    }
  | {
      status: 'missed_closing_ball';
      cartelaNumber: number;
      closingBall: number;
      closingBallIndex: number;
    }
  | {
      status: 'locked_cartela';
      cartelaNumber: number;
      closingBall: number | null;
    }
  | { status: 'not_closed'; cartelaNumber: number | null }
  | { status: 'no_cartelas' };

/**
 * Evaluates a player's BINGO! claim against the called numbers:
 * - If not closed yet: returns 'not_closed' (UI stays silent, no penalty).
 * - If closed (any completed row, column, or diagonal on called numbers): returns 'won'.
 * Cartelas are never locked if an earlier closing ball passed.
 */
export function evaluateBingoClaim(params: {
  playerCartelas: number[];
  calledNumbers: number[];
  targetCartela?: number;
  lockedCartelas?: number[];
}): BingoClaimOutcome {
  const { playerCartelas, calledNumbers, targetCartela } = params;
  if (playerCartelas.length === 0) {
    return { status: 'no_cartelas' };
  }
  const candidates =
    targetCartela !== undefined
      ? playerCartelas.filter((num) => num === targetCartela)
      : playerCartelas;
  if (candidates.length === 0) {
    return { status: 'no_cartelas' };
  }

  for (const num of candidates) {
    const closing = findFirstClosingBall(getCartelaCard(num), calledNumbers);
    if (closing) {
      return {
        status: 'won',
        winningCartela: num,
        closingBall: closing.closingBall,
        closingBallIndex: closing.closingBallIndex,
      };
    }
  }

  return { status: 'not_closed', cartelaNumber: candidates[0] ?? null };
}

export function advanceSharedRoomState(
  room: SharedRoomState,
  now: number = Date.now(),
  rng: () => number = Math.random
): { room: SharedRoomState; changed: boolean } {
  let current = room;
  let changed = false;

  if (current.phase === 'selecting' && (!current.phaseEndsAt || now >= current.phaseEndsAt)) {
    if (countTakenCartelas(current.takenCartelas) === 0) {
      current = {
        ...current,
        phase: 'selecting',
        phaseStartedAt: now,
        phaseEndsAt: now + SELECTION_DURATION_SECONDS * 1000,
        calledNumbers: [],
        currentNumber: null,
        recentCalls: [],
        nextCallAt: 0,
        winner: null,
      };
      return { room: current, changed: true };
    }

    const startAt = current.phaseEndsAt > 0 ? current.phaseEndsAt : now;
    const firstBall = Math.floor(rng() * 75) + 1;
    current = {
      ...current,
      phase: 'playing',
      phaseStartedAt: startAt,
      phaseEndsAt: 0,
      calledNumbers: [firstBall],
      currentNumber: firstBall,
      recentCalls: [],
      nextCallAt: startAt + 3000,
      winner: null,
    };
    changed = true;
  }

  if (current.phase === 'playing') {
    const nextCalls = [...current.calledNumbers];
    let curNum = current.currentNumber;
    let recent = [...current.recentCalls];
    let nextCallAt = current.nextCallAt || now + 3000;
    const totalPlayers = countTakenPlayers(current.takenCartelas);

    while (now >= nextCallAt && nextCalls.length < 75) {
      const ball = pickNextUncalledNumber(nextCalls, rng);
      if (ball === null) break;
      if (curNum !== null) {
        recent = [
          { letter: getColumnLetterForBall(curNum), num: curNum },
          ...recent.slice(0, 2),
        ];
      }
      curNum = ball;
      nextCalls.push(ball);
      nextCallAt += 3000;
      changed = true;

      // If no real players joined this watch-only round, announce round end cleanly after 10 calls
      if (totalPlayers === 0 && nextCalls.length >= 10) {
        current = {
          ...current,
          phase: 'winner',
          phaseStartedAt: now,
          phaseEndsAt: now + WINNER_DISPLAY_SECONDS * 1000,
          calledNumbers: nextCalls,
          currentNumber: curNum,
          recentCalls: recent,
          nextCallAt: 0,
          winner: {
            name: 'No BINGO Claimed',
            playerId: 'system',
            cartelaNumber: null,
            prize: 0,
          },
        };
        return { room: current, changed: true };
      }
    }

    if (nextCalls.length >= 75) {
      current = {
        ...current,
        phase: 'winner',
        phaseStartedAt: now,
        phaseEndsAt: now + WINNER_DISPLAY_SECONDS * 1000,
        calledNumbers: nextCalls,
        currentNumber: curNum,
        recentCalls: recent,
        nextCallAt: 0,
        winner: {
          name: 'No BINGO Claimed',
          playerId: 'system',
          cartelaNumber: null,
          prize: 0,
        },
      };
      changed = true;
    } else if (changed) {
      current = {
        ...current,
        calledNumbers: nextCalls,
        currentNumber: curNum,
        recentCalls: recent,
        nextCallAt,
      };
    }
  }

  if (current.phase === 'winner' && now >= current.phaseEndsAt) {
    current = {
      ...current,
      roundNumber: current.roundNumber + 1,
      phase: 'selecting',
      phaseStartedAt: now,
      phaseEndsAt: now + SELECTION_DURATION_SECONDS * 1000,
      takenCartelas: {},
      lockedCartelas: {},
      calledNumbers: [],
      currentNumber: null,
      recentCalls: [],
      nextCallAt: 0,
      winner: null,
      winners: [],
      settledWinnerPayouts: {},
      stakedPlayerIds: [],
      payoutSettled: false,
    };
    changed = true;
  }

  return { room: current, changed };
}

/**
 * Adds a verified winning player to the room and divides the total pot
 * (derash) equally among all simultaneous co-winners of the round.
 */
export function addCoWinnerToRoom(params: {
  room: SharedRoomState;
  playerId: string;
  playerName: string;
  cartelaNumber: number;
  now?: number;
  phaseEndsAt?: number;
}):
  | {
      ok: true;
      room: SharedRoomState;
      sharePerWinner: number;
      totalPot: number;
    }
  | { ok: false; error: string } {
  const { room, playerId, playerName, cartelaNumber } = params;
  const now = params.now ?? Date.now();
  const totalPot = computeRoomPot(room.takenCartelas, room.stake);

  const existingWinners: SharedRoomWinner[] = (
    room.winners && room.winners.length > 0
      ? room.winners
      : room.winner && room.winner.playerId !== 'system'
      ? [room.winner]
      : []
  ).filter((w) => Boolean(w && w.playerId !== 'system'));

  if (existingWinners.some((w) => w.playerId === playerId)) {
    return {
      ok: false,
      error: 'You have already claimed BINGO for this round.',
    };
  }

  const count = existingWinners.length + 1;
  const sharePerWinner =
    count > 0 ? Number((totalPot / count).toFixed(2)) : 0;

  const updatedWinners: SharedRoomWinner[] = [
    ...existingWinners.map((w) => ({
      ...w,
      prize: sharePerWinner,
    })),
    {
      name: playerName,
      playerId,
      cartelaNumber,
      prize: sharePerWinner,
    },
  ];

  const isFirstWinner = existingWinners.length === 0;
  const nextEndsAt = isFirstWinner
    ? params.phaseEndsAt ?? now + WINNER_DISPLAY_SECONDS * 1000
    : room.phaseEndsAt > now
    ? room.phaseEndsAt
    : now + WINNER_DISPLAY_SECONDS * 1000;

  return {
    ok: true,
    sharePerWinner,
    totalPot,
    room: {
      ...room,
      phase: 'winner',
      phaseStartedAt: isFirstWinner ? now : room.phaseStartedAt,
      phaseEndsAt: nextEndsAt,
      nextCallAt: 0,
      payoutSettled: false,
      winner: updatedWinners[0],
      winners: updatedWinners,
    },
  };
}

export const SERVERLESS_BALL_INTERVAL_MS = 2000;
export const SERVERLESS_MAX_BALLS = 75;
export const SERVERLESS_PLAYING_MS =
  SERVERLESS_BALL_INTERVAL_MS * SERVERLESS_MAX_BALLS; // 150,000 ms
export const SERVERLESS_CYCLE_MS =
  SELECTION_DURATION_SECONDS * 1000 +
  SERVERLESS_PLAYING_MS +
  WINNER_DISPLAY_SECONDS * 1000; // 185,000 ms

function hashRoomKey(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function getDeterministicBallOrder(
  roomId: string,
  cycleIndex: number
): number[] {
  const seed =
    (hashRoomKey(roomId) ^ Math.imul((cycleIndex + 1) >>> 0, 2654435761)) >>> 0;
  const rng = createSeededRng(seed);
  const pool: number[] = [];
  for (let n = 1; n <= 75; n++) pool.push(n);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

function buildCalledState(
  order: number[],
  ballCount: number
): {
  calledNumbers: number[];
  currentNumber: number | null;
  recentCalls: Array<{ letter: 'B' | 'I' | 'N' | 'G' | 'O'; num: number }>;
} {
  const calledNumbers = order.slice(0, ballCount);
  const currentNumber = calledNumbers[calledNumbers.length - 1] ?? null;
  const recentCalls: Array<{ letter: 'B' | 'I' | 'N' | 'G' | 'O'; num: number }> = [];
  for (let i = ballCount - 2; i >= Math.max(0, ballCount - 4); i--) {
    const n = calledNumbers[i];
    recentCalls.push({ letter: getColumnLetterForBall(n), num: n });
  }
  return { calledNumbers, currentNumber, recentCalls };
}

export function computeServerlessRoomState(params: {
  id: string;
  name: string;
  stake: number;
  now?: number;
  previousRoom?: SharedRoomState;
}): { room: SharedRoomState; nextSelectingAt: number } {
  const now = params.now ?? Date.now();
  const selectionMs = SELECTION_DURATION_SECONDS * 1000;
  const winnerMs = WINNER_DISPLAY_SECONDS * 1000;
  const prev = params.previousRoom;

  // 1. If we have an existing persisted/active room state, advance its lifecycle
  // strictly: selecting -> playing -> winner -> next selecting.
  // Never abort an active 'playing' round back to 'selecting' because of wall-clock boundaries.
  if (prev) {
    const takenCartelas: TakenCartelasMap = { ...(prev.takenCartelas || {}) };
    const lockedCartelas: LockedCartelasMap = { ...(prev.lockedCartelas || {}) };
    const stakedPlayerIds: string[] = [...(prev.stakedPlayerIds || [])];
    const payoutSettled = Boolean(prev.payoutSettled);

    // 1A. Currently in 'winner' celebration
    if (prev.phase === 'winner') {
      const winnerStartedAt = prev.phaseStartedAt || now;
      const winnerEndsAt =
        prev.phaseEndsAt > 0 ? prev.phaseEndsAt : winnerStartedAt + winnerMs;
      if (now < winnerEndsAt) {
        return {
          room: {
            ...prev,
            phaseStartedAt: winnerStartedAt,
            phaseEndsAt: winnerEndsAt,
            takenCartelas,
            lockedCartelas,
            stakedPlayerIds,
            payoutSettled,
          },
          nextSelectingAt: winnerEndsAt,
        };
      }
      // Winner celebration finished -> start fresh selecting round
      const nextRound = (prev.roundNumber + 1) % 10000;
      return {
        room: {
          id: params.id,
          name: params.name,
          stake: params.stake,
          roundNumber: nextRound,
          phase: 'selecting',
          phaseStartedAt: now,
          phaseEndsAt: now + selectionMs,
          takenCartelas: {},
          lockedCartelas: {},
          calledNumbers: [],
          currentNumber: null,
          recentCalls: [],
          nextCallAt: 0,
          winner: null,
          winners: [],
          settledWinnerPayouts: {},
          stakedPlayerIds: [],
          payoutSettled: false,
        },
        nextSelectingAt: now + selectionMs,
      };
    }

    // 1B. Currently in 'selecting' phase
    if (prev.phase === 'selecting') {
      const selectingStartedAt = prev.phaseStartedAt || now;
      const selectingEndsAt =
        typeof prev.phaseEndsAt === 'number' && prev.phaseEndsAt > 0
          ? prev.phaseEndsAt
          : selectingStartedAt + selectionMs;

      if (now < selectingEndsAt) {
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: 'selecting',
            phaseStartedAt: selectingStartedAt,
            phaseEndsAt: selectingEndsAt,
            takenCartelas,
            lockedCartelas,
            calledNumbers: [],
            currentNumber: null,
            recentCalls: [],
            nextCallAt: 0,
            winner: null,
            winners: [],
            settledWinnerPayouts: {},
            stakedPlayerIds,
            payoutSettled: false,
          },
          nextSelectingAt: selectingStartedAt,
        };
      }

      // Selection timer expired: if nobody selected a cartela, restart 30s selection timer
      if (countTakenCartelas(takenCartelas) === 0 && !prev.winner) {
        const stepsPast = Math.floor((now - selectingEndsAt) / selectionMs);
        const nextStart = selectingEndsAt + stepsPast * selectionMs;
        const nextEnd = nextStart + selectionMs;
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: 'selecting',
            phaseStartedAt: nextStart,
            phaseEndsAt: nextEnd,
            takenCartelas: {},
            lockedCartelas: {},
            calledNumbers: [],
            currentNumber: null,
            recentCalls: [],
            nextCallAt: 0,
            winner: null,
            winners: [],
            settledWinnerPayouts: {},
            stakedPlayerIds: [],
            payoutSettled: false,
          },
          nextSelectingAt: nextEnd,
        };
      }

      // At least one cartela selected and timer expired -> enter 'playing'
      const playingStartedAt = selectingEndsAt;
      const playingEndsAt = playingStartedAt + SERVERLESS_PLAYING_MS;
      const order = getDeterministicBallOrder(params.id, prev.roundNumber);

      if (now < playingEndsAt) {
        if (prev.winner && prev.winner.playerId !== 'system') {
          const wEnd = now + winnerMs;
          return {
            room: {
              ...prev,
              phase: 'winner',
              phaseStartedAt: now,
              phaseEndsAt: wEnd,
              takenCartelas,
              lockedCartelas,
              stakedPlayerIds,
              payoutSettled,
            },
            nextSelectingAt: wEnd,
          };
        }
        const playingElapsed = Math.max(0, now - playingStartedAt);
        const ballCount = Math.min(
          SERVERLESS_MAX_BALLS,
          Math.max(1, 1 + Math.floor(playingElapsed / SERVERLESS_BALL_INTERVAL_MS))
        );
        const { calledNumbers, currentNumber, recentCalls } = buildCalledState(order, ballCount);
        const nextCallAt =
          ballCount < SERVERLESS_MAX_BALLS
            ? playingStartedAt + ballCount * SERVERLESS_BALL_INTERVAL_MS
            : 0;
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: 'playing',
            phaseStartedAt: playingStartedAt,
            phaseEndsAt: playingEndsAt,
            takenCartelas,
            lockedCartelas,
            calledNumbers,
            currentNumber,
            recentCalls,
            nextCallAt,
            winner: null,
            winners: [],
            settledWinnerPayouts: {},
            stakedPlayerIds,
            payoutSettled,
          },
          nextSelectingAt: playingEndsAt + winnerMs,
        };
      }

      const winnerEndsAt = playingEndsAt + winnerMs;
      if (now < winnerEndsAt) {
        const { calledNumbers, currentNumber, recentCalls } = buildCalledState(
          order,
          SERVERLESS_MAX_BALLS
        );
        const winner: SharedRoomWinner = prev.winner || {
          name: 'No BINGO Claimed',
          playerId: 'system',
          cartelaNumber: null,
          prize: 0,
        };
        const winners: SharedRoomWinner[] =
          prev.winners && prev.winners.length > 0
            ? prev.winners
            : winner.playerId !== 'system'
            ? [winner]
            : [];
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: 'winner',
            phaseStartedAt: playingEndsAt,
            phaseEndsAt: winnerEndsAt,
            takenCartelas,
            lockedCartelas,
            calledNumbers,
            currentNumber,
            recentCalls,
            nextCallAt: 0,
            winner,
            winners,
            settledWinnerPayouts: prev.settledWinnerPayouts || {},
            stakedPlayerIds,
            payoutSettled,
          },
          nextSelectingAt: winnerEndsAt,
        };
      }

      return {
        room: {
          id: params.id,
          name: params.name,
          stake: params.stake,
          roundNumber: (prev.roundNumber + 1) % 10000,
          phase: 'selecting',
          phaseStartedAt: now,
          phaseEndsAt: now + selectionMs,
          takenCartelas: {},
          lockedCartelas: {},
          calledNumbers: [],
          currentNumber: null,
          recentCalls: [],
          nextCallAt: 0,
          winner: null,
          winners: [],
          settledWinnerPayouts: {},
          stakedPlayerIds: [],
          payoutSettled: false,
        },
        nextSelectingAt: now + selectionMs,
      };
    }

    // 1C. Currently in 'playing' phase: stay in 'playing' until BINGO claimed or all 75 balls finish!
    if (prev.phase === 'playing') {
      const playingStartedAt =
        prev.phaseStartedAt > 0 ? prev.phaseStartedAt : now - SERVERLESS_BALL_INTERVAL_MS;
      const playingEndsAt = playingStartedAt + SERVERLESS_PLAYING_MS;
      const order = getDeterministicBallOrder(params.id, prev.roundNumber);

      if (now < playingEndsAt) {
        if (prev.winner && prev.winner.playerId !== 'system') {
          const wEnd = now + winnerMs;
          return {
            room: {
              ...prev,
              phase: 'winner',
              phaseStartedAt: now,
              phaseEndsAt: wEnd,
              takenCartelas,
              lockedCartelas,
              stakedPlayerIds,
              payoutSettled,
            },
            nextSelectingAt: wEnd,
          };
        }
        const playingElapsed = Math.max(0, now - playingStartedAt);
        const ballCount = Math.min(
          SERVERLESS_MAX_BALLS,
          Math.max(1, 1 + Math.floor(playingElapsed / SERVERLESS_BALL_INTERVAL_MS))
        );
        const { calledNumbers, currentNumber, recentCalls } = buildCalledState(order, ballCount);
        const nextCallAt =
          ballCount < SERVERLESS_MAX_BALLS
            ? playingStartedAt + ballCount * SERVERLESS_BALL_INTERVAL_MS
            : 0;
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: 'playing',
            phaseStartedAt: playingStartedAt,
            phaseEndsAt: playingEndsAt,
            takenCartelas,
            lockedCartelas,
            calledNumbers,
            currentNumber,
            recentCalls,
            nextCallAt,
            winner: null,
            winners: [],
            settledWinnerPayouts: prev.settledWinnerPayouts || {},
            stakedPlayerIds,
            payoutSettled,
          },
          nextSelectingAt: playingEndsAt + winnerMs,
        };
      }

      const winnerEndsAt = playingEndsAt + winnerMs;
      if (now < winnerEndsAt) {
        const { calledNumbers, currentNumber, recentCalls } = buildCalledState(
          order,
          SERVERLESS_MAX_BALLS
        );
        const winner: SharedRoomWinner = prev.winner || {
          name: 'No BINGO Claimed',
          playerId: 'system',
          cartelaNumber: null,
          prize: 0,
        };
        const winners: SharedRoomWinner[] =
          prev.winners && prev.winners.length > 0
            ? prev.winners
            : winner.playerId !== 'system'
            ? [winner]
            : [];
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: 'winner',
            phaseStartedAt: playingEndsAt,
            phaseEndsAt: winnerEndsAt,
            takenCartelas,
            lockedCartelas,
            calledNumbers,
            currentNumber,
            recentCalls,
            nextCallAt: 0,
            winner,
            winners,
            settledWinnerPayouts: prev.settledWinnerPayouts || {},
            stakedPlayerIds,
            payoutSettled,
          },
          nextSelectingAt: winnerEndsAt,
        };
      }

      return {
        room: {
          id: params.id,
          name: params.name,
          stake: params.stake,
          roundNumber: (prev.roundNumber + 1) % 10000,
          phase: 'selecting',
          phaseStartedAt: now,
          phaseEndsAt: now + selectionMs,
          takenCartelas: {},
          lockedCartelas: {},
          calledNumbers: [],
          currentNumber: null,
          recentCalls: [],
          nextCallAt: 0,
          winner: null,
          winners: [],
          settledWinnerPayouts: {},
          stakedPlayerIds: [],
          payoutSettled: false,
        },
        nextSelectingAt: now + selectionMs,
      };
    }
  }

  // 2. Cold boot (no previousRoom): deterministic wall-clock aligned selecting slot
  const cycleIndex = Math.floor(now / SERVERLESS_CYCLE_MS);
  const roundNumber = cycleIndex % 10000;
  const slotStart = cycleIndex * SERVERLESS_CYCLE_MS;
  const elapsed = now - slotStart;

  if (elapsed < selectionMs) {
    return {
      room: {
        id: params.id,
        name: params.name,
        stake: params.stake,
        roundNumber,
        phase: 'selecting',
        phaseStartedAt: slotStart,
        phaseEndsAt: slotStart + selectionMs,
        takenCartelas: {},
        lockedCartelas: {},
        calledNumbers: [],
        currentNumber: null,
        recentCalls: [],
        nextCallAt: 0,
        winner: null,
        winners: [],
        settledWinnerPayouts: {},
        stakedPlayerIds: [],
        payoutSettled: false,
      },
      nextSelectingAt: slotStart,
    };
  }

  const emptySlotIdx = Math.floor(elapsed / selectionMs);
  const emptyPhaseStart = slotStart + emptySlotIdx * selectionMs;
  const emptyPhaseEnd = emptyPhaseStart + selectionMs;
  return {
    room: {
      id: params.id,
      name: params.name,
      stake: params.stake,
      roundNumber,
      phase: 'selecting',
      phaseStartedAt: emptyPhaseStart,
      phaseEndsAt: emptyPhaseEnd,
      takenCartelas: {},
      lockedCartelas: {},
      calledNumbers: [],
      currentNumber: null,
      recentCalls: [],
      nextCallAt: 0,
      winner: null,
      winners: [],
      settledWinnerPayouts: {},
      stakedPlayerIds: [],
      payoutSettled: false,
    },
    nextSelectingAt: emptyPhaseEnd,
  };
}

export function mergeSharedRoomState(
  local: SharedRoomState,
  remote?: SharedRoomState | null
): SharedRoomState {
  if (!remote || remote.id !== local.id) {
    return local;
  }
  if (remote.roundNumber !== local.roundNumber) {
    const isWrapForward = local.roundNumber > 9900 && remote.roundNumber < 100;
    const isWrapBackward = remote.roundNumber > 9900 && local.roundNumber < 100;
    const remoteHigherRound =
      isWrapForward || (!isWrapBackward && remote.roundNumber > local.roundNumber);
    const localColdEmpty =
      local.roundNumber === 0 &&
      local.phase === 'selecting' &&
      countTakenCartelas(local.takenCartelas) === 0;
    const remoteHasActivePlay =
      remote.phase === 'playing' ||
      remote.phase === 'winner' ||
      countTakenCartelas(remote.takenCartelas) > 0;
    if (
      remoteHigherRound ||
      (localColdEmpty &&
        (remoteHasActivePlay || (remote.phaseStartedAt || 0) > (local.phaseStartedAt || 0)))
    ) {
      return remote;
    }
    return local;
  }

  const mergedTaken: TakenCartelasMap = {
    ...(remote.takenCartelas || {}),
    ...(local.takenCartelas || {}),
  };
  const mergedLocked: LockedCartelasMap = {
    ...(remote.lockedCartelas || {}),
    ...(local.lockedCartelas || {}),
  };
  const mergedStaked = Array.from(
    new Set([...(local.stakedPlayerIds || []), ...(remote.stakedPlayerIds || [])])
  );

  const localWinners = (
    local.winners && local.winners.length > 0
      ? local.winners
      : local.winner && local.winner.playerId !== 'system'
      ? [local.winner]
      : []
  ).filter((w) => Boolean(w && w.playerId !== 'system'));

  const remoteWinners = (
    remote.winners && remote.winners.length > 0
      ? remote.winners
      : remote.winner && remote.winner.playerId !== 'system'
      ? [remote.winner]
      : []
  ).filter((w) => Boolean(w && w.playerId !== 'system'));

  const winnerMap = new Map<string, SharedRoomWinner>();
  for (const w of [...localWinners, ...remoteWinners]) {
    if (!winnerMap.has(w.playerId)) {
      winnerMap.set(w.playerId, { ...w });
    }
  }
  const mergedWinnerList = Array.from(winnerMap.values());
  const pot = computeRoomPot(mergedTaken, local.stake);
  const equalShare =
    mergedWinnerList.length > 0
      ? Number((pot / mergedWinnerList.length).toFixed(2))
      : 0;
  const normalizedWinners = mergedWinnerList.map((w) => ({
    ...w,
    prize: equalShare,
  }));

  const mergedSettledPayouts: Record<string, number> = {
    ...(remote.settledWinnerPayouts || {}),
    ...(local.settledWinnerPayouts || {}),
  };
  const allSharesPaid =
    normalizedWinners.length > 0 &&
    normalizedWinners.every(
      (w) =>
        Math.abs((mergedSettledPayouts[w.playerId] ?? -1) - w.prize) < 0.01
    );

  const hasHumanWinner = normalizedWinners.length > 0;
  const phase: GamePhase = hasHumanWinner
    ? 'winner'
    : remote.phase === 'playing' || local.phase === 'playing'
    ? 'playing'
    : remote.phase === 'winner' || local.phase === 'winner'
    ? 'winner'
    : 'selecting';

  const useRemoteCalls =
    (remote.calledNumbers?.length || 0) > (local.calledNumbers?.length || 0);
  const calledNumbers = useRemoteCalls ? remote.calledNumbers : local.calledNumbers;

  return {
    ...local,
    phase,
    phaseStartedAt: hasHumanWinner
      ? Math.min(
          local.phaseStartedAt || Number.MAX_SAFE_INTEGER,
          remote.phaseStartedAt || Number.MAX_SAFE_INTEGER
        ) === Number.MAX_SAFE_INTEGER
        ? local.phaseStartedAt
        : Math.min(
            local.phaseStartedAt || Number.MAX_SAFE_INTEGER,
            remote.phaseStartedAt || Number.MAX_SAFE_INTEGER
          )
      : local.phaseStartedAt,
    phaseEndsAt: Math.max(local.phaseEndsAt || 0, remote.phaseEndsAt || 0),
    takenCartelas: mergedTaken,
    lockedCartelas: mergedLocked,
    stakedPlayerIds: mergedStaked,
    calledNumbers,
    currentNumber:
      calledNumbers.length > 0
        ? calledNumbers[calledNumbers.length - 1]
        : local.currentNumber,
    recentCalls: useRemoteCalls ? remote.recentCalls : local.recentCalls,
    winner:
      normalizedWinners[0] ||
      (local.winner?.playerId === 'system' ? local.winner : remote.winner || null),
    winners: normalizedWinners,
    settledWinnerPayouts: mergedSettledPayouts,
    payoutSettled: hasHumanWinner
      ? allSharesPaid
      : Boolean(local.payoutSettled || remote.payoutSettled),
  };
}

export function mergeRemoteRooms(
  localRooms: Record<string, SharedRoomState>,
  remoteRooms?: Record<string, SharedRoomState> | null
): Record<string, SharedRoomState> {
  if (!remoteRooms || typeof remoteRooms !== 'object') return localRooms;
  const next: Record<string, SharedRoomState> = { ...localRooms };
  for (const [id, localRoom] of Object.entries(localRooms)) {
    if (remoteRooms[id]) {
      next[id] = mergeSharedRoomState(localRoom, remoteRooms[id]);
    }
  }
  return next;
}


