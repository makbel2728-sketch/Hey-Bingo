// serverApp.ts
import express from "express";
import crypto3 from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

// src/utils/bingoRules.ts
var COLUMN_RANGES = [
  [1, 15],
  // B
  [16, 30],
  // I
  [31, 45],
  // N
  [46, 60],
  // G
  [61, 75]
  // O
];
function pickNextUncalledNumber(calledNumbers, rng = Math.random) {
  const calledSet = new Set(calledNumbers);
  const remaining = [];
  for (let n = 1; n <= 75; n++) {
    if (!calledSet.has(n)) {
      remaining.push(n);
    }
  }
  if (remaining.length === 0) return null;
  const idx = Math.floor(rng() * remaining.length);
  return remaining[idx];
}
function generateBingoCard(rng = Math.random) {
  const columns = COLUMN_RANGES.map(([min, max], colIdx) => {
    const pool = [];
    for (let n = min; n <= max; n++) pool.push(n);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const colCells = pool.slice(0, 5);
    if (colIdx === 2) {
      colCells[2] = "FREE";
    }
    return colCells;
  });
  const grid = [];
  for (let r = 0; r < 5; r++) {
    const row = [];
    for (let c = 0; c < 5; c++) {
      row.push(columns[c][r]);
    }
    grid.push(row);
  }
  return grid;
}
var TOTAL_CARTELAS = 600;
var SELECTION_DURATION_SECONDS = 30;
var WINNER_DISPLAY_SECONDS = 5;
function createSeededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = s + 1831565813 >>> 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function getCartelaCard(cartelaNumber) {
  const num = Math.max(1, Math.min(TOTAL_CARTELAS, Math.floor(cartelaNumber)));
  const seed = (num * 2654435761 ^ 2654435769) >>> 0;
  return generateBingoCard(createSeededRng(seed));
}
function hasBingoWin(card, markedNumbers) {
  const isMarked = (r, c) => {
    const cell = card[r][c];
    return cell === "FREE" || markedNumbers.has(cell);
  };
  for (let r = 0; r < 5; r++) {
    if ([0, 1, 2, 3, 4].every((c) => isMarked(r, c))) return true;
  }
  for (let c = 0; c < 5; c++) {
    if ([0, 1, 2, 3, 4].every((r) => isMarked(r, c))) return true;
  }
  if ([0, 1, 2, 3, 4].every((i) => isMarked(i, i))) return true;
  if ([0, 1, 2, 3, 4].every((i) => isMarked(i, 4 - i))) return true;
  return false;
}
var MAX_CARTELAS_PER_PLAYER = 2;
function createInitialSharedRoom(params) {
  const now = params.now ?? Date.now();
  return {
    id: params.id,
    name: params.name,
    stake: params.stake,
    roundNumber: params.roundNumber ?? 0,
    phase: "selecting",
    phaseStartedAt: now,
    phaseEndsAt: now + SELECTION_DURATION_SECONDS * 1e3,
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
    payoutSettled: false
  };
}
function countTakenCartelas(takenCartelas) {
  return Object.keys(takenCartelas).length;
}
function countTakenPlayers(takenCartelas) {
  return new Set(Object.values(takenCartelas).map((o) => o.playerId)).size;
}
function computeRoomPot(takenCartelas, stake) {
  return countTakenCartelas(takenCartelas) * stake;
}
function findPlayerSelectedCartelas(takenCartelas, playerId) {
  const result = [];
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
function findPlayerSelectedCartela(takenCartelas, playerId) {
  return findPlayerSelectedCartelas(takenCartelas, playerId)[0] ?? null;
}
function selectOrReleaseCartela(params) {
  const { takenCartelas, cartelaNumber, playerId, playerName } = params;
  const next = { ...takenCartelas };
  if (cartelaNumber === null) {
    const existingMine = findPlayerSelectedCartelas(next, playerId);
    if (existingMine.length > 0) {
      return {
        ok: false,
        error: `Selected cartela (${existingMine.join(", ")}) cannot be changed or removed.`
      };
    }
    return {
      ok: true,
      takenCartelas: next,
      selectedCartela: null,
      selectedCartelas: []
    };
  }
  if (!Number.isInteger(cartelaNumber) || cartelaNumber < 1 || cartelaNumber > TOTAL_CARTELAS) {
    return { ok: false, error: "Invalid cartela number." };
  }
  const key = String(cartelaNumber);
  const existingOwner = next[key];
  if (existingOwner && existingOwner.playerId !== playerId) {
    return {
      ok: false,
      error: `Cartela ${cartelaNumber} is already taken.`
    };
  }
  if (existingOwner && existingOwner.playerId === playerId) {
    return {
      ok: false,
      error: `Cartela ${cartelaNumber} is already selected and cannot be changed.`
    };
  }
  const currentMine = findPlayerSelectedCartelas(next, playerId);
  if (currentMine.length >= MAX_CARTELAS_PER_PLAYER) {
    return {
      ok: false,
      error: `Maximum ${MAX_CARTELAS_PER_PLAYER} cartelas allowed per round.`
    };
  }
  next[key] = {
    playerId,
    playerName: playerName || "Player"
  };
  const updatedMine = findPlayerSelectedCartelas(next, playerId);
  return {
    ok: true,
    takenCartelas: next,
    selectedCartela: updatedMine[0] ?? cartelaNumber,
    selectedCartelas: updatedMine
  };
}
function getColumnLetterForBall(num) {
  if (num <= 15) return "B";
  if (num <= 30) return "I";
  if (num <= 45) return "N";
  if (num <= 60) return "G";
  return "O";
}
function getLockedCartelasForPlayer(lockedCartelas, playerId) {
  const result = {};
  if (!lockedCartelas) return result;
  for (const entry of Object.values(lockedCartelas)) {
    if (entry && entry.playerId === playerId && Number.isInteger(entry.cartelaNumber)) {
      result[entry.cartelaNumber] = {
        closingBall: entry.closingBall,
        lockedAtBall: entry.lockedAtBall ?? null
      };
    }
  }
  return result;
}
function findFirstClosingBall(card, calledNumbers) {
  if (calledNumbers.length === 0) return null;
  const progressiveSet = /* @__PURE__ */ new Set();
  for (let i = 0; i < calledNumbers.length; i++) {
    const ball = calledNumbers[i];
    progressiveSet.add(ball);
    if (hasBingoWin(card, progressiveSet)) {
      return {
        closingBall: ball,
        closingBallIndex: i
      };
    }
  }
  return null;
}
function evaluateBingoClaim(params) {
  const { playerCartelas, calledNumbers, targetCartela } = params;
  if (playerCartelas.length === 0) {
    return { status: "no_cartelas" };
  }
  const candidates = targetCartela !== void 0 ? playerCartelas.filter((num) => num === targetCartela) : playerCartelas;
  if (candidates.length === 0) {
    return { status: "no_cartelas" };
  }
  for (const num of candidates) {
    const closing = findFirstClosingBall(getCartelaCard(num), calledNumbers);
    if (closing) {
      return {
        status: "won",
        winningCartela: num,
        closingBall: closing.closingBall,
        closingBallIndex: closing.closingBallIndex
      };
    }
  }
  return { status: "not_closed", cartelaNumber: candidates[0] ?? null };
}
function advanceSharedRoomState(room, now = Date.now(), rng = Math.random) {
  let current = room;
  let changed = false;
  if (current.phase === "selecting" && (!current.phaseEndsAt || now >= current.phaseEndsAt)) {
    if (countTakenCartelas(current.takenCartelas) === 0) {
      current = {
        ...current,
        phase: "selecting",
        phaseStartedAt: now,
        phaseEndsAt: now + SELECTION_DURATION_SECONDS * 1e3,
        calledNumbers: [],
        currentNumber: null,
        recentCalls: [],
        nextCallAt: 0,
        winner: null
      };
      return { room: current, changed: true };
    }
    const startAt = current.phaseEndsAt > 0 ? current.phaseEndsAt : now;
    const firstBall = Math.floor(rng() * 75) + 1;
    current = {
      ...current,
      phase: "playing",
      phaseStartedAt: startAt,
      phaseEndsAt: 0,
      calledNumbers: [firstBall],
      currentNumber: firstBall,
      recentCalls: [],
      nextCallAt: startAt + 3e3,
      winner: null
    };
    changed = true;
  }
  if (current.phase === "playing") {
    const nextCalls = [...current.calledNumbers];
    let curNum = current.currentNumber;
    let recent = [...current.recentCalls];
    let nextCallAt = current.nextCallAt || now + 3e3;
    const totalPlayers = countTakenPlayers(current.takenCartelas);
    while (now >= nextCallAt && nextCalls.length < 75) {
      const ball = pickNextUncalledNumber(nextCalls, rng);
      if (ball === null) break;
      if (curNum !== null) {
        recent = [
          { letter: getColumnLetterForBall(curNum), num: curNum },
          ...recent.slice(0, 2)
        ];
      }
      curNum = ball;
      nextCalls.push(ball);
      nextCallAt += 3e3;
      changed = true;
      if (totalPlayers === 0 && nextCalls.length >= 10) {
        current = {
          ...current,
          phase: "winner",
          phaseStartedAt: now,
          phaseEndsAt: now + WINNER_DISPLAY_SECONDS * 1e3,
          calledNumbers: nextCalls,
          currentNumber: curNum,
          recentCalls: recent,
          nextCallAt: 0,
          winner: {
            name: "No BINGO Claimed",
            playerId: "system",
            cartelaNumber: null,
            prize: 0
          }
        };
        return { room: current, changed: true };
      }
    }
    if (nextCalls.length >= 75) {
      current = {
        ...current,
        phase: "winner",
        phaseStartedAt: now,
        phaseEndsAt: now + WINNER_DISPLAY_SECONDS * 1e3,
        calledNumbers: nextCalls,
        currentNumber: curNum,
        recentCalls: recent,
        nextCallAt: 0,
        winner: {
          name: "No BINGO Claimed",
          playerId: "system",
          cartelaNumber: null,
          prize: 0
        }
      };
      changed = true;
    } else if (changed) {
      current = {
        ...current,
        calledNumbers: nextCalls,
        currentNumber: curNum,
        recentCalls: recent,
        nextCallAt
      };
    }
  }
  if (current.phase === "winner" && now >= current.phaseEndsAt) {
    current = {
      ...current,
      roundNumber: current.roundNumber + 1,
      phase: "selecting",
      phaseStartedAt: now,
      phaseEndsAt: now + SELECTION_DURATION_SECONDS * 1e3,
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
      payoutSettled: false
    };
    changed = true;
  }
  return { room: current, changed };
}
function addCoWinnerToRoom(params) {
  const { room, playerId, playerName, cartelaNumber } = params;
  const now = params.now ?? Date.now();
  const totalPot = computeRoomPot(room.takenCartelas, room.stake);
  const existingWinners = (room.winners && room.winners.length > 0 ? room.winners : room.winner && room.winner.playerId !== "system" ? [room.winner] : []).filter((w) => Boolean(w && w.playerId !== "system"));
  if (existingWinners.some((w) => w.playerId === playerId)) {
    return {
      ok: false,
      error: "You have already claimed BINGO for this round."
    };
  }
  const count = existingWinners.length + 1;
  const sharePerWinner = count > 0 ? Number((totalPot / count).toFixed(2)) : 0;
  const updatedWinners = [
    ...existingWinners.map((w) => ({
      ...w,
      prize: sharePerWinner
    })),
    {
      name: playerName,
      playerId,
      cartelaNumber,
      prize: sharePerWinner
    }
  ];
  const isFirstWinner = existingWinners.length === 0;
  const nextEndsAt = isFirstWinner ? params.phaseEndsAt ?? now + WINNER_DISPLAY_SECONDS * 1e3 : room.phaseEndsAt > now ? room.phaseEndsAt : now + WINNER_DISPLAY_SECONDS * 1e3;
  return {
    ok: true,
    sharePerWinner,
    totalPot,
    room: {
      ...room,
      phase: "winner",
      phaseStartedAt: isFirstWinner ? now : room.phaseStartedAt,
      phaseEndsAt: nextEndsAt,
      nextCallAt: 0,
      payoutSettled: false,
      winner: updatedWinners[0],
      winners: updatedWinners
    }
  };
}
var SERVERLESS_BALL_INTERVAL_MS = 2e3;
var SERVERLESS_MAX_BALLS = 75;
var SERVERLESS_PLAYING_MS = SERVERLESS_BALL_INTERVAL_MS * SERVERLESS_MAX_BALLS;
var SERVERLESS_CYCLE_MS = SELECTION_DURATION_SECONDS * 1e3 + SERVERLESS_PLAYING_MS + WINNER_DISPLAY_SECONDS * 1e3;
function hashRoomKey(input) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function getDeterministicBallOrder(roomId, cycleIndex) {
  const seed = (hashRoomKey(roomId) ^ Math.imul(cycleIndex + 1 >>> 0, 2654435761)) >>> 0;
  const rng = createSeededRng(seed);
  const pool = [];
  for (let n = 1; n <= 75; n++) pool.push(n);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}
function buildCalledState(order, ballCount) {
  const calledNumbers = order.slice(0, ballCount);
  const currentNumber = calledNumbers[calledNumbers.length - 1] ?? null;
  const recentCalls = [];
  for (let i = ballCount - 2; i >= Math.max(0, ballCount - 4); i--) {
    const n = calledNumbers[i];
    recentCalls.push({ letter: getColumnLetterForBall(n), num: n });
  }
  return { calledNumbers, currentNumber, recentCalls };
}
function computeServerlessRoomState(params) {
  const now = params.now ?? Date.now();
  const selectionMs = SELECTION_DURATION_SECONDS * 1e3;
  const winnerMs = WINNER_DISPLAY_SECONDS * 1e3;
  const prev = params.previousRoom;
  if (prev) {
    const takenCartelas = { ...prev.takenCartelas || {} };
    const lockedCartelas = { ...prev.lockedCartelas || {} };
    const stakedPlayerIds = [...prev.stakedPlayerIds || []];
    const payoutSettled = Boolean(prev.payoutSettled);
    if (prev.phase === "winner") {
      const winnerStartedAt = prev.phaseStartedAt || now;
      const winnerEndsAt = prev.phaseEndsAt > 0 ? prev.phaseEndsAt : winnerStartedAt + winnerMs;
      if (now < winnerEndsAt) {
        return {
          room: {
            ...prev,
            phaseStartedAt: winnerStartedAt,
            phaseEndsAt: winnerEndsAt,
            takenCartelas,
            lockedCartelas,
            stakedPlayerIds,
            payoutSettled
          },
          nextSelectingAt: winnerEndsAt
        };
      }
      const nextRound = (prev.roundNumber + 1) % 1e4;
      return {
        room: {
          id: params.id,
          name: params.name,
          stake: params.stake,
          roundNumber: nextRound,
          phase: "selecting",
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
          payoutSettled: false
        },
        nextSelectingAt: now + selectionMs
      };
    }
    if (prev.phase === "selecting") {
      const selectingStartedAt = prev.phaseStartedAt || now;
      const selectingEndsAt = typeof prev.phaseEndsAt === "number" && prev.phaseEndsAt > 0 ? prev.phaseEndsAt : selectingStartedAt + selectionMs;
      if (now < selectingEndsAt) {
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: "selecting",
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
            payoutSettled: false
          },
          nextSelectingAt: selectingStartedAt
        };
      }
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
            phase: "selecting",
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
            payoutSettled: false
          },
          nextSelectingAt: nextEnd
        };
      }
      const playingStartedAt = selectingEndsAt;
      const playingEndsAt = playingStartedAt + SERVERLESS_PLAYING_MS;
      const order = getDeterministicBallOrder(params.id, prev.roundNumber);
      if (now < playingEndsAt) {
        if (prev.winner && prev.winner.playerId !== "system") {
          const wEnd = now + winnerMs;
          return {
            room: {
              ...prev,
              phase: "winner",
              phaseStartedAt: now,
              phaseEndsAt: wEnd,
              takenCartelas,
              lockedCartelas,
              stakedPlayerIds,
              payoutSettled
            },
            nextSelectingAt: wEnd
          };
        }
        const playingElapsed = Math.max(0, now - playingStartedAt);
        const ballCount = Math.min(
          SERVERLESS_MAX_BALLS,
          Math.max(1, 1 + Math.floor(playingElapsed / SERVERLESS_BALL_INTERVAL_MS))
        );
        const { calledNumbers, currentNumber, recentCalls } = buildCalledState(order, ballCount);
        const nextCallAt = ballCount < SERVERLESS_MAX_BALLS ? playingStartedAt + ballCount * SERVERLESS_BALL_INTERVAL_MS : 0;
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: "playing",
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
            payoutSettled
          },
          nextSelectingAt: playingEndsAt + winnerMs
        };
      }
      const winnerEndsAt = playingEndsAt + winnerMs;
      if (now < winnerEndsAt) {
        const { calledNumbers, currentNumber, recentCalls } = buildCalledState(
          order,
          SERVERLESS_MAX_BALLS
        );
        const winner = prev.winner || {
          name: "No BINGO Claimed",
          playerId: "system",
          cartelaNumber: null,
          prize: 0
        };
        const winners = prev.winners && prev.winners.length > 0 ? prev.winners : winner.playerId !== "system" ? [winner] : [];
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: "winner",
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
            payoutSettled
          },
          nextSelectingAt: winnerEndsAt
        };
      }
      return {
        room: {
          id: params.id,
          name: params.name,
          stake: params.stake,
          roundNumber: (prev.roundNumber + 1) % 1e4,
          phase: "selecting",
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
          payoutSettled: false
        },
        nextSelectingAt: now + selectionMs
      };
    }
    if (prev.phase === "playing") {
      const playingStartedAt = prev.phaseStartedAt > 0 ? prev.phaseStartedAt : now - SERVERLESS_BALL_INTERVAL_MS;
      const playingEndsAt = playingStartedAt + SERVERLESS_PLAYING_MS;
      const order = getDeterministicBallOrder(params.id, prev.roundNumber);
      if (now < playingEndsAt) {
        if (prev.winner && prev.winner.playerId !== "system") {
          const wEnd = now + winnerMs;
          return {
            room: {
              ...prev,
              phase: "winner",
              phaseStartedAt: now,
              phaseEndsAt: wEnd,
              takenCartelas,
              lockedCartelas,
              stakedPlayerIds,
              payoutSettled
            },
            nextSelectingAt: wEnd
          };
        }
        const playingElapsed = Math.max(0, now - playingStartedAt);
        const ballCount = Math.min(
          SERVERLESS_MAX_BALLS,
          Math.max(1, 1 + Math.floor(playingElapsed / SERVERLESS_BALL_INTERVAL_MS))
        );
        const { calledNumbers, currentNumber, recentCalls } = buildCalledState(order, ballCount);
        const nextCallAt = ballCount < SERVERLESS_MAX_BALLS ? playingStartedAt + ballCount * SERVERLESS_BALL_INTERVAL_MS : 0;
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: "playing",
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
            payoutSettled
          },
          nextSelectingAt: playingEndsAt + winnerMs
        };
      }
      const winnerEndsAt = playingEndsAt + winnerMs;
      if (now < winnerEndsAt) {
        const { calledNumbers, currentNumber, recentCalls } = buildCalledState(
          order,
          SERVERLESS_MAX_BALLS
        );
        const winner = prev.winner || {
          name: "No BINGO Claimed",
          playerId: "system",
          cartelaNumber: null,
          prize: 0
        };
        const winners = prev.winners && prev.winners.length > 0 ? prev.winners : winner.playerId !== "system" ? [winner] : [];
        return {
          room: {
            id: params.id,
            name: params.name,
            stake: params.stake,
            roundNumber: prev.roundNumber,
            phase: "winner",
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
            payoutSettled
          },
          nextSelectingAt: winnerEndsAt
        };
      }
      return {
        room: {
          id: params.id,
          name: params.name,
          stake: params.stake,
          roundNumber: (prev.roundNumber + 1) % 1e4,
          phase: "selecting",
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
          payoutSettled: false
        },
        nextSelectingAt: now + selectionMs
      };
    }
  }
  const cycleIndex = Math.floor(now / SERVERLESS_CYCLE_MS);
  const roundNumber = cycleIndex % 1e4;
  const slotStart = cycleIndex * SERVERLESS_CYCLE_MS;
  const elapsed = now - slotStart;
  if (elapsed < selectionMs) {
    return {
      room: {
        id: params.id,
        name: params.name,
        stake: params.stake,
        roundNumber,
        phase: "selecting",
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
        payoutSettled: false
      },
      nextSelectingAt: slotStart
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
      phase: "selecting",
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
      payoutSettled: false
    },
    nextSelectingAt: emptyPhaseEnd
  };
}
function mergeSharedRoomState(local, remote) {
  if (!remote || remote.id !== local.id) {
    return local;
  }
  if (remote.roundNumber !== local.roundNumber) {
    const isWrapForward = local.roundNumber > 9900 && remote.roundNumber < 100;
    const isWrapBackward = remote.roundNumber > 9900 && local.roundNumber < 100;
    const remoteHigherRound = isWrapForward || !isWrapBackward && remote.roundNumber > local.roundNumber;
    const localColdEmpty = local.roundNumber === 0 && local.phase === "selecting" && countTakenCartelas(local.takenCartelas) === 0;
    const remoteHasActivePlay = remote.phase === "playing" || remote.phase === "winner" || countTakenCartelas(remote.takenCartelas) > 0;
    if (remoteHigherRound || localColdEmpty && (remoteHasActivePlay || (remote.phaseStartedAt || 0) > (local.phaseStartedAt || 0))) {
      return remote;
    }
    return local;
  }
  const mergedTaken = {
    ...remote.takenCartelas || {},
    ...local.takenCartelas || {}
  };
  const mergedLocked = {
    ...remote.lockedCartelas || {},
    ...local.lockedCartelas || {}
  };
  const mergedStaked = Array.from(
    /* @__PURE__ */ new Set([...local.stakedPlayerIds || [], ...remote.stakedPlayerIds || []])
  );
  const localWinners = (local.winners && local.winners.length > 0 ? local.winners : local.winner && local.winner.playerId !== "system" ? [local.winner] : []).filter((w) => Boolean(w && w.playerId !== "system"));
  const remoteWinners = (remote.winners && remote.winners.length > 0 ? remote.winners : remote.winner && remote.winner.playerId !== "system" ? [remote.winner] : []).filter((w) => Boolean(w && w.playerId !== "system"));
  const winnerMap = /* @__PURE__ */ new Map();
  for (const w of [...localWinners, ...remoteWinners]) {
    if (!winnerMap.has(w.playerId)) {
      winnerMap.set(w.playerId, { ...w });
    }
  }
  const mergedWinnerList = Array.from(winnerMap.values());
  const pot = computeRoomPot(mergedTaken, local.stake);
  const equalShare = mergedWinnerList.length > 0 ? Number((pot / mergedWinnerList.length).toFixed(2)) : 0;
  const normalizedWinners = mergedWinnerList.map((w) => ({
    ...w,
    prize: equalShare
  }));
  const mergedSettledPayouts = {
    ...remote.settledWinnerPayouts || {},
    ...local.settledWinnerPayouts || {}
  };
  const allSharesPaid = normalizedWinners.length > 0 && normalizedWinners.every(
    (w) => Math.abs((mergedSettledPayouts[w.playerId] ?? -1) - w.prize) < 0.01
  );
  const hasHumanWinner = normalizedWinners.length > 0;
  const phase = hasHumanWinner ? "winner" : remote.phase === "playing" || local.phase === "playing" ? "playing" : remote.phase === "winner" || local.phase === "winner" ? "winner" : "selecting";
  const useRemoteCalls = (remote.calledNumbers?.length || 0) > (local.calledNumbers?.length || 0);
  const calledNumbers = useRemoteCalls ? remote.calledNumbers : local.calledNumbers;
  return {
    ...local,
    phase,
    phaseStartedAt: hasHumanWinner ? Math.min(
      local.phaseStartedAt || Number.MAX_SAFE_INTEGER,
      remote.phaseStartedAt || Number.MAX_SAFE_INTEGER
    ) === Number.MAX_SAFE_INTEGER ? local.phaseStartedAt : Math.min(
      local.phaseStartedAt || Number.MAX_SAFE_INTEGER,
      remote.phaseStartedAt || Number.MAX_SAFE_INTEGER
    ) : local.phaseStartedAt,
    phaseEndsAt: Math.max(local.phaseEndsAt || 0, remote.phaseEndsAt || 0),
    takenCartelas: mergedTaken,
    lockedCartelas: mergedLocked,
    stakedPlayerIds: mergedStaked,
    calledNumbers,
    currentNumber: calledNumbers.length > 0 ? calledNumbers[calledNumbers.length - 1] : local.currentNumber,
    recentCalls: useRemoteCalls ? remote.recentCalls : local.recentCalls,
    winner: normalizedWinners[0] || (local.winner?.playerId === "system" ? local.winner : remote.winner || null),
    winners: normalizedWinners,
    settledWinnerPayouts: mergedSettledPayouts,
    payoutSettled: hasHumanWinner ? allSharesPaid : Boolean(local.payoutSettled || remote.payoutSettled)
  };
}
function mergeRemoteRooms(localRooms, remoteRooms) {
  if (!remoteRooms || typeof remoteRooms !== "object") return localRooms;
  const next = { ...localRooms };
  for (const [id, localRoom] of Object.entries(localRooms)) {
    if (remoteRooms[id]) {
      next[id] = mergeSharedRoomState(localRoom, remoteRooms[id]);
    }
  }
  return next;
}

// src/utils/paymentRules.ts
var MIN_DEPOSIT_BIRR = 10;
var MIN_WITHDRAW_BIRR = 100;
var MIN_TRANSFER_BIRR = 5;
var MAX_TRANSFER_BIRR = 5e3;
var OWNER_PHONE = "0910961881";
var OWNER_SEED_BALANCE = 500;
var MAX_SCREENSHOT_CHARS = 6 * 1024 * 1024;
function normalizeEthiopianPhone(raw) {
  if (typeof raw !== "string") return "";
  let digits = raw.trim().replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("00251") && digits.length >= 13) {
    digits = `0${digits.slice(5)}`;
  } else if (digits.startsWith("251") && digits.length >= 12) {
    digits = `0${digits.slice(3)}`;
  } else if ((digits.startsWith("9") || digits.startsWith("7")) && digits.length === 9) {
    digits = `0${digits}`;
  }
  return digits;
}
function isValidEthiopianPhone(raw) {
  return /^0[79]\d{8}$/.test(normalizeEthiopianPhone(raw));
}
function isOwnerPhone(raw) {
  return normalizeEthiopianPhone(raw) === OWNER_PHONE;
}
var OWNER_USERNAMES = ["lij_makbel", "makbel"];
function isOwnerUsername(raw) {
  if (typeof raw !== "string") return false;
  const clean = raw.trim().replace(/^@/, "").toLowerCase();
  return OWNER_USERNAMES.includes(clean);
}
function isOwnerIdentity(user) {
  if (!user) return false;
  return isOwnerPhone(user.phone) || isOwnerUsername(user.username);
}
function validateTransferInput(input) {
  const normalizedToPhone = normalizeEthiopianPhone(input.toPhone);
  if (!/^0[79]\d{8}$/.test(normalizedToPhone)) {
    return {
      valid: false,
      error: "Please enter a valid Ethiopian phone number (e.g. 0910961881)."
    };
  }
  const normalizedSender = normalizeEthiopianPhone(input.senderPhone || "");
  if (normalizedSender && normalizedSender === normalizedToPhone) {
    return {
      valid: false,
      error: "Cannot transfer to your own phone number."
    };
  }
  if (!Number.isFinite(input.amount) || input.amount < MIN_TRANSFER_BIRR) {
    return {
      valid: false,
      error: `Minimum transfer amount is ${MIN_TRANSFER_BIRR} Birr.`
    };
  }
  if (input.amount > MAX_TRANSFER_BIRR) {
    return {
      valid: false,
      error: `Maximum transfer limit per transaction is ${MAX_TRANSFER_BIRR} Birr.`
    };
  }
  if (input.amount > input.playWallet) {
    return {
      valid: false,
      error: "Insufficient play wallet balance for this transfer!"
    };
  }
  return { valid: true, normalizedToPhone };
}
var TELEBIRR_RECEIVER_FULL_NAME = "MAKBEL MAREGU MENGSTIE";
var TELEBIRR_DEPOSIT_NUMBERS = ["0910961881"];
var DEPOSIT_ACCOUNTS = {
  Telebirr: {
    label: "Telebirr",
    accountNumber: "0910961881",
    fullName: "Makbel Maregu Mengstie"
  },
  CBE: {
    label: "CBE",
    accountNumber: "1000321337124",
    fullName: "Makbel Maregu"
  }
};
function isAllowedPaymentMethod(method) {
  return method === "Telebirr" || method === "CBE";
}
function validateDepositInput(input) {
  if (input.method !== "Telebirr") {
    return {
      valid: false,
      error: "\u1308\u1262 \u121B\u12F5\u1228\u130D \u12E8\u121A\u127B\u1208\u12CD \u1260\u1274\u120C\u1265\u122D (Telebirr) \u1265\u127B \u1290\u12CD\u1362 (Deposits are accepted via Telebirr only)."
    };
  }
  if (!Number.isFinite(input.amount) || input.amount < MIN_DEPOSIT_BIRR) {
    return {
      valid: false,
      error: `Minimum deposit is ${MIN_DEPOSIT_BIRR} Birr.`
    };
  }
  if (typeof input.transactionId !== "string" || input.transactionId.trim().length < 6 || input.transactionId.trim().length > 600) {
    return {
      valid: false,
      error: "Please paste a valid Telebirr transaction ID, receipt link, or SMS text."
    };
  }
  return { valid: true };
}
function validateWithdrawInput(input) {
  if (!isAllowedPaymentMethod(input.method)) {
    return { valid: false, error: "Only Telebirr or CBE are supported." };
  }
  if (!Number.isFinite(input.amount) || input.amount < MIN_WITHDRAW_BIRR) {
    return {
      valid: false,
      error: `Minimum withdrawal is ${MIN_WITHDRAW_BIRR} Birr.`
    };
  }
  if (input.amount > input.playWallet) {
    return { valid: false, error: "Insufficient play wallet balance!" };
  }
  if (typeof input.accountNumber !== "string" || input.accountNumber.trim().length < 6 || input.accountNumber.trim().length > 30) {
    return {
      valid: false,
      error: "Please enter a valid Telebirr phone or CBE account number."
    };
  }
  if (input.fullName !== void 0) {
    if (typeof input.fullName !== "string" || input.fullName.trim().length < 2) {
      return {
        valid: false,
        error: "\u12A5\u1263\u12AD\u12CE \u12E8\u12A0\u12AB\u12CD\u1295\u1271\u1295 \u1219\u1209 \u1235\u121D \u12EB\u1235\u1308\u1261 (Please enter account holder full name)."
      };
    }
    if (input.fullName.trim().length > 70) {
      return {
        valid: false,
        error: "\u1235\u121D \u1260\u1323\u121D \u1228\u1305\u121D \u1290\u12CD (Name is too long)."
      };
    }
  }
  return { valid: true };
}
function createDepositTransaction(state, input) {
  const tx = {
    id: input.id,
    userId: state.user.id,
    userName: state.user.name,
    ...state.user.phone ? { userPhone: state.user.phone } : {},
    type: "deposit",
    amount: input.amount,
    timestamp: input.timestamp,
    status: "pending",
    method: input.method,
    accountNumber: DEPOSIT_ACCOUNTS[input.method].accountNumber,
    screenshotUrl: input.transactionId.trim()
  };
  return {
    ...state,
    transactions: [tx, ...state.transactions]
  };
}
function createWithdrawalTransaction(state, input) {
  const tx = {
    id: input.id,
    userId: state.user.id,
    userName: state.user.name,
    ...state.user.phone ? { userPhone: state.user.phone } : {},
    type: "withdraw",
    amount: input.amount,
    timestamp: input.timestamp,
    status: "pending",
    method: input.method,
    accountNumber: input.accountNumber.trim(),
    ...input.accountName?.trim() ? { accountName: input.accountName.trim() } : {}
  };
  return {
    ...state,
    user: {
      ...state.user,
      playWallet: Number((state.user.playWallet - input.amount).toFixed(2))
    },
    transactions: [tx, ...state.transactions]
  };
}
function resolvePendingTransaction(state, txId, decision, adminNote) {
  const idx = state.transactions.findIndex((t) => t.id === txId);
  if (idx === -1) {
    return { ok: false, error: "Transaction not found." };
  }
  const target = state.transactions[idx];
  if (target.status !== "pending") {
    return { ok: false, error: "Transaction has already been processed." };
  }
  let updatedUser = { ...state.user };
  const nextStatus = decision === "approve" ? "success" : "failed";
  if (target.type === "deposit" && decision === "approve") {
    updatedUser = {
      ...updatedUser,
      playWallet: Number((updatedUser.playWallet + target.amount).toFixed(2))
    };
  } else if (target.type === "withdraw" && decision === "reject") {
    updatedUser = {
      ...updatedUser,
      playWallet: Number((updatedUser.playWallet + target.amount).toFixed(2))
    };
  }
  const updatedTransactions = state.transactions.map(
    (t) => t.id === txId ? {
      ...t,
      status: nextStatus,
      adminNote: adminNote?.trim() || void 0
    } : t
  );
  return {
    ok: true,
    state: {
      ...state,
      user: updatedUser,
      transactions: updatedTransactions
    }
  };
}

// src/utils/telegramAuth.ts
import crypto from "crypto";
function normalizePhoneNumber(phone) {
  const cleaned = phone.trim().replace(/[^\d+]/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("00")) {
    return `+${cleaned.slice(2)}`;
  }
  return cleaned;
}
function formatTelegramDisplayName(user) {
  const full = [user.first_name, user.last_name].filter((p) => typeof p === "string" && p.trim().length > 0).join(" ").trim();
  if (full) return full;
  if (user.username && user.username.trim()) return user.username.trim();
  return "Player";
}
function verifyTelegramWebAppData(rawQueryString, botToken) {
  if (!rawQueryString || !botToken) return null;
  try {
    const params = new URLSearchParams(rawQueryString);
    const hash = params.get("hash");
    if (!hash) return null;
    const entries = [];
    const parsed = {};
    params.forEach((value, key) => {
      parsed[key] = value;
      if (key !== "hash") {
        entries.push([key, value]);
      }
    });
    entries.sort(([a], [b]) => a.localeCompare(b));
    const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");
    const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
    const computedHex = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
    const hashBuf = Buffer.from(hash, "utf-8");
    const compBuf = Buffer.from(computedHex, "utf-8");
    if (hashBuf.length !== compBuf.length || !crypto.timingSafeEqual(hashBuf, compBuf)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function extractVerifiedTelegramUser(initData, botToken) {
  const verified = verifyTelegramWebAppData(initData, botToken);
  if (!verified || !verified.user) return null;
  try {
    const u = JSON.parse(verified.user);
    if (!u || typeof u.id !== "number" && typeof u.id !== "string") {
      return null;
    }
    return {
      id: String(u.id),
      name: formatTelegramDisplayName(u),
      username: typeof u.username === "string" ? u.username : ""
    };
  } catch {
    return null;
  }
}
function extractVerifiedTelegramContact(contactResponse, botToken) {
  const verified = verifyTelegramWebAppData(contactResponse, botToken);
  if (!verified || !verified.contact) return null;
  try {
    const c = JSON.parse(verified.contact);
    if (!c || !c.user_id || !c.phone_number) return null;
    const phone = normalizePhoneNumber(c.phone_number);
    if (!phone) return null;
    return {
      userId: String(c.user_id),
      phone,
      name: formatTelegramDisplayName(c)
    };
  } catch {
    return null;
  }
}

// src/utils/telebirrVerifier.ts
function extractTelebirrTransactionId(rawInput) {
  if (typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(
    /transactioninfo\.ethiotelecom\.et\/receipt\/([A-Za-z0-9_-]{6,32})/i
  );
  if (urlMatch?.[1]) {
    return urlMatch[1].toUpperCase();
  }
  const smsPhraseMatch = trimmed.match(
    /(?:transaction\s*(?:number|id|no\.?|ref(?:erence)?)\s*(?:is|:|#)?\s*)([A-Za-z0-9_-]{6,32})/i
  );
  if (smsPhraseMatch?.[1]) {
    return smsPhraseMatch[1].toUpperCase();
  }
  if (/^[A-Za-z0-9_-]{6,32}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  const tokenMatches = trimmed.match(/\b(?=[A-Za-z0-9]{8,24}\b)(?=.*[A-Z])(?=.*\d)[A-Z0-9]+\b/g);
  if (tokenMatches?.[0]) {
    return tokenMatches[0].toUpperCase();
  }
  return null;
}
function matchAcceptedTelebirrAccount(rawAccount) {
  if (typeof rawAccount !== "string") return null;
  const cleaned = rawAccount.trim().replace(/\s+/g, "");
  if (!cleaned) return null;
  if (!cleaned.includes("*")) {
    const norm = normalizeEthiopianPhone(cleaned);
    for (const allowed of TELEBIRR_DEPOSIT_NUMBERS) {
      if (norm === allowed) return allowed;
    }
    return null;
  }
  const maskMatch = cleaned.match(/^\+?(\d{2,6})\*+(\d{2,6})$/);
  if (!maskMatch) return null;
  const [, prefix, suffix] = maskMatch;
  for (const allowed of TELEBIRR_DEPOSIT_NUMBERS) {
    const intl = `251${allowed.slice(1)}`;
    const matchesIntl = intl.startsWith(prefix) && intl.endsWith(suffix);
    const matchesLocal = allowed.startsWith(prefix) && allowed.endsWith(suffix);
    if (matchesIntl || matchesLocal) {
      return allowed;
    }
  }
  return null;
}
function decodeHtmlEntities(text) {
  return text.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");
}
function stripTags(raw) {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}
function parseAmountNumber(raw) {
  const cleaned = raw.replace(/,/g, "");
  const m = cleaned.match(/(\d+(?:\.\d{1,2})?)/);
  if (!m?.[1]) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}
function parseTelebirrReceipt(rawBody) {
  if (typeof rawBody !== "string" || !rawBody.trim()) return null;
  if (rawBody.trim().startsWith("{")) {
    try {
      const obj = JSON.parse(rawBody);
      const data = obj.data && typeof obj.data === "object" ? obj.data : obj;
      const name = String(data.creditedPartyName || "").trim();
      const account = String(data.creditedPartyAccount || data.creditedPartyAccountNo || "").trim();
      const status = String(data.transactionStatus || data.status || "").trim();
      const rawAmt = data.settledAmount ?? data.totalPaidAmount ?? data.amount;
      const amt = typeof rawAmt === "number" ? rawAmt : parseAmountNumber(String(rawAmt || ""));
      const inv = data.invoiceNo ? String(data.invoiceNo).trim() : null;
      if (name || account || status) {
        return {
          creditedPartyName: name,
          creditedPartyAccount: account,
          transactionStatus: status,
          settledAmount: amt,
          invoiceNo: inv
        };
      }
    } catch {
    }
  }
  const rowValues = [];
  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;
  while ((trMatch = trRegex.exec(rawBody)) !== null) {
    const cellRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    const cells = [];
    let cellMatch;
    while ((cellMatch = cellRegex.exec(trMatch[1])) !== null) {
      const txt = stripTags(cellMatch[1]);
      if (txt) cells.push(txt);
    }
    for (let i = 0; i < cells.length - 1; i++) {
      rowValues.push([cells[i].toLowerCase(), cells[i + 1]]);
    }
  }
  let creditedPartyName = "";
  let creditedPartyAccount = "";
  let transactionStatus = "";
  let settledAmount = null;
  let invoiceNo = null;
  for (const [label, value] of rowValues) {
    if (!creditedPartyName && (label.includes("credited party name") || label.includes("\u12E8\u1308\u1295\u12D8\u1265 \u1270\u1240\u1263\u12ED \u1235\u121D"))) {
      creditedPartyName = value;
    } else if (!creditedPartyAccount && (label.includes("credited party account") || label.includes("\u12E8\u1308\u1295\u12D8\u1265 \u1270\u1240\u1263\u12ED \u1202\u1233\u1265"))) {
      creditedPartyAccount = value;
    } else if (!transactionStatus && (label.includes("transaction status") || label.includes("\u12E8\u130D\u1265\u12ED\u1271 \u1201\u1294\u1273"))) {
      transactionStatus = value;
    } else if (settledAmount === null && (label.includes("settled amount") || label.includes("total paid amount") || label.includes("transferred amount") || label.includes("\u12E8\u1270\u12A8\u1348\u1208\u12CD"))) {
      settledAmount = parseAmountNumber(value);
    } else if (!invoiceNo && (label.includes("receipt no") || label.includes("invoice no"))) {
      invoiceNo = value;
    }
  }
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
    invoiceNo
  };
}
function verifyTelebirrReceiptData(params) {
  const normalizedTxId = params.txId.trim().toUpperCase();
  if (params.usedTxIds.has(normalizedTxId)) {
    return {
      ok: false,
      reason: "duplicate",
      error: "\u12ED\u1205 Transaction ID \u12A8\u12DA\u1205 \u1260\u134A\u1275 \u1270\u1320\u1245\u121F\u120D! (This Transaction ID has already been used.)"
    };
  }
  if (!params.scrapedData) {
    return {
      ok: false,
      reason: "unparseable",
      error: "\u1235\u1205\u1270\u1275\u1361 \u12E8\u1274\u120C\u1265\u122D \u12F0\u1228\u1230\u1299\u1295 \u121B\u1295\u1260\u1265 \u12A0\u120D\u1270\u127B\u1208\u121D\u1362 \u12A5\u1263\u12AD\u12CE \u1275\u12AD\u12AD\u1208\u129B Transaction ID \u12C8\u12ED\u121D SMS \u12EB\u1235\u1308\u1261\u1362"
    };
  }
  const receiptName = params.scrapedData.creditedPartyName.trim().replace(/\s+/g, " ").toUpperCase();
  const matchedAccount = matchAcceptedTelebirrAccount(
    params.scrapedData.creditedPartyAccount
  );
  const status = params.scrapedData.transactionStatus.trim();
  if (status.toLowerCase() !== "completed") {
    return {
      ok: false,
      reason: "uncompleted",
      error: "\u1235\u1205\u1270\u1275\u1361 \u12AD\u134D\u12EB\u12CD \u12A0\u120D\u1270\u1320\u1293\u1240\u1240\u121D! (Transaction status is not Completed.)"
    };
  }
  if (receiptName !== TELEBIRR_RECEIVER_FULL_NAME || !matchedAccount) {
    return {
      ok: false,
      reason: "mismatch",
      error: "\u1235\u1205\u1270\u1275\u1361 \u1265\u1229 \u12C8\u12F0 \u1275\u12AD\u12AD\u1208\u129B\u12CD \u12A0\u12AB\u12CD\u1295\u1275 \u12A0\u120D\u1308\u1263\u121D! (Receiver must be Makbel Maregu Mengstie on 0910961881.)"
    };
  }
  if (params.scrapedData.settledAmount !== null && params.scrapedData.settledAmount + 0.01 < params.expectedAmount) {
    return {
      ok: false,
      reason: "amount_mismatch",
      error: `\u1235\u1205\u1270\u1275\u1361 \u12F0\u1228\u1230\u1299 \u120B\u12ED \u12E8\u1270\u12A8\u1348\u1208\u12CD \u1218\u1320\u1295 (${params.scrapedData.settledAmount} Birr) \u12AB\u1235\u1308\u1261\u1275 \u1218\u1320\u1295 (${params.expectedAmount} Birr) \u12EB\u1295\u1233\u120D\u1362`
    };
  }
  const creditAmount = params.scrapedData.settledAmount !== null && params.scrapedData.settledAmount > 0 ? Number(params.scrapedData.settledAmount.toFixed(2)) : params.expectedAmount;
  return {
    ok: true,
    matchedAccount,
    creditAmount,
    receipt: params.scrapedData
  };
}

// src/utils/playerRegistry.ts
function canonicalTelegramPhone(rawPhone) {
  const cleaned = rawPhone.trim().replace(/[^\d+]/g, "");
  if (!cleaned) return "";
  if (isValidEthiopianPhone(cleaned)) {
    return normalizeEthiopianPhone(cleaned);
  }
  if (cleaned.startsWith("00")) {
    return `+${cleaned.slice(2)}`;
  }
  return cleaned;
}
function generateHeyBingoInviteCode(seed) {
  const cleanSeed = String(seed || "").trim();
  if (cleanSeed) {
    let hash = 2166136261;
    for (let i = 0; i < cleanSeed.length; i += 1) {
      hash ^= cleanSeed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const sixDigit = 1e5 + (hash >>> 0) % 9e5;
    return `Hey! Bingo ${sixDigit}`;
  }
  const randomSix = 1e5 + Math.floor(Math.random() * 9e5);
  return `Hey! Bingo ${randomSix}`;
}
function formatVerifiedInviteCode(name, phone) {
  const cleanPhone = canonicalTelegramPhone(phone || "").slice(0, 20);
  const rawName = String(name || "").trim().replace(/\s+/g, " ");
  if (!cleanPhone) {
    return generateHeyBingoInviteCode(rawName || void 0);
  }
  if (!rawName || rawName === "Player") {
    return cleanPhone.slice(0, 64);
  }
  const suffix = ` - ${cleanPhone}`;
  const maxNameLen = Math.max(1, 64 - suffix.length);
  return `${rawName.slice(0, maxNameLen).trim()}${suffix}`.slice(0, 64);
}
function resolvePlayerInviteCode(player) {
  const canonicalPhone = player.phone ? canonicalTelegramPhone(player.phone) : "";
  if (player.phoneVerified && canonicalPhone) {
    return formatVerifiedInviteCode(player.name || "Player", canonicalPhone);
  }
  const existing = String(player.inviteCode || "").trim();
  if (/^Hey! Bingo \d{6}$/.test(existing)) {
    return existing;
  }
  return generateHeyBingoInviteCode(player.id || player.name || void 0);
}
function mergeSinglePlayer(local, remote) {
  if (!local) return remote;
  if (!remote) return local;
  const localPhone = local.phone ? canonicalTelegramPhone(local.phone) : "";
  const remotePhone = remote.phone ? canonicalTelegramPhone(remote.phone) : "";
  const localVerified = Boolean(local.phoneVerified && localPhone);
  const remoteVerified = Boolean(remote.phoneVerified && remotePhone);
  let chosenPhone = localPhone || remotePhone;
  let chosenPhoneSharedAt = local.phoneSharedAt || remote.phoneSharedAt;
  let chosenPhoneSharedAtMs = local.phoneSharedAtMs ?? remote.phoneSharedAtMs;
  if (remoteVerified && !localVerified) {
    chosenPhone = remotePhone;
    chosenPhoneSharedAt = remote.phoneSharedAt || local.phoneSharedAt;
    chosenPhoneSharedAtMs = remote.phoneSharedAtMs ?? local.phoneSharedAtMs;
  } else if (remoteVerified && localVerified && (remote.phoneSharedAtMs ?? 0) > 0 && ((local.phoneSharedAtMs ?? 0) === 0 || (remote.phoneSharedAtMs ?? 0) < (local.phoneSharedAtMs ?? 0))) {
    chosenPhone = remotePhone;
    chosenPhoneSharedAt = remote.phoneSharedAt || local.phoneSharedAt;
    chosenPhoneSharedAtMs = remote.phoneSharedAtMs;
  }
  const chosenVerified = Boolean(localVerified || remoteVerified);
  const localRegMs = local.registeredAtMs ?? 0;
  const remoteRegMs = remote.registeredAtMs ?? 0;
  const useRemoteTimestamp = remoteRegMs > 0 && (localRegMs === 0 || remoteRegMs < localRegMs);
  const mergedName = local.name && local.name !== "Player" ? local.name : remote.name || local.name || "Player";
  const mergedUsername = local.username || remote.username || `tg_${local.id}`;
  const candidateInvite = local.inviteCode && !local.inviteCode.startsWith("ref_") ? local.inviteCode : remote.inviteCode || local.inviteCode;
  const resolvedInviteCode = resolvePlayerInviteCode({
    id: local.id || remote.id,
    name: mergedName,
    phone: chosenPhone,
    phoneVerified: chosenVerified,
    inviteCode: candidateInvite
  });
  return {
    ...remote,
    ...local,
    name: mergedName,
    username: mergedUsername,
    avatar: mergedName.charAt(0).toUpperCase() || local.avatar || remote.avatar || "S",
    inviteCode: resolvedInviteCode,
    ...chosenPhone ? { phone: chosenPhone } : {},
    phoneVerified: chosenVerified,
    registeredAt: useRemoteTimestamp ? remote.registeredAt || local.registeredAt : local.registeredAt || remote.registeredAt,
    ...localRegMs || remoteRegMs ? {
      registeredAtMs: localRegMs && remoteRegMs ? Math.min(localRegMs, remoteRegMs) : localRegMs || remoteRegMs
    } : {},
    ...chosenPhoneSharedAt ? { phoneSharedAt: chosenPhoneSharedAt } : {},
    ...chosenPhoneSharedAtMs ? { phoneSharedAtMs: chosenPhoneSharedAtMs } : {},
    botStarted: Boolean(local.botStarted || remote.botStarted),
    ...local.botStartedAt || remote.botStartedAt ? { botStartedAt: local.botStartedAt || remote.botStartedAt } : {},
    mainWallet: Math.max(local.mainWallet || 0, remote.mainWallet || 0),
    friendsJoined: Math.max(local.friendsJoined || 0, remote.friendsJoined || 0),
    earnedFromRefs: Math.max(local.earnedFromRefs || 0, remote.earnedFromRefs || 0),
    updatedAtMs: Math.max(local.updatedAtMs ?? 0, remote.updatedAtMs ?? 0) || void 0,
    playWallet: (remote.updatedAtMs ?? remote.phoneSharedAtMs ?? remote.registeredAtMs ?? 0) > (local.updatedAtMs ?? local.phoneSharedAtMs ?? local.registeredAtMs ?? 0) ? remote.playWallet : local.playWallet
  };
}
function mergeRegisteredPlayers(localPlayers = {}, remotePlayers = {}) {
  const keys = /* @__PURE__ */ new Set([
    ...Object.keys(localPlayers || {}),
    ...Object.keys(remotePlayers || {})
  ]);
  const result = {};
  for (const key of keys) {
    const merged = mergeSinglePlayer(localPlayers[key], remotePlayers[key]);
    if (merged && merged.id) {
      result[key] = merged;
    }
  }
  return result;
}
function sortRegisteredPlayers(players) {
  return [...players].sort((a, b) => {
    if (Boolean(a.phoneVerified) !== Boolean(b.phoneVerified)) {
      return a.phoneVerified ? -1 : 1;
    }
    const timeA = a.phoneSharedAtMs || a.registeredAtMs || 0;
    const timeB = b.phoneSharedAtMs || b.registeredAtMs || 0;
    if (timeA !== timeB) {
      return timeB - timeA;
    }
    return (b.phoneSharedAt || b.registeredAt || "").localeCompare(
      a.phoneSharedAt || a.registeredAt || ""
    );
  });
}

// src/utils/botFlow.ts
var DEFAULT_TELEGRAM_BOT_USERNAME = "heybingo_bot";
function toTelegramStartToken(inviteCode, playerId) {
  const cleanCode = String(inviteCode || "").trim();
  if (/^(?:ref|hb)_[A-Za-z0-9_-]{1,60}$/.test(cleanCode)) {
    return cleanCode;
  }
  const heyBingoMatch = /^Hey!\s*Bingo\s+(\d{6})$/i.exec(cleanCode);
  if (heyBingoMatch) {
    return `hb_${heyBingoMatch[1]}`;
  }
  const cleanId = String(playerId || "").trim().replace(/[^A-Za-z0-9_-]/g, "");
  if (cleanId) {
    return `hb_${cleanId}`.slice(0, 60);
  }
  const phoneDigitsMatch = /(\d{9,15})$/.exec(cleanCode.replace(/\s+/g, ""));
  if (phoneDigitsMatch) {
    return `hb_${phoneDigitsMatch[1]}`;
  }
  const fallbackSlug = cleanCode.replace(/[^A-Za-z0-9_-]/g, "_").replace(/_+/g, "_").slice(0, 56);
  return fallbackSlug ? `hb_${fallbackSlug}` : "";
}
function buildTelegramInviteLink(inviteCode, botUsername, playerId) {
  const cleanBot = (botUsername || DEFAULT_TELEGRAM_BOT_USERNAME).replace(/^@/, "").trim() || DEFAULT_TELEGRAM_BOT_USERNAME;
  const startToken = toTelegramStartToken(inviteCode, playerId);
  return startToken ? `https://t.me/${cleanBot}?start=${encodeURIComponent(startToken)}` : `https://t.me/${cleanBot}`;
}
function buildTelegramShareUrl(inviteLink, shareText = "\u{1F3B2} Hey! Bingo (\u1204\u12ED \u1262\u1295\u130E)\u1295 \u12ED\u1240\u120B\u1240\u1209 \u12A5\u1293 \u1260\u1265\u122D \u12ED\u132B\u12C8\u1271! \u{1F381} 10 \u1265\u122D \u12E8\u12A5\u1295\u12B3\u1295 \u12F0\u1205\u1293 \u1218\u1321 \u1266\u1290\u1235 \u12ED\u1320\u1265\u1245\u12CE\u1273\u120D!") {
  const params = new URLSearchParams({
    url: inviteLink,
    text: shareText
  });
  return `https://t.me/share/url?${params.toString()}`;
}
function detectBotMenuCommand(rawText) {
  const trimmed = rawText.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("/start")) {
    const parts = trimmed.split(/\s+/);
    const maybeRef = parts[1]?.trim();
    return {
      action: "start",
      ...maybeRef && /^(?:ref|hb)_[A-Za-z0-9_-]{1,60}$/.test(maybeRef) ? { referralCode: maybeRef } : {}
    };
  }
  if (lower.startsWith("/play") || trimmed.includes("\u12ED\u132B\u12C8\u1271") || lower.includes("\u1270\u132B\u12C8\u1275")) {
    return { action: "play" };
  }
  if (lower.startsWith("/register") || trimmed.includes("\u12ED\u1218\u12DD\u1308\u1261") || lower.includes("\u1218\u1218\u12DD\u1308\u1262\u12EB") || lower.includes("register")) {
    return { action: "register" };
  }
  if (lower.startsWith("/balance") || trimmed.includes("\u1240\u122A \u1202\u1233\u1265") || lower.includes("balance")) {
    return { action: "balance" };
  }
  if (lower.startsWith("/profile") || trimmed.includes("\u1355\u122E\u134B\u12ED\u120D") || lower.includes("profile")) {
    return { action: "profile" };
  }
  if (lower.startsWith("/deposit") || trimmed.includes("\u1308\u1262 \u1208\u121B\u12F5\u1228\u130D") || lower.includes("\u1308\u1262") || lower.includes("deposit")) {
    return { action: "deposit" };
  }
  if (lower.startsWith("/withdraw") || trimmed.includes("\u12C8\u132A \u1208\u121B\u12F5\u1228\u130D") || trimmed.includes("\u12CD\u132A \u1208\u121B\u12F5\u1228\u130D") || lower.includes("\u12CD\u132A") || lower.includes("\u12C8\u132A") || lower.includes("withdraw")) {
    return { action: "withdraw" };
  }
  if (lower.startsWith("/rules") || trimmed.includes("\u12E8\u121B\u1238\u1290\u134A\u12EB \u1205\u130E\u127D") || trimmed.includes("\u12E8\u121B\u1238\u1290\u134A\u12EB \u12CB\u1295\u132B") || trimmed.includes("\u1205\u130E\u127D") || lower.includes("rules")) {
    return { action: "rules" };
  }
  if (lower.startsWith("/transactions") || trimmed.includes("\u130D\u1265\u12ED\u1276\u127D") || lower.includes("transactions") || lower.includes("history")) {
    return { action: "transactions" };
  }
  if (lower.startsWith("/invite") || trimmed.includes("\u1208\u1313\u12F0\u129B \u1208\u1218\u120B\u12AD") || trimmed.includes("\u1313\u12F0\u129B\u1295 \u1208\u1218\u120B\u12AD") || trimmed.includes("\u130B\u1265\u12DD") || lower.includes("invite") || lower.includes("\u122A\u1348\u122B\u120D")) {
    return { action: "invite" };
  }
  if (lower.startsWith("/support") || lower.startsWith("/help") || trimmed.includes("\u12A5\u122D\u12F3\u1273") || trimmed.includes("\u12F5\u130B\u134D") || lower.includes("help") || lower.includes("support")) {
    return { action: "support" };
  }
  return { action: null };
}
function collectUsedDepositTxIds(usedDepositTxIds = [], transactions = []) {
  const used = /* @__PURE__ */ new Set();
  for (const rawId of usedDepositTxIds) {
    const normalized = String(rawId || "").trim().toUpperCase();
    if (normalized) used.add(normalized);
  }
  for (const tx of transactions) {
    if (tx.type === "deposit" && tx.status !== "failed") {
      const extracted = extractTelebirrTransactionId(tx.screenshotUrl || "");
      if (extracted) used.add(extracted);
    }
  }
  return used;
}
function mergeSharedLedger(localTransactions = [], localUsedIds = [], remoteTransactions = [], remoteUsedIds = []) {
  const txMap = /* @__PURE__ */ new Map();
  for (const tx of [...remoteTransactions, ...localTransactions]) {
    if (!tx || typeof tx.id !== "string" || !tx.id) continue;
    const prev = txMap.get(tx.id);
    if (!prev) {
      txMap.set(tx.id, tx);
    } else if (prev.status === "pending" && tx.status !== "pending") {
      txMap.set(tx.id, tx);
    }
  }
  const orderedIds = [];
  const seen = /* @__PURE__ */ new Set();
  for (const tx of [...localTransactions, ...remoteTransactions]) {
    if (tx && typeof tx.id === "string" && tx.id && !seen.has(tx.id)) {
      seen.add(tx.id);
      orderedIds.push(tx.id);
    }
  }
  const mergedTransactions = orderedIds.map((id) => txMap.get(id)).filter((tx) => Boolean(tx)).slice(0, 500);
  const usedSet = collectUsedDepositTxIds(
    [...localUsedIds, ...remoteUsedIds],
    mergedTransactions
  );
  const mergedUsedIds = Array.from(usedSet).slice(0, 5e3);
  const changed = mergedTransactions.length !== localTransactions.length || mergedUsedIds.length !== localUsedIds.length || mergedTransactions.some((t, i) => localTransactions[i]?.id !== t.id || localTransactions[i]?.status !== t.status);
  return {
    transactions: mergedTransactions,
    usedDepositTxIds: mergedUsedIds,
    changed
  };
}
function parseWithdrawAccountToken(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.includes("cbe")) {
    const digits2 = trimmed.replace(/\D/g, "");
    if (digits2.length >= 10 && digits2.length <= 20) {
      return { method: "CBE", accountNumber: digits2 };
    }
    return null;
  }
  if (isValidEthiopianPhone(trimmed)) {
    return {
      method: "Telebirr",
      accountNumber: normalizeEthiopianPhone(trimmed)
    };
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length >= 11 && digits.length <= 20 && !isValidEthiopianPhone(digits)) {
    return { method: "CBE", accountNumber: digits };
  }
  return null;
}
function parseBotWithdrawMessage(raw) {
  const trimmed = raw.trim();
  const tokens = trimmed.split(/\s+/);
  const firstNum = Number(tokens[0]);
  if (tokens.length === 1) {
    const accOnly2 = parseWithdrawAccountToken(trimmed);
    if (accOnly2) {
      return { method: accOnly2.method, accountNumber: accOnly2.accountNumber };
    }
    if (Number.isFinite(firstNum) && firstNum > 0) {
      return { amount: firstNum };
    }
    return {};
  }
  if (Number.isFinite(firstNum) && firstNum > 0 && tokens.length >= 2) {
    const rest = tokens.slice(1).join(" ");
    const acc = parseWithdrawAccountToken(rest);
    return acc ? { amount: firstNum, method: acc.method, accountNumber: acc.accountNumber } : { amount: firstNum };
  }
  const accOnly = parseWithdrawAccountToken(trimmed);
  if (accOnly) {
    return { method: accOnly.method, accountNumber: accOnly.accountNumber };
  }
  return {};
}
function escapeTelegramMarkdown(val) {
  return String(val ?? "").replace(/([_*`\[])/g, "\\$1");
}
function buildBotProfileReply(player, mode) {
  const displayUsername = player.username && !player.username.startsWith("tg_") ? `@${escapeTelegramMarkdown(player.username)}` : "\u12E8\u1208\u121D";
  const verified = Boolean(player.phoneVerified && player.phone);
  if (!verified) {
    if (mode === "register") {
      return `\u{1F4C4} *\u1235\u120D\u12AD \u1218\u1218\u12DD\u1308\u1262\u12EB (Register)*

\u12A5\u1263\u12AD\u12CE \u1235\u120D\u12AD \u1241\u1325\u122D\u12CE\u1295 \u12A0\u120B\u130B\u1229\u121D\u1364 \u1208\u1218\u1218\u12DD\u1308\u1265 \u12A5\u1293 \u12E810 \u1265\u122D \u12E8\u12A5\u1295\u12B3\u1295 \u12F0\u1205\u1293 \u1218\u1321 \u1266\u1290\u1235 \u1208\u121B\u130D\u1298\u1275 \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 \xAB\u{1F4F1} \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229 (Share Phone)\xBB \u12A0\u12DD\u122B\u122D \u12ED\u132B\u1291\u1362`;
    }
    return `\u{1F464} *\u12E8\u12A5\u122D\u1235\u12CE \u1355\u122E\u134B\u12ED\u120D (Profile)*

\u{1F4DB} *\u1235\u121D:* ${escapeTelegramMarkdown(player.name)}
\u{1F516} *Username:* ${displayUsername}
\u{1F4F1} *\u1235\u120D\u12AD \u1241\u1325\u122D:* \u274C \u12A0\u120D\u1270\u1218\u12D8\u1308\u1260\u121D

\u12A5\u1263\u12AD\u12CE \u1218\u1300\u1218\u122A\u12EB \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 \xAB\u{1F4F1} \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229 (Share Phone)\xBB \u12A0\u12DD\u122B\u122D \u1260\u1218\u132B\u1295 \u1235\u120D\u12AD \u1241\u1325\u122D\u12CE\u1295 \u12EB\u130B\u1229\u1362`;
  }
  if (mode === "register") {
    return `\u2705 *\u1260\u124B\u121A\u1290\u1275 \u1270\u1218\u12DD\u130D\u1267\u120D!*

\u{1F4DB} *\u1235\u121D:* ${escapeTelegramMarkdown(player.name)}
\u{1F516} *Username:* ${displayUsername}
\u{1F4F1} *\u1235\u120D\u12AD \u1241\u1325\u122D:* ${escapeTelegramMarkdown(player.phone)}
\u{1F194} *Telegram ID:* \`${player.id}\``;
  }
  return `\u{1F464} *\u12E8\u12A5\u122D\u1235\u12CE \u1219\u1209 \u1355\u122E\u134B\u12ED\u120D (Profile)*
\u{1F4DB} *\u1235\u121D:* ${escapeTelegramMarkdown(player.name)}
\u{1F516} *Username:* ${displayUsername}
\u{1F4F1} *\u1235\u120D\u12AD \u1241\u1325\u122D:* ${escapeTelegramMarkdown(player.phone)} (\u2705 \u12E8\u1270\u1228\u130B\u1308\u1320)
\u{1F194} *Telegram ID:* \`${player.id}\`
\u{1F3B2} *Play Wallet:* ${player.playWallet} Birr
\u{1F4B5} *Main Wallet:* ${player.mainWallet} Birr
\u{1F465} *\u12E8\u1270\u130B\u1260\u12D9 \u1313\u12F0\u129E\u127D:* ${player.friendsJoined} (\u12E8\u1270\u1308\u1298: ${player.earnedFromRefs} Birr)`;
}

// src/utils/firestoreRest.ts
import crypto2 from "crypto";

// firebase-applet-config.json
var firebase_applet_config_default = {
  projectId: "gen-lang-client-0609429581",
  appId: "1:917378066619:web:042cf338b1550c467e619e",
  apiKey: "AIzaSyAXos6685LHqFlZYCUS0pk5L3y8w48_qK0",
  authDomain: "gen-lang-client-0609429581.firebaseapp.com",
  firestoreDatabaseId: "ai-studio-shegabingo-66b95d6b-a89b-4296-b5c3-e3489e5a2df7",
  storageBucket: "gen-lang-client-0609429581.firebasestorage.app",
  messagingSenderId: "917378066619",
  measurementId: "",
  oAuthClientId: "917378066619-4s7p0qk5fb4vq1ts5sjr53nb7j0jb9ri.apps.googleusercontent.com",
  recaptchaSiteKey: ""
};

// src/utils/firestoreRest.ts
var VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
var VALID_PLAYER_ID_RE = /^[a-zA-Z0-9_:-]+$/;
var VALID_PHONE_RE = /^(\+?251|0)?[79]\d{8}$|^\+[1-9]\d{6,14}$|^$/;
var cachedServiceToken = null;
function parseServiceAccount() {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.client_email === "string" && parsed.client_email && typeof parsed.private_key === "string" && parsed.private_key) {
      return {
        client_email: parsed.client_email,
        private_key: parsed.private_key.replace(/\\n/g, "\n"),
        token_uri: typeof parsed.token_uri === "string" && parsed.token_uri ? parsed.token_uri : "https://oauth2.googleapis.com/token"
      };
    }
  } catch {
  }
  return null;
}
function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function getFirestoreAccessToken() {
  if (process.env.NODE_ENV === "test" && process.env.ENABLE_REMOTE_IN_TEST !== "1") {
    return null;
  }
  const now = Date.now();
  if (cachedServiceToken && cachedServiceToken.expiresAt > now + 3e4) {
    return cachedServiceToken.token;
  }
  const sa = parseServiceAccount();
  if (!sa) return null;
  try {
    const iat = Math.floor(now / 1e3);
    const exp = iat + 3600;
    const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
    const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = base64UrlEncode(
      JSON.stringify({
        iss: sa.client_email,
        sub: sa.client_email,
        aud: tokenUri,
        scope: "https://www.googleapis.com/auth/datastore",
        iat,
        exp
      })
    );
    const unsigned = `${header}.${payload}`;
    const signer = crypto2.createSign("RSA-SHA256");
    signer.update(unsigned);
    const signature = base64UrlEncode(signer.sign(sa.private_key));
    const assertion = `${unsigned}.${signature}`;
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    });
    const res = await fetch(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(4e3)
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.access_token) return null;
    cachedServiceToken = {
      token: data.access_token,
      expiresAt: now + Math.max(60, Number(data.expires_in || 3600)) * 1e3
    };
    return cachedServiceToken.token;
  } catch {
    return null;
  }
}
function sanitizeDocId(raw, fallbackPrefix = "id") {
  const cleaned = String(raw || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 110);
  if (!cleaned || !VALID_ID_RE.test(cleaned)) {
    return `${fallbackPrefix}_${Date.now()}`;
  }
  return cleaned;
}
function clampStr(val, maxLen, fallback = "") {
  const s = typeof val === "string" ? val.trim() : fallback;
  return s.slice(0, maxLen);
}
function clampNum(val, fallback = 0) {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(1e7, Number(n.toFixed(2)));
}
function clampPhone(val) {
  if (typeof val !== "string" || !val.trim()) return "";
  const canonical = canonicalTelegramPhone(val).slice(0, 20);
  return VALID_PHONE_RE.test(canonical) ? canonical : "";
}
function getFirestoreBaseUrl() {
  const proj = firebase_applet_config_default.projectId;
  const db = firebase_applet_config_default.firestoreDatabaseId || "(default)";
  return `https://firestore.googleapis.com/v1/projects/${proj}/databases/${db}/documents`;
}
function getApiKey() {
  return firebase_applet_config_default.apiKey || "";
}
function getSafeServerNowIso(nowMs = Date.now()) {
  return new Date(nowMs - 3e3).toISOString();
}
async function readRegisteredPlayerDoc(playerKey, accessToken) {
  const token = accessToken === void 0 ? await getFirestoreAccessToken() : accessToken;
  if (!token) return null;
  try {
    const url = `${getFirestoreBaseUrl()}/registered_players/${playerKey}?key=${getApiKey()}`;
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`
      },
      signal: AbortSignal.timeout(3e3)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
async function fetchBotPlayerFromFirestore(playerId) {
  if (!playerId) return null;
  const accessToken = await getFirestoreAccessToken();
  if (!accessToken) return null;
  const playerKey = sanitizeDocId(playerId, "pl");
  const doc = await readRegisteredPlayerDoc(playerKey, accessToken);
  const f = doc?.fields;
  if (!f || !f.name?.stringValue) return null;
  const phone = clampPhone(f.phone?.stringValue);
  const phoneVerified = Boolean(f.phoneVerified?.booleanValue && phone);
  const playWallet = clampNum(f.playWallet?.doubleValue ?? f.playWallet?.integerValue, 0);
  const mainWallet = clampNum(f.mainWallet?.doubleValue ?? f.mainWallet?.integerValue, 0);
  const friendsJoined = Math.max(
    0,
    Math.floor(clampNum(f.friendsJoined?.integerValue ?? f.friendsJoined?.doubleValue, 0))
  );
  const earnedFromRefs = clampNum(
    f.earnedFromRefs?.doubleValue ?? f.earnedFromRefs?.integerValue,
    0
  );
  const updatedMs = f.updatedAt?.timestampValue ? Date.parse(f.updatedAt.timestampValue) : Date.now();
  return {
    id: f.playerId?.stringValue || playerId,
    name: f.name.stringValue,
    username: f.username?.stringValue || "",
    ...phone ? { phone } : {},
    phoneVerified,
    ...f.phoneSharedAt?.stringValue ? { phoneSharedAt: f.phoneSharedAt.stringValue } : {},
    playWallet,
    mainWallet,
    friendsJoined,
    earnedFromRefs,
    ...f.botStarted?.booleanValue ? { botStarted: true } : {},
    ...f.registeredAt?.stringValue ? { registeredAt: f.registeredAt.stringValue } : {},
    avatar: f.avatar?.stringValue || f.name.stringValue.charAt(0).toUpperCase() || "P",
    inviteCode: resolvePlayerInviteCode({
      id: f.playerId?.stringValue || playerId,
      name: f.name.stringValue,
      phone,
      phoneVerified,
      inviteCode: f.inviteCode?.stringValue
    }),
    updatedAtMs: Number.isFinite(updatedMs) ? updatedMs : Date.now()
  };
}
async function syncBotPlayerToFirestore(player) {
  try {
    const accessToken = await getFirestoreAccessToken();
    if (!accessToken) {
      return { ok: false, error: "FIREBASE_SERVICE_ACCOUNT_JSON not configured." };
    }
    const rawId = player.id || player.name || "player";
    const playerKey = sanitizeDocId(rawId, "pl");
    const pid = VALID_PLAYER_ID_RE.test(rawId) ? rawId : playerKey;
    const existingDoc = await readRegisteredPlayerDoc(playerKey, accessToken);
    const existingFields = existingDoc?.fields;
    const existingCreatedAt = existingFields?.createdAt?.timestampValue;
    const existingVerifiedPhone = existingFields?.phoneVerified?.booleanValue && existingFields?.phone?.stringValue ? clampPhone(existingFields.phone.stringValue) : "";
    const name = clampStr(player.name, 120, "Player") || "Player";
    const username = clampStr(player.username, 80);
    const incomingPhone = clampPhone(player.phone);
    const phone = existingVerifiedPhone || incomingPhone;
    const phoneVerified = Boolean(
      existingVerifiedPhone && existingFields?.phoneVerified?.booleanValue || player.phoneVerified && phone
    );
    const phoneSharedAt = clampStr(
      player.phoneSharedAt || existingFields?.phoneSharedAt?.stringValue,
      64
    );
    const playWallet = clampNum(player.playWallet, 0);
    const mainWallet = clampNum(player.mainWallet, 0);
    const friendsJoined = Math.max(0, Math.floor(clampNum(player.friendsJoined, 0)));
    const earnedFromRefs = clampNum(player.earnedFromRefs, 0);
    const botStarted = Boolean(player.botStarted || existingFields?.botStarted?.booleanValue);
    const registeredAt = clampStr(
      player.registeredAt || existingFields?.registeredAt?.stringValue,
      64,
      (/* @__PURE__ */ new Date()).toISOString()
    );
    const avatar = clampStr(player.avatar || name.charAt(0), 16, "P");
    const inviteCode = clampStr(
      resolvePlayerInviteCode({
        id: pid,
        name,
        phone,
        phoneVerified,
        inviteCode: player.inviteCode || existingFields?.inviteCode?.stringValue
      }),
      64
    );
    if (existingFields) {
      const prevPlay = clampNum(
        existingFields.playWallet?.doubleValue ?? existingFields.playWallet?.integerValue,
        0
      );
      const prevMain = clampNum(
        existingFields.mainWallet?.doubleValue ?? existingFields.mainWallet?.integerValue,
        0
      );
      const prevFriends = Math.max(
        0,
        Math.floor(
          clampNum(
            existingFields.friendsJoined?.integerValue ?? existingFields.friendsJoined?.doubleValue,
            0
          )
        )
      );
      const prevEarned = clampNum(
        existingFields.earnedFromRefs?.doubleValue ?? existingFields.earnedFromRefs?.integerValue,
        0
      );
      const unchanged = (existingFields.playerId?.stringValue || "") === pid && (existingFields.name?.stringValue || "") === name && (existingFields.username?.stringValue || "") === username && clampPhone(existingFields.phone?.stringValue) === phone && Boolean(existingFields.phoneVerified?.booleanValue) === phoneVerified && prevPlay === playWallet && prevMain === mainWallet && prevFriends === friendsJoined && prevEarned === earnedFromRefs && Boolean(existingFields.botStarted?.booleanValue) === botStarted && clampStr(existingFields.inviteCode?.stringValue, 64) === inviteCode;
      if (unchanged) {
        return { ok: true };
      }
    }
    const safeNowIso = getSafeServerNowIso();
    const fields = {
      playerId: { stringValue: pid },
      name: { stringValue: name },
      phoneVerified: { booleanValue: phoneVerified },
      playWallet: { doubleValue: playWallet },
      mainWallet: { doubleValue: mainWallet },
      createdAt: { timestampValue: existingCreatedAt || safeNowIso },
      updatedAt: { timestampValue: safeNowIso }
    };
    if (username) fields.username = { stringValue: username };
    if (phone) fields.phone = { stringValue: phone };
    if (phoneSharedAt) fields.phoneSharedAt = { stringValue: phoneSharedAt };
    if (friendsJoined > 0) fields.friendsJoined = { integerValue: String(friendsJoined) };
    if (earnedFromRefs > 0) fields.earnedFromRefs = { doubleValue: earnedFromRefs };
    if (botStarted) fields.botStarted = { booleanValue: true };
    if (registeredAt) fields.registeredAt = { stringValue: registeredAt };
    if (avatar) fields.avatar = { stringValue: avatar };
    if (inviteCode) fields.inviteCode = { stringValue: inviteCode };
    const url = `${getFirestoreBaseUrl()}/registered_players/${playerKey}?key=${getApiKey()}`;
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(4e3)
    });
    if (!res.ok) {
      const err = await res.text();
      return { ok: false, error: err };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
async function syncBotTransactionToFirestore(tx) {
  try {
    const accessToken = await getFirestoreAccessToken();
    if (!accessToken) {
      return { ok: false, error: "FIREBASE_SERVICE_ACCOUNT_JSON not configured." };
    }
    const rawId = tx.id || `tx_${Date.now()}`;
    const cleanTxId = sanitizeDocId(rawId, "tx");
    const cleanUid = sanitizeDocId(tx.userId || "bot_player", "u");
    const safeNowIso = getSafeServerNowIso();
    const allowedTypes = [
      "deposit",
      "withdraw",
      "win",
      "stake",
      "bet",
      "bonus",
      "transfer_in",
      "transfer_out"
    ];
    const txType = allowedTypes.includes(tx.type) ? tx.type : "bonus";
    const status = ["pending", "success", "failed"].includes(tx.status) ? tx.status : "pending";
    const fields = {
      txId: { stringValue: cleanTxId },
      uid: { stringValue: cleanUid },
      type: { stringValue: txType },
      amount: { doubleValue: clampNum(tx.amount, 0) },
      status: { stringValue: status },
      timestamp: { stringValue: clampStr(tx.timestamp, 64, safeNowIso) },
      createdAt: { timestampValue: safeNowIso },
      updatedAt: { timestampValue: safeNowIso }
    };
    if (tx.userId) fields.userId = { stringValue: clampStr(tx.userId, 128) };
    if (tx.userName) fields.userName = { stringValue: clampStr(tx.userName, 120) };
    const phone = clampPhone(tx.userPhone);
    if (phone) fields.userPhone = { stringValue: phone };
    if (tx.method) fields.method = { stringValue: clampStr(tx.method, 80) };
    if (tx.accountNumber) fields.accountNumber = { stringValue: clampStr(tx.accountNumber, 120) };
    const url = `${getFirestoreBaseUrl()}/transactions?documentId=${encodeURIComponent(cleanTxId)}&key=${getApiKey()}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(4e3)
    });
    if (res.status === 409) {
      return { ok: true };
    }
    if (!res.ok) {
      const err = await res.text();
      if (err.includes("ALREADY_EXISTS")) {
        return { ok: true };
      }
      return { ok: false, error: err };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
async function syncStoreToFirestore(players, transactions = [], options) {
  const maxPlayers = options?.maxPlayers ?? 12;
  const maxTransactions = options?.maxTransactions ?? 12;
  const playerList = Object.values(players || {}).filter((pl) => Boolean(pl?.name || pl?.phone)).sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0)).slice(0, maxPlayers);
  const txList = (transactions || []).filter((tx) => Boolean(tx?.id)).slice(0, maxTransactions);
  const [playerResults, txResults] = await Promise.all([
    Promise.all(playerList.map((pl) => syncBotPlayerToFirestore(pl))),
    Promise.all(txList.map((tx) => syncBotTransactionToFirestore(tx)))
  ]);
  return {
    syncedPlayers: playerResults.filter((r) => r.ok).length,
    syncedTransactions: txResults.filter((r) => r.ok).length
  };
}

// serverApp.ts
var IS_VERCEL = process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
var BASE_DIR = process.cwd();
function getDataDir() {
  const override = (process.env.SHEGA_DATA_DIR || "").trim();
  if (override) return path.resolve(override);
  return IS_VERCEL ? path.join(os.tmpdir(), "shega-bingo-data") : path.resolve(BASE_DIR, ".data");
}
function getStorePath() {
  return path.resolve(getDataDir(), "store.json");
}
function getTelegramBotToken() {
  return (process.env.TELEGRAM_BOT_TOKEN || "").trim();
}
var cachedBotUsername = null;
async function resolveTelegramBotUsername(botToken) {
  const fallback = (process.env.TELEGRAM_BOT_USERNAME || "").replace(/^@/, "").trim() || DEFAULT_TELEGRAM_BOT_USERNAME;
  if (!botToken || process.env.NODE_ENV === "test") {
    return cachedBotUsername?.username || fallback;
  }
  const now = Date.now();
  if (cachedBotUsername && cachedBotUsername.token === botToken && cachedBotUsername.expiresAt > now) {
    return cachedBotUsername.username;
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, {
      signal: AbortSignal.timeout(1200)
    });
    if (res.ok) {
      const data = await res.json();
      const resolved = (data.result?.username || "").replace(/^@/, "").trim();
      if (data.ok && resolved) {
        cachedBotUsername = {
          token: botToken,
          username: resolved,
          expiresAt: now + 10 * 60 * 1e3
        };
        return resolved;
      }
    }
  } catch {
  }
  return cachedBotUsername?.username || fallback;
}
var RUNTIME_RANDOM_SECRET = crypto3.randomBytes(32).toString("hex");
function getSessionSecret() {
  const envSecret = (process.env.SESSION_SECRET || "").trim();
  if (envSecret) return envSecret;
  const botToken = getTelegramBotToken();
  if (botToken) {
    return crypto3.createHash("sha256").update(`shega-session-v1:${botToken}`).digest("hex");
  }
  return RUNTIME_RANDOM_SECRET;
}
function getAlignedRoomStart(now) {
  const cycleMs = 3e4;
  const boundary = Math.floor(now / cycleMs) * cycleMs;
  const remainingMs = boundary + cycleMs - now;
  return remainingMs >= 5e3 ? boundary : boundary + cycleMs;
}
function createInitialRooms(now = Date.now()) {
  const startAt = getAlignedRoomStart(now);
  return {
    "room-10": createInitialSharedRoom({
      id: "room-10",
      name: "Stake 10 Birr",
      stake: 10,
      roundNumber: 0,
      now: startAt
    }),
    "room-20": createInitialSharedRoom({
      id: "room-20",
      name: "Stake 20 Birr",
      stake: 20,
      roundNumber: 0,
      now: startAt
    })
  };
}
function createInitialStore() {
  return {
    ownerSeeded: true,
    user: {
      id: "251910961881",
      name: "MAKBEL",
      username: "makbel",
      phone: OWNER_PHONE,
      phoneVerified: true,
      mainWallet: 0,
      playWallet: 500,
      friendsJoined: 1,
      earnedFromRefs: 5,
      inviteCode: formatVerifiedInviteCode("MAKBEL", OWNER_PHONE),
      avatar: "M"
    },
    leaderboard: [],
    usedDepositTxIds: [],
    botChatStates: {},
    players: {
      player_7730: {
        id: "player_7730",
        name: "Player 7730",
        username: "player_7730",
        phone: OWNER_PHONE,
        phoneVerified: true,
        mainWallet: 0,
        playWallet: 500,
        friendsJoined: 0,
        earnedFromRefs: 0,
        inviteCode: formatVerifiedInviteCode("Player 7730", OWNER_PHONE),
        avatar: "7",
        botStarted: true
      }
    },
    guestSessions: {},
    rooms: createInitialRooms(),
    transactions: [
      {
        id: "tx-owner-seed",
        userId: "251910961881",
        userName: "MAKBEL",
        userPhone: OWNER_PHONE,
        type: "bonus",
        amount: OWNER_SEED_BALANCE,
        timestamp: "Today, 2:15 PM",
        status: "success",
        method: "Owner Wallet Seed"
      },
      {
        id: "tx-2",
        userId: "251910961881",
        userName: "MAKBEL",
        userPhone: OWNER_PHONE,
        type: "bonus",
        amount: 5,
        timestamp: "Today, 2:17 PM",
        status: "success",
        method: "Referral Bonus"
      }
    ]
  };
}
var memoryFallbackStores = /* @__PURE__ */ new Map();
function readStore() {
  const storePath = getStorePath();
  try {
    if (fs.existsSync(storePath)) {
      const raw = fs.readFileSync(storePath, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && parsed.user && Array.isArray(parsed.transactions)) {
        const defaultRooms = createInitialRooms();
        const merged = {
          ...createInitialStore(),
          ...parsed,
          ownerSeeded: Boolean(parsed.ownerSeeded),
          ownerTelegramSeeded: Boolean(parsed.ownerTelegramSeeded),
          ownerSeededPlayerIds: Array.isArray(parsed.ownerSeededPlayerIds) ? parsed.ownerSeededPlayerIds : [],
          usedDepositTxIds: Array.isArray(parsed.usedDepositTxIds) ? parsed.usedDepositTxIds : [],
          botChatStates: parsed.botChatStates && typeof parsed.botChatStates === "object" ? parsed.botChatStates : {},
          players: parsed.players && typeof parsed.players === "object" ? parsed.players : {},
          guestSessions: parsed.guestSessions && typeof parsed.guestSessions === "object" ? parsed.guestSessions : {},
          rooms: (() => {
            const rawRooms = parsed.rooms && typeof parsed.rooms === "object" ? { ...defaultRooms, ...parsed.rooms } : defaultRooms;
            const normalized = {};
            for (const [key, r] of Object.entries(rawRooms)) {
              normalized[key] = r && typeof r.roundNumber === "number" && r.roundNumber >= 167e3 ? defaultRooms[key] || { ...r, roundNumber: 0 } : r;
            }
            return normalized;
          })(),
          leaderboard: Array.isArray(parsed.leaderboard) ? parsed.leaderboard : []
        };
        let seededChanged = false;
        if (!merged.ownerSeeded || !isOwnerPhone(merged.user.phone)) {
          const nextOwnerBalance = Math.max(
            merged.user.playWallet || 0,
            OWNER_SEED_BALANCE
          );
          merged.user = {
            ...merged.user,
            phone: OWNER_PHONE,
            phoneVerified: true,
            playWallet: nextOwnerBalance
          };
          merged.ownerSeeded = true;
          seededChanged = true;
        }
        const seededIdSet = new Set(merged.ownerSeededPlayerIds || []);
        if (merged.players) {
          for (const [pid, pl] of Object.entries(merged.players)) {
            if (isOwnerIdentity(pl)) {
              const hasTx = merged.transactions.some(
                (t) => t.userId === pid && t.method === "Owner Wallet Seed"
              );
              if (!seededIdSet.has(pid) && !hasTx) {
                const targetBal = Math.max(
                  pl.playWallet || 0,
                  merged.user.playWallet || 0,
                  OWNER_SEED_BALANCE
                );
                merged.players[pid] = {
                  ...pl,
                  phone: pl.phone || OWNER_PHONE,
                  phoneVerified: true,
                  playWallet: targetBal
                };
                merged.user = {
                  ...merged.user,
                  playWallet: targetBal
                };
                seededIdSet.add(pid);
                merged.ownerTelegramSeeded = true;
                seededChanged = true;
              }
              if (!merged.adminChatId && /^\d+$/.test(pid)) {
                merged.adminChatId = pid;
                seededChanged = true;
              }
            }
          }
          if (seededIdSet.size > (merged.ownerSeededPlayerIds || []).length) {
            merged.ownerSeededPlayerIds = Array.from(seededIdSet);
          }
        }
        memoryFallbackStores.set(storePath, merged);
        if (seededChanged) {
          writeStore(merged);
        }
        return merged;
      }
    }
  } catch {
  }
  const existingMem = memoryFallbackStores.get(storePath);
  if (existingMem) {
    return existingMem;
  }
  const initial = createInitialStore();
  writeStore(initial);
  return initial;
}
function writeStore(store) {
  const dataDir = getDataDir();
  const storePath = getStorePath();
  memoryFallbackStores.set(storePath, store);
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2), "utf-8");
  } catch {
  }
}
function hashPassword(password, salt) {
  const usedSalt = salt || crypto3.randomBytes(16).toString("hex");
  const derived = crypto3.scryptSync(password, usedSalt, 64).toString("hex");
  return { salt: usedSalt, hash: derived };
}
function verifyPassword(password, auth) {
  const derived = crypto3.scryptSync(password, auth.salt, 64);
  const expected = Buffer.from(auth.hash, "hex");
  if (derived.length !== expected.length) return false;
  return crypto3.timingSafeEqual(derived, expected);
}
function constantTimeMatch(a, b) {
  const hashA = crypto3.createHash("sha256").update(a).digest();
  const hashB = crypto3.createHash("sha256").update(b).digest();
  return crypto3.timingSafeEqual(hashA, hashB);
}
function signSignedPayload(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf-8").toString("base64url");
  const sig = crypto3.createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifySignedPayload(raw) {
  if (typeof raw !== "string" || !raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto3.createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf-8");
  const expBuf = Buffer.from(expectedSig, "utf-8");
  if (sigBuf.length !== expBuf.length || !crypto3.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf-8"));
  } catch {
    return null;
  }
}
function signTelegramSessionToken(identity) {
  const payload = {
    kind: "tg_session",
    id: String(identity.id),
    name: identity.name,
    ...identity.username ? { username: identity.username } : {},
    exp: Date.now() + 90 * 24 * 60 * 60 * 1e3
  };
  return signSignedPayload(payload);
}
function verifyTelegramSessionToken(raw) {
  const parsed = verifySignedPayload(raw);
  if (!parsed || parsed.kind !== "tg_session" || typeof parsed.id !== "string" || !parsed.id || typeof parsed.exp !== "number" || parsed.exp <= Date.now()) {
    return null;
  }
  return {
    id: String(parsed.id),
    name: typeof parsed.name === "string" && parsed.name ? parsed.name : "Player",
    username: typeof parsed.username === "string" ? parsed.username : ""
  };
}
function appendTgSessionToUrl(baseUrl, identity) {
  const token = signTelegramSessionToken(identity);
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set("tg_auth", token);
    return parsed.toString();
  } catch {
    const sep = baseUrl.includes("?") ? "&" : "?";
    return `${baseUrl}${sep}tg_auth=${encodeURIComponent(token)}`;
  }
}
function signCartelaTicket(params) {
  if (params.cartelas.length === 0 && !params.allowEmpty) return null;
  const payload = {
    kind: "cartela",
    roomId: params.roomId,
    roundNumber: params.roundNumber,
    playerId: params.playerId,
    playerName: params.playerName,
    cartelas: params.cartelas,
    exp: params.now + 10 * 60 * 1e3
  };
  return signSignedPayload(payload);
}
function verifyCartelaTicket(raw, now) {
  const parsed = verifySignedPayload(raw);
  if (!parsed || parsed.kind !== "cartela" || typeof parsed.roomId !== "string" || typeof parsed.roundNumber !== "number" || typeof parsed.playerId !== "string" || !Array.isArray(parsed.cartelas) || typeof parsed.exp !== "number" || parsed.exp <= now) {
    return null;
  }
  return parsed;
}
function signWalletToken(player, meta) {
  const payload = {
    kind: "wallet",
    playerId: player.id,
    mainWallet: player.mainWallet,
    playWallet: player.playWallet,
    ...player.phone ? { phone: player.phone } : {},
    ...player.phoneVerified ? { phoneVerified: true } : {},
    ts: meta?.ts || Date.now(),
    stakedKeys: (meta?.stakedKeys || []).slice(-10),
    wonKeys: (meta?.wonKeys || []).slice(-10),
    ...meta?.pendingLocalStakes && meta.pendingLocalStakes.length > 0 ? { pendingLocalStakes: meta.pendingLocalStakes.slice(-4) } : {}
  };
  return signSignedPayload(payload);
}
function verifyWalletToken(raw) {
  const parsed = verifySignedPayload(raw);
  if (!parsed || parsed.kind !== "wallet" || typeof parsed.playerId !== "string" || typeof parsed.mainWallet !== "number" || typeof parsed.playWallet !== "number" || typeof parsed.ts !== "number") {
    return null;
  }
  return {
    ...parsed,
    stakedKeys: Array.isArray(parsed.stakedKeys) ? parsed.stakedKeys : [],
    wonKeys: Array.isArray(parsed.wonKeys) ? parsed.wonKeys : [],
    pendingLocalStakes: Array.isArray(parsed.pendingLocalStakes) ? parsed.pendingLocalStakes.filter(
      (s) => s && typeof s.stake === "number" && s.stake > 0 && typeof s.roomName === "string" && typeof s.ts === "number"
    ) : []
  };
}
function issueAdminToken() {
  const payload = JSON.stringify({
    role: "admin",
    phone: OWNER_PHONE,
    iat: Date.now(),
    exp: Date.now() + 12 * 60 * 60 * 1e3,
    nonce: crypto3.randomBytes(12).toString("hex")
  });
  const encoded = Buffer.from(payload, "utf-8").toString("base64url");
  const sig = crypto3.createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifyAdminToken(token) {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  const expectedSig = crypto3.createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf-8");
  const expBuf = Buffer.from(expectedSig, "utf-8");
  if (sigBuf.length !== expBuf.length || !crypto3.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf-8")
    );
    return parsed.role === "admin" && isOwnerPhone(parsed.phone) && typeof parsed.exp === "number" && parsed.exp > Date.now();
  } catch {
    return false;
  }
}
async function isBlockedNonOwnerSessionAsync(store, req) {
  const rawInitData = req.headers["x-telegram-init-data"];
  const initData = (Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || "").trim();
  const botToken = getTelegramBotToken();
  let tgIdentity = null;
  if (initData && botToken) {
    tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (!tgIdentity) return true;
  } else {
    const rawTgSession = req.headers["x-telegram-session"];
    const tgSession = (Array.isArray(rawTgSession) ? rawTgSession[0] : rawTgSession || "").trim();
    if (!tgSession) return false;
    tgIdentity = verifyTelegramSessionToken(tgSession);
    if (!tgIdentity) return true;
  }
  if (!tgIdentity) return false;
  if (isOwnerIdentity(tgIdentity)) return false;
  let player = store.players?.[tgIdentity.id];
  if (!player) {
    const remotePlayers = await syncPlayersFromRemote(store.players || {});
    player = remotePlayers[tgIdentity.id];
  }
  return !isOwnerIdentity(player);
}
async function requireAdmin(req, res, next) {
  const store = readStore();
  if (await isBlockedNonOwnerSessionAsync(store, req)) {
    res.status(403).json({ error: "Admin panel is restricted to owner 0910961881 only." });
    return;
  }
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || !verifyAdminToken(token)) {
    res.status(401).json({ error: "Admin authentication required." });
    return;
  }
  next();
}
function mergeLeaderboards(a, b) {
  const map = /* @__PURE__ */ new Map();
  for (const item of [...a, ...b]) {
    if (!item || typeof item.name !== "string" || !item.name) continue;
    const prev = map.get(item.name);
    if (!prev) {
      map.set(item.name, { ...item });
    } else {
      map.set(item.name, {
        ...prev,
        avatar: item.avatar || prev.avatar,
        wonAmount: Math.max(prev.wonAmount || 0, item.wonAmount || 0),
        gamesPlayed: Math.max(prev.gamesPlayed || 0, item.gamesPlayed || 0)
      });
    }
  }
  return Array.from(map.values()).sort((x, y) => y.wonAmount - x.wonAmount).map((u, idx) => ({ ...u, rank: idx + 1 }));
}
var mutationLocks = /* @__PURE__ */ new Map();
async function withMutationLock(key, fn) {
  const prev = mutationLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const queued = prev.then(
    () => current,
    () => current
  );
  mutationLocks.set(key, queued);
  try {
    await prev.catch(() => {
    });
    return await fn();
  } finally {
    release();
    if (mutationLocks.get(key) === queued) {
      mutationLocks.delete(key);
    }
  }
}
var REMOTE_LB_KEY = "shega:leaderboard_v1";
var REMOTE_PLAYERS_KEY = "shega:players_v1";
var REMOTE_LEDGER_KEY = "shega:ledger_v1";
var REMOTE_ROOMS_KEY = "shega:rooms_v1";
var DEFAULT_FIREBASE_RTDB_URL = "https://hey--bingo-default-rtdb.europe-west1.firebasedatabase.app";
function getRemoteStoreConfig() {
  if (process.env.NODE_ENV === "test" && process.env.ENABLE_REMOTE_IN_TEST !== "1") {
    return null;
  }
  const redisUrl = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").trim();
  const redisToken = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "").trim();
  if (redisUrl && redisToken) {
    return { type: "redis", url: redisUrl.replace(/\/+$/, ""), token: redisToken };
  }
  const fbUrl = (process.env.FIREBASE_RTDB_URL || DEFAULT_FIREBASE_RTDB_URL).trim();
  if (fbUrl) {
    const cleanUrl = fbUrl.replace(/\/+$/, "").replace(/\.json$/i, "");
    const fbAuth = (process.env.FIREBASE_RTDB_AUTH || process.env.FIREBASE_DATABASE_SECRET || "").trim();
    return {
      type: "firebase",
      url: cleanUrl,
      ...fbAuth ? { auth: fbAuth } : {}
    };
  }
  return null;
}
function buildFirebaseEndpoint(cfg, resource) {
  const cleanResource = resource.replace(/^\/+/, "").replace(/\.json$/i, "");
  const base = `${cfg.url}/${cleanResource}.json`;
  return cfg.auth ? `${base}?auth=${encodeURIComponent(cfg.auth)}` : base;
}
async function firebaseGetWithEtag(cfg, resource, timeoutMs = 4500) {
  try {
    const res = await fetch(buildFirebaseEndpoint(cfg, resource), {
      headers: { "X-Firebase-ETag": "true" },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return { data: null, etag: null, ok: false };
    const etag = res.headers.get("etag") || res.headers.get("ETag");
    const data = await res.json();
    return { data, etag, ok: true };
  } catch {
    return { data: null, etag: null, ok: false };
  }
}
async function firebasePutIfMatch(cfg, resource, data, etag, timeoutMs = 4500) {
  try {
    const headers = {
      "Content-Type": "application/json"
    };
    if (etag) {
      headers["If-Match"] = etag;
    }
    const res = await fetch(buildFirebaseEndpoint(cfg, resource), {
      method: "PUT",
      headers,
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res.status === 412) return "conflict";
    return res.ok ? "ok" : "error";
  } catch {
    return "error";
  }
}
async function syncLeaderboardFromRemote(local) {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return local;
  try {
    if (cfg.type === "redis") {
      const res2 = await fetch(`${cfg.url}/get/${REMOTE_LB_KEY}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(4500)
      });
      if (!res2.ok) return local;
      const data = await res2.json();
      if (!data.result) return local;
      const parsed2 = JSON.parse(data.result);
      return Array.isArray(parsed2) ? mergeLeaderboards(local, parsed2) : local;
    }
    const res = await fetch(buildFirebaseEndpoint(cfg, "leaderboard"), {
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) return local;
    const parsed = await res.json();
    return Array.isArray(parsed) ? mergeLeaderboards(local, parsed) : local;
  } catch {
    return local;
  }
}
async function pushLeaderboardToRemote(list) {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return;
  try {
    if (cfg.type === "redis") {
      await fetch(cfg.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", REMOTE_LB_KEY, JSON.stringify(list)]),
        signal: AbortSignal.timeout(4500)
      });
      return;
    }
    await fetch(buildFirebaseEndpoint(cfg, "leaderboard"), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(list),
      signal: AbortSignal.timeout(4500)
    });
  } catch {
  }
}
function buildPlayerRemotePath(playerId) {
  return `players/${sanitizeDocId(playerId, "p")}`;
}
async function syncSinglePlayerFromRemote(playerId) {
  const cfg = getRemoteStoreConfig();
  if (!cfg || !playerId) return null;
  try {
    if (cfg.type === "firebase") {
      const res = await fetch(buildFirebaseEndpoint(cfg, buildPlayerRemotePath(playerId)), {
        signal: AbortSignal.timeout(4500)
      });
      if (!res.ok) return null;
      const parsed = await res.json();
      if (parsed && typeof parsed === "object" && parsed.id) {
        return parsed;
      }
    }
    return null;
  } catch {
    return null;
  }
}
async function pushSinglePlayerToRemote(player) {
  if (!player || !player.id) return;
  const firestoreTask = syncBotPlayerToFirestore(player).catch(() => {
  });
  const cfg = getRemoteStoreConfig();
  const rtdbTask = (async () => {
    if (!cfg || cfg.type !== "firebase") return;
    try {
      const pathRes = buildPlayerRemotePath(player.id);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const remote = await firebaseGetWithEtag(cfg, pathRes, 4500);
        if (!remote.ok) break;
        const mergedMap = remote.data && typeof remote.data === "object" && remote.data.id ? mergeRegisteredPlayers({ [player.id]: remote.data }, { [player.id]: player }) : { [player.id]: player };
        const putRes = await firebasePutIfMatch(
          cfg,
          pathRes,
          mergedMap[player.id] || player,
          remote.etag,
          4500
        );
        if (putRes !== "conflict") break;
      }
    } catch {
    }
  })();
  if (IS_VERCEL) {
    await Promise.all([firestoreTask, rtdbTask]);
  } else {
    void firestoreTask;
    await rtdbTask;
  }
}
async function syncPlayersFromRemote(localPlayers = {}) {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return localPlayers;
  try {
    if (cfg.type === "redis") {
      const res2 = await fetch(`${cfg.url}/get/${REMOTE_PLAYERS_KEY}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(4500)
      });
      if (!res2.ok) return localPlayers;
      const data = await res2.json();
      if (!data.result) return localPlayers;
      const parsed2 = JSON.parse(data.result);
      return parsed2 && typeof parsed2 === "object" && !Array.isArray(parsed2) ? mergeRegisteredPlayers(localPlayers, parsed2) : localPlayers;
    }
    const res = await fetch(buildFirebaseEndpoint(cfg, "players"), {
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) return localPlayers;
    const parsed = await res.json();
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? mergeRegisteredPlayers(localPlayers, parsed) : localPlayers;
  } catch {
    return localPlayers;
  }
}
function collectAllPlayersForFirestore(store) {
  const combined = {
    ...store.players || {}
  };
  if (store.user?.id && (store.user.name || store.user.phone)) {
    combined[store.user.id] = store.user;
  }
  for (const [gid, gp] of Object.entries(store.guestSessions || {})) {
    if (!gp) continue;
    const key = gp.id || gid;
    const prev = combined[key];
    if (!prev || (gp.updatedAtMs || 0) >= (prev.updatedAtMs || 0)) {
      combined[key] = gp;
    }
  }
  return combined;
}
var syncedPlayersThisProcess = /* @__PURE__ */ new Set();
async function pushPlayersToRemote(players) {
  const firestoreTask = players && typeof players === "object" ? syncStoreToFirestore(players, [], { maxPlayers: 8, maxTransactions: 0 }).catch(() => {
  }) : Promise.resolve();
  const cfg = getRemoteStoreConfig();
  const remoteTask = (async () => {
    if (!cfg || !players) return;
    try {
      if (cfg.type === "redis") {
        await fetch(cfg.url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfg.token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(["SET", REMOTE_PLAYERS_KEY, JSON.stringify(players)]),
          signal: AbortSignal.timeout(4500)
        });
        return;
      }
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const remote = await firebaseGetWithEtag(cfg, "players", 4500);
        if (!remote.ok) break;
        const merged = remote.data && typeof remote.data === "object" && !Array.isArray(remote.data) ? mergeRegisteredPlayers(remote.data, players) : players;
        const putRes = await firebasePutIfMatch(cfg, "players", merged, remote.etag, 4500);
        if (putRes !== "conflict") break;
      }
    } catch {
    }
  })();
  if (IS_VERCEL) {
    await Promise.all([firestoreTask, remoteTask]);
  } else {
    void firestoreTask;
    await remoteTask;
  }
}
async function syncLedgerFromRemote(store) {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return { store, changed: false };
  try {
    let parsed = null;
    if (cfg.type === "redis") {
      const res = await fetch(`${cfg.url}/get/${REMOTE_LEDGER_KEY}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(4500)
      });
      if (!res.ok) return { store, changed: false };
      const data = await res.json();
      if (!data.result) return { store, changed: false };
      parsed = JSON.parse(data.result);
    } else {
      const res = await fetch(buildFirebaseEndpoint(cfg, "ledger"), {
        signal: AbortSignal.timeout(4500)
      });
      if (!res.ok) return { store, changed: false };
      parsed = await res.json();
    }
    if (!parsed || typeof parsed !== "object") {
      return { store, changed: false };
    }
    const merged = mergeSharedLedger(
      store.transactions,
      store.usedDepositTxIds || [],
      Array.isArray(parsed.transactions) ? parsed.transactions : [],
      Array.isArray(parsed.usedDepositTxIds) ? parsed.usedDepositTxIds : []
    );
    let nextUser = store.user;
    let userChanged = false;
    if (parsed.ownerUser && typeof parsed.ownerUser === "object") {
      const remoteOwner = parsed.ownerUser;
      const localTs = store.user.updatedAtMs || 0;
      const remoteTs = remoteOwner.updatedAtMs || 0;
      if (remoteTs > localTs || (remoteOwner.friendsJoined || 0) > (store.user.friendsJoined || 0) || (remoteOwner.earnedFromRefs || 0) > (store.user.earnedFromRefs || 0)) {
        const mergedFriends = Math.max(
          store.user.friendsJoined || 0,
          remoteOwner.friendsJoined || 0
        );
        const mergedEarned = Math.max(
          store.user.earnedFromRefs || 0,
          remoteOwner.earnedFromRefs || 0
        );
        const preferred = remoteTs >= localTs ? remoteOwner : store.user;
        nextUser = {
          ...store.user,
          ...preferred,
          friendsJoined: mergedFriends,
          earnedFromRefs: mergedEarned,
          updatedAtMs: Math.max(localTs, remoteTs)
        };
        userChanged = true;
      }
    }
    const remoteGuests = parsed.guestSessions && typeof parsed.guestSessions === "object" && !Array.isArray(parsed.guestSessions) ? parsed.guestSessions : null;
    const mergedGuests = remoteGuests ? mergeRegisteredPlayers(store.guestSessions || {}, remoteGuests) : store.guestSessions;
    const guestsChanged = Boolean(
      remoteGuests && Object.keys(mergedGuests || {}).length !== Object.keys(store.guestSessions || {}).length
    ) || Boolean(
      remoteGuests && Object.entries(mergedGuests || {}).some(([k, v]) => {
        const prev = store.guestSessions?.[k];
        return !prev || prev.phone !== v.phone || Boolean(prev.phoneVerified) !== Boolean(v.phoneVerified) || prev.playWallet !== v.playWallet;
      })
    );
    const nextAdminChatId = store.adminChatId || parsed.adminChatId;
    const mergedSeededIds = Array.from(
      /* @__PURE__ */ new Set([
        ...store.ownerSeededPlayerIds || [],
        ...Array.isArray(parsed.ownerSeededPlayerIds) ? parsed.ownerSeededPlayerIds : []
      ])
    );
    const metaChanged = nextAdminChatId !== store.adminChatId || mergedSeededIds.length !== (store.ownerSeededPlayerIds || []).length;
    if (!merged.changed && !userChanged && !metaChanged && !guestsChanged) {
      return { store, changed: false };
    }
    return {
      store: {
        ...store,
        user: nextUser,
        ...guestsChanged ? { guestSessions: mergedGuests } : {},
        ...nextAdminChatId ? { adminChatId: nextAdminChatId } : {},
        ownerSeededPlayerIds: mergedSeededIds,
        transactions: merged.transactions,
        usedDepositTxIds: merged.usedDepositTxIds
      },
      changed: true
    };
  } catch {
    return { store, changed: false };
  }
}
async function pushLedgerToRemote(store) {
  const allPlayers = store && typeof store === "object" ? collectAllPlayersForFirestore(store) : {};
  const firestoreTask = store && typeof store === "object" ? syncStoreToFirestore(allPlayers, store.transactions || [], {
    maxPlayers: 8,
    maxTransactions: 12
  }).catch(() => {
  }) : Promise.resolve();
  const cfg = getRemoteStoreConfig();
  const remoteTask = (async () => {
    if (!cfg) return;
    const buildPayload = (base) => {
      const mergedLedger = base && typeof base === "object" ? mergeSharedLedger(
        Array.isArray(base.transactions) ? base.transactions : [],
        Array.isArray(base.usedDepositTxIds) ? base.usedDepositTxIds : [],
        store.transactions,
        store.usedDepositTxIds || []
      ) : {
        transactions: store.transactions,
        usedDepositTxIds: store.usedDepositTxIds || []
      };
      const mergedGuests = base?.guestSessions && typeof base.guestSessions === "object" && !Array.isArray(base.guestSessions) ? mergeRegisteredPlayers(base.guestSessions, store.guestSessions || {}) : store.guestSessions || {};
      const nextOwner = base?.ownerUser && (base.ownerUser.updatedAtMs || 0) > (store.user.updatedAtMs || 0) ? {
        ...base.ownerUser,
        friendsJoined: Math.max(store.user.friendsJoined || 0, base.ownerUser.friendsJoined || 0),
        earnedFromRefs: Math.max(store.user.earnedFromRefs || 0, base.ownerUser.earnedFromRefs || 0)
      } : store.user;
      return {
        transactions: mergedLedger.transactions.slice(0, 500),
        usedDepositTxIds: Array.from(
          collectUsedDepositTxIds(mergedLedger.usedDepositTxIds, mergedLedger.transactions)
        ).slice(0, 5e3),
        ownerUser: nextOwner,
        guestSessions: mergedGuests,
        ...store.adminChatId || base?.adminChatId ? { adminChatId: store.adminChatId || base?.adminChatId } : {},
        ownerSeededPlayerIds: Array.from(
          /* @__PURE__ */ new Set([...base?.ownerSeededPlayerIds || [], ...store.ownerSeededPlayerIds || []])
        )
      };
    };
    try {
      if (cfg.type === "redis") {
        await fetch(cfg.url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfg.token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(["SET", REMOTE_LEDGER_KEY, JSON.stringify(buildPayload())]),
          signal: AbortSignal.timeout(4500)
        });
        return;
      }
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const remote = await firebaseGetWithEtag(cfg, "ledger", 4500);
        if (!remote.ok) break;
        const payload = buildPayload(remote.data);
        const putRes = await firebasePutIfMatch(cfg, "ledger", payload, remote.etag, 4500);
        if (putRes !== "conflict") break;
      }
    } catch {
    }
  })();
  if (IS_VERCEL) {
    await Promise.all([firestoreTask, remoteTask]);
  } else {
    void firestoreTask;
    await remoteTask;
  }
}
var lastRemoteRoomsSyncAt = 0;
async function syncRoomsFromRemote(localRooms, force = false) {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return { rooms: localRooms, changed: false };
  const now = Date.now();
  if (!force && now - lastRemoteRoomsSyncAt < 600) {
    return { rooms: localRooms, changed: false };
  }
  lastRemoteRoomsSyncAt = now;
  try {
    let parsed = null;
    if (cfg.type === "redis") {
      const res = await fetch(`${cfg.url}/get/${REMOTE_ROOMS_KEY}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(2500)
      });
      if (!res.ok) return { rooms: localRooms, changed: false };
      const data = await res.json();
      if (!data.result) return { rooms: localRooms, changed: false };
      parsed = JSON.parse(data.result);
    } else {
      const res = await fetch(buildFirebaseEndpoint(cfg, "rooms"), {
        signal: AbortSignal.timeout(2500)
      });
      if (!res.ok) return { rooms: localRooms, changed: false };
      parsed = await res.json();
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { rooms: localRooms, changed: false };
    }
    const merged = mergeRemoteRooms(localRooms, parsed);
    return {
      rooms: merged,
      changed: Object.keys(merged).some((k) => merged[k] !== localRooms[k])
    };
  } catch {
    return { rooms: localRooms, changed: false };
  }
}
async function pushRoomsToRemote(rooms) {
  const cfg = getRemoteStoreConfig();
  if (!cfg || !rooms) return;
  try {
    if (cfg.type === "redis") {
      await fetch(cfg.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", REMOTE_ROOMS_KEY, JSON.stringify(rooms)]),
        signal: AbortSignal.timeout(3e3)
      });
      return;
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const remote = await firebaseGetWithEtag(cfg, "rooms", 3e3);
      if (!remote.ok) break;
      const merged = remote.data && typeof remote.data === "object" && !Array.isArray(remote.data) ? mergeRemoteRooms(rooms, remote.data) : rooms;
      const putRes = await firebasePutIfMatch(cfg, "rooms", merged, remote.etag, 3e3);
      if (putRes !== "conflict") break;
    }
  } catch {
  }
}
async function mutateRemoteRoomsAtomic(localRooms, mutator) {
  const cfg = getRemoteStoreConfig();
  if (!cfg || cfg.type !== "firebase") {
    return mutator(localRooms);
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const remote = await firebaseGetWithEtag(cfg, "rooms", 3500);
    const mergedBase = remote.ok && remote.data && typeof remote.data === "object" && !Array.isArray(remote.data) ? mergeRemoteRooms(localRooms, remote.data) : localRooms;
    const outcome = mutator(mergedBase);
    if (!outcome.ok) {
      return outcome;
    }
    const putStatus = await firebasePutIfMatch(cfg, "rooms", outcome.rooms, remote.etag, 3500);
    if (putStatus === "ok") {
      return outcome;
    }
    if (putStatus === "error") {
      return outcome;
    }
  }
  return {
    ok: false,
    status: 409,
    error: "Concurrent room update conflict. Please retry.",
    rooms: localRooms
  };
}
async function syncFullStoreFromRemote(rawStore) {
  const [mergedPlayers, ledgerSync] = await Promise.all([
    syncPlayersFromRemote(rawStore.players || {}),
    syncLedgerFromRemote(rawStore)
  ]);
  const playersChanged = mergedPlayers !== rawStore.players;
  if (!playersChanged && !ledgerSync.changed) {
    return { store: rawStore, changed: false };
  }
  const combined = {
    ...ledgerSync.store,
    ...playersChanged ? { players: mergedPlayers } : {}
  };
  return { store: combined, changed: true };
}
async function hydrateTelegramPlayerFromFirestore(store, targetId) {
  const cleanId = String(targetId || "").trim();
  if (!cleanId) return { store, changed: false };
  const isGuest = cleanId.startsWith("guest_");
  const existing = isGuest ? store.guestSessions?.[cleanId] : store.players?.[cleanId];
  if (existing?.phoneVerified && existing.phone && !IS_VERCEL) {
    return { store, changed: false };
  }
  const [firestorePlayer, rtdbPlayer] = await Promise.all([
    fetchBotPlayerFromFirestore(cleanId),
    !isGuest ? syncSinglePlayerFromRemote(cleanId) : Promise.resolve(null)
  ]);
  if (!firestorePlayer && !rtdbPlayer) {
    return { store, changed: false };
  }
  let remoteMap = {};
  if (firestorePlayer) {
    remoteMap = mergeRegisteredPlayers(remoteMap, { [cleanId]: firestorePlayer });
  }
  if (rtdbPlayer) {
    remoteMap = mergeRegisteredPlayers(remoteMap, { [cleanId]: rtdbPlayer });
  }
  const baseMap = (isGuest ? store.guestSessions : store.players) || {};
  const mergedNext = mergeRegisteredPlayers(baseMap, remoteMap);
  const resolvedPlayer = mergedNext[cleanId];
  if (!resolvedPlayer) {
    return { store, changed: false };
  }
  const changed = !existing || Boolean(resolvedPlayer.phoneVerified) !== Boolean(existing.phoneVerified) || resolvedPlayer.phone !== existing.phone || resolvedPlayer.playWallet !== existing.playWallet || resolvedPlayer.mainWallet !== existing.mainWallet || resolvedPlayer.name !== existing.name || resolvedPlayer.friendsJoined !== existing.friendsJoined;
  if (!changed) {
    return { store, changed: false };
  }
  const nextUser = isOwnerIdentity(resolvedPlayer) || store.user?.id === cleanId ? {
    ...store.user,
    ...resolvedPlayer,
    playWallet: Math.max(store.user?.playWallet || 0, resolvedPlayer.playWallet || 0)
  } : store.user;
  return {
    store: {
      ...store,
      ...isGuest ? { guestSessions: mergedNext } : { players: mergedNext },
      user: nextUser
    },
    changed: true
  };
}
async function hydrateRequestTelegramFromFirestore(store, req) {
  const rawInitData = req.headers["x-telegram-init-data"];
  const initData = (Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || "").trim();
  const botToken = getTelegramBotToken();
  if (initData && botToken) {
    const tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (tgIdentity?.id) {
      return hydrateTelegramPlayerFromFirestore(store, tgIdentity.id);
    }
  }
  const rawTgSession = req.headers["x-telegram-session"];
  const tgSession = (Array.isArray(rawTgSession) ? rawTgSession[0] : rawTgSession || "").trim();
  if (tgSession) {
    const tgIdentity = verifyTelegramSessionToken(tgSession);
    if (tgIdentity?.id) {
      return hydrateTelegramPlayerFromFirestore(store, tgIdentity.id);
    }
  }
  return { store, changed: false };
}
function publicState(store) {
  return {
    user: store.user,
    transactions: store.transactions,
    leaderboard: store.leaderboard
  };
}
function publicStateForPlayer(store, player, isIsolatedSession, botUsername = cachedBotUsername?.username || DEFAULT_TELEGRAM_BOT_USERNAME) {
  const meta = store.playerTokenMeta?.[player.id];
  return {
    user: player,
    transactions: isIsolatedSession ? store.transactions.filter((t) => t.userId === player.id) : store.transactions,
    leaderboard: store.leaderboard,
    walletToken: signWalletToken(player, meta),
    isServerless: IS_VERCEL,
    isOwner: isOwnerIdentity(player),
    botUsername
  };
}
function formatNow() {
  return (/* @__PURE__ */ new Date()).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
}
function upsertTelegramPlayer(store, identity, verifiedPhone, options) {
  const existingPlayers = store.players || {};
  const existing = existingPlayers[identity.id];
  const avatar = identity.name.charAt(0).toUpperCase() || "S";
  const nowMs = Date.now();
  const nowStamp = `${new Date(nowMs).toLocaleDateString()} ${formatNow()}`;
  const canonicalPhone = verifiedPhone ? canonicalTelegramPhone(verifiedPhone) : "";
  const fromBotStart = Boolean(options?.fromBotStart);
  const seededIds = new Set(store.ownerSeededPlayerIds || []);
  const hasOwnerSeedTx = store.transactions.some(
    (t) => t.userId === identity.id && t.method === "Owner Wallet Seed"
  );
  const isOwnerTg = isOwnerUsername(identity.username) || Boolean(canonicalPhone && isOwnerPhone(canonicalPhone)) || (existing ? isOwnerIdentity(existing) : false);
  const nextAdminChatId = isOwnerTg && /^\d+$/.test(identity.id) && store.adminChatId !== identity.id ? identity.id : store.adminChatId;
  if (!existing) {
    const initialWallet = isOwnerTg ? Math.max(store.user?.playWallet || 0, OWNER_SEED_BALANCE) : 10;
    const effectivePhone = canonicalPhone || (isOwnerTg ? OWNER_PHONE : "");
    const newPlayer = {
      id: identity.id,
      name: identity.name,
      username: identity.username || `tg_${identity.id}`,
      registeredAt: nowStamp,
      registeredAtMs: nowMs,
      updatedAtMs: nowMs,
      ...fromBotStart ? { botStarted: true, botStartedAt: nowStamp } : {},
      ...effectivePhone ? {
        phone: effectivePhone,
        phoneVerified: true,
        phoneSharedAt: nowStamp,
        phoneSharedAtMs: nowMs
      } : { phoneVerified: false },
      mainWallet: 0,
      playWallet: initialWallet,
      friendsJoined: isOwnerTg ? Math.max(0, store.user?.friendsJoined || 0) : 0,
      earnedFromRefs: isOwnerTg ? Math.max(0, store.user?.earnedFromRefs || 0) : 0,
      inviteCode: resolvePlayerInviteCode({
        id: identity.id,
        name: identity.name,
        phone: effectivePhone || void 0,
        phoneVerified: Boolean(effectivePhone),
        inviteCode: isOwnerTg && store.user?.inviteCode ? store.user.inviteCode : void 0
      }),
      avatar
    };
    const welcomeTx = {
      id: `bon-${crypto3.randomBytes(4).toString("hex")}`,
      userId: newPlayer.id,
      userName: newPlayer.name,
      ...effectivePhone ? { userPhone: effectivePhone } : {},
      type: "bonus",
      amount: initialWallet,
      timestamp: `Today, ${formatNow()}`,
      status: "success",
      method: isOwnerTg ? "Owner Wallet Seed" : "Welcome Bonus"
    };
    if (isOwnerTg) {
      seededIds.add(identity.id);
    }
    return {
      store: {
        ...store,
        ...isOwnerTg ? { ownerTelegramSeeded: true, ownerSeededPlayerIds: Array.from(seededIds) } : {},
        ...nextAdminChatId ? { adminChatId: nextAdminChatId } : {},
        players: {
          ...existingPlayers,
          [identity.id]: newPlayer
        },
        user: isOwnerTg || store.user?.id === identity.id ? { ...store.user, ...newPlayer } : store.user,
        transactions: [welcomeTx, ...store.transactions]
      },
      player: newPlayer,
      changed: true
    };
  }
  const existingVerifiedPhone = existing.phoneVerified && existing.phone ? canonicalTelegramPhone(existing.phone) : "";
  const nextPhone = existingVerifiedPhone || canonicalPhone || (existing.phone ? canonicalTelegramPhone(existing.phone) : isOwnerTg ? OWNER_PHONE : void 0);
  const nextVerified = Boolean(existingVerifiedPhone || canonicalPhone || existing.phoneVerified || isOwnerTg);
  const nextUsername = identity.username || existing.username;
  const nextBotStarted = Boolean(existing.botStarted || fromBotStart);
  const nextBotStartedAt = existing.botStartedAt || (fromBotStart ? nowStamp : void 0);
  const nextPhoneSharedAt = canonicalPhone && (!existing.phoneSharedAt || canonicalTelegramPhone(existing.phone || "") !== canonicalPhone) ? nowStamp : existing.phoneSharedAt;
  const nextPhoneSharedAtMs = canonicalPhone && (!existing.phoneSharedAtMs || canonicalTelegramPhone(existing.phone || "") !== canonicalPhone) ? nowMs : existing.phoneSharedAtMs;
  const ownerNeedsSeed = isOwnerTg && !seededIds.has(identity.id) && !hasOwnerSeedTx;
  const nextWallet = ownerNeedsSeed ? Math.max(
    existing.playWallet || 0,
    store.user?.playWallet || 0,
    OWNER_SEED_BALANCE
  ) : existing.playWallet;
  if (isOwnerTg) {
    seededIds.add(identity.id);
  }
  const resolvedName = identity.name && identity.name !== "Player" ? identity.name : existing.name && existing.name !== "Player" ? existing.name : identity.name || existing.name || "Player";
  const resolvedAvatar = resolvedName.charAt(0).toUpperCase() || avatar;
  const nextInviteCode = resolvePlayerInviteCode({
    id: identity.id,
    name: resolvedName,
    phone: nextPhone,
    phoneVerified: nextVerified,
    inviteCode: existing.inviteCode || (isOwnerTg && store.user?.inviteCode ? store.user.inviteCode : void 0)
  });
  const changed = ownerNeedsSeed || nextAdminChatId !== store.adminChatId || existing.name !== resolvedName || existing.username !== nextUsername || existing.avatar !== resolvedAvatar || existing.phone !== nextPhone || Boolean(existing.phoneVerified) !== nextVerified || existing.phoneSharedAt !== nextPhoneSharedAt || Boolean(existing.botStarted) !== nextBotStarted || existing.inviteCode !== nextInviteCode || !existing.registeredAtMs || !existing.updatedAtMs;
  const updatedPlayer = {
    ...existing,
    name: resolvedName,
    username: nextUsername,
    avatar: resolvedAvatar,
    playWallet: nextWallet,
    registeredAt: existing.registeredAt || nowStamp,
    registeredAtMs: existing.registeredAtMs || nowMs,
    updatedAtMs: changed ? nowMs : existing.updatedAtMs || nowMs,
    inviteCode: nextInviteCode,
    ...nextBotStarted ? { botStarted: true } : {},
    ...nextBotStartedAt ? { botStartedAt: nextBotStartedAt } : {},
    ...nextPhone ? { phone: nextPhone } : {},
    ...nextPhoneSharedAt ? { phoneSharedAt: nextPhoneSharedAt } : {},
    ...nextPhoneSharedAtMs ? { phoneSharedAtMs: nextPhoneSharedAtMs } : {},
    phoneVerified: nextVerified
  };
  const seedTxIfNeeded = ownerNeedsSeed ? [
    {
      id: `bon-${crypto3.randomBytes(4).toString("hex")}`,
      userId: updatedPlayer.id,
      userName: updatedPlayer.name,
      ...nextPhone ? { userPhone: nextPhone } : {},
      type: "bonus",
      amount: OWNER_SEED_BALANCE,
      timestamp: `Today, ${formatNow()}`,
      status: "success",
      method: "Owner Wallet Seed"
    },
    ...store.transactions
  ] : store.transactions;
  return {
    store: changed ? {
      ...store,
      ...isOwnerTg ? {
        ownerTelegramSeeded: true,
        ownerSeededPlayerIds: Array.from(seededIds)
      } : {},
      ...nextAdminChatId ? { adminChatId: nextAdminChatId } : {},
      players: {
        ...existingPlayers,
        [identity.id]: updatedPlayer
      },
      user: isOwnerTg || store.user?.id === identity.id ? { ...store.user, ...updatedPlayer } : store.user,
      transactions: seedTxIfNeeded
    } : store,
    player: updatedPlayer,
    changed
  };
}
function cleanClientId(rawClient) {
  const clientId = Array.isArray(rawClient) ? rawClient[0] : rawClient || "";
  return clientId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
}
function upsertGuestPlayer(store, clientId) {
  const existingGuests = store.guestSessions || {};
  const existing = existingGuests[clientId];
  if (existing) {
    return { store, player: existing, changed: false };
  }
  const shortTag = clientId.slice(0, 4).toUpperCase() || "PLAY";
  const nowStamp = `${(/* @__PURE__ */ new Date()).toLocaleDateString()} ${formatNow()}`;
  const guestId = `client:${clientId}`;
  const newGuest = {
    id: guestId,
    name: `Player ${shortTag}`,
    username: `player_${shortTag.toLowerCase()}`,
    registeredAt: nowStamp,
    mainWallet: 0,
    playWallet: 10,
    friendsJoined: 0,
    earnedFromRefs: 0,
    inviteCode: generateHeyBingoInviteCode(guestId),
    avatar: shortTag.charAt(0) || "P"
  };
  const welcomeTx = {
    id: `bon-${crypto3.randomBytes(4).toString("hex")}`,
    userId: guestId,
    userName: newGuest.name,
    type: "bonus",
    amount: 10,
    timestamp: `Today, ${formatNow()}`,
    status: "success",
    method: "Welcome Bonus"
  };
  return {
    store: {
      ...store,
      guestSessions: {
        ...existingGuests,
        [clientId]: newGuest
      },
      transactions: [welcomeTx, ...store.transactions]
    },
    player: newGuest,
    changed: true
  };
}
function validateTelegramAuthHeader(req) {
  const rawInitData = req.headers["x-telegram-init-data"];
  const initData = (Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || "").trim();
  const botToken = getTelegramBotToken();
  if (initData) {
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        error: "Telegram bot token is not configured on server."
      };
    }
    const tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (!tgIdentity) {
      return {
        ok: false,
        status: 401,
        error: "Invalid or forged Telegram initData signature."
      };
    }
    return {
      ok: true,
      initData,
      tgIdentity,
      clientId: "",
      isAuthenticatedPlayer: true
    };
  }
  const rawTgSession = req.headers["x-telegram-session"];
  const tgSession = (Array.isArray(rawTgSession) ? rawTgSession[0] : rawTgSession || "").trim();
  if (tgSession) {
    const tgIdentity = verifyTelegramSessionToken(tgSession);
    if (!tgIdentity) {
      return {
        ok: false,
        status: 401,
        error: "Invalid or expired Telegram session token."
      };
    }
    return {
      ok: true,
      initData: "",
      tgIdentity,
      clientId: "",
      isAuthenticatedPlayer: true
    };
  }
  const cleanedClient = cleanClientId(req.headers["x-client-id"]);
  const hasValidGuestClient = Boolean(cleanedClient && cleanedClient !== "server");
  return {
    ok: true,
    initData: "",
    tgIdentity: null,
    clientId: hasValidGuestClient ? cleanedClient : "",
    isAuthenticatedPlayer: hasValidGuestClient
  };
}
function resolveSessionContext(store, session) {
  const initData = (session.initData || "").trim();
  const botToken = getTelegramBotToken();
  if (initData && botToken) {
    const tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (tgIdentity) {
      const upserted = upsertTelegramPlayer(store, tgIdentity);
      return {
        store: upserted.store,
        player: upserted.player,
        isTelegramSession: true,
        isGuestSession: false,
        isAnonymousSession: false,
        roomPlayerId: `tg:${upserted.player.id}`,
        changed: upserted.changed
      };
    }
  }
  const tgSession = (session.tgSession || "").trim();
  if (tgSession) {
    const tgIdentity = verifyTelegramSessionToken(tgSession);
    if (tgIdentity) {
      const upserted = upsertTelegramPlayer(store, tgIdentity);
      return {
        store: upserted.store,
        player: upserted.player,
        isTelegramSession: true,
        isGuestSession: false,
        isAnonymousSession: false,
        roomPlayerId: `tg:${upserted.player.id}`,
        changed: upserted.changed
      };
    }
  }
  const cleanedClient = cleanClientId(session.clientId);
  if (cleanedClient && cleanedClient !== "server") {
    const upserted = upsertGuestPlayer(store, cleanedClient);
    return {
      store: upserted.store,
      player: upserted.player,
      isTelegramSession: false,
      isGuestSession: true,
      isAnonymousSession: false,
      roomPlayerId: `client:${cleanedClient}`,
      changed: upserted.changed
    };
  }
  const anonymousGuest = {
    id: "guest:anonymous",
    name: "Guest Player",
    username: "guest",
    mainWallet: 0,
    playWallet: 0,
    friendsJoined: 0,
    earnedFromRefs: 0,
    inviteCode: "",
    avatar: "G"
  };
  return {
    store,
    player: anonymousGuest,
    isTelegramSession: false,
    isGuestSession: false,
    isAnonymousSession: true,
    roomPlayerId: "guest:anonymous",
    changed: false
  };
}
function resolveActiveContext(store, req) {
  const rawInitData = req.headers["x-telegram-init-data"];
  const initData = Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || "";
  const rawTgSession = req.headers["x-telegram-session"];
  const tgSession = Array.isArray(rawTgSession) ? rawTgSession[0] : rawTgSession || "";
  const cleanedClient = cleanClientId(req.headers["x-client-id"]);
  const base = resolveSessionContext(store, { initData, tgSession, clientId: cleanedClient });
  if (base.isAnonymousSession) {
    return base;
  }
  const rawWalletToken = req.headers["x-wallet-token"];
  const walletHeader = Array.isArray(rawWalletToken) ? rawWalletToken[0] : rawWalletToken || "";
  const verifiedWallet = verifyWalletToken(walletHeader);
  if (verifiedWallet && verifiedWallet.playerId === base.player.id) {
    const existingMeta = base.store.playerTokenMeta?.[base.player.id];
    const tokenCarriesVerifiedPhone = Boolean(
      verifiedWallet.phoneVerified && verifiedWallet.phone && (!base.player.phoneVerified || !base.player.phone)
    );
    const shouldHydrateWallet = IS_VERCEL && (!existingMeta || verifiedWallet.ts > existingMeta.ts);
    if (shouldHydrateWallet || tokenCarriesVerifiedPhone) {
      const restoredPhone = base.player.phoneVerified && base.player.phone ? base.player.phone : verifiedWallet.phone || base.player.phone;
      const hydratedPlayer = {
        ...base.player,
        ...shouldHydrateWallet ? {
          mainWallet: verifiedWallet.mainWallet,
          playWallet: verifiedWallet.playWallet
        } : {},
        ...restoredPhone ? { phone: restoredPhone } : {},
        phoneVerified: Boolean(base.player.phoneVerified || verifiedWallet.phoneVerified)
      };
      const mergedMeta = {
        ts: Math.max(existingMeta?.ts || 0, verifiedWallet.ts),
        stakedKeys: Array.from(
          /* @__PURE__ */ new Set([...existingMeta?.stakedKeys || [], ...verifiedWallet.stakedKeys])
        ).slice(-10),
        wonKeys: Array.from(
          /* @__PURE__ */ new Set([...existingMeta?.wonKeys || [], ...verifiedWallet.wonKeys])
        ).slice(-10),
        pendingLocalStakes: verifiedWallet.ts >= (existingMeta?.ts || 0) ? verifiedWallet.pendingLocalStakes || existingMeta?.pendingLocalStakes || [] : existingMeta?.pendingLocalStakes || []
      };
      const nextStore = persistPlayerUpdate(
        {
          ...base.store,
          playerTokenMeta: {
            ...base.store.playerTokenMeta || {},
            [base.player.id]: mergedMeta
          }
        },
        hydratedPlayer,
        base.isTelegramSession,
        base.store.transactions,
        void 0,
        base.isGuestSession,
        mergedMeta
      );
      return {
        ...base,
        store: nextStore,
        player: hydratedPlayer,
        changed: true
      };
    }
  }
  return base;
}
function persistPlayerUpdate(store, updatedPlayer, isTelegramSession, updatedTransactions, updatedLeaderboard, isGuestSession = false, metaUpdate) {
  const isGuest = isGuestSession || updatedPlayer.id.startsWith("client:");
  const guestKey = updatedPlayer.id.startsWith("client:") ? updatedPlayer.id.slice("client:".length) : updatedPlayer.id;
  const nowTs = Date.now();
  const stampedPlayer = {
    ...updatedPlayer,
    updatedAtMs: nowTs
  };
  const prevMeta = store.playerTokenMeta?.[stampedPlayer.id];
  const nextMeta = {
    ts: nowTs,
    stakedKeys: metaUpdate?.stakedKeys ?? prevMeta?.stakedKeys ?? [],
    wonKeys: metaUpdate?.wonKeys ?? prevMeta?.wonKeys ?? [],
    pendingLocalStakes: metaUpdate?.pendingLocalStakes ?? prevMeta?.pendingLocalStakes ?? []
  };
  return {
    ...store,
    user: !isTelegramSession && !isGuest ? stampedPlayer : store.user,
    players: isTelegramSession ? {
      ...store.players || {},
      [stampedPlayer.id]: stampedPlayer
    } : store.players,
    guestSessions: isGuest ? {
      ...store.guestSessions || {},
      [guestKey]: stampedPlayer
    } : store.guestSessions,
    transactions: updatedTransactions,
    playerTokenMeta: {
      ...store.playerTokenMeta || {},
      [stampedPlayer.id]: nextMeta
    },
    ...updatedLeaderboard ? { leaderboard: updatedLeaderboard } : {}
  };
}
function resolveAdminChatIds(store) {
  const ids = /* @__PURE__ */ new Set();
  const envChat = (process.env.ADMIN_TELEGRAM_CHAT_ID || "").trim();
  if (envChat) {
    for (const part of envChat.split(",")) {
      const c = part.trim();
      if (c) ids.add(c);
    }
  }
  if (store.adminChatId && /^\d+$/.test(store.adminChatId)) {
    ids.add(store.adminChatId);
  }
  for (const [pid, pl] of Object.entries(store.players || {})) {
    if (isOwnerIdentity(pl) && /^\d+$/.test(pid)) {
      ids.add(pid);
    }
  }
  return Array.from(ids);
}
async function sendTelegramBotApi(botToken, method, payload) {
  if (!botToken) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4e3)
    });
    return res.ok;
  } catch {
    return false;
  }
}
function resolvePlayerTelegramChatId(store, tx) {
  if (tx.userId && /^\d+$/.test(tx.userId)) {
    return tx.userId;
  }
  if (!store) return null;
  if (tx.userId && store.players?.[tx.userId] && /^\d+$/.test(tx.userId)) {
    return tx.userId;
  }
  const targetPhone = normalizeEthiopianPhone(tx.userPhone);
  if (targetPhone) {
    for (const [pid, p] of Object.entries(store.players || {})) {
      if (/^\d+$/.test(pid) && normalizeEthiopianPhone(p.phone) === targetPhone) {
        return pid;
      }
    }
  }
  return null;
}
async function notifyAdminTransaction(params) {
  const { botToken, store, tx, player, autoApproved } = params;
  const adminChatIds = resolveAdminChatIds(store);
  if (!botToken || adminChatIds.length === 0) return;
  const phonePart = player.phone || tx.userPhone || "N/A";
  const usernamePart = player.username ? ` (@${player.username})` : "";
  const lines = [];
  let inlineKeyboard;
  if (tx.type === "deposit") {
    if (autoApproved) {
      lines.push("\u{1F4B5} \u12A0\u12F2\u1235 \u1308\u1262 (Auto-Approved \u2705)");
      lines.push("");
      lines.push(`\u{1F464} \u1270\u132B\u12CB\u127D: ${player.name}${usernamePart}`);
      lines.push(`\u{1F4F1} \u1235\u120D\u12AD: ${phonePart}`);
      lines.push(`\u{1F4B0} \u1218\u1320\u1295: +${tx.amount} Birr`);
      lines.push(`\u{1F3E6} \u1218\u1295\u1308\u12F5: ${tx.method || "Telebirr"}`);
      if (tx.screenshotUrl) lines.push(`\u{1F9FE} TX ID: ${tx.screenshotUrl}`);
      lines.push(`\u{1F4BC} \u12A0\u12F2\u1235 \u1240\u122A \u1202\u1233\u1265: ${player.playWallet} Birr`);
    } else {
      lines.push("\u{1F514} \u12A0\u12F2\u1235 \u12E8\u1308\u1262 \u1325\u12EB\u1244 (Pending Deposit)");
      lines.push("");
      lines.push(`\u{1F464} \u1270\u132B\u12CB\u127D: ${player.name}${usernamePart}`);
      lines.push(`\u{1F4F1} \u1235\u120D\u12AD: ${phonePart}`);
      lines.push(`\u{1F4B0} \u1218\u1320\u1295: +${tx.amount} Birr`);
      lines.push(`\u{1F3E6} \u1218\u1295\u1308\u12F5: ${tx.method || "Telebirr"}`);
      if (tx.screenshotUrl) lines.push(`\u{1F9FE} Receipt/TX: ${tx.screenshotUrl}`);
      lines.push(`\u{1F194} ID: ${tx.id}`);
      inlineKeyboard = [
        [
          { text: `\u2705 Approve (+${tx.amount} Birr)`, callback_data: `adm_app:${tx.id}` },
          { text: "\u274C Reject", callback_data: `adm_rej:${tx.id}` }
        ]
      ];
    }
  } else if (tx.type === "withdraw") {
    lines.push("\u{1F514} \u12A0\u12F2\u1235 \u12E8\u1308\u1295\u12D8\u1265 \u121B\u12CD\u132B \u1325\u12EB\u1244 (Pending Withdrawal)");
    lines.push("");
    lines.push(`\u{1F464} \u1270\u132B\u12CB\u127D: ${player.name}${usernamePart}`);
    lines.push(`\u{1F4F1} \u1235\u120D\u12AD: ${phonePart}`);
    lines.push(`\u{1F4B8} \u1218\u1320\u1295: -${tx.amount} Birr`);
    lines.push(`\u{1F3E6} \u1218\u1295\u1308\u12F5: ${tx.method || "Telebirr"}`);
    lines.push(`\u{1F4F2} \u12E8\u121A\u120B\u12AD\u1260\u1275 \u1241\u1325\u122D: ${tx.accountNumber || "N/A"}`);
    if (tx.accountName) lines.push(`\u{1F464} \u12E8\u1202\u1233\u1265 \u1263\u1208\u1264\u1275 \u1235\u121D: ${tx.accountName}`);
    lines.push(`\u{1F4BC} \u1240\u122A \u1202\u1233\u1265: ${player.playWallet} Birr`);
    lines.push(`\u{1F194} ID: ${tx.id}`);
    inlineKeyboard = [
      [
        { text: "\u2705 Approve Payout", callback_data: `adm_app:${tx.id}` },
        { text: "\u274C Reject & Refund", callback_data: `adm_rej:${tx.id}` }
      ]
    ];
  } else {
    return;
  }
  const text = lines.join("\n");
  await Promise.all(
    adminChatIds.map(
      (cid) => sendTelegramBotApi(botToken, "sendMessage", {
        chat_id: cid,
        text,
        ...inlineKeyboard ? { reply_markup: { inline_keyboard: inlineKeyboard } } : {}
      })
    )
  );
}
async function notifyPlayerPending(params) {
  const { botToken, store, tx } = params;
  if (!botToken) return;
  const chatId = resolvePlayerTelegramChatId(store, tx);
  if (!chatId) return;
  let text = "";
  if (tx.type === "withdraw") {
    const accLabel = tx.accountNumber || "N/A";
    const nameLabel = tx.accountName ? ` (${tx.accountName})` : "";
    text = `\u23F3 \u12E8 ${tx.amount} Birr \u12E8\u1308\u1295\u12D8\u1265 \u121B\u12CD\u1323\u1275 (\u12C8\u132A) \u1325\u12EB\u1244\u12CE \u12F0\u122D\u1236\u1293\u120D!

\u{1F4B8} \u1218\u1320\u1295: -${tx.amount} Birr
\u{1F3E6} \u1218\u1295\u1308\u12F5: ${tx.method || "Telebirr"}
\u{1F4F2} \u12E8\u121A\u120B\u12AD\u1260\u1275: ${accLabel}${nameLabel}
\u{1F194} \u1218\u1208\u12EB: ${tx.id}

\u2139\uFE0F \u1201\u1294\u1273: \u1260\u1218\u1320\u1263\u1260\u1245 \u120B\u12ED (Pending) \u2014 \u12A0\u12F5\u121A\u1291 \u1232\u12EB\u1228\u130B\u130D\u1325 \u1308\u1295\u12D8\u1261 \u12ED\u120B\u12AB\u120D\u1364 \u12A5\u12DA\u1205\u121D \u121B\u1228\u130B\u1308\u132B \u12ED\u12F0\u122D\u1235\u12CE\u1273\u120D\u1362`;
  } else if (tx.type === "deposit") {
    text = `\u23F3 \u12E8 ${tx.amount} Birr \u12E8\u1308\u1295\u12D8\u1265 \u1308\u1262 \u1325\u12EB\u1244\u12CE \u12F0\u122D\u1236\u1293\u120D!

\u{1F4B5} \u1218\u1320\u1295: +${tx.amount} Birr
\u{1F3E6} \u1218\u1295\u1308\u12F5: ${tx.method || "Telebirr"}
\u{1F9FE} \u12F0\u1228\u1230\u129D: ${tx.screenshotUrl || "N/A"}
\u{1F194} \u1218\u1208\u12EB: ${tx.id}

\u2139\uFE0F \u1201\u1294\u1273: \u1260\u1218\u1320\u1263\u1260\u1245 \u120B\u12ED (Pending) \u2014 \u12A0\u12F5\u121A\u1291 \u12F0\u1228\u1230\u1299\u1295 \u1232\u12EB\u1228\u130B\u130D\u1325 \u12CB\u120C\u1275\u12CE \u12CD\u1235\u1325 \u1308\u1262 \u12ED\u1206\u1293\u120D\u1364 \u12A5\u12DA\u1205\u121D \u121B\u1228\u130B\u1308\u132B \u12ED\u12F0\u122D\u1235\u12CE\u1273\u120D\u1362`;
  }
  if (!text) return;
  await sendTelegramBotApi(botToken, "sendMessage", {
    chat_id: chatId,
    text
  });
}
async function notifyPlayerDecision(params) {
  const { botToken, store, tx, decision, updatedWallet } = params;
  if (!botToken) return;
  const chatId = resolvePlayerTelegramChatId(store, tx);
  if (!chatId) return;
  let text = "";
  if (tx.type === "deposit") {
    text = decision === "approve" ? `\u2705 \u12E8 ${tx.amount} Birr \u1308\u1262\u12CE \u1338\u12F5\u124B\u120D!

\u{1F4B5} \u1218\u1320\u1295: +${tx.amount} Birr
\u{1F4B0} \u12A0\u12F2\u1231 \u1240\u122A \u1202\u1233\u1265\u12CE: ${updatedWallet} Birr
\u{1F194} \u1218\u1208\u12EB: ${tx.id}

\u{1F3AE} \u12A0\u1201\u1295 \xAB\u12ED\u132B\u12C8\u1271 \u{1F3B2}\xBB \u12E8\u121A\u1208\u12CD\u1295 \u1270\u132D\u1290\u12CD \u1218\u132B\u12C8\u1275 \u12ED\u127D\u120B\u1209!` : `\u274C \u12E8 ${tx.amount} Birr \u12E8\u1308\u1262 \u1325\u12EB\u1244\u12CE \u1260\u12A0\u12F5\u121A\u1295 \u12A0\u120D\u1338\u12F0\u1240\u121D\u1362
\u{1F194} \u1218\u1208\u12EB: ${tx.id}

\u2139\uFE0F \u1208\u12A5\u122D\u12F3\u1273 @lij_makbel \u120B\u12ED \u12EB\u1290\u130B\u130D\u1229\u1295\u1362`;
  } else if (tx.type === "withdraw") {
    const accLabel = tx.accountNumber || "\u12A0\u12AB\u12CD\u1295\u1275\u12CE";
    const nameLabel = tx.accountName ? ` (${tx.accountName})` : "";
    text = decision === "approve" ? `\u2705 \u12E8 ${tx.amount} Birr \u12E8\u1308\u1295\u12D8\u1265 \u121B\u12CD\u1323\u1275 (\u12C8\u132A) \u1325\u12EB\u1244\u12CE \u1338\u12F5\u124B\u120D!

\u{1F4B8} \u1218\u1320\u1295: ${tx.amount} Birr
\u{1F3E6} \u1218\u1295\u1308\u12F5: ${tx.method || "Telebirr"}
\u{1F4F2} \u12E8\u1270\u120B\u12A8\u1260\u1275: ${accLabel}${nameLabel}
\u{1F194} \u1218\u1208\u12EB: ${tx.id}

\u{1F389} \u1308\u1295\u12D8\u1261 \u1260\u1270\u1233\u12AB \u1201\u1294\u1273 \u1270\u120D\u12B3\u120D!` : `\u274C \u12E8 ${tx.amount} Birr \u12E8\u1308\u1295\u12D8\u1265 \u121B\u12CD\u1323\u1275 \u1325\u12EB\u1244\u12CE \u1270\u1218\u120D\u1237\u120D!

\u{1F4B0} \u12E8\u1270\u1218\u1208\u1230\u12CD \u1265\u122D: +${tx.amount} Birr
\u{1F4BC} \u12A0\u12F2\u1231 \u1240\u122A \u1202\u1233\u1265\u12CE: ${updatedWallet} Birr
\u{1F194} \u1218\u1208\u12EB: ${tx.id}

\u2139\uFE0F \u1265\u1229 \u12C8\u12F0 \u1262\u1295\u130E \u12CB\u120C\u1275\u12CE \u1270\u1218\u120D\u1237\u120D\u1362`;
  }
  if (!text) return;
  await sendTelegramBotApi(botToken, "sendMessage", {
    chat_id: chatId,
    text
  });
}
function resolveStoreTransactionById(store, txId, decision, note) {
  const targetTx = store.transactions.find((t) => t.id === txId);
  if (!targetTx) {
    return { ok: false, error: "Transaction not found." };
  }
  const playerId = targetTx.userId;
  const isRegisteredPlayer = Boolean(playerId && store.players?.[playerId]);
  const isGuestPlayer = Boolean(
    playerId && playerId.startsWith("client:") && store.guestSessions?.[playerId.slice("client:".length)]
  );
  const guestKey = isGuestPlayer && playerId ? playerId.slice("client:".length) : "";
  const targetPlayer = isRegisteredPlayer ? store.players[playerId] : isGuestPlayer ? store.guestSessions[guestKey] : store.user;
  const result = resolvePendingTransaction(
    {
      user: targetPlayer,
      transactions: store.transactions,
      leaderboard: store.leaderboard
    },
    txId,
    decision,
    note
  );
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  const approvedTxId = decision === "approve" && targetTx.type === "deposit" ? extractTelebirrTransactionId(targetTx.screenshotUrl || "") : null;
  const nextUsedDepositIds = approvedTxId ? Array.from(/* @__PURE__ */ new Set([approvedTxId, ...store.usedDepositTxIds || []])).slice(0, 5e3) : store.usedDepositTxIds;
  const stampedResolvedUser = {
    ...result.state.user,
    updatedAtMs: Date.now()
  };
  let nextStore = {
    ...store,
    ...nextUsedDepositIds ? { usedDepositTxIds: nextUsedDepositIds } : {},
    user: isRegisteredPlayer || isGuestPlayer ? store.user : stampedResolvedUser,
    players: isRegisteredPlayer && playerId ? {
      ...store.players || {},
      [playerId]: stampedResolvedUser
    } : store.players,
    guestSessions: isGuestPlayer ? {
      ...store.guestSessions || {},
      [guestKey]: stampedResolvedUser
    } : store.guestSessions,
    transactions: result.state.transactions,
    leaderboard: result.state.leaderboard
  };
  if (isOwnerIdentity(stampedResolvedUser) && isRegisteredPlayer) {
    nextStore = {
      ...nextStore,
      user: { ...nextStore.user, playWallet: stampedResolvedUser.playWallet }
    };
  }
  return {
    ok: true,
    store: nextStore,
    targetTx,
    resolvedUser: stampedResolvedUser,
    isRegisteredPlayer,
    isGuestPlayer
  };
}
async function executeTelebirrDeposit(params) {
  const txId = extractTelebirrTransactionId(params.rawInput);
  if (!txId) {
    return {
      ok: false,
      statusCode: 400,
      error: "\u12A5\u1263\u12AD\u12CE \u1275\u12AD\u12AD\u1208\u129B \u12E8\u1274\u120C\u1265\u122D \u12F0\u1228\u1230\u129D \u120A\u1295\u12AD\u1363 Transaction ID \u12C8\u12ED\u121D SMS \u12EB\u1235\u1308\u1261\u1362 (Please paste a valid Telebirr Transaction ID, receipt link, or SMS.)"
    };
  }
  const usedTxIds = collectUsedDepositTxIds(
    params.store.usedDepositTxIds || [],
    params.store.transactions
  );
  if (usedTxIds.has(txId)) {
    return {
      ok: false,
      statusCode: 409,
      error: "\u12ED\u1205 Transaction ID \u12A8\u12DA\u1205 \u1260\u134A\u1275 \u1270\u1320\u1245\u121F\u120D! (This Transaction ID has already been used.)"
    };
  }
  let receiptResponseText = null;
  let receiptNotFound = false;
  try {
    const receiptUrl = `https://transactioninfo.ethiotelecom.et/receipt/${encodeURIComponent(txId)}`;
    const verifyRes = await fetch(receiptUrl, {
      headers: {
        Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
        "User-Agent": "Mozilla/5.0 (compatible; HeyBingo/1.0)"
      },
      signal: AbortSignal.timeout(7e3)
    });
    if (verifyRes.status === 404) {
      receiptNotFound = true;
    } else if (verifyRes.ok) {
      receiptResponseText = await verifyRes.text();
    }
  } catch {
  }
  if (receiptNotFound) {
    return {
      ok: false,
      statusCode: 400,
      error: "\u1235\u1205\u1270\u1275\u1361 \u12E8\u1274\u120C\u1265\u122D \u12F0\u1228\u1230\u1299 \u12A0\u120D\u1270\u1308\u1298\u121D! (Telebirr receipt was not found.)"
    };
  }
  if (receiptResponseText !== null) {
    const scraped = parseTelebirrReceipt(receiptResponseText);
    const outcome = verifyTelebirrReceiptData({
      txId,
      scrapedData: scraped,
      expectedAmount: params.expectedAmount ?? MIN_DEPOSIT_BIRR,
      usedTxIds
    });
    if (!outcome.ok) {
      return {
        ok: false,
        statusCode: outcome.reason === "duplicate" ? 409 : 400,
        error: outcome.error
      };
    }
    const approvedPlayer = {
      ...params.player,
      playWallet: Number((params.player.playWallet + outcome.creditAmount).toFixed(2)),
      updatedAtMs: Date.now()
    };
    const approvedTx = {
      id: `dep-${crypto3.randomBytes(5).toString("hex")}`,
      userId: params.player.id,
      userName: params.player.name,
      ...params.player.phone ? { userPhone: params.player.phone } : {},
      type: "deposit",
      amount: outcome.creditAmount,
      timestamp: `Today, ${formatNow()}`,
      status: "success",
      method: "Telebirr",
      accountNumber: outcome.matchedAccount,
      screenshotUrl: txId
    };
    const nextUsedIds = Array.from(
      /* @__PURE__ */ new Set([txId, ...Array.from(usedTxIds)])
    ).slice(0, 5e3);
    let nextStore = persistPlayerUpdate(
      { ...params.store, usedDepositTxIds: nextUsedIds },
      approvedPlayer,
      params.isTelegramSession,
      [approvedTx, ...params.store.transactions],
      void 0,
      params.isGuestSession
    );
    if (isOwnerIdentity(approvedPlayer) && params.isTelegramSession) {
      nextStore = {
        ...nextStore,
        user: { ...nextStore.user, playWallet: approvedPlayer.playWallet }
      };
    }
    writeStore(nextStore);
    await Promise.all([
      params.isTelegramSession ? pushPlayersToRemote(nextStore.players || {}) : Promise.resolve(),
      pushLedgerToRemote(nextStore)
    ]);
    return {
      ok: true,
      autoApproved: true,
      creditAmount: outcome.creditAmount,
      txId,
      matchedAccount: outcome.matchedAccount,
      tx: approvedTx,
      player: approvedPlayer,
      store: nextStore
    };
  }
  if (params.allowUnreachablePendingFallback && params.expectedAmount !== null && params.expectedAmount >= MIN_DEPOSIT_BIRR) {
    const updated = createDepositTransaction(
      {
        user: params.player,
        transactions: params.store.transactions,
        leaderboard: params.store.leaderboard
      },
      {
        id: `dep-${crypto3.randomBytes(5).toString("hex")}`,
        amount: params.expectedAmount,
        method: "Telebirr",
        transactionId: txId,
        timestamp: `Today, ${formatNow()}`
      }
    );
    const nextUsedIds = Array.from(
      /* @__PURE__ */ new Set([txId, ...Array.from(usedTxIds)])
    ).slice(0, 5e3);
    const nextStore = persistPlayerUpdate(
      { ...params.store, usedDepositTxIds: nextUsedIds },
      updated.user,
      params.isTelegramSession,
      updated.transactions,
      void 0,
      params.isGuestSession
    );
    writeStore(nextStore);
    await Promise.all([
      params.isTelegramSession ? pushPlayersToRemote(nextStore.players || {}) : Promise.resolve(),
      pushLedgerToRemote(nextStore)
    ]);
    return {
      ok: true,
      autoApproved: false,
      creditAmount: params.expectedAmount,
      txId,
      matchedAccount: DEPOSIT_ACCOUNTS.Telebirr.accountNumber,
      tx: updated.transactions[0],
      player: updated.user,
      store: nextStore
    };
  }
  return {
    ok: false,
    statusCode: 503,
    error: "\u23F3 \u12E8\u1274\u120C\u1265\u122D \u12F0\u1228\u1230\u129D \u121B\u1228\u130B\u1308\u132B \u1230\u122D\u1268\u122D \u1208\u130A\u12DC\u12CD \u12A0\u120D\u1270\u1308\u1298\u121D\u1362 \u12A5\u1263\u12AD\u12CE \u12A8\u1325\u1242\u1275 \u1230\u12A8\u1295\u12F6\u127D \u1260\u128B\u120B \u12F0\u130D\u1218\u12CD \u12ED\u121E\u12AD\u1229 \u12C8\u12ED\u121D \u1260 Mini App \u12EB\u1235\u1308\u1261\u1362"
  };
}
var DEFAULT_WEBAPP_URL = "https://heybingo.vercel.app";
function normalizeHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return null;
    if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname.endsWith(".local")) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}
function resolveWebAppUrl(req) {
  const hostHeader = req.headers["x-forwarded-host"] || req.headers.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const protoHeader = req.headers["x-forwarded-proto"];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
  if (host && proto === "https") {
    const fromHost = normalizeHttpsUrl(`https://${host}`);
    if (fromHost) return fromHost;
  }
  const fromEnv = normalizeHttpsUrl(process.env.WEBAPP_URL);
  if (fromEnv && fromEnv !== "https://shegabingo-htitegwc8-lijmakbel2018-7539.vercel.app" && fromEnv !== "https://shegabingo-lijmakbel2018-7539.vercel.app") {
    return fromEnv;
  }
  return DEFAULT_WEBAPP_URL;
}
function getWebhookSecret(botToken) {
  const explicit = (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (explicit && /^[A-Za-z0-9_-]{1,256}$/.test(explicit)) {
    return explicit;
  }
  return crypto3.createHmac("sha256", explicit || botToken).update("shega-tg-webhook-v1").digest("hex").slice(0, 32);
}
function createApiApp() {
  const app2 = express();
  for (const method of ["get", "post", "put", "delete"]) {
    const orig = app2[method].bind(app2);
    app2[method] = (...args) => {
      if (method === "get" && args.length === 1) {
        return orig(...args);
      }
      const wrapped = args.map((arg) => {
        if (typeof arg !== "function" || arg.length >= 4) return arg;
        const fn = arg;
        return (req, res, next) => {
          try {
            return Promise.resolve(fn(req, res, next)).catch(next);
          } catch (err) {
            next(err);
          }
        };
      });
      return orig(...wrapped);
    };
  }
  app2.use((req, _res, next) => {
    const anyReq = req;
    if (anyReq.body !== void 0 && anyReq.body !== null && typeof anyReq.body === "object" && !Buffer.isBuffer(anyReq.body)) {
      anyReq._body = true;
    }
    next();
  });
  app2.use(express.json({ limit: "8mb" }));
  app2.use("/api", (req, res, next) => {
    const origin = req.headers.origin || "*";
    res.setHeader("Access-Control-Allow-Origin", origin);
    if (origin !== "*") {
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, x-client-id, x-telegram-init-data, x-telegram-session, x-wallet-token, x-telegram-bot-api-secret-token"
    );
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    next();
  });
  if (process.env.NODE_ENV !== "test") {
    void (async () => {
      try {
        const rawInitial = readStore();
        const synced = await syncFullStoreFromRemote(rawInitial);
        const activeStore = synced.store;
        if (synced.changed) {
          writeStore(activeStore);
        }
        if (!IS_VERCEL) {
          const allPlayers = collectAllPlayersForFirestore(activeStore);
          await Promise.all([
            pushLeaderboardToRemote(activeStore.leaderboard),
            pushPlayersToRemote(allPlayers),
            pushLedgerToRemote(activeStore),
            pushRoomsToRemote(activeStore.rooms || createInitialRooms(Date.now()))
          ]);
        }
      } catch {
      }
    })();
  }
  app2.get("/api/health", (_req, res) => {
    const remoteCfg = getRemoteStoreConfig();
    res.json({
      ok: true,
      platform: IS_VERCEL ? "vercel" : "server",
      database: remoteCfg ? remoteCfg.type : "local-only",
      databaseUrl: remoteCfg?.type === "firebase" ? remoteCfg.url : void 0
    });
  });
  app2.get("/api/cron", async (req, res) => {
    const cronSecret = (process.env.CRON_SECRET || "").trim();
    if (cronSecret) {
      const authHeader = String(req.headers.authorization || "");
      const expectedHeader = `Bearer ${cronSecret}`;
      const providedBuf = Buffer.from(authHeader);
      const expectedBuf = Buffer.from(expectedHeader);
      if (providedBuf.length !== expectedBuf.length || !crypto3.timingSafeEqual(providedBuf, expectedBuf)) {
        res.status(401).json({ ok: false, error: "Unauthorized cron invocation." });
        return;
      }
    }
    try {
      await withMutationLock(getStorePath(), async () => {
        const rawStore = readStore();
        const synced = await syncFullStoreFromRemote(rawStore);
        const nowMs = Date.now();
        const maxSessionAgeMs = 24 * 60 * 60 * 1e3;
        const currentBotStates = synced.store.botChatStates || {};
        const nextBotStates = {};
        let prunedBotSessions = 0;
        for (const [uid, st] of Object.entries(currentBotStates)) {
          if (st && nowMs - (st.updatedAt || 0) <= maxSessionAgeMs) {
            nextBotStates[uid] = st;
          } else {
            prunedBotSessions += 1;
          }
        }
        const nextStore = {
          ...synced.store,
          ...prunedBotSessions > 0 ? { botChatStates: nextBotStates } : {}
        };
        if (synced.changed || prunedBotSessions > 0) {
          writeStore(nextStore);
        }
        const [fsResult] = await Promise.all([
          syncStoreToFirestore(nextStore.players || {}, nextStore.transactions || [], {
            maxPlayers: 50,
            maxTransactions: 50
          }),
          pushPlayersToRemote(nextStore.players || {}),
          pushLedgerToRemote(nextStore),
          syncRoomsFromRemote(nextStore.rooms || createInitialRooms(nowMs), true)
        ]);
        let webhookUrl = "";
        const botToken = getTelegramBotToken();
        if (botToken && process.env.NODE_ENV !== "test") {
          try {
            const whRes = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`, {
              signal: AbortSignal.timeout(3e3)
            });
            const whData = await whRes.json();
            webhookUrl = whData.result?.url || "";
          } catch {
          }
        }
        res.json({
          ok: true,
          cron: true,
          timestamp: new Date(nowMs).toISOString(),
          prunedBotSessions,
          syncedPlayers: fsResult.syncedPlayers,
          syncedTransactions: fsResult.syncedTransactions,
          totalPlayers: Object.keys(nextStore.players || {}).length,
          ...webhookUrl ? { webhookUrl } : {}
        });
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : "Cron maintenance failed"
      });
    }
  });
  app2.get("/api/bot/info", async (_req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({
        success: false,
        error: "TELEGRAM_BOT_TOKEN is not configured in server secrets."
      });
      return;
    }
    try {
      const response = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, {
        signal: AbortSignal.timeout(5e3)
      });
      const data = await response.json();
      res.json({ success: true, botInfo: data });
    } catch {
      res.status(502).json({
        success: false,
        error: "Failed to reach Telegram API."
      });
    }
  });
  app2.post("/api/bot/sendMessage", requireAdmin, async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({
        success: false,
        error: "TELEGRAM_BOT_TOKEN is not configured in server secrets."
      });
      return;
    }
    const { chatId, text } = req.body;
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ success: false, error: "Message text is required." });
      return;
    }
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: typeof chatId === "string" && chatId.trim() ? chatId.trim() : `@${DEFAULT_TELEGRAM_BOT_USERNAME}`,
            text: text.trim()
          })
        }
      );
      const data = await response.json();
      res.json(data);
    } catch {
      res.status(500).json({ success: false, error: "Failed to send message via bot" });
    }
  });
  app2.post("/api/telegram/webhook", async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({ ok: false, error: "TELEGRAM_BOT_TOKEN missing." });
      return;
    }
    const explicitSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
    const secretHeader = String(
      req.headers["x-telegram-bot-api-secret-token"] || ""
    );
    const expectedSecret = getWebhookSecret(botToken);
    if (explicitSecret) {
      if (!secretHeader || !constantTimeMatch(secretHeader, expectedSecret)) {
        res.status(403).json({ ok: false, error: "Invalid webhook secret." });
        return;
      }
    } else if (secretHeader && !constantTimeMatch(secretHeader, expectedSecret)) {
      res.status(403).json({ ok: false, error: "Invalid webhook secret." });
      return;
    }
    const update = req.body;
    const cb = update?.callback_query;
    if (cb && cb.id && typeof cb.data === "string") {
      const match = /^adm_(app|rej):([A-Za-z0-9_-]+)$/.exec(cb.data);
      if (match) {
        await withMutationLock(getStorePath(), async () => {
          const decision = match[1] === "app" ? "approve" : "reject";
          const targetTxId = match[2];
          const rawStore = readStore();
          const synced = await syncFullStoreFromRemote(rawStore);
          const store = synced.store;
          const callerId = cb.from?.id ? String(cb.from.id) : "";
          const callerPlayer = callerId ? store.players?.[callerId] : void 0;
          const isCallerOwner = isOwnerIdentity({ username: cb.from?.username }) || isOwnerIdentity(callerPlayer);
          if (!isCallerOwner) {
            await sendTelegramBotApi(botToken, "answerCallbackQuery", {
              callback_query_id: cb.id,
              text: "\u274C Owner admin only.",
              show_alert: true
            });
            res.json({ ok: true });
            return;
          }
          const resolved = resolveStoreTransactionById(
            store,
            targetTxId,
            decision,
            "Resolved via Telegram Bot"
          );
          if (!resolved.ok) {
            await sendTelegramBotApi(botToken, "answerCallbackQuery", {
              callback_query_id: cb.id,
              text: resolved.error === "Transaction has already been processed." ? "\u26A0\uFE0F \u12ED\u1205 \u130D\u1265\u12ED\u1275 \u12A0\u1235\u1240\u12F5\u121E \u1270\u1235\u1270\u1293\u130D\u12F7\u120D! (Already processed in Admin)" : resolved.error,
              show_alert: true
            });
            if (cb.message?.chat?.id && cb.message?.message_id) {
              await sendTelegramBotApi(botToken, "editMessageReplyMarkup", {
                chat_id: cb.message.chat.id,
                message_id: cb.message.message_id,
                reply_markup: { inline_keyboard: [] }
              });
            }
            res.json({ ok: true });
            return;
          }
          const withAdminChat = callerId && /^\d+$/.test(callerId) ? { ...resolved.store, adminChatId: callerId } : resolved.store;
          writeStore(withAdminChat);
          await Promise.all([
            resolved.isRegisteredPlayer ? pushPlayersToRemote(withAdminChat.players || {}) : Promise.resolve(),
            pushLedgerToRemote(withAdminChat)
          ]);
          await sendTelegramBotApi(botToken, "answerCallbackQuery", {
            callback_query_id: cb.id,
            text: decision === "approve" ? "\u2705 Approved!" : "\u274C Rejected!"
          });
          const statusBadge = decision === "approve" ? "\u2705 APPROVED BY ADMIN (\u1260\u12A0\u12F5\u121A\u1295 \u1338\u12F5\u124B\u120D)" : "\u274C REJECTED BY ADMIN (\u1260\u12A0\u12F5\u121A\u1295 \u1270\u1218\u120D\u1237\u120D)";
          if (cb.message?.chat?.id && cb.message?.message_id) {
            await sendTelegramBotApi(botToken, "editMessageText", {
              chat_id: cb.message.chat.id,
              message_id: cb.message.message_id,
              text: `${cb.message.text || ""}

${statusBadge}`,
              reply_markup: { inline_keyboard: [] }
            });
          }
          await notifyPlayerDecision({
            botToken,
            store: withAdminChat,
            tx: resolved.targetTx,
            decision,
            updatedWallet: resolved.resolvedUser.playWallet
          });
          res.json({ ok: true });
        });
        return;
      }
    }
    const msg = update?.message;
    const chatId = msg?.chat?.id;
    if (chatId !== void 0 && chatId !== null) {
      await withMutationLock(getStorePath(), async () => {
        const from = msg?.from;
        const webAppUrl = resolveWebAppUrl(req);
        const tgUserId = from?.id ?? msg?.contact?.user_id ?? chatId;
        const identity = {
          id: String(tgUserId),
          name: formatTelegramDisplayName({
            first_name: from?.first_name ?? msg?.contact?.first_name,
            last_name: from?.last_name ?? msg?.contact?.last_name,
            username: from?.username
          }),
          username: from?.username || ""
        };
        const rawStore = readStore();
        const synced = await syncFullStoreFromRemote(rawStore);
        const fbHydrated = await hydrateTelegramPlayerFromFirestore(
          synced.store,
          identity.id
        );
        const store = fbHydrated.store;
        const escapeMd = escapeTelegramMarkdown;
        const sendBotMessage = async (payload) => {
          const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
          const bodyObj = { chat_id: chatId, ...payload };
          try {
            const res2 = await fetch(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(bodyObj)
            });
            if (!res2.ok && bodyObj.parse_mode) {
              const { parse_mode: _ignored, ...plainPayload } = bodyObj;
              await fetch(endpoint, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(plainPayload)
              });
            }
          } catch {
          }
        };
        const signedPlayUrl = appendTgSessionToUrl(webAppUrl, identity);
        const getDefaultReplyKeyboard = (phoneVerified) => ({
          keyboard: [
            [
              phoneVerified ? {
                text: "\u12ED\u132B\u12C8\u1271 \u{1F3B2}",
                web_app: { url: signedPlayUrl }
              } : {
                text: "\u12ED\u132B\u12C8\u1271 \u{1F3B2}"
              }
            ],
            [
              { text: "\u12ED\u1218\u12DD\u1308\u1261 \u{1F4C4}" },
              { text: "\u1240\u122A \u1202\u1233\u1265 \u{1F4B0}" }
            ],
            [
              { text: "\u12C8\u132A \u1208\u121B\u12F5\u1228\u130D \u{1F4E4}" },
              { text: "\u1308\u1262 \u1208\u121B\u12F5\u1228\u130D \u{1F4E5}" }
            ],
            [
              { text: "\u12E8\u121B\u1238\u1290\u134A\u12EB \u1205\u130E\u127D \u{1F3C6}" },
              { text: "\u1355\u122E\u134B\u12ED\u120D \u{1F464}" }
            ],
            [
              { text: "\u12A5\u122D\u12F3\u1273 \u{1F4DE}" },
              { text: "\u1208\u1313\u12F0\u129B \u1208\u1218\u120B\u12AD \u{1F517}" }
            ],
            ...!phoneVerified ? [
              [
                {
                  text: "\u{1F4F1} \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229 (Share Phone)",
                  request_contact: true
                }
              ]
            ] : []
          ],
          resize_keyboard: true,
          is_persistent: true
        });
        const sharePhoneKeyboard = getDefaultReplyKeyboard(false);
        const setBotSessionState = (targetStore, playerId, nextState) => {
          const currentStates = { ...targetStore.botChatStates || {} };
          if (nextState) {
            currentStates[playerId] = nextState;
          } else {
            delete currentStates[playerId];
          }
          return {
            ...targetStore,
            botChatStates: currentStates
          };
        };
        try {
          if (msg?.contact) {
            const contactOwnerId = msg.contact.user_id;
            if (contactOwnerId !== void 0 && from?.id !== void 0 && String(contactOwnerId) !== String(from.id)) {
              await sendBotMessage({
                text: "\u26A0\uFE0F \u12A5\u1263\u12AD\u12CE \u12E8\u122B\u1235\u12CE\u1295 \u1235\u120D\u12AD \u1241\u1325\u122D \u1265\u127B \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 \u12A0\u12DD\u122B\u122D \u1260\u1218\u132B\u1295 \u12EB\u130B\u1229\u1362",
                reply_markup: sharePhoneKeyboard
              });
              res.json({ ok: true });
              return;
            }
            const normalizedPhone = normalizePhoneNumber(
              msg.contact.phone_number || ""
            );
            if (!normalizedPhone) {
              res.json({ ok: true });
              return;
            }
            const upserted = upsertTelegramPlayer(
              store,
              identity,
              normalizedPhone,
              { fromBotStart: true }
            );
            writeStore(upserted.store);
            await Promise.all([
              pushSinglePlayerToRemote(upserted.player),
              pushPlayersToRemote(upserted.store.players || {}),
              pushLedgerToRemote(upserted.store)
            ]);
            const defaultReplyKeyboard = getDefaultReplyKeyboard(upserted.player.phoneVerified);
            const sharedUsername = upserted.player.username && !upserted.player.username.startsWith("tg_") ? `@${upserted.player.username}` : "\u12E8\u1208\u121D";
            await sendBotMessage({
              text: `\u2705 \u121D\u12DD\u1308\u1263\u12CE \u1260\u124B\u121A\u1290\u1275 \u1270\u1320\u1293\u124B\u120D!

\u{1F464} \u1235\u121D: ${upserted.player.name}
\u{1F516} Username: ${sharedUsername}
\u{1F4F1} \u1235\u120D\u12AD: ${upserted.player.phone}
\u{1F4B0} \u12E8\u1218\u132B\u12C8\u127B \u1202\u1233\u1265: ${upserted.player.playWallet} Birr

\u{1F3AE} \u12A0\u1201\u1295 \u12A8\u1273\u127D \xAB\u12ED\u132B\u12C8\u1271 \u{1F3B2}\xBB \u12E8\u121A\u1208\u12CD\u1295 \u1260\u1218\u132B\u1295 \u1218\u132B\u12C8\u1275 \u12ED\u127D\u120B\u1209!`,
              reply_markup: defaultReplyKeyboard
            });
          } else {
            const rawText = (msg?.text || "").trim();
            const detected = detectBotMenuCommand(rawText);
            const existingBeforeStart = store.players?.[identity.id];
            const eligibleForReferral = !existingBeforeStart || !existingBeforeStart.referredBy && !existingBeforeStart.referralBonusPaid && !existingBeforeStart.phoneVerified;
            let upserted = upsertTelegramPlayer(store, identity, void 0, {
              fromBotStart: true
            });
            let workingStore = upserted.store;
            let activePlayer = upserted.player;
            const defaultReplyKeyboard = getDefaultReplyKeyboard(activePlayer.phoneVerified);
            let storeMutated = upserted.changed || synced.changed || fbHydrated.changed;
            if (eligibleForReferral && detected.referralCode) {
              const refCode = detected.referralCode;
              const matchesReferralToken = (pl) => {
                if (pl.inviteCode === refCode) return true;
                if (toTelegramStartToken(pl.inviteCode, pl.id) === refCode) return true;
                if (toTelegramStartToken(pl.inviteCode) === refCode) return true;
                if (toTelegramStartToken(generateHeyBingoInviteCode(pl.id)) === refCode) return true;
                if (`ref_${pl.id.slice(-6)}` === refCode || `hb_${pl.id}` === refCode) return true;
                const digits = (pl.phone || "").replace(/\D/g, "");
                if (digits && `hb_${digits}` === refCode) return true;
                return false;
              };
              const matchedPlayer = Object.values(workingStore.players || {}).find(
                (pl) => matchesReferralToken(pl) && pl.id !== activePlayer.id && !(isOwnerPhone(pl.phone) && isOwnerPhone(activePlayer.phone))
              );
              const matchedOwnerUser = !matchedPlayer && workingStore.user && matchesReferralToken(workingStore.user) && workingStore.user.id !== activePlayer.id && !isOwnerPhone(activePlayer.phone) ? workingStore.user : void 0;
              const matchedGuestEntry = !matchedPlayer && !matchedOwnerUser ? Object.entries(workingStore.guestSessions || {}).find(
                ([, guest]) => matchesReferralToken(guest) && guest.id !== activePlayer.id
              ) : void 0;
              const referrer = matchedPlayer || matchedOwnerUser || matchedGuestEntry?.[1];
              if (referrer && referrer.inviteCode !== activePlayer.inviteCode) {
                const nowTs = Date.now();
                const updatedReferrer = {
                  ...referrer,
                  friendsJoined: (referrer.friendsJoined || 0) + 1,
                  earnedFromRefs: Number(((referrer.earnedFromRefs || 0) + 5).toFixed(2)),
                  playWallet: Number(((referrer.playWallet || 0) + 5).toFixed(2)),
                  updatedAtMs: nowTs
                };
                const updatedNewPlayer = {
                  ...activePlayer,
                  referredBy: refCode,
                  referralBonusPaid: true,
                  updatedAtMs: nowTs
                };
                const refTx = {
                  id: `ref-${crypto3.randomBytes(4).toString("hex")}`,
                  userId: updatedReferrer.id,
                  userName: updatedReferrer.name,
                  ...updatedReferrer.phone ? { userPhone: updatedReferrer.phone } : {},
                  type: "bonus",
                  amount: 5,
                  timestamp: `Today, ${formatNow()}`,
                  status: "success",
                  method: `Referral Bonus (${activePlayer.name})`
                };
                let nextPlayers = {
                  ...workingStore.players || {},
                  [updatedNewPlayer.id]: updatedNewPlayer
                };
                let nextUser = workingStore.user;
                let nextGuests = workingStore.guestSessions;
                if (matchedPlayer) {
                  nextPlayers[matchedPlayer.id] = updatedReferrer;
                  if (isOwnerPhone(updatedReferrer.phone) || workingStore.user?.id === updatedReferrer.id) {
                    nextUser = { ...workingStore.user, ...updatedReferrer };
                  }
                } else if (matchedOwnerUser) {
                  nextUser = updatedReferrer;
                  for (const [pid, pl] of Object.entries(nextPlayers)) {
                    if (isOwnerPhone(pl.phone) || matchesReferralToken(pl)) {
                      nextPlayers[pid] = {
                        ...pl,
                        friendsJoined: updatedReferrer.friendsJoined,
                        earnedFromRefs: updatedReferrer.earnedFromRefs,
                        playWallet: Number(((pl.playWallet || 0) + 5).toFixed(2)),
                        updatedAtMs: nowTs
                      };
                    }
                  }
                } else if (matchedGuestEntry) {
                  nextGuests = {
                    ...workingStore.guestSessions || {},
                    [matchedGuestEntry[0]]: updatedReferrer
                  };
                }
                workingStore = {
                  ...workingStore,
                  user: nextUser,
                  players: nextPlayers,
                  guestSessions: nextGuests,
                  transactions: [refTx, ...workingStore.transactions]
                };
                activePlayer = updatedNewPlayer;
                storeMutated = true;
              }
            }
            if (storeMutated) {
              writeStore(workingStore);
              await Promise.all([
                pushSinglePlayerToRemote(activePlayer),
                pushPlayersToRemote(workingStore.players || {}),
                pushLedgerToRemote(workingStore)
              ]);
            }
            const currentSession = workingStore.botChatStates?.[activePlayer.id];
            const hasReceiptUrl = /transactioninfo\.ethiotelecom\.et\/receipt\//i.test(rawText);
            if (detected.action === "play") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              if (!activePlayer.phoneVerified) {
                await sendBotMessage({
                  text: `\u{1F4F1} *\u1208\u1218\u1300\u1218\u122A\u12EB \u130A\u12DC \u1208\u1218\u132B\u12C8\u1275 \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229!*

\u1328\u12CB\u1273\u12CD\u1295 \u1208\u1218\u1300\u1218\u122D \u12A5\u1293 \u12E810 \u1265\u122D \u1266\u1290\u1235 \u1208\u121B\u130D\u1298\u1275 \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 \xAB\u{1F4F1} \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229 (Share Phone)\xBB \u12A0\u12DD\u122B\u122D \u12ED\u132B\u1291\u1362

\u2705 \u12A0\u1295\u12F4 \u1235\u120D\u12AD\u12CE\u1295 \u12AB\u130B\u1229 \u1260\u128B\u120B \u1260\u124B\u121A\u1290\u1275 \u1235\u1208\u121A\u1218\u12D8\u1308\u1265 \u12F5\u130B\u121A \u12A0\u12ED\u1320\u12E8\u1241\u121D!`,
                  parse_mode: "Markdown",
                  reply_markup: defaultReplyKeyboard
                });
              } else {
                await sendBotMessage({
                  text: `\u{1F3AE} *Hey! Bingo (\u1204\u12ED \u1262\u1295\u130E)\u1295 \u1208\u1218\u132B\u12C8\u1275 \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 \xAB\u12ED\u132B\u12C8\u1271 \u{1F3B2}\xBB \u12A0\u12DD\u122B\u122D \u12ED\u132B\u1291!*

\u{1F4B0} \u1240\u122A \u1202\u1233\u1265\u12CE: *${activePlayer.playWallet} Birr*`,
                  parse_mode: "Markdown",
                  reply_markup: {
                    inline_keyboard: [
                      [
                        {
                          text: "\u12ED\u132B\u12C8\u1271 \u{1F3B2} (Open Hey! Bingo)",
                          web_app: { url: signedPlayUrl }
                        }
                      ]
                    ]
                  }
                });
              }
            } else if (detected.action === "balance") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              await sendBotMessage({
                text: `\u{1F4B0} *\u12E8\u12A5\u122D\u1235\u12CE \u1240\u122A \u1202\u1233\u1265 (Wallet Balance)*

\u{1F3B2} *\u12E8\u1218\u132B\u12C8\u127B \u1202\u1233\u1265 (Play Wallet):* ${activePlayer.playWallet} Birr
\u{1F4B5} *\u12CB\u1293 \u1202\u1233\u1265 (Main Wallet):* ${activePlayer.mainWallet} Birr
\u{1F381} *\u1260\u122A\u1348\u122B\u120D \u12E8\u1270\u1308\u1298:* ${activePlayer.earnedFromRefs} Birr`,
                parse_mode: "Markdown",
                reply_markup: defaultReplyKeyboard
              });
            } else if (detected.action === "profile") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              await sendBotMessage({
                text: buildBotProfileReply(activePlayer, "profile"),
                parse_mode: "Markdown",
                reply_markup: defaultReplyKeyboard
              });
            } else if (detected.action === "deposit") {
              if (!activePlayer.phoneVerified) {
                await sendBotMessage({
                  text: "\u{1F4F1} \u1308\u1262 \u12A8\u121B\u12F5\u1228\u130D\u12CE \u1260\u134A\u1275 \u12A5\u1263\u12AD\u12CE \u1218\u1300\u1218\u122A\u12EB \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 \xAB\u{1F4F1} \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229 (Share Phone)\xBB \u12A0\u12DD\u122B\u122D \u1260\u1218\u132B\u1295 \u1235\u120D\u12AD \u1241\u1325\u122D\u12CE\u1295 \u12EB\u130B\u1229\u1362",
                  reply_markup: defaultReplyKeyboard
                });
              } else {
                workingStore = setBotSessionState(workingStore, activePlayer.id, {
                  mode: "deposit_awaiting_receipt",
                  updatedAt: Date.now()
                });
                writeStore(workingStore);
                await sendBotMessage({
                  text: `\u{1F4E5} *\u1308\u1295\u12D8\u1265 \u1308\u1262 \u121B\u12F5\u1228\u130A\u12EB (Telebirr Auto-Verify)*

\u{1F4F1} *Telebirr \u1241\u1325\u122D:* \`${DEPOSIT_ACCOUNTS.Telebirr.accountNumber}\`
\u{1F464} *\u1235\u121D:* Makbel Maregu Mengstie
\u{1F4B5} *\u12A0\u1290\u1235\u1270\u129B \u1308\u1262:* ${MIN_DEPOSIT_BIRR} \u1265\u122D

\u{1F4CC} *\u12A0\u1201\u1295 \u12E8\u121A\u12A8\u1270\u1208\u12CD\u1295 \u12EB\u12F5\u122D\u1309:*
1. \u1260\u1274\u120C\u1265\u122D \u12A8\u120B\u12ED \u12C8\u12F3\u1208\u12CD \u1241\u1325\u122D \u1308\u1295\u12D8\u1265 \u12ED\u120B\u12A9\u1362
2. \u12E8\u12F0\u1228\u1230\u12CE\u1275\u1295 \u12E8\u1274\u120C\u1265\u122D \u12F0\u1228\u1230\u129D \u120A\u1295\u12AD (\`https://transactioninfo.ethiotelecom.et/receipt/...\`)\u1363 Transaction ID \u12C8\u12ED\u121D \u1219\u1209 SMS \u1260\u1240\u1325\u1273 \u12A5\u12DA\u1205 \u12ED\u120B\u12A9!`,
                  parse_mode: "Markdown",
                  reply_markup: defaultReplyKeyboard
                });
              }
            } else if (detected.action === "withdraw") {
              if (!activePlayer.phoneVerified) {
                await sendBotMessage({
                  text: "\u{1F4F1} \u1308\u1295\u12D8\u1265 \u12A8\u121B\u12CD\u1323\u1275\u12CE \u1260\u134A\u1275 \u12A5\u1263\u12AD\u12CE \u1218\u1300\u1218\u122A\u12EB \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 \xAB\u{1F4F1} \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229 (Share Phone)\xBB \u12A0\u12DD\u122B\u122D \u1260\u1218\u132B\u1295 \u1235\u120D\u12AD \u1241\u1325\u122D\u12CE\u1295 \u12EB\u130B\u1229\u1362",
                  reply_markup: defaultReplyKeyboard
                });
              } else if (activePlayer.playWallet < MIN_WITHDRAW_BIRR) {
                workingStore = setBotSessionState(workingStore, activePlayer.id, null);
                writeStore(workingStore);
                await sendBotMessage({
                  text: `\u{1F4E4} *\u1308\u1295\u12D8\u1265 \u121B\u12CD\u1323\u1275 (Withdraw)*

\u26A0\uFE0F \u12A0\u1290\u1235\u1270\u129B\u12CD \u12E8\u121B\u12CD\u132B \u1218\u1320\u1295 *${MIN_WITHDRAW_BIRR} \u1265\u122D* \u1290\u12CD\u1362
\u{1F4B0} \u12E8\u12A5\u122D\u1235\u12CE \u1240\u122A \u1202\u1233\u1265: *${activePlayer.playWallet} Birr*

\u1328\u12CB\u1273 \u1260\u121B\u1238\u1290\u134D \u12C8\u12ED\u121D \u1308\u1262 \u1260\u121B\u12F5\u1228\u130D \u1202\u1233\u1265\u12CE 100 \u1265\u122D \u1232\u121E\u120B \u1260\u1240\u1325\u1273 \u121B\u12CD\u1323\u1275 \u12ED\u127D\u120B\u1209\u1362`,
                  parse_mode: "Markdown",
                  reply_markup: defaultReplyKeyboard
                });
              } else {
                workingStore = setBotSessionState(workingStore, activePlayer.id, {
                  mode: "withdraw_awaiting_amount",
                  updatedAt: Date.now()
                });
                writeStore(workingStore);
                await sendBotMessage({
                  text: `\u{1F4E4} *\u1308\u1295\u12D8\u1265 \u121B\u12CD\u1323\u1275 (Withdraw)*

\u{1F4B0} *\u12EB\u1208\u12CE\u1275 \u1202\u1233\u1265:* ${activePlayer.playWallet} Birr
\u{1F4B5} *\u12A0\u1290\u1235\u1270\u129B \u12C8\u132A:* ${MIN_WITHDRAW_BIRR} \u1265\u122D

\u{1F4CC} *\u121B\u12CD\u1323\u1275 \u12E8\u121A\u1348\u120D\u1309\u1275\u1295 \u12E8\u1265\u122D \u1218\u1320\u1295 \u12ED\u133B\u1349* (\u1208\u121D\u1233\u120C \`150\` \u12C8\u12ED\u121D \u12A8\u1235\u120D\u12AD\u12CE \u130B\u122D \`150 0911223344\`)\u1361`,
                  parse_mode: "Markdown",
                  reply_markup: defaultReplyKeyboard
                });
              }
            } else if (detected.action === "rules") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              await sendBotMessage({
                text: `\u{1F3C6} *\u12E8Hey! Bingo \u12E8\u121B\u1238\u1290\u134A\u12EB \u1205\u130E\u127D*

1. *\u12E8\u1328\u12CB\u1273 \u12AD\u134D\u120E\u127D:* 10 \u1265\u122D \u12A5\u1293 20 \u1265\u122D \u12AD\u134D\u120E\u127D \u12A0\u1209\u1362
2. *\u12AB\u122D\u1274\u120B \u1218\u121D\u1228\u1325:* \u1260\u12A5\u12EB\u1295\u12F3\u1295\u12F1 \u12D9\u122D 30 \u1230\u12AE\u1295\u12F5 \u12E8\u1218\u121D\u1228\u132B \u130A\u12DC \u12A0\u1208\u12CE\u1275\u1364 \u12A5\u1235\u12A8 2 \u12AB\u122D\u1274\u120B \u1218\u12EB\u12DD \u12ED\u127B\u120B\u120D\u1362
3. *\u12A0\u1238\u1293\u134A \u1218\u1206\u1295:* \u1260\u12AB\u122D\u1274\u120B\u12CE \u120B\u12ED \u12A0\u1295\u12F5 \u1219\u1209 *\u12A0\u130D\u12F5\u121D (Row)*\u1363 *\u1240\u1325\u1273 (Column)* \u12C8\u12ED\u121D *\u1230\u12EB\u134D (Diagonal)* \u1218\u1235\u1218\u122D \u1232\u12D8\u130B *BINGO!* \u1241\u120D\u134D\u1295 \u12ED\u132B\u1291\u1362
4. *\u123D\u120D\u121B\u1275 (Derash):* \u12E8\u1320\u1245\u120B\u120B\u12CD \u12AB\u122D\u1274\u120B \u12F5\u121D\u122D \u1265\u122D (Pot) \u1208\u12A0\u1238\u1293\u134A\u12CD \u12ED\u1230\u1323\u120D (\u12A81 \u1260\u120B\u12ED \u12A0\u1238\u1293\u134A \u12AB\u1208 \u12A5\u12A9\u120D \u12ED\u12AB\u1348\u120B\u1209)\u1362`,
                parse_mode: "Markdown",
                reply_markup: defaultReplyKeyboard
              });
            } else if (detected.action === "transactions") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              const userTxs = (workingStore.transactions || []).filter(
                (t) => t.userId === activePlayer.id || activePlayer.phone && t.userPhone === activePlayer.phone
              ).slice(0, 8);
              const txLines = userTxs.length > 0 ? userTxs.map((t, idx) => {
                const badge = t.status === "success" ? "\u2705" : t.status === "failed" ? "\u274C" : "\u23F3";
                return `${idx + 1}. ${badge} *${escapeMd(t.type.toUpperCase())}* \u2014 *${t.amount} Birr* (${escapeMd(t.method || "-")})
   \u{1F552} ${escapeMd(t.timestamp || "")}`;
              }).join("\n") : "\u{1F4ED} \u12A5\u1235\u12AB\u1201\u1295 \u121D\u1295\u121D \u12E8\u1270\u1218\u12D8\u1308\u1260 \u130D\u1265\u12ED\u1275 \u12E8\u1208\u12CE\u1275\u121D\u1362";
              await sendBotMessage({
                text: `\u{1F9FE} *\u12E8\u1245\u122D\u1265 \u130A\u12DC \u130D\u1265\u12ED\u1276\u127D (Transactions)*

\u{1F4B0} \u1240\u122A \u1202\u1233\u1265: *${activePlayer.playWallet} Birr*

${txLines}`,
                parse_mode: "Markdown",
                reply_markup: defaultReplyKeyboard
              });
            } else if (detected.action === "invite") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              const resolvedBot = await resolveTelegramBotUsername(botToken);
              const inviteLink = buildTelegramInviteLink(
                activePlayer.inviteCode,
                resolvedBot,
                activePlayer.id
              );
              const shareUrl = buildTelegramShareUrl(inviteLink);
              await sendBotMessage({
                text: `\u{1F517} *\u1313\u12F0\u129B\u12CE\u1295 \u130B\u1265\u12D8\u12CD \u1260\u1290\u1343 \u1265\u122D \u12EB\u130D\u1299!*

\u{1F381} \u1260\u12A5\u122D\u1235\u12CE \u120A\u1295\u12AD \u12E8\u1270\u1218\u12D8\u1308\u1260 \u1313\u12F0\u129B\u12CE \u1232\u1240\u120B\u1240\u120D *5 \u1265\u122D* \u12C8\u12F2\u12EB\u12CD\u1291 \u12C8\u12F0 \u1202\u1233\u1265\u12CE \u12ED\u1308\u1263\u120D!

\u{1F39F}\uFE0F *Invite Code:* \`${escapeMd(activePlayer.inviteCode)}\`
\u{1F517} *\u12E8\u12A5\u122D\u1235\u12CE \u1218\u130B\u1260\u12E3 \u120A\u1295\u12AD:*
\`${inviteLink}\`

\u{1F465} *\u12E8\u1270\u130B\u1260\u12D9:* ${activePlayer.friendsJoined} | \u{1F4B0} *\u12E8\u1270\u1308\u1298:* ${activePlayer.earnedFromRefs} Birr`,
                parse_mode: "Markdown",
                reply_markup: {
                  inline_keyboard: [
                    [
                      {
                        text: "\u{1F4E4} \u1208\u1313\u12F0\u129B \u1208\u1218\u120B\u12AD (Share Invite Link)",
                        url: shareUrl
                      }
                    ]
                  ]
                }
              });
            } else if (detected.action === "support") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              await sendBotMessage({
                text: "\u{1F4DE} \u1208\u12A5\u122D\u12F3\u1273 @lij_makbel \u120B\u12ED \u12EB\u1290\u130B\u130D\u1229\u1295\u1362",
                reply_markup: defaultReplyKeyboard
              });
            } else if (detected.action === "register") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              await sendBotMessage({
                text: buildBotProfileReply(activePlayer, "register"),
                parse_mode: "Markdown",
                reply_markup: defaultReplyKeyboard
              });
            } else if (detected.action === null && (currentSession?.mode === "deposit_awaiting_receipt" || hasReceiptUrl)) {
              if (!activePlayer.phoneVerified) {
                await sendBotMessage({
                  text: "\u{1F4F1} \u1308\u1262 \u12A8\u121B\u12F5\u1228\u130D\u12CE \u1260\u134A\u1275 \u12A5\u1263\u12AD\u12CE \u1218\u1300\u1218\u122A\u12EB \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 \xAB\u{1F4F1} \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229 (Share Phone)\xBB \u12A0\u12DD\u122B\u122D \u1260\u1218\u132B\u1295 \u1235\u120D\u12AD \u1241\u1325\u122D\u12CE\u1295 \u12EB\u130B\u1229\u1362",
                  reply_markup: defaultReplyKeyboard
                });
              } else {
                const depResult = await executeTelebirrDeposit({
                  store: workingStore,
                  player: activePlayer,
                  isTelegramSession: true,
                  isGuestSession: false,
                  rawInput: rawText,
                  expectedAmount: null,
                  allowUnreachablePendingFallback: false
                });
                if (!depResult.ok) {
                  await sendBotMessage({
                    text: `\u274C ${depResult.error}`,
                    reply_markup: defaultReplyKeyboard
                  });
                } else {
                  const cleared = setBotSessionState(
                    depResult.store,
                    depResult.player.id,
                    null
                  );
                  writeStore(cleared);
                  await notifyAdminTransaction({
                    botToken,
                    store: cleared,
                    tx: depResult.tx,
                    player: depResult.player,
                    autoApproved: depResult.autoApproved
                  });
                  await sendBotMessage({
                    text: `\u2705 *\u12AD\u134D\u12EB\u12CE \u1260\u1275\u12AD\u12AD\u120D \u1270\u1228\u130B\u130D\u1327\u120D!*

\u{1F4B5} *\u1308\u1262 \u12E8\u1206\u1290 \u1265\u122D:* ${depResult.creditAmount} Birr
\u{1F9FE} *Transaction ID:* \`${escapeMd(depResult.txId)}\`
\u{1F4B0} *\u12A0\u12F2\u1231 \u1240\u122A \u1202\u1233\u1265:* ${depResult.player.playWallet} Birr

\u12A0\u1201\u1295 \xAB\u12ED\u132B\u12C8\u1271 \u{1F3B2}\xBB \u1270\u132D\u1290\u12CD \u1218\u132B\u12C8\u1275 \u12ED\u127D\u120B\u1209 \u2014 \u1202\u1233\u1265\u12CE \u1260 Mini App \u120B\u12ED\u121D \u12C8\u12F2\u12EB\u12CD\u1291 \u1273\u12F5\u1237\u120D!`,
                    parse_mode: "Markdown",
                    reply_markup: defaultReplyKeyboard
                  });
                }
              }
            } else if (detected.action === null && (currentSession?.mode === "withdraw_awaiting_amount" || currentSession?.mode === "withdraw_awaiting_account")) {
              const parsedWd = parseBotWithdrawMessage(rawText);
              const resolvedAmount = parsedWd.amount ?? (currentSession.mode === "withdraw_awaiting_account" ? currentSession.amount : void 0);
              if (!resolvedAmount || !Number.isFinite(resolvedAmount) || resolvedAmount < MIN_WITHDRAW_BIRR) {
                await sendBotMessage({
                  text: `\u26A0\uFE0F \u12A5\u1263\u12AD\u12CE \u1275\u12AD\u12AD\u1208\u129B \u12E8\u1265\u122D \u1218\u1320\u1295 \u12EB\u1235\u1308\u1261 (\u12A0\u1290\u1235\u1270\u129B *${MIN_WITHDRAW_BIRR} \u1265\u122D*\u1363 \u12A8\u134D\u1270\u129B *${activePlayer.playWallet} \u1265\u122D*)\u1362`,
                  parse_mode: "Markdown",
                  reply_markup: defaultReplyKeyboard
                });
              } else if (resolvedAmount > activePlayer.playWallet) {
                await sendBotMessage({
                  text: `\u26A0\uFE0F \u12EB\u1208\u12CE\u1275 \u1202\u1233\u1265 (${activePlayer.playWallet} Birr) \u12A0\u12ED\u1260\u1243\u121D! \u12A5\u1263\u12AD\u12CE ${activePlayer.playWallet} \u1265\u122D \u12C8\u12ED\u121D \u12A8\u12DA\u12EB \u1260\u1273\u127D \u12ED\u133B\u1349\u1362`,
                  reply_markup: defaultReplyKeyboard
                });
              } else if (!parsedWd.method || !parsedWd.accountNumber) {
                workingStore = setBotSessionState(workingStore, activePlayer.id, {
                  mode: "withdraw_awaiting_account",
                  amount: resolvedAmount,
                  updatedAt: Date.now()
                });
                writeStore(workingStore);
                await sendBotMessage({
                  text: `\u2705 *${resolvedAmount} \u1265\u122D* \u1208\u121B\u12CD\u1323\u1275 \u12A0\u1201\u1295 \u1265\u1229 \u12E8\u121A\u120B\u12AD\u1260\u1275\u1295 *\u12E8\u1274\u120C\u1265\u122D \u1235\u120D\u12AD \u1241\u1325\u122D* (\u1208\u121D\u1233\u120C \`0911223344\`) \u12C8\u12ED\u121D *\u12E8 CBE \u1202\u1233\u1265 \u1241\u1325\u122D* (\u1208\u121D\u1233\u120C \`CBE 1000321337124\`) \u12ED\u133B\u1349\u1361`,
                  parse_mode: "Markdown",
                  reply_markup: defaultReplyKeyboard
                });
              } else {
                const wdValidation = validateWithdrawInput({
                  amount: resolvedAmount,
                  method: parsedWd.method,
                  accountNumber: parsedWd.accountNumber,
                  playWallet: activePlayer.playWallet
                });
                if (!wdValidation.valid) {
                  await sendBotMessage({
                    text: `\u26A0\uFE0F ${wdValidation.error}`,
                    reply_markup: defaultReplyKeyboard
                  });
                } else {
                  const wdUpdated = createWithdrawalTransaction(
                    {
                      user: activePlayer,
                      transactions: workingStore.transactions,
                      leaderboard: workingStore.leaderboard
                    },
                    {
                      id: `wd-${crypto3.randomBytes(5).toString("hex")}`,
                      amount: resolvedAmount,
                      method: parsedWd.method,
                      accountNumber: parsedWd.accountNumber,
                      timestamp: `Today, ${formatNow()}`
                    }
                  );
                  let nextStore = persistPlayerUpdate(
                    workingStore,
                    wdUpdated.user,
                    true,
                    wdUpdated.transactions,
                    void 0,
                    false
                  );
                  nextStore = setBotSessionState(nextStore, wdUpdated.user.id, null);
                  if (isOwnerIdentity(wdUpdated.user)) {
                    nextStore = {
                      ...nextStore,
                      user: { ...nextStore.user, playWallet: wdUpdated.user.playWallet }
                    };
                  }
                  writeStore(nextStore);
                  await Promise.all([
                    pushPlayersToRemote(nextStore.players || {}),
                    pushLedgerToRemote(nextStore)
                  ]);
                  await notifyAdminTransaction({
                    botToken,
                    store: nextStore,
                    tx: wdUpdated.transactions[0],
                    player: wdUpdated.user
                  });
                  await sendBotMessage({
                    text: `\u2705 *\u12E8\u1308\u1295\u12D8\u1265 \u121B\u12CD\u132B \u1325\u12EB\u1244\u12CE \u1270\u120D\u12B3\u120D!*

\u{1F4B8} *\u1218\u1320\u1295:* ${resolvedAmount} Birr
\u{1F3E6} *\u1218\u1295\u1308\u12F5:* ${parsedWd.method}
\u{1F4F1} *\u12A0\u12AB\u12CD\u1295\u1275:* \`${escapeMd(parsedWd.accountNumber)}\`
\u{1F4B0} *\u1240\u122A \u1202\u1233\u1265:* ${wdUpdated.user.playWallet} Birr

\u23F3 \u12A0\u12F5\u121A\u1291 \u12A5\u1295\u12F3\u1228\u130B\u1308\u1320 \u1308\u1295\u12D8\u1261 \u12C8\u12F0 \u12A0\u12AB\u12CD\u1295\u1275\u12CE \u12ED\u120B\u12AB\u120D (\u1260 Mini App Wallet \u12CD\u1235\u1325\u121D \u1273\u12F5\u1237\u120D)\u1362`,
                    parse_mode: "Markdown",
                    reply_markup: defaultReplyKeyboard
                  });
                }
              }
            } else if (detected.action === "start") {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              if (activePlayer.phoneVerified) {
                await sendBotMessage({
                  text: `\u1230\u120B\u121D ${escapeMd(activePlayer.name)}! \u{1F44B}

\u12C8\u12F0 *Hey! Bingo (\u1204\u12ED \u1262\u1295\u130E)* \u1260\u12F0\u1205\u1293 \u1218\u1321!
\u12A8\u1273\u127D \u12EB\u1209\u1275\u1295 \u12E8\u121C\u1291 \u12A0\u12DD\u122B\u122E\u127D \u1260\u1218\u1320\u1240\u121D \u1328\u12CB\u1273 \u1218\u1300\u1218\u122D\u1363 \u1240\u122A \u1202\u1233\u1265 \u121B\u12E8\u1275\u1363 \u1308\u1295\u12D8\u1265 \u121B\u1235\u1308\u1263\u1275\u1293 \u121B\u12CD\u1323\u1275 \u12ED\u127D\u120B\u1209 \u{1F3B2}`,
                  parse_mode: "Markdown",
                  reply_markup: defaultReplyKeyboard
                });
              } else {
                await sendBotMessage({
                  text: `\u1230\u120B\u121D ${escapeMd(activePlayer.name)}! \u{1F44B}

\u12C8\u12F0 *Hey! Bingo (\u1204\u12ED \u1262\u1295\u130E)* \u1260\u12F0\u1205\u1293 \u1218\u1321!

\u{1F4F1} \u1328\u12CB\u1273\u12CD\u1295 \u1208\u1218\u1300\u1218\u122D \u12A5\u1293 \u12E810 \u1265\u122D \u1266\u1290\u1235 \u1208\u121B\u130D\u1298\u1275 \u12A8\u1273\u127D \u12EB\u1208\u12CD\u1295 *\xAB\u{1F4F1} \u1235\u120D\u12AD\u12CE\u1295 \u12EB\u130B\u1229 (Share Phone)\xBB* \u12E8\u121A\u1208\u12CD\u1295 \u12A0\u12DD\u122B\u122D \u12ED\u132B\u1291\u1362 \u12A5\u1295\u12F2\u1201\u121D \u12E8\u1262\u1295\u130E \u121C\u1291\u12CE\u127D\u1295 \u1218\u1320\u1240\u121D \u12ED\u127D\u120B\u1209 \u{1F3B2}`,
                  parse_mode: "Markdown",
                  reply_markup: defaultReplyKeyboard
                });
              }
            } else {
              workingStore = setBotSessionState(workingStore, activePlayer.id, null);
              writeStore(workingStore);
              await sendBotMessage({
                text: `\u1230\u120B\u121D ${escapeMd(activePlayer.name)}! \u{1F44B}

\u12C8\u12F0 *Hey! Bingo (\u1204\u12ED \u1262\u1295\u130E)* \u1260\u12F0\u1205\u1293 \u1218\u1321!
\u12A8\u1273\u127D \u12EB\u1209\u1275\u1295 \u12E8\u121C\u1291 \u12A0\u12DD\u122B\u122E\u127D \u1260\u1218\u1320\u1240\u121D \u1328\u12CB\u1273 \u1218\u1300\u1218\u122D\u1363 \u1240\u122A \u1202\u1233\u1265 \u121B\u12E8\u1275\u1363 \u1308\u1295\u12D8\u1265 \u121B\u1235\u1308\u1263\u1275\u1293 \u121B\u12CD\u1323\u1275 \u12ED\u127D\u120B\u1209 \u{1F3B2}`,
                parse_mode: "Markdown",
                reply_markup: defaultReplyKeyboard
              });
            }
          }
        } catch {
        }
      });
      if (res.headersSent) return;
    }
    res.json({ ok: true });
  });
  app2.get("/api/telegram/status", requireAdmin, async (req, res) => {
    const botToken = getTelegramBotToken();
    const defaultWebAppUrl = resolveWebAppUrl(req);
    if (!botToken) {
      res.json({
        configured: false,
        defaultWebAppUrl,
        error: "TELEGRAM_BOT_TOKEN is not set in server environment variables."
      });
      return;
    }
    try {
      const [meRes, whRes] = await Promise.all([
        fetch(`https://api.telegram.org/bot${botToken}/getMe`),
        fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`)
      ]);
      const meData = await meRes.json();
      const whData = await whRes.json();
      res.json({
        configured: true,
        botUsername: meData.result?.username || "",
        webhookUrl: whData.result?.url || "",
        pendingUpdateCount: whData.result?.pending_update_count || 0,
        lastErrorMessage: whData.result?.last_error_message || "",
        defaultWebAppUrl
      });
    } catch {
      res.status(502).json({
        configured: true,
        defaultWebAppUrl,
        error: "Failed to reach Telegram Bot API."
      });
    }
  });
  app2.post("/api/telegram/setup-webhook", requireAdmin, async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({
        error: "TELEGRAM_BOT_TOKEN is not configured in Vercel/Server secrets."
      });
      return;
    }
    const bodyUrl = req.body?.webAppUrl;
    const targetUrl = normalizeHttpsUrl(bodyUrl) || resolveWebAppUrl(req);
    if (!targetUrl) {
      res.status(400).json({
        error: "Please enter a valid public HTTPS URL (for example https://your-app.vercel.app)."
      });
      return;
    }
    let warning = "";
    try {
      const probe = await fetch(`${targetUrl}/api/health`, {
        method: "GET",
        redirect: "manual"
      });
      const location = probe.headers.get("location") || "";
      if (probe.status >= 300 && probe.status < 400 && location.includes("vercel.com/sso") || probe.status === 401 || probe.status === 403) {
        warning = "Telegram bot is now pointed to this URL, but Vercel Deployment Protection (SSO Login) is currently blocking public access. Turn OFF Vercel Authentication in Project Settings -> Deployment Protection so Telegram users can open it.";
      }
    } catch {
      res.status(400).json({
        error: `Could not reach ${targetUrl}/api/health. Make sure the latest code is deployed to Vercel.`
      });
      return;
    }
    const webhookUrl = `${targetUrl}/api/telegram/webhook`;
    const secretToken = getWebhookSecret(botToken);
    try {
      const [whRes, menuRes, cmdRes, meRes] = await Promise.all([
        fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: webhookUrl,
            secret_token: secretToken,
            allowed_updates: ["message", "callback_query"]
          })
        }),
        fetch(`https://api.telegram.org/bot${botToken}/setChatMenuButton`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            menu_button: {
              type: "web_app",
              text: "\u{1F3AE} Play Bingo",
              web_app: { url: targetUrl }
            }
          })
        }),
        fetch(`https://api.telegram.org/bot${botToken}/setMyCommands`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            commands: [
              { command: "play", description: "\u12ED\u132B\u12C8\u1271 \u{1F3B2} (Play Hey! Bingo)" },
              { command: "register", description: "\u12ED\u1218\u12DD\u1308\u1261 \u{1F4C4} (Register Phone)" },
              { command: "balance", description: "\u1240\u122A \u1202\u1233\u1265 \u{1F4B0} (Wallet Balance)" },
              { command: "withdraw", description: "\u12C8\u132A \u1208\u121B\u12F5\u1228\u130D \u{1F4E4} (Withdraw Birr)" },
              { command: "deposit", description: "\u1308\u1262 \u1208\u121B\u12F5\u1228\u130D \u{1F4E5} (Deposit Birr)" },
              { command: "rules", description: "\u12E8\u121B\u1238\u1290\u134A\u12EB \u1205\u130E\u127D \u{1F3C6} (Winning Rules)" },
              { command: "profile", description: "\u1355\u122E\u134B\u12ED\u120D \u{1F464} (My Profile)" },
              { command: "support", description: "\u12A5\u122D\u12F3\u1273 \u{1F4DE} (Support)" },
              { command: "invite", description: "\u1208\u1313\u12F0\u129B \u1208\u1218\u120B\u12AD \u{1F517} (Invite Friends)" }
            ]
          })
        }),
        fetch(`https://api.telegram.org/bot${botToken}/getMe`)
      ]);
      const whData = await whRes.json();
      const menuData = await menuRes.json();
      const meData = await meRes.json();
      if (!whData.ok || !menuData.ok) {
        res.status(502).json({
          error: whData.description || menuData.description || "Telegram rejected webhook or menu button update."
        });
        return;
      }
      res.json({
        ok: true,
        botUsername: meData.result?.username || "",
        webhookUrl,
        webAppUrl: targetUrl,
        warning: warning || void 0
      });
    } catch {
      res.status(502).json({ error: "Failed to connect with Telegram Bot API." });
    }
  });
  app2.post("/api/telegram/verify-contact", async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(503).json({ error: "TELEGRAM_BOT_TOKEN is not configured on server." });
      return;
    }
    const rawInitData = req.headers["x-telegram-init-data"];
    const initData = Array.isArray(rawInitData) ? rawInitData[0] : rawInitData || "";
    const tgIdentity = extractVerifiedTelegramUser(initData, botToken);
    if (!tgIdentity) {
      res.status(401).json({ error: "Invalid Telegram session." });
      return;
    }
    const { contactResponse } = req.body;
    if (typeof contactResponse !== "string" || !contactResponse.trim()) {
      res.status(400).json({ error: "Missing Telegram contact payload." });
      return;
    }
    const contact = extractVerifiedTelegramContact(contactResponse, botToken);
    if (!contact) {
      res.status(400).json({ error: "Could not verify shared Telegram phone number." });
      return;
    }
    if (contact.userId !== tgIdentity.id) {
      res.status(403).json({ error: "You must share your own Telegram phone number." });
      return;
    }
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const mergedPlayers = await syncPlayersFromRemote(rawStore.players || {});
      const store = mergedPlayers !== rawStore.players ? { ...rawStore, players: mergedPlayers } : rawStore;
      const mergedIdentity = {
        id: tgIdentity.id,
        name: tgIdentity.name || contact.name,
        username: tgIdentity.username
      };
      const upserted = upsertTelegramPlayer(store, mergedIdentity, contact.phone);
      writeStore(upserted.store);
      await pushPlayersToRemote(upserted.store.players || {});
      res.json(publicStateForPlayer(upserted.store, upserted.player, true));
    });
  });
  app2.post("/api/telegram/register-phone", async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: "Active player session required." });
      return;
    }
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const synced = await syncFullStoreFromRemote(rawStore);
      const fbHydrated = await hydrateRequestTelegramFromFirestore(synced.store, req);
      const ctx = resolveActiveContext(fbHydrated.store, req);
      if (ctx.player.phone && ctx.player.phoneVerified) {
        res.json(
          publicStateForPlayer(
            ctx.store,
            ctx.player,
            ctx.isTelegramSession || ctx.isGuestSession
          )
        );
        return;
      }
      const { phone } = req.body || {};
      if (!isValidEthiopianPhone(phone || "")) {
        res.status(400).json({ error: "\u1275\u12AD\u12AD\u1208\u129B \u12E8\u12A2\u1275\u12EE\u1335\u12EB \u1235\u120D\u12AD \u1241\u1325\u122D \u12EB\u1235\u1308\u1261 (\u1208\u121D\u1233\u120C 0911223344)\u1362" });
        return;
      }
      const canonicalPhone = canonicalTelegramPhone(phone || "");
      if (isOwnerPhone(canonicalPhone) && !isOwnerUsername(ctx.player.username)) {
        res.status(403).json({
          error: "This phone number belongs to the verified platform owner and requires Telegram contact verification."
        });
        return;
      }
      const nowMs = Date.now();
      const nowStamp = `${new Date(nowMs).toLocaleDateString()} ${formatNow()}`;
      if (ctx.isTelegramSession) {
        const identity = {
          id: ctx.player.id,
          name: ctx.player.name,
          username: ctx.player.username || ""
        };
        const upserted = upsertTelegramPlayer(ctx.store, identity, canonicalPhone, {
          fromBotStart: true
        });
        writeStore(upserted.store);
        await Promise.all([
          pushSinglePlayerToRemote(upserted.player),
          pushPlayersToRemote(upserted.store.players || {}),
          pushLedgerToRemote(upserted.store)
        ]);
        res.json(publicStateForPlayer(upserted.store, upserted.player, true));
        return;
      }
      const updatedPlayer = {
        ...ctx.player,
        phone: canonicalPhone,
        phoneVerified: true,
        phoneSharedAt: ctx.player.phoneSharedAt || nowStamp,
        phoneSharedAtMs: ctx.player.phoneSharedAtMs || nowMs,
        inviteCode: formatVerifiedInviteCode(ctx.player.name, canonicalPhone),
        updatedAtMs: nowMs
      };
      const nextStore = persistPlayerUpdate(
        ctx.store,
        updatedPlayer,
        false,
        ctx.store.transactions,
        void 0,
        ctx.isGuestSession
      );
      writeStore(nextStore);
      await Promise.all([
        pushLedgerToRemote(nextStore),
        syncBotPlayerToFirestore(updatedPlayer)
      ]);
      res.json(publicStateForPlayer(nextStore, updatedPlayer, ctx.isGuestSession));
    });
  });
  app2.get("/api/state", async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    const rawStore = readStore();
    if (!authCheck.isAuthenticatedPlayer) {
      const [mergedLeaderboard2, botUsername2] = await Promise.all([
        syncLeaderboardFromRemote(rawStore.leaderboard),
        resolveTelegramBotUsername(getTelegramBotToken())
      ]);
      res.json({
        user: {
          id: "guest:anonymous",
          name: "Guest Player",
          username: "guest",
          mainWallet: 0,
          playWallet: 0,
          friendsJoined: 0,
          earnedFromRefs: 0,
          inviteCode: "",
          avatar: "G"
        },
        transactions: [],
        leaderboard: mergedLeaderboard2,
        isServerless: IS_VERCEL,
        isOwner: false,
        authenticated: false,
        botUsername: botUsername2
      });
      return;
    }
    const remoteSync = await syncFullStoreFromRemote(rawStore);
    const fbHydrated = await hydrateRequestTelegramFromFirestore(remoteSync.store, req);
    let hydratedStore = fbHydrated.store;
    let ctx = resolveActiveContext(hydratedStore, req);
    let guestHydrated = false;
    if (!ctx.isTelegramSession && ctx.player.id && !ctx.player.phoneVerified) {
      const fbGuest = await hydrateTelegramPlayerFromFirestore(ctx.store, ctx.player.id);
      if (fbGuest.changed) {
        hydratedStore = fbGuest.store;
        ctx = resolveActiveContext(hydratedStore, req);
        guestHydrated = true;
      }
    }
    const [mergedLeaderboard, botUsername] = await Promise.all([
      syncLeaderboardFromRemote(ctx.store.leaderboard),
      resolveTelegramBotUsername(getTelegramBotToken())
    ]);
    const syncedStore = mergedLeaderboard !== ctx.store.leaderboard ? { ...ctx.store, leaderboard: mergedLeaderboard } : ctx.store;
    if (ctx.changed || remoteSync.changed || fbHydrated.changed || guestHydrated || mergedLeaderboard !== ctx.store.leaderboard) {
      writeStore(syncedStore);
    }
    const playerSyncKey = `${ctx.player.id}:${ctx.player.playWallet}:${ctx.player.phone || ""}:${Boolean(ctx.player.phoneVerified)}:${syncedStore.transactions.length}`;
    const needsInitialFirestoreSync = !syncedPlayersThisProcess.has(playerSyncKey);
    if (ctx.changed || needsInitialFirestoreSync) {
      syncedPlayersThisProcess.add(playerSyncKey);
      if (syncedPlayersThisProcess.size > 500) {
        syncedPlayersThisProcess.clear();
      }
      if (IS_VERCEL) {
        if (ctx.changed) {
          await Promise.all([
            ctx.isTelegramSession ? pushSinglePlayerToRemote(ctx.player) : Promise.resolve(),
            pushLedgerToRemote(syncedStore)
          ]);
        }
      } else {
        if (ctx.changed && ctx.isTelegramSession) {
          void pushSinglePlayerToRemote(ctx.player);
        }
        void pushLedgerToRemote(syncedStore);
      }
    }
    res.json(
      publicStateForPlayer(
        syncedStore,
        ctx.player,
        ctx.isTelegramSession || ctx.isGuestSession,
        botUsername
      )
    );
  });
  app2.post("/api/deposit", async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: "Active player session required to deposit." });
      return;
    }
    const { amount, method, transactionId } = req.body;
    const numericAmount = Number(amount);
    const validation = validateDepositInput({
      amount: numericAmount,
      method,
      transactionId
    });
    if (!validation.valid) {
      res.status(400).json({ error: validation.error });
      return;
    }
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const fbHydrated = await hydrateRequestTelegramFromFirestore(remoteSync.store, req);
      if (remoteSync.changed || fbHydrated.changed) {
        writeStore(fbHydrated.store);
      }
      const ctx = resolveActiveContext(fbHydrated.store, req);
      if (ctx.isTelegramSession && !ctx.player.phoneVerified) {
        res.status(403).json({
          error: "Please share your phone number first to register your account."
        });
        return;
      }
      const result = await executeTelebirrDeposit({
        store: ctx.store,
        player: ctx.player,
        isTelegramSession: ctx.isTelegramSession,
        isGuestSession: ctx.isGuestSession,
        rawInput: transactionId,
        expectedAmount: numericAmount,
        allowUnreachablePendingFallback: true
      });
      if (!result.ok) {
        res.status(result.statusCode).json({ error: result.error });
        return;
      }
      await notifyAdminTransaction({
        botToken: getTelegramBotToken(),
        store: result.store,
        tx: result.tx,
        player: result.player,
        autoApproved: result.autoApproved
      });
      if (!result.autoApproved) {
        await notifyPlayerPending({
          botToken: getTelegramBotToken(),
          store: result.store,
          tx: result.tx
        });
      }
      res.status(201).json({
        ...publicStateForPlayer(
          result.store,
          result.player,
          ctx.isTelegramSession || ctx.isGuestSession
        ),
        autoApproved: result.autoApproved,
        ...result.autoApproved ? { verifiedAmount: result.creditAmount } : {}
      });
    });
  });
  app2.post("/api/transfer", async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: "Active player session required to transfer funds." });
      return;
    }
    const { fromPhone, toPhone, amount } = req.body;
    const numericAmount = Number(amount);
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const fbHydrated = await hydrateRequestTelegramFromFirestore(remoteSync.store, req);
      if (remoteSync.changed || fbHydrated.changed) {
        writeStore(fbHydrated.store);
      }
      const ctx = resolveActiveContext(fbHydrated.store, req);
      if (!ctx.isTelegramSession && !ctx.isGuestSession) {
        res.status(401).json({
          error: "Active player session required to transfer funds."
        });
        return;
      }
      if (ctx.isTelegramSession && !ctx.player.phoneVerified) {
        res.status(403).json({
          error: "Please share your phone number first to transfer from your wallet."
        });
        return;
      }
      if (typeof fromPhone === "string" && fromPhone.trim() && ctx.player.phone && normalizeEthiopianPhone(fromPhone) !== normalizeEthiopianPhone(ctx.player.phone)) {
        res.status(403).json({
          error: "Sender phone must match your own verified wallet phone."
        });
        return;
      }
      const validation = validateTransferInput({
        senderPhone: ctx.player.phone,
        toPhone,
        amount: numericAmount,
        playWallet: ctx.player.playWallet
      });
      if (!validation.valid) {
        res.status(400).json({ error: validation.error });
        return;
      }
      const targetPhone = validation.normalizedToPhone;
      let recipientTarget = null;
      for (const [pid, pl] of Object.entries(ctx.store.players || {})) {
        if (normalizeEthiopianPhone(pl.phone) === targetPhone) {
          recipientTarget = { kind: "player", key: pid, profile: pl };
          break;
        }
      }
      if (!recipientTarget && normalizeEthiopianPhone(ctx.store.user.phone || ctx.store.user.id) === targetPhone) {
        recipientTarget = { kind: "user", key: ctx.store.user.id, profile: ctx.store.user };
      }
      if (!recipientTarget) {
        for (const [gid, gl] of Object.entries(ctx.store.guestSessions || {})) {
          if (normalizeEthiopianPhone(gl.phone) === targetPhone) {
            recipientTarget = { kind: "guest", key: gid, profile: gl };
            break;
          }
        }
      }
      if (!recipientTarget) {
        res.status(404).json({
          error: "Recipient phone number is not registered in Hey Bingo yet."
        });
        return;
      }
      if (recipientTarget.profile.id === ctx.player.id) {
        res.status(400).json({ error: "Cannot transfer to your own wallet." });
        return;
      }
      const senderAfter = {
        ...ctx.player,
        playWallet: Number((ctx.player.playWallet - numericAmount).toFixed(2))
      };
      const recipientAfter = {
        ...recipientTarget.profile,
        playWallet: Number((recipientTarget.profile.playWallet + numericAmount).toFixed(2))
      };
      const nowTime = `Today, ${formatNow()}`;
      const senderTx = {
        id: `trf-out-${crypto3.randomBytes(4).toString("hex")}`,
        userId: ctx.player.id,
        userName: ctx.player.name,
        ...ctx.player.phone ? { userPhone: ctx.player.phone } : {},
        type: "transfer_out",
        amount: numericAmount,
        timestamp: nowTime,
        status: "success",
        method: `To ${recipientAfter.name}`,
        accountNumber: targetPhone
      };
      const recipientTx = {
        id: `trf-in-${crypto3.randomBytes(4).toString("hex")}`,
        userId: recipientAfter.id,
        userName: recipientAfter.name,
        ...recipientAfter.phone ? { userPhone: recipientAfter.phone } : {},
        type: "transfer_in",
        amount: numericAmount,
        timestamp: nowTime,
        status: "success",
        method: `From ${ctx.player.name}`,
        accountNumber: normalizeEthiopianPhone(ctx.player.phone || "") || ctx.player.name
      };
      const nextTransactions = [senderTx, recipientTx, ...ctx.store.transactions];
      let nextStore = persistPlayerUpdate(
        ctx.store,
        senderAfter,
        ctx.isTelegramSession,
        nextTransactions,
        void 0,
        ctx.isGuestSession
      );
      if (recipientTarget.kind === "player") {
        nextStore = {
          ...nextStore,
          players: {
            ...nextStore.players || {},
            [recipientTarget.key]: recipientAfter
          },
          ...isOwnerPhone(targetPhone) ? { user: { ...nextStore.user, playWallet: recipientAfter.playWallet } } : {}
        };
      } else if (recipientTarget.kind === "user") {
        nextStore = {
          ...nextStore,
          user: recipientAfter
        };
      } else {
        nextStore = {
          ...nextStore,
          guestSessions: {
            ...nextStore.guestSessions || {},
            [recipientTarget.key]: recipientAfter
          }
        };
      }
      if (isOwnerPhone(senderAfter.phone) && ctx.isTelegramSession) {
        nextStore = {
          ...nextStore,
          user: { ...nextStore.user, playWallet: senderAfter.playWallet }
        };
      }
      writeStore(nextStore);
      await Promise.all([
        ctx.isTelegramSession || recipientTarget.kind === "player" ? pushPlayersToRemote(nextStore.players || {}) : Promise.resolve(),
        pushLedgerToRemote(nextStore)
      ]);
      res.json({
        ...publicStateForPlayer(
          nextStore,
          senderAfter,
          ctx.isTelegramSession || ctx.isGuestSession
        ),
        transfer: {
          amount: numericAmount,
          toPhone: targetPhone,
          recipientName: recipientAfter.name
        }
      });
    });
  });
  app2.post("/api/withdraw", async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: "Active player session required to withdraw." });
      return;
    }
    const { amount, method, accountNumber, fullName } = req.body;
    const numericAmount = Number(amount);
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const fbHydrated = await hydrateRequestTelegramFromFirestore(remoteSync.store, req);
      if (remoteSync.changed || fbHydrated.changed) {
        writeStore(fbHydrated.store);
      }
      const ctx = resolveActiveContext(fbHydrated.store, req);
      if (ctx.isTelegramSession && !ctx.player.phoneVerified) {
        res.status(403).json({
          error: "Please share your phone number first to register your account."
        });
        return;
      }
      const validation = validateWithdrawInput({
        amount: numericAmount,
        method,
        accountNumber,
        fullName,
        playWallet: ctx.player.playWallet
      });
      if (!validation.valid) {
        res.status(400).json({ error: validation.error });
        return;
      }
      const updated = createWithdrawalTransaction(
        {
          user: ctx.player,
          transactions: ctx.store.transactions,
          leaderboard: ctx.store.leaderboard
        },
        {
          id: `wd-${crypto3.randomBytes(5).toString("hex")}`,
          amount: numericAmount,
          method,
          accountNumber,
          accountName: typeof fullName === "string" && fullName.trim() ? fullName.trim() : ctx.player.name,
          timestamp: `Today, ${formatNow()}`
        }
      );
      let nextStore = persistPlayerUpdate(
        ctx.store,
        updated.user,
        ctx.isTelegramSession,
        updated.transactions,
        void 0,
        ctx.isGuestSession
      );
      if (isOwnerIdentity(updated.user) && ctx.isTelegramSession) {
        nextStore = {
          ...nextStore,
          user: { ...nextStore.user, playWallet: updated.user.playWallet }
        };
      }
      writeStore(nextStore);
      await Promise.all([
        ctx.isTelegramSession ? pushPlayersToRemote(nextStore.players || {}) : Promise.resolve(),
        pushLedgerToRemote(nextStore)
      ]);
      await Promise.all([
        notifyAdminTransaction({
          botToken: getTelegramBotToken(),
          store: nextStore,
          tx: updated.transactions[0],
          player: updated.user
        }),
        notifyPlayerPending({
          botToken: getTelegramBotToken(),
          store: nextStore,
          tx: updated.transactions[0]
        })
      ]);
      res.status(201).json(
        publicStateForPlayer(
          nextStore,
          updated.user,
          ctx.isTelegramSession || ctx.isGuestSession
        )
      );
    });
  });
  app2.post("/api/game/stake", async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: "Active player session required." });
      return;
    }
    const { stake, roomName } = req.body;
    const numericStake = Number(stake);
    if (!Number.isFinite(numericStake) || ![10, 20, 40].includes(numericStake)) {
      res.status(400).json({ error: "Invalid stake amount." });
      return;
    }
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      if (remoteSync.changed) {
        writeStore(remoteSync.store);
      }
      const ctx = resolveActiveContext(remoteSync.store, req);
      if (ctx.player.playWallet < numericStake) {
        res.status(400).json({ error: "Insufficient play wallet balance." });
        return;
      }
      const updatedPlayer = {
        ...ctx.player,
        playWallet: Number((ctx.player.playWallet - numericStake).toFixed(2))
      };
      const cleanRoomName = typeof roomName === "string" && roomName.trim() ? roomName.trim().slice(0, 60) : "Bingo Card";
      const updatedTransactions = [
        {
          id: `stk-${crypto3.randomBytes(5).toString("hex")}`,
          userId: ctx.player.id,
          userName: ctx.player.name,
          ...ctx.player.phone ? { userPhone: ctx.player.phone } : {},
          type: "stake",
          amount: numericStake,
          timestamp: `Today, ${formatNow()}`,
          status: "success",
          method: cleanRoomName
        },
        ...ctx.store.transactions
      ];
      const prevPending = ctx.store.playerTokenMeta?.[ctx.player.id]?.pendingLocalStakes || [];
      const nextPending = [
        ...prevPending,
        { stake: numericStake, roomName: cleanRoomName, ts: Date.now() }
      ].slice(-4);
      const nextStore = persistPlayerUpdate(
        ctx.store,
        updatedPlayer,
        ctx.isTelegramSession,
        updatedTransactions,
        void 0,
        ctx.isGuestSession,
        { pendingLocalStakes: nextPending }
      );
      writeStore(nextStore);
      await Promise.all([
        ctx.isTelegramSession ? pushPlayersToRemote(nextStore.players || {}) : Promise.resolve(),
        pushLedgerToRemote(nextStore)
      ]);
      res.json(
        publicStateForPlayer(
          nextStore,
          updatedPlayer,
          ctx.isTelegramSession || ctx.isGuestSession
        )
      );
    });
  });
  app2.post("/api/game/win", async (req, res) => {
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: "Active player session required." });
      return;
    }
    const { prize, roomName } = req.body;
    const numericPrize = Number(prize);
    if (!Number.isFinite(numericPrize) || numericPrize <= 0) {
      res.status(400).json({ error: "Invalid prize amount." });
      return;
    }
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      if (remoteSync.changed) {
        writeStore(remoteSync.store);
      }
      const ctx = resolveActiveContext(remoteSync.store, req);
      const pendingStakes = ctx.store.playerTokenMeta?.[ctx.player.id]?.pendingLocalStakes || [];
      if (pendingStakes.length === 0) {
        res.status(403).json({ error: "No active local game stake found for this win claim." });
        return;
      }
      const [consumedStake, ...remainingStakes] = pendingStakes;
      const maxAllowedLocalPrize = Math.min(240, consumedStake.stake * 12);
      if (numericPrize > maxAllowedLocalPrize) {
        res.status(400).json({ error: "Claimed prize exceeds maximum round pot." });
        return;
      }
      const baseLeaderboard = await syncLeaderboardFromRemote(ctx.store.leaderboard);
      const existing = baseLeaderboard.find((u) => u.name === ctx.player.name);
      const updatedLeaderboard = (existing ? baseLeaderboard.map(
        (u) => u.name === ctx.player.name ? {
          ...u,
          wonAmount: u.wonAmount + numericPrize,
          gamesPlayed: u.gamesPlayed + 1
        } : u
      ) : [
        ...baseLeaderboard,
        {
          rank: 1,
          name: ctx.player.name,
          avatar: ctx.player.avatar,
          wonAmount: numericPrize,
          gamesPlayed: 1
        }
      ]).sort((a, b) => b.wonAmount - a.wonAmount).map((u, idx) => ({ ...u, rank: idx + 1 }));
      const updatedPlayer = {
        ...ctx.player,
        playWallet: Number((ctx.player.playWallet + numericPrize).toFixed(2))
      };
      const updatedTransactions = [
        {
          id: `win-${crypto3.randomBytes(5).toString("hex")}`,
          userId: ctx.player.id,
          userName: ctx.player.name,
          ...ctx.player.phone ? { userPhone: ctx.player.phone } : {},
          type: "win",
          amount: numericPrize,
          timestamp: `Today, ${formatNow()}`,
          status: "success",
          method: typeof roomName === "string" ? `${roomName} Win` : "Bingo Win"
        },
        ...ctx.store.transactions
      ];
      const nextStore = persistPlayerUpdate(
        ctx.store,
        updatedPlayer,
        ctx.isTelegramSession,
        updatedTransactions,
        updatedLeaderboard,
        ctx.isGuestSession,
        { pendingLocalStakes: remainingStakes }
      );
      writeStore(nextStore);
      await Promise.all([
        pushLeaderboardToRemote(nextStore.leaderboard),
        ctx.isTelegramSession ? pushPlayersToRemote(nextStore.players || {}) : Promise.resolve(),
        pushLedgerToRemote(nextStore)
      ]);
      res.json(
        publicStateForPlayer(
          nextStore,
          updatedPlayer,
          ctx.isTelegramSession || ctx.isGuestSession
        )
      );
    });
  });
  const roomSubscribers = /* @__PURE__ */ new Set();
  const notifyRoomSubscribers = (roomId, now) => {
    for (const listener of roomSubscribers) {
      try {
        listener(roomId, now);
      } catch {
      }
    }
  };
  const findStorePlayerByRoomId = (store, roomPlayerId) => {
    if (roomPlayerId.startsWith("tg:")) {
      const id = roomPlayerId.slice(3);
      return {
        player: store.players?.[id] || null,
        isTelegramSession: true,
        isGuestSession: false
      };
    }
    if (roomPlayerId.startsWith("client:")) {
      const cid = roomPlayerId.slice(7);
      return {
        player: store.guestSessions?.[cid] || null,
        isTelegramSession: false,
        isGuestSession: true
      };
    }
    return {
      player: store.user,
      isTelegramSession: false,
      isGuestSession: false
    };
  };
  const settleRoomEffects = (initialStore, initialRoom) => {
    let nextStore = initialStore;
    let nextRoom = initialRoom;
    let changed = false;
    if (nextRoom.phase === "playing") {
      const roundKey = `${nextRoom.id}:${nextRoom.roundNumber}`;
      const stakedSet = new Set(nextRoom.stakedPlayerIds || []);
      const groupedCartelas = {};
      for (const [cartelaKey, owner] of Object.entries(nextRoom.takenCartelas)) {
        if (!groupedCartelas[owner.playerId]) groupedCartelas[owner.playerId] = [];
        groupedCartelas[owner.playerId].push(cartelaKey);
      }
      for (const [pid, cartelaKeys] of Object.entries(groupedCartelas)) {
        if (stakedSet.has(pid)) continue;
        const found = findStorePlayerByRoomId(nextStore, pid);
        const alreadyStakedInMeta = Boolean(
          found.player && nextStore.playerTokenMeta?.[found.player.id]?.stakedKeys?.includes(roundKey)
        );
        if (found.player && !alreadyStakedInMeta) {
          const stakeCost = cartelaKeys.length * nextRoom.stake;
          if (stakeCost > 0) {
            const updatedPlayer = {
              ...found.player,
              playWallet: Math.max(
                0,
                Number((found.player.playWallet - stakeCost).toFixed(2))
              )
            };
            const stakeTx = {
              id: `stk-${crypto3.randomBytes(5).toString("hex")}`,
              userId: found.player.id,
              userName: found.player.name,
              ...found.player.phone ? { userPhone: found.player.phone } : {},
              type: "stake",
              amount: stakeCost,
              timestamp: `Today, ${formatNow()}`,
              status: "success",
              method: nextRoom.name
            };
            const prevMeta = nextStore.playerTokenMeta?.[found.player.id];
            nextStore = persistPlayerUpdate(
              nextStore,
              updatedPlayer,
              found.isTelegramSession,
              [stakeTx, ...nextStore.transactions],
              void 0,
              found.isGuestSession,
              {
                stakedKeys: Array.from(
                  /* @__PURE__ */ new Set([...prevMeta?.stakedKeys || [], roundKey])
                ).slice(-10)
              }
            );
          }
        }
        stakedSet.add(pid);
        changed = true;
      }
      if (changed) {
        nextRoom = {
          ...nextRoom,
          stakedPlayerIds: Array.from(stakedSet)
        };
      }
    }
    const winnerList = (nextRoom.winners && nextRoom.winners.length > 0 ? nextRoom.winners : nextRoom.winner && nextRoom.winner.playerId !== "system" ? [nextRoom.winner] : []).filter((w) => Boolean(w && w.playerId !== "system" && w.prize > 0));
    if (nextRoom.phase === "winner" && !nextRoom.payoutSettled && winnerList.length > 0) {
      const roundKey = `${nextRoom.id}:${nextRoom.roundNumber}`;
      const settledMap = {
        ...nextRoom.settledWinnerPayouts || {}
      };
      for (const w of winnerList) {
        const winnerPid = w.playerId;
        const targetShare = Number(w.prize.toFixed(2));
        const alreadyPaid = Number((settledMap[winnerPid] || 0).toFixed(2));
        const delta = Number((targetShare - alreadyPaid).toFixed(2));
        const found = findStorePlayerByRoomId(nextStore, winnerPid);
        const alreadyWonInMeta = Boolean(
          found.player && nextStore.playerTokenMeta?.[found.player.id]?.wonKeys?.includes(roundKey)
        );
        if (alreadyPaid === 0 && alreadyWonInMeta) {
          settledMap[winnerPid] = targetShare;
          continue;
        }
        if (found.player && delta !== 0) {
          const existingLb = nextStore.leaderboard.find(
            (u) => u.name === found.player.name
          );
          const updatedLeaderboard = (existingLb ? nextStore.leaderboard.map(
            (u) => u.name === found.player.name ? {
              ...u,
              wonAmount: Math.max(
                0,
                Number((u.wonAmount + delta).toFixed(2))
              ),
              gamesPlayed: alreadyPaid === 0 ? u.gamesPlayed + 1 : u.gamesPlayed
            } : u
          ) : delta > 0 ? [
            ...nextStore.leaderboard,
            {
              rank: 1,
              name: found.player.name,
              avatar: found.player.avatar,
              wonAmount: targetShare,
              gamesPlayed: 1
            }
          ] : nextStore.leaderboard).sort((a, b) => b.wonAmount - a.wonAmount).map((u, idx) => ({ ...u, rank: idx + 1 }));
          const updatedWinner = {
            ...found.player,
            playWallet: Math.max(
              0,
              Number((found.player.playWallet + delta).toFixed(2))
            )
          };
          const winTxId = `win-${nextRoom.id}-r${nextRoom.roundNumber}-${sanitizeDocId(
            winnerPid,
            "pl"
          )}`;
          const hasExistingTx = nextStore.transactions.some(
            (tx) => tx.id === winTxId
          );
          const nextTransactions = hasExistingTx ? nextStore.transactions.map(
            (tx) => tx.id === winTxId ? {
              ...tx,
              amount: targetShare,
              timestamp: `Today, ${formatNow()}`
            } : tx
          ) : [
            {
              id: winTxId,
              userId: found.player.id,
              userName: found.player.name,
              ...found.player.phone ? { userPhone: found.player.phone } : {},
              type: "win",
              amount: targetShare,
              timestamp: `Today, ${formatNow()}`,
              status: "success",
              method: `${nextRoom.name} Win`
            },
            ...nextStore.transactions
          ];
          const prevMeta = nextStore.playerTokenMeta?.[found.player.id];
          nextStore = persistPlayerUpdate(
            nextStore,
            updatedWinner,
            found.isTelegramSession,
            nextTransactions,
            updatedLeaderboard,
            found.isGuestSession,
            {
              wonKeys: Array.from(
                /* @__PURE__ */ new Set([...prevMeta?.wonKeys || [], roundKey])
              ).slice(-10)
            }
          );
        }
        settledMap[winnerPid] = targetShare;
      }
      nextRoom = {
        ...nextRoom,
        settledWinnerPayouts: settledMap,
        payoutSettled: true
      };
      changed = true;
    }
    return { store: nextStore, room: nextRoom, changed };
  };
  const mergeCartelaTicket = (room, req, playerId, playerName, now) => {
    const rawHeader = req.headers["x-cartela-ticket"];
    const token = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || "";
    const ticket = verifyCartelaTicket(token, now);
    if (!ticket || ticket.roomId !== room.id || ticket.roundNumber !== room.roundNumber || ticket.playerId !== playerId) {
      return room;
    }
    const mergedTaken = { ...room.takenCartelas };
    let mutated = false;
    for (const cNum of ticket.cartelas) {
      const key = String(cNum);
      if (!mergedTaken[key]) {
        mergedTaken[key] = {
          playerId,
          playerName: ticket.playerName || playerName
        };
        mutated = true;
      }
    }
    return mutated ? { ...room, takenCartelas: mergedTaken } : room;
  };
  const syncAllRooms = (store, now, ticketHydrator) => {
    let workingStore = store;
    const baseRooms = workingStore.rooms || createInitialRooms(now);
    const nextRooms = { ...baseRooms };
    const nextSelectingAtMap = {};
    let changed = !workingStore.rooms;
    const changedRoomIds = [];
    for (const id of ["room-10", "room-20"]) {
      const roomName = id === "room-10" ? "Stake 10 Birr" : "Stake 20 Birr";
      const stake = id === "room-10" ? 10 : 20;
      let existing = nextRooms[id] || createInitialSharedRoom({
        id,
        name: roomName,
        stake,
        now: getAlignedRoomStart(now)
      });
      let targetRoom;
      let roomAdvanced = false;
      if (IS_VERCEL) {
        if (ticketHydrator && ticketHydrator.roomId === id) {
          existing = mergeCartelaTicket(
            existing,
            ticketHydrator.req,
            ticketHydrator.playerId,
            ticketHydrator.playerName,
            now
          );
        }
        const computed = computeServerlessRoomState({
          id,
          name: roomName,
          stake,
          now,
          previousRoom: existing
        });
        targetRoom = computed.room;
        nextSelectingAtMap[id] = computed.nextSelectingAt;
        roomAdvanced = existing.roundNumber !== targetRoom.roundNumber || existing.phase !== targetRoom.phase || existing.calledNumbers.length !== targetRoom.calledNumbers.length;
      } else {
        if (ticketHydrator && ticketHydrator.roomId === id) {
          existing = mergeCartelaTicket(
            existing,
            ticketHydrator.req,
            ticketHydrator.playerId,
            ticketHydrator.playerName,
            now
          );
        }
        const advanced = advanceSharedRoomState(existing, now);
        targetRoom = advanced.room;
        roomAdvanced = advanced.changed;
      }
      const settled = settleRoomEffects(workingStore, targetRoom);
      workingStore = settled.store;
      nextRooms[id] = settled.room;
      if (roomAdvanced || settled.changed) {
        changed = true;
        changedRoomIds.push(id);
      }
    }
    return {
      store: changed ? { ...workingStore, rooms: nextRooms } : workingStore,
      rooms: nextRooms,
      nextSelectingAtMap,
      changed,
      changedRoomIds
    };
  };
  const formatRoomSummary = (r) => ({
    id: r.id,
    name: r.name,
    stake: r.stake,
    pot: computeRoomPot(r.takenCartelas, r.stake),
    playersCount: countTakenPlayers(r.takenCartelas),
    status: r.phase === "selecting" ? "waiting" : r.phase === "winner" ? "ended" : "playing",
    calledCount: r.calledNumbers.length,
    totalNumbers: 75
  });
  const formatRoomDetail = (r, playerId, playerName, now, player, meta, nextSelectingAt, allowEmptyTicket = false) => {
    const myCartelas = findPlayerSelectedCartelas(r.takenCartelas, playerId);
    const ticket = signCartelaTicket({
      roomId: r.id,
      roundNumber: r.roundNumber,
      playerId,
      playerName,
      cartelas: myCartelas,
      now,
      allowEmpty: allowEmptyTicket
    });
    const redactedTakenCartelas = {};
    for (const [key, owner] of Object.entries(r.takenCartelas || {})) {
      if (!owner) continue;
      if (owner.playerId === playerId) {
        redactedTakenCartelas[key] = {
          playerId: owner.playerId,
          playerName: owner.playerName
        };
      } else {
        redactedTakenCartelas[key] = {
          playerId: "__other__",
          playerName: ""
        };
      }
    }
    return {
      id: r.id,
      name: r.name,
      stake: r.stake,
      roundNumber: r.roundNumber,
      phase: r.phase,
      phaseStartedAt: r.phaseStartedAt,
      phaseEndsAt: r.phaseEndsAt,
      takenCartelas: redactedTakenCartelas,
      calledNumbers: r.calledNumbers,
      currentNumber: r.currentNumber,
      recentCalls: r.recentCalls,
      winner: r.winner,
      winners: r.winners,
      playerId,
      ...player ? { playerPlayWallet: player.playWallet, walletToken: signWalletToken(player, meta) } : {},
      isServerless: IS_VERCEL,
      playersCount: countTakenPlayers(r.takenCartelas),
      pot: computeRoomPot(r.takenCartelas, r.stake),
      mySelectedCartela: findPlayerSelectedCartela(r.takenCartelas, playerId),
      mySelectedCartelas: myCartelas,
      myLockedCartelas: getLockedCartelasForPlayer(r.lockedCartelas, playerId),
      cartelaTicket: ticket,
      ...nextSelectingAt ? { nextSelectingAt } : {},
      secondsRemaining: r.phaseEndsAt > 0 ? Math.max(0, Math.ceil((r.phaseEndsAt - now) / 1e3)) : 0,
      serverNow: now
    };
  };
  app2.locals.roomHub = {
    tick: () => {
      const now = Date.now();
      const store = readStore();
      const synced = syncAllRooms(store, now);
      if (synced.changed) {
        writeStore(synced.store);
        if (synced.store.transactions.length !== store.transactions.length) {
          void pushLedgerToRemote(synced.store);
        }
        for (const id of synced.changedRoomIds) {
          notifyRoomSubscribers(id, now);
        }
      }
      return synced.changed;
    },
    subscribe: (listener) => {
      roomSubscribers.add(listener);
      return () => {
        roomSubscribers.delete(listener);
      };
    },
    getRoomDetailForSession: (roomId, session) => {
      const now = Date.now();
      const store = readStore();
      const rawInit = (session.initData || "").trim();
      const botToken = getTelegramBotToken();
      if (rawInit && (!botToken || !extractVerifiedTelegramUser(rawInit, botToken))) {
        return { error: "Invalid Telegram initData signature." };
      }
      const rawTgSess = (session.tgSession || "").trim();
      if (!rawInit && rawTgSess && !verifyTelegramSessionToken(rawTgSess)) {
        return { error: "Invalid Telegram session token." };
      }
      const ctx = resolveSessionContext(store, session);
      const synced = syncAllRooms(ctx.store, now);
      if (ctx.changed || synced.changed) {
        writeStore(synced.store);
      }
      if (ctx.isAnonymousSession) {
        return formatRoomDetail(
          synced.rooms[roomId],
          ctx.roomPlayerId,
          ctx.player.name,
          now
        );
      }
      const updatedPlayer = findStorePlayerByRoomId(synced.store, ctx.roomPlayerId).player || ctx.player;
      return formatRoomDetail(
        synced.rooms[roomId],
        ctx.roomPlayerId,
        updatedPlayer.name,
        now,
        updatedPlayer,
        synced.store.playerTokenMeta?.[updatedPlayer.id],
        synced.nextSelectingAtMap[roomId]
      );
    }
  };
  app2.get("/api/rooms", async (_req, res) => {
    const now = Date.now();
    await withMutationLock(getStorePath(), async () => {
      let store = readStore();
      if (IS_VERCEL && getRemoteStoreConfig()) {
        const remoteRooms = await syncRoomsFromRemote(store.rooms || createInitialRooms(now));
        if (remoteRooms.changed) {
          store = { ...store, rooms: remoteRooms.rooms };
        }
      }
      const synced = syncAllRooms(store, now);
      if (synced.changed) {
        writeStore(synced.store);
        for (const id of synced.changedRoomIds) {
          notifyRoomSubscribers(id, now);
        }
      }
      res.json([
        formatRoomSummary(synced.rooms["room-10"]),
        formatRoomSummary(synced.rooms["room-20"])
      ]);
    });
  });
  app2.get("/api/rooms/:roomId", async (req, res) => {
    const { roomId } = req.params;
    if (roomId !== "room-10" && roomId !== "room-20") {
      res.status(404).json({ error: "Room not found." });
      return;
    }
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    const now = Date.now();
    await withMutationLock(getStorePath(), async () => {
      let store = readStore();
      if (IS_VERCEL && getRemoteStoreConfig()) {
        const remoteRooms = await syncRoomsFromRemote(store.rooms || createInitialRooms(now), true);
        if (remoteRooms.changed) {
          store = { ...store, rooms: remoteRooms.rooms };
        }
      }
      const ctx = resolveActiveContext(store, req);
      const synced = syncAllRooms(
        ctx.store,
        now,
        ctx.isAnonymousSession ? void 0 : {
          roomId,
          req,
          playerId: ctx.roomPlayerId,
          playerName: ctx.player.name
        }
      );
      const hydratedRoom = ctx.isAnonymousSession ? synced.rooms[roomId] : mergeCartelaTicket(
        synced.rooms[roomId],
        req,
        ctx.roomPlayerId,
        ctx.player.name,
        now
      );
      const resettled = settleRoomEffects(synced.store, hydratedRoom);
      const finalStore = resettled.room !== synced.rooms[roomId] || resettled.changed ? {
        ...resettled.store,
        rooms: {
          ...synced.rooms,
          [roomId]: resettled.room
        }
      } : resettled.store;
      if (ctx.changed || synced.changed || resettled.changed || hydratedRoom !== synced.rooms[roomId]) {
        writeStore(finalStore);
        if (IS_VERCEL && (synced.changed || resettled.changed || hydratedRoom !== synced.rooms[roomId])) {
          await Promise.all([
            pushRoomsToRemote(finalStore.rooms),
            resettled.changed ? pushLedgerToRemote(finalStore) : Promise.resolve()
          ]);
        } else if (resettled.changed) {
          void pushLedgerToRemote(finalStore);
        }
        for (const id of synced.changedRoomIds) {
          notifyRoomSubscribers(id, now);
        }
      }
      if (ctx.isAnonymousSession) {
        res.json(
          formatRoomDetail(
            resettled.room,
            ctx.roomPlayerId,
            ctx.player.name,
            now,
            void 0,
            void 0,
            synced.nextSelectingAtMap[roomId]
          )
        );
        return;
      }
      const latestPlayer = findStorePlayerByRoomId(finalStore, ctx.roomPlayerId).player || ctx.player;
      res.json(
        formatRoomDetail(
          resettled.room,
          ctx.roomPlayerId,
          latestPlayer.name,
          now,
          latestPlayer,
          finalStore.playerTokenMeta?.[latestPlayer.id],
          synced.nextSelectingAtMap[roomId]
        )
      );
    });
  });
  app2.post("/api/rooms/:roomId/select", async (req, res) => {
    const { roomId } = req.params;
    if (roomId !== "room-10" && roomId !== "room-20") {
      res.status(404).json({ error: "Room not found." });
      return;
    }
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: "Active player session required to select a cartela." });
      return;
    }
    const now = Date.now();
    await withMutationLock(getStorePath(), async () => {
      let store = readStore();
      if (IS_VERCEL && getRemoteStoreConfig()) {
        const [remoteSync, remoteRooms] = await Promise.all([
          syncFullStoreFromRemote(store),
          syncRoomsFromRemote(store.rooms || createInitialRooms(now), true)
        ]);
        store = remoteSync.store;
        if (remoteRooms.changed) {
          store = { ...store, rooms: remoteRooms.rooms };
        }
      }
      const ctx = resolveActiveContext(store, req);
      const rawCartela = req.body?.cartelaNumber;
      const cartelaNumber = rawCartela === null || rawCartela === void 0 ? null : Number(rawCartela);
      const atomic = await mutateRemoteRoomsAtomic(
        ctx.store.rooms || createInitialRooms(now),
        (remoteRooms) => {
          const synced2 = syncAllRooms(
            { ...ctx.store, rooms: remoteRooms },
            now,
            {
              roomId,
              req,
              playerId: ctx.roomPlayerId,
              playerName: ctx.player.name
            }
          );
          const targetRoom = mergeCartelaTicket(
            synced2.rooms[roomId],
            req,
            ctx.roomPlayerId,
            ctx.player.name,
            now
          );
          if (targetRoom.phase !== "selecting") {
            return {
              ok: false,
              status: 409,
              error: "Cartela selection has already closed for this round.",
              rooms: synced2.rooms
            };
          }
          const currentMine = findPlayerSelectedCartelas(
            targetRoom.takenCartelas,
            ctx.roomPlayerId
          );
          if (cartelaNumber === null) {
            if (currentMine.length > 0) {
              return {
                ok: false,
                status: 409,
                error: `Selected cartela (${currentMine.join(", ")}) cannot be changed or removed.`,
                rooms: synced2.rooms
              };
            }
          } else {
            const existingOwner = targetRoom.takenCartelas[String(cartelaNumber)];
            if (existingOwner?.playerId === ctx.roomPlayerId) {
              return {
                ok: false,
                status: 409,
                error: `Cartela ${cartelaNumber} is already selected and cannot be changed.`,
                rooms: synced2.rooms
              };
            }
            if (currentMine.length >= MAX_CARTELAS_PER_PLAYER) {
              return {
                ok: false,
                status: 400,
                error: `Maximum ${MAX_CARTELAS_PER_PLAYER} cartelas allowed per round.`,
                rooms: synced2.rooms
              };
            }
            const otherRoomId = roomId === "room-10" ? "room-20" : "room-10";
            const otherRoom = synced2.rooms[otherRoomId];
            const otherSelectingCost = otherRoom && otherRoom.phase === "selecting" ? findPlayerSelectedCartelas(
              otherRoom.takenCartelas,
              ctx.roomPlayerId
            ).length * otherRoom.stake : 0;
            const neededBalance = (currentMine.length + 1) * targetRoom.stake + otherSelectingCost;
            const latestBal = findStorePlayerByRoomId(synced2.store, ctx.roomPlayerId).player?.playWallet ?? ctx.player.playWallet;
            if (latestBal < neededBalance) {
              return {
                ok: false,
                status: 400,
                error: `Need ${neededBalance} Birr balance to hold ${currentMine.length + 1} cartelas.`,
                rooms: synced2.rooms
              };
            }
          }
          const selection2 = selectOrReleaseCartela({
            takenCartelas: targetRoom.takenCartelas,
            cartelaNumber,
            playerId: ctx.roomPlayerId,
            playerName: ctx.player.name
          });
          if (!selection2.ok) {
            return {
              ok: false,
              status: 409,
              error: selection2.error,
              rooms: synced2.rooms
            };
          }
          const wasEmptyRound = countTakenCartelas(targetRoom.takenCartelas) === 0;
          const remainingWindowMs = targetRoom.phaseEndsAt - now;
          const needsFreshSelectionWindow = wasEmptyRound && cartelaNumber !== null && remainingWindowMs < (SELECTION_DURATION_SECONDS - 5) * 1e3;
          const nextPhaseStartedAt = needsFreshSelectionWindow ? now : targetRoom.phaseStartedAt;
          const nextPhaseEndsAt = needsFreshSelectionWindow ? now + SELECTION_DURATION_SECONDS * 1e3 : targetRoom.phaseEndsAt > now ? targetRoom.phaseEndsAt : now + SELECTION_DURATION_SECONDS * 1e3;
          const updatedRoom2 = {
            ...targetRoom,
            phase: "selecting",
            phaseStartedAt: nextPhaseStartedAt,
            phaseEndsAt: nextPhaseEndsAt,
            takenCartelas: selection2.takenCartelas
          };
          const nextRooms = {
            ...synced2.rooms,
            [roomId]: updatedRoom2
          };
          return {
            ok: true,
            rooms: nextRooms,
            result: { synced: synced2, updatedRoom: updatedRoom2, selection: selection2 }
          };
        }
      );
      if (!atomic.ok) {
        const failedRoom = atomic.rooms[roomId];
        res.status(atomic.status).json({
          error: atomic.error,
          ...failedRoom ? {
            room: formatRoomDetail(
              failedRoom,
              ctx.roomPlayerId,
              ctx.player.name,
              now,
              ctx.player,
              ctx.store.playerTokenMeta?.[ctx.player.id]
            )
          } : {}
        });
        return;
      }
      const { synced, updatedRoom, selection } = atomic.result;
      const nextStore = {
        ...synced.store,
        rooms: atomic.rooms
      };
      writeStore(nextStore);
      notifyRoomSubscribers(roomId, now);
      res.json(
        formatRoomDetail(
          updatedRoom,
          ctx.roomPlayerId,
          ctx.player.name,
          now,
          ctx.player,
          nextStore.playerTokenMeta?.[ctx.player.id],
          synced.nextSelectingAtMap[roomId],
          Boolean(req.headers["x-cartela-ticket"]) || selection.selectedCartelas.length === 0
        )
      );
    });
  });
  app2.post("/api/rooms/:roomId/claim-win", async (req, res) => {
    const { roomId } = req.params;
    if (roomId !== "room-10" && roomId !== "room-20") {
      res.status(404).json({ error: "Room not found." });
      return;
    }
    const authCheck = validateTelegramAuthHeader(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }
    if (!authCheck.isAuthenticatedPlayer) {
      res.status(401).json({ error: "Active player session required to claim BINGO." });
      return;
    }
    const now = Date.now();
    await withMutationLock(getStorePath(), async () => {
      let store = readStore();
      if (IS_VERCEL && getRemoteStoreConfig()) {
        const [remoteSync, remoteRooms] = await Promise.all([
          syncFullStoreFromRemote(store),
          syncRoomsFromRemote(store.rooms || createInitialRooms(now), true)
        ]);
        store = remoteSync.store;
        if (remoteRooms.changed) {
          store = { ...store, rooms: remoteRooms.rooms };
        }
      }
      const ctx = resolveActiveContext(store, req);
      const rawBody = req.body || {};
      const rawTarget = rawBody.cartelaNumber;
      const targetCartela = rawTarget !== void 0 && rawTarget !== null && !Number.isNaN(Number(rawTarget)) ? Number(rawTarget) : void 0;
      let failureMeta = {};
      const atomic = await mutateRemoteRoomsAtomic(
        ctx.store.rooms || createInitialRooms(now),
        (remoteRooms) => {
          const synced2 = syncAllRooms(
            { ...ctx.store, rooms: remoteRooms },
            now,
            {
              roomId,
              req,
              playerId: ctx.roomPlayerId,
              playerName: ctx.player.name
            }
          );
          const targetRoom = mergeCartelaTicket(
            synced2.rooms[roomId],
            req,
            ctx.roomPlayerId,
            ctx.player.name,
            now
          );
          const canClaimPlaying = targetRoom.phase === "playing";
          const canClaimCoWinner = targetRoom.phase === "winner" && targetRoom.winner?.playerId !== "system" && targetRoom.phaseEndsAt > now;
          if (!canClaimPlaying && !canClaimCoWinner) {
            failureMeta = { includeRoom: true };
            return {
              ok: false,
              status: 409,
              error: "Game is not currently in play.",
              rooms: synced2.rooms
            };
          }
          const playerCartelas = findPlayerSelectedCartelas(
            targetRoom.takenCartelas,
            ctx.roomPlayerId
          );
          const outcome = evaluateBingoClaim({
            playerCartelas,
            calledNumbers: targetRoom.calledNumbers,
            targetCartela
          });
          if (outcome.status === "no_cartelas") {
            failureMeta = {};
            return {
              ok: false,
              status: 403,
              error: "You do not have an active cartela in this round.",
              rooms: synced2.rooms
            };
          }
          if (outcome.status !== "won") {
            failureMeta = {
              notClosed: true,
              cartelaNumber: targetCartela ?? playerCartelas[0] ?? null
            };
            return {
              ok: false,
              status: 400,
              error: "Cartela does not have a valid Bingo line yet.",
              rooms: synced2.rooms
            };
          }
          const added = addCoWinnerToRoom({
            room: targetRoom,
            playerId: ctx.roomPlayerId,
            playerName: ctx.player.name,
            cartelaNumber: outcome.winningCartela,
            now,
            phaseEndsAt: now + WINNER_DISPLAY_SECONDS * 1e3
          });
          if (!added.ok) {
            failureMeta = { includeRoom: true };
            return {
              ok: false,
              status: 409,
              error: added.error,
              rooms: synced2.rooms
            };
          }
          const nextRooms = {
            ...synced2.rooms,
            [roomId]: added.room
          };
          return {
            ok: true,
            rooms: nextRooms,
            result: { synced: synced2, winningRoom: added.room }
          };
        }
      );
      if (!atomic.ok) {
        const failedRoom = atomic.rooms[roomId];
        res.status(atomic.status).json({
          ...failureMeta.notClosed ? {
            notClosed: true,
            cartelaNumber: failureMeta.cartelaNumber ?? null
          } : {},
          error: atomic.error,
          ...failureMeta.includeRoom && failedRoom ? {
            room: formatRoomDetail(
              failedRoom,
              ctx.roomPlayerId,
              ctx.player.name,
              now,
              ctx.player,
              ctx.store.playerTokenMeta?.[ctx.player.id]
            )
          } : {}
        });
        return;
      }
      const { synced, winningRoom } = atomic.result;
      const remoteMergedLb = await syncLeaderboardFromRemote(
        synced.store.leaderboard
      );
      const storeWithMergedLb = remoteMergedLb !== synced.store.leaderboard ? { ...synced.store, leaderboard: remoteMergedLb } : synced.store;
      const settled = settleRoomEffects(storeWithMergedLb, winningRoom);
      const nextStore = {
        ...settled.store,
        rooms: {
          ...atomic.rooms,
          [roomId]: settled.room
        }
      };
      writeStore(nextStore);
      await Promise.all([
        pushLeaderboardToRemote(nextStore.leaderboard),
        IS_VERCEL && getRemoteStoreConfig() ? pushRoomsToRemote(nextStore.rooms) : Promise.resolve(),
        pushLedgerToRemote(nextStore),
        ctx.isTelegramSession ? pushPlayersToRemote(nextStore.players || {}) : Promise.resolve()
      ]);
      notifyRoomSubscribers(roomId, now);
      const latestPlayer = findStorePlayerByRoomId(nextStore, ctx.roomPlayerId).player || ctx.player;
      res.json({
        ...formatRoomDetail(
          settled.room,
          ctx.roomPlayerId,
          latestPlayer.name,
          now,
          latestPlayer,
          nextStore.playerTokenMeta?.[latestPlayer.id],
          synced.nextSelectingAtMap[roomId]
        ),
        leaderboard: nextStore.leaderboard
      });
    });
  });
  app2.get("/api/admin/status", async (req, res) => {
    const store = readStore();
    if (await isBlockedNonOwnerSessionAsync(store, req)) {
      res.status(403).json({
        configured: true,
        needsSetup: false,
        allowed: false,
        error: "Admin panel is restricted to owner 0910961881 only."
      });
      return;
    }
    const envPasscode = (process.env.ADMIN_PASSCODE || "").trim();
    const hasClaimed = Boolean(store.adminAuth?.hash);
    res.json({
      configured: Boolean(envPasscode) || hasClaimed,
      needsSetup: !envPasscode && !hasClaimed,
      allowed: true,
      ownerOnly: true
    });
  });
  app2.post("/api/admin/setup", async (req, res) => {
    const store = readStore();
    if (await isBlockedNonOwnerSessionAsync(store, req)) {
      res.status(403).json({ error: "Admin panel is restricted to verified owner 0910961881 only." });
      return;
    }
    const envPasscode = (process.env.ADMIN_PASSCODE || "").trim();
    if (envPasscode || store.adminAuth?.hash) {
      res.status(409).json({ error: "Admin password is already configured." });
      return;
    }
    const { password } = req.body;
    if (typeof password !== "string" || password.trim().length < 4) {
      res.status(400).json({ error: "PIN/Password must be at least 4 characters." });
      return;
    }
    const adminAuth = hashPassword(password.trim());
    const nextStore = { ...store, adminAuth };
    writeStore(nextStore);
    res.status(201).json({ token: issueAdminToken() });
  });
  app2.post("/api/admin/login", async (req, res) => {
    const store = readStore();
    if (await isBlockedNonOwnerSessionAsync(store, req)) {
      res.status(403).json({ error: "Admin panel is restricted to verified owner 0910961881 only." });
      return;
    }
    const { password } = req.body;
    if (typeof password !== "string" || !password) {
      res.status(400).json({ error: "Password is required." });
      return;
    }
    const trimmedPassword = password.trim();
    const expectedPasscode = (process.env.ADMIN_PASSCODE || "").trim();
    if (expectedPasscode && constantTimeMatch(trimmedPassword, expectedPasscode)) {
      res.json({ token: issueAdminToken() });
      return;
    }
    if (!process.env.ADMIN_PASSCODE && store.adminAuth?.hash) {
      if (verifyPassword(trimmedPassword, store.adminAuth)) {
        res.json({ token: issueAdminToken() });
        return;
      }
    }
    res.status(401).json({ error: "Invalid admin password." });
  });
  app2.get("/api/admin/dashboard", requireAdmin, async (_req, res) => {
    const rawStore = readStore();
    const remoteSync = await syncFullStoreFromRemote(rawStore);
    const store = remoteSync.store;
    if (remoteSync.changed) {
      writeStore(store);
    }
    const pendingDeposits = store.transactions.filter(
      (t) => t.type === "deposit" && t.status === "pending"
    );
    const pendingWithdrawals = store.transactions.filter(
      (t) => t.type === "withdraw" && t.status === "pending"
    );
    const totalApprovedDeposits = store.transactions.filter((t) => t.type === "deposit" && t.status === "success").reduce((acc, t) => acc + t.amount, 0);
    const totalApprovedWithdrawals = store.transactions.filter((t) => t.type === "withdraw" && t.status === "success").reduce((acc, t) => acc + t.amount, 0);
    const combinedPlayersMap = { ...store.players || {} };
    for (const gp of Object.values(store.guestSessions || {})) {
      if (gp && gp.id && gp.phoneVerified && gp.phone && !combinedPlayersMap[gp.id]) {
        combinedPlayersMap[gp.id] = gp;
      }
    }
    const players = sortRegisteredPlayers(Object.values(combinedPlayersMap));
    res.json({
      ...publicState(store),
      players,
      stats: {
        pendingDepositsCount: pendingDeposits.length,
        pendingWithdrawalsCount: pendingWithdrawals.length,
        totalApprovedDeposits,
        totalApprovedWithdrawals
      }
    });
  });
  app2.post("/api/admin/restore-players", requireAdmin, async (req, res) => {
    const { players: incomingPlayers } = req.body || {};
    if (!Array.isArray(incomingPlayers)) {
      res.status(400).json({ error: "players array is required." });
      return;
    }
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const baseStore = remoteSync.store;
      const incomingMap = {};
      for (const item of incomingPlayers.slice(0, 200)) {
        if (!item || typeof item !== "object") continue;
        const p = item;
        if (typeof p.id !== "string" || !p.id.trim()) continue;
        const phone = p.phone ? canonicalTelegramPhone(p.phone) : void 0;
        incomingMap[p.id] = {
          id: p.id.trim(),
          name: typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 120) : "Player",
          username: typeof p.username === "string" ? p.username.slice(0, 80) : "",
          ...phone ? { phone } : {},
          phoneVerified: Boolean(p.phoneVerified && phone),
          ...typeof p.phoneSharedAt === "string" ? { phoneSharedAt: p.phoneSharedAt } : {},
          playWallet: typeof p.playWallet === "number" && Number.isFinite(p.playWallet) ? Math.max(0, p.playWallet) : 10,
          mainWallet: typeof p.mainWallet === "number" && Number.isFinite(p.mainWallet) ? Math.max(0, p.mainWallet) : 0,
          friendsJoined: typeof p.friendsJoined === "number" && Number.isFinite(p.friendsJoined) ? Math.max(0, Math.floor(p.friendsJoined)) : 0,
          earnedFromRefs: typeof p.earnedFromRefs === "number" && Number.isFinite(p.earnedFromRefs) ? Math.max(0, p.earnedFromRefs) : 0,
          botStarted: Boolean(p.botStarted),
          ...typeof p.registeredAt === "string" ? { registeredAt: p.registeredAt } : {},
          avatar: typeof p.avatar === "string" && p.avatar ? p.avatar.slice(0, 8) : "S",
          inviteCode: resolvePlayerInviteCode({
            id: p.id.trim(),
            name: typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 120) : "Player",
            phone,
            phoneVerified: Boolean(p.phoneVerified && phone),
            inviteCode: typeof p.inviteCode === "string" ? p.inviteCode : void 0
          })
        };
      }
      const mergedPlayers = mergeRegisteredPlayers(baseStore.players || {}, incomingMap);
      const nextStore = {
        ...baseStore,
        players: mergedPlayers
      };
      writeStore(nextStore);
      await Promise.all([
        pushPlayersToRemote(mergedPlayers),
        pushLedgerToRemote(nextStore)
      ]);
      res.json({
        ok: true,
        players: sortRegisteredPlayers(Object.values(mergedPlayers))
      });
    });
  });
  app2.post("/api/admin/transactions/:id/resolve", requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { decision, note } = req.body;
    if (decision !== "approve" && decision !== "reject") {
      res.status(400).json({ error: "Decision must be approve or reject." });
      return;
    }
    await withMutationLock(getStorePath(), async () => {
      const rawStore = readStore();
      const remoteSync = await syncFullStoreFromRemote(rawStore);
      const store = remoteSync.store;
      const resolved = resolveStoreTransactionById(
        store,
        id,
        decision,
        typeof note === "string" ? note : void 0
      );
      if (!resolved.ok) {
        res.status(400).json({ error: resolved.error });
        return;
      }
      writeStore(resolved.store);
      await Promise.all([
        resolved.isRegisteredPlayer ? pushPlayersToRemote(resolved.store.players || {}) : Promise.resolve(),
        pushLedgerToRemote(resolved.store)
      ]);
      await notifyPlayerDecision({
        botToken: getTelegramBotToken(),
        store: resolved.store,
        tx: resolved.targetTx,
        decision,
        updatedWallet: resolved.resolvedUser.playWallet
      });
      res.json(publicState(resolved.store));
    });
  });
  app2.use(
    (err, _req, res, _next) => {
      const status = typeof err?.status === "number" && err.status >= 400 ? err.status : 500;
      if (!res.headersSent) {
        res.status(status).json({
          error: typeof err?.message === "string" && status < 500 ? err.message : "Temporary server error. Please retry."
        });
      }
    }
  );
  return app2;
}

// api/_handler.ts
var app = createApiApp();
function setCorsHeaders(req, res) {
  const origin = req?.headers?.origin || "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  if (origin !== "*") {
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-client-id, x-telegram-init-data, x-telegram-session, x-wallet-token, x-telegram-bot-api-secret-token"
  );
}
function handler(req, res) {
  setCorsHeaders(req, res);
  if (req?.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  try {
    const parsedUrl = new URL(req.url || "/", "http://localhost");
    const route = parsedUrl.searchParams.get("__route");
    if (route) {
      parsedUrl.searchParams.delete("__route");
      const qs = parsedUrl.searchParams.toString();
      req.url = qs ? `${route}?${qs}` : route;
    }
  } catch {
  }
  try {
    return app(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : "Temporary server error. Please retry."
        })
      );
    }
  }
}
export {
  handler as default
};
