import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BINGO_AUDIO_SEGMENTS,
  BINGO_VOICE_MESSAGES,
  getAudioSegmentForNumber,
  getBingoColumnLetter,
  formatBingoCall,
} from './bingoAudioMap';
import {
  pickNextUncalledNumber,
  generateBingoCard,
  getCartelaCard,
  TOTAL_CARTELAS,
  SELECTION_DURATION_SECONDS,
  WINNER_DISPLAY_SECONDS,
  resolveSelectionPhaseEnd,
  pickRoomOpponents,
  hasBingoWin,
  createInitialSharedRoom,
  countTakenCartelas,
  countTakenPlayers,
  computeRoomPot,
  findPlayerSelectedCartela,
  findPlayerSelectedCartelas,
  selectOrReleaseCartela,
  advanceSharedRoomState,
  MAX_CARTELAS_PER_PLAYER,
  resolveMultiSelectionPhaseEnd,
  evaluateBingoClaim,
  computeClockOffsetMs,
  computeRemainingSecondsFromServer,
  SERVERLESS_BALL_INTERVAL_MS,
  SERVERLESS_CYCLE_MS,
  SERVERLESS_MAX_BALLS,
  SERVERLESS_PLAYING_MS,
  getDeterministicBallOrder,
  computeServerlessRoomState,
  addCoWinnerToRoom,
  mergeSharedRoomState,
  mergeRemoteRooms,
} from './bingoRules';

test('audio segments cover all 75 bingo numbers monotonically without overlap', () => {
  for (let n = 1; n <= 75; n++) {
    const seg = getAudioSegmentForNumber(n);
    assert.ok(seg, `Missing segment for number ${n}`);
    assert.ok(seg.start >= 0, `Invalid start for ${n}`);
    assert.ok(seg.end > seg.start, `Invalid end for ${n}`);
    assert.ok(seg.end - seg.start >= 0.8 && seg.end - seg.start <= 2.0, `Unexpected duration for ${n}: ${seg.end - seg.start}`);

    if (n > 1) {
      const prev = getAudioSegmentForNumber(n - 1)!;
      assert.ok(seg.start > prev.end, `Segment ${n} (${seg.start}) overlaps segment ${n - 1} (${prev.end})`);
    }
  }
  assert.equal(getAudioSegmentForNumber(0), null);
  assert.equal(getAudioSegmentForNumber(76), null);
  assert.ok(BINGO_VOICE_MESSAGES.goodBingo.start > BINGO_AUDIO_SEGMENTS[75].end);
});

test('column letters and formatting match B-I-N-G-O ranges', () => {
  assert.equal(getBingoColumnLetter(1), 'B');
  assert.equal(getBingoColumnLetter(15), 'B');
  assert.equal(getBingoColumnLetter(16), 'I');
  assert.equal(getBingoColumnLetter(30), 'I');
  assert.equal(getBingoColumnLetter(31), 'N');
  assert.equal(getBingoColumnLetter(45), 'N');
  assert.equal(getBingoColumnLetter(46), 'G');
  assert.equal(getBingoColumnLetter(60), 'G');
  assert.equal(getBingoColumnLetter(61), 'O');
  assert.equal(getBingoColumnLetter(75), 'O');
  assert.equal(formatBingoCall(4), 'B-4');
  assert.equal(formatBingoCall(46), 'G-46');
});

test('pickNextUncalledNumber never returns already called numbers and handles exhaustion', () => {
  const allExcept42: number[] = [];
  for (let n = 1; n <= 75; n++) {
    if (n !== 42) allExcept42.push(n);
  }
  assert.equal(pickNextUncalledNumber(allExcept42), 42);
  assert.equal(pickNextUncalledNumber([...allExcept42, 42]), null);
});

test('generateBingoCard creates valid 5x5 grid with column ranges and FREE center', () => {
  const card = generateBingoCard();
  assert.equal(card.length, 5);
  assert.equal(card[2][2], 'FREE');

  const ranges = [
    [1, 15],
    [16, 30],
    [31, 45],
    [46, 60],
    [61, 75],
  ];

  for (let c = 0; c < 5; c++) {
    const seen = new Set<number>();
    for (let r = 0; r < 5; r++) {
      const val = card[r][c];
      if (r === 2 && c === 2) {
        assert.equal(val, 'FREE');
      } else {
        assert.equal(typeof val, 'number');
        const num = val as number;
        assert.ok(num >= ranges[c][0] && num <= ranges[c][1], `Col ${c} out of range: ${num}`);
        assert.ok(!seen.has(num), `Duplicate number ${num} in col ${c}`);
        seen.add(num);
      }
    }
  }
});

test('600 cartelas are valid, deterministic, and unique', () => {
  assert.equal(TOTAL_CARTELAS, 600);
  const signatures = new Set<string>();
  const ranges = [
    [1, 15],
    [16, 30],
    [31, 45],
    [46, 60],
    [61, 75],
  ];
  for (let id = 1; id <= TOTAL_CARTELAS; id++) {
    const card = getCartelaCard(id);
    assert.deepEqual(card, getCartelaCard(id));
    assert.equal(card[2][2], 'FREE');
    for (let c = 0; c < 5; c++) {
      for (let r = 0; r < 5; r++) {
        if (r === 2 && c === 2) continue;
        const val = card[r][c] as number;
        assert.ok(val >= ranges[c][0] && val <= ranges[c][1]);
      }
    }
    signatures.add(JSON.stringify(card));
  }
  assert.equal(signatures.size, 600);
});

test('hasBingoWin detects rows, columns, and diagonals accurately', () => {
  const card = generateBingoCard();
  assert.equal(hasBingoWin(card, new Set()), false);

  // Row 0 win
  const row0 = new Set(card[0].filter((x): x is number => typeof x === 'number'));
  assert.equal(hasBingoWin(card, row0), true);

  // Column 2 (with FREE center) win
  const col2 = new Set<number>();
  for (let r = 0; r < 5; r++) {
    const v = card[r][2];
    if (typeof v === 'number') col2.add(v);
  }
  assert.equal(hasBingoWin(card, col2), true);

  // Diagonal (with FREE center) win
  const diag = new Set<number>();
  for (let i = 0; i < 5; i++) {
    const v = card[i][i];
    if (typeof v === 'number') diag.add(v);
  }
  assert.equal(hasBingoWin(card, diag), true);
});

test('30-second selection auto-joins selected cartela or enters watch mode cleanly', () => {
  assert.equal(SELECTION_DURATION_SECONDS, 30);

  const firstBall = getCartelaCard(25)[0][0] as number;
  const joined = resolveSelectionPhaseEnd({
    selectedCartela: 25,
    playWallet: 50,
    stake: 20,
    currentPot: 560,
    firstBall,
    autoMark: true,
  });
  assert.equal(joined.joined, true);
  assert.equal(joined.cartelaNumber, 25);
  assert.equal(joined.nextPot, 580);
  assert.equal(joined.shouldStake, true);
  assert.equal(joined.markedNumbers.has(firstBall), true);

  const watchOnly = resolveSelectionPhaseEnd({
    selectedCartela: null,
    playWallet: 50,
    stake: 10,
    currentPot: 288,
    firstBall: 4,
    autoMark: true,
  });
  assert.equal(watchOnly.joined, false);
  assert.equal(watchOnly.card, null);
  assert.equal(watchOnly.shouldStake, false);
  assert.equal(watchOnly.nextPot, 288);

  const opponents = pickRoomOpponents(25, 5);
  assert.equal(opponents.length, 5);
  assert.equal(opponents.some((o) => o.cartelaNumber === 25), false);
});

test('shared cartela selection allows max 2 cartelas per player, blocks conflicts, and prevents changing once picked', () => {
  assert.equal(MAX_CARTELAS_PER_PLAYER, 2);
  let taken = {};
  assert.equal(countTakenPlayers(taken), 0);
  assert.equal(countTakenCartelas(taken), 0);
  assert.equal(computeRoomPot(taken, 20), 0);

  // Player 1 takes Cartela 12
  const r1 = selectOrReleaseCartela({
    takenCartelas: taken,
    cartelaNumber: 12,
    playerId: 'user-1',
    playerName: 'Abebe',
  });
  assert.equal(r1.ok, true);
  if (!r1.ok) return;
  taken = r1.takenCartelas;
  assert.equal(countTakenPlayers(taken), 1);
  assert.equal(countTakenCartelas(taken), 1);
  assert.equal(computeRoomPot(taken, 20), 20);
  assert.equal(findPlayerSelectedCartela(taken, 'user-1'), 12);

  // Player 2 cannot take Cartela 12
  const conflict = selectOrReleaseCartela({
    takenCartelas: taken,
    cartelaNumber: 12,
    playerId: 'user-2',
    playerName: 'Tigist',
  });
  assert.equal(conflict.ok, false);

  // Player 2 takes Cartela 45
  const r2 = selectOrReleaseCartela({
    takenCartelas: taken,
    cartelaNumber: 45,
    playerId: 'user-2',
    playerName: 'Tigist',
  });
  assert.equal(r2.ok, true);
  if (!r2.ok) return;
  taken = r2.takenCartelas;
  assert.equal(countTakenPlayers(taken), 2);
  assert.equal(computeRoomPot(taken, 20), 40);

  // Player 1 takes a 2nd Cartela (88) -> allowed (max 2)
  const r3 = selectOrReleaseCartela({
    takenCartelas: taken,
    cartelaNumber: 88,
    playerId: 'user-1',
    playerName: 'Abebe',
  });
  assert.equal(r3.ok, true);
  if (!r3.ok) return;
  taken = r3.takenCartelas;
  assert.equal(countTakenPlayers(taken), 2);
  assert.equal(countTakenCartelas(taken), 3);
  assert.equal(computeRoomPot(taken, 20), 60);
  assert.deepEqual(findPlayerSelectedCartelas(taken, 'user-1'), [12, 88]);

  // Player 1 cannot take a 3rd Cartela (99) -> max 2 limit enforced
  const thirdAttempt = selectOrReleaseCartela({
    takenCartelas: taken,
    cartelaNumber: 99,
    playerId: 'user-1',
    playerName: 'Abebe',
  });
  assert.equal(thirdAttempt.ok, false);

  // Player 1 taps already-selected Cartela 88 again -> blocked, cannot change/deselect [12, 88]
  const tapAgain = selectOrReleaseCartela({
    takenCartelas: taken,
    cartelaNumber: 88,
    playerId: 'user-1',
    playerName: 'Abebe',
  });
  assert.equal(tapAgain.ok, false);
  assert.deepEqual(findPlayerSelectedCartelas(taken, 'user-1'), [12, 88]);

  // Player 1 cannot release/clear their selected cartelas via null once touched
  const releaseAttempt = selectOrReleaseCartela({
    takenCartelas: taken,
    cartelaNumber: null,
    playerId: 'user-1',
    playerName: 'Abebe',
  });
  assert.equal(releaseAttempt.ok, false);
  assert.deepEqual(findPlayerSelectedCartelas(taken, 'user-1'), [12, 88]);

  // Multi-selection resolution caps at 2 cards even if more passed
  const multiRes = resolveMultiSelectionPhaseEnd({
    selectedCartelas: [12, 88, 99],
    playWallet: 50,
    stake: 10,
    firstBall: 4,
    autoMark: true,
  });
  assert.equal(multiRes.joined, true);
  assert.equal(multiRes.cartelas.length, 2);
  assert.equal(multiRes.totalStake, 20);
});

test('advanceSharedRoomState restarts 30s timer if no cartela is selected, and enters playing when selected', () => {
  const t0 = 1_700_000_000_000;
  const emptyRoom = createInitialSharedRoom({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: t0,
  });
  assert.equal(emptyRoom.roundNumber, 0);

  // Still selecting at +29s
  let step = advanceSharedRoomState(emptyRoom, t0 + 29_000);
  assert.equal(step.room.phase, 'selecting');

  // With 0 taken cartelas at +30s -> restarts 30s selection timer instead of playing
  step = advanceSharedRoomState(emptyRoom, t0 + SELECTION_DURATION_SECONDS * 1000);
  assert.equal(step.changed, true);
  assert.equal(step.room.phase, 'selecting');
  assert.equal(step.room.calledNumbers.length, 0);
  assert.equal(
    step.room.phaseEndsAt,
    t0 + SELECTION_DURATION_SECONDS * 2 * 1000
  );

  // Once a player picks a cartela, expiry at phaseEndsAt enters playing
  const populatedRoom = {
    ...step.room,
    takenCartelas: { '5': { playerId: 'u1', playerName: 'Abebe' } },
  };
  step = advanceSharedRoomState(populatedRoom, step.room.phaseEndsAt);
  assert.equal(step.room.phase, 'playing');
  assert.equal(step.room.calledNumbers.length, 1);

  // Simulate winner phase expiry -> clears takenCartelas & increments roundNumber to 1
  const winningRoom = {
    ...step.room,
    phase: 'winner' as const,
    phaseStartedAt: t0 + 80_000,
    phaseEndsAt: t0 + 80_000 + WINNER_DISPLAY_SECONDS * 1000,
    winner: { name: 'Abebe', playerId: 'u1', cartelaNumber: 5, prize: 10 },
  };
  const reset = advanceSharedRoomState(
    winningRoom,
    t0 + 80_000 + WINNER_DISPLAY_SECONDS * 1000
  );
  assert.equal(reset.room.phase, 'selecting');
  assert.equal(reset.room.roundNumber, 1);
  assert.equal(countTakenPlayers(reset.room.takenCartelas), 0);
});

test('BINGO evaluation never locks cartelas and wins whenever any row, column, or diagonal is closed', () => {
  const card12 = getCartelaCard(12);
  const card45 = getCartelaCard(45);
  const row0Card45 = card45[0].filter((x): x is number => typeof x === 'number');
  const row0Card12 = card12[0].filter((x): x is number => typeof x === 'number');
  const col0Card12 = [0, 1, 2, 3, 4]
    .map((r) => card12[r][0])
    .filter((x): x is number => typeof x === 'number');

  const fillerBall = (() => {
    const avoid = new Set([...row0Card45, ...row0Card12, ...col0Card12]);
    for (let n = 1; n <= 75; n++) {
      if (!avoid.has(n)) return n;
    }
    return 75;
  })();
  const secondFillerBall = (() => {
    const avoid = new Set([...row0Card45, ...row0Card12, ...col0Card12, fillerBall]);
    for (let n = 1; n <= 75; n++) {
      if (!avoid.has(n)) return n;
    }
    return 74;
  })();

  // 1. Claiming Cartela 12 before it closes returns not_closed without locking
  const notYet = evaluateBingoClaim({
    playerCartelas: [12, 45],
    calledNumbers: [row0Card12[0], fillerBall],
    targetCartela: 12,
  });
  assert.equal(notYet.status, 'not_closed');

  // 2. Even if Cartela 45 has closed, clicking BINGO on Cartela 12 checks 12 specifically
  const wrongButton = evaluateBingoClaim({
    playerCartelas: [12, 45],
    calledNumbers: row0Card45,
    targetCartela: 12,
  });
  if (!hasBingoWin(card12, new Set(row0Card45))) {
    assert.equal(wrongButton.status, 'not_closed');
  }

  // 3. Clicking BINGO on Cartela 45 while its closing ball is the CURRENT ball wins immediately
  const rightButton = evaluateBingoClaim({
    playerCartelas: [12, 45],
    calledNumbers: row0Card45,
    targetCartela: 45,
  });
  assert.equal(rightButton.status, 'won');
  if (rightButton.status === 'won') {
    assert.equal(rightButton.winningCartela, 45);
    assert.equal(rightButton.closingBall, row0Card45[row0Card45.length - 1]);
  }

  // 4. Even if Cartela 12 closed on an earlier ball and additional balls were called afterward,
  //    cartela 12 is NEVER locked and claiming BINGO still wins cleanly.
  const closingBall12 = row0Card12[row0Card12.length - 1];
  const laterCallSequence = [...row0Card12, fillerBall];
  const lateClaim = evaluateBingoClaim({
    playerCartelas: [12, 45],
    calledNumbers: laterCallSequence,
    targetCartela: 12,
    lockedCartelas: [12],
  });
  assert.equal(lateClaim.status, 'won');
  if (lateClaim.status === 'won') {
    assert.equal(lateClaim.winningCartela, 12);
    assert.equal(lateClaim.closingBall, closingBall12);
  }

  // 5. Subsequent line completing on the same cartela still wins cleanly without any lock
  const secondLineLater = [secondFillerBall, ...laterCallSequence, ...col0Card12];
  const secondLineWin = evaluateBingoClaim({
    playerCartelas: [12],
    calledNumbers: secondLineLater,
    targetCartela: 12,
  });
  assert.equal(secondLineWin.status, 'won');
});

test('computeClockOffsetMs and computeRemainingSecondsFromServer synchronize drifting devices to identical seconds', () => {
  const serverNow = 1_700_000_000_000;
  const phaseEndsAt = serverNow + 14_200; // 14.2s left on server

  // Device A is 3 seconds ahead of server (clientNow = serverNow + 3000)
  const clientANow = serverNow + 3_000;
  const offsetA = computeClockOffsetMs(serverNow, clientANow);
  assert.equal(offsetA, -3_000);
  const remainingA = computeRemainingSecondsFromServer(phaseEndsAt, offsetA, clientANow);
  assert.equal(remainingA, 15); // Math.ceil(14.2) = 15s

  // Device B is 5 seconds behind server (clientNow = serverNow - 5000)
  const clientBNow = serverNow - 5_000;
  const offsetB = computeClockOffsetMs(serverNow, clientBNow);
  assert.equal(offsetB, 5_000);
  const remainingB = computeRemainingSecondsFromServer(phaseEndsAt, offsetB, clientBNow);
  assert.equal(remainingB, 15); // Device B sees EXACT SAME 15s as Device A!

  // When server time passes phaseEndsAt, both devices hit 0 simultaneously
  assert.equal(computeRemainingSecondsFromServer(phaseEndsAt, offsetA, serverNow + 3_000 + 15_000), 0);
  assert.equal(computeRemainingSecondsFromServer(phaseEndsAt, offsetB, serverNow - 5_000 + 15_000), 0);
});

test('advanceSharedRoomState immediately enters playing phase if selecting phaseEndsAt is 0 and cartela is taken', () => {
  const t0 = 1_700_000_000_000;
  const corruptedSelecting = {
    ...createInitialSharedRoom({
      id: 'room-10',
      name: 'Stake 10 Birr',
      stake: 10,
      now: t0,
    }),
    takenCartelas: { '12': { playerId: 'u1', playerName: 'Tester' } },
    phaseEndsAt: 0,
  };
  const next = advanceSharedRoomState(corruptedSelecting, t0);
  assert.equal(next.changed, true);
  assert.equal(next.room.phase, 'playing');
  assert.equal(next.room.calledNumbers.length, 1);
  assert.ok(next.room.nextCallAt > t0);
});

test('getDeterministicBallOrder produces identical valid 1..75 permutation per room and cycle', () => {
  const orderA1 = getDeterministicBallOrder('room-10', 12345);
  const orderA2 = getDeterministicBallOrder('room-10', 12345);
  const orderOtherRoom = getDeterministicBallOrder('room-20', 12345);
  const orderNextCycle = getDeterministicBallOrder('room-10', 12346);

  assert.deepEqual(orderA1, orderA2);
  assert.equal(orderA1.length, 75);
  assert.equal(new Set(orderA1).size, 75);
  assert.ok(orderA1.every((n) => n >= 1 && n <= 75));
  assert.notDeepEqual(orderA1, orderOtherRoom);
  assert.notDeepEqual(orderA1, orderNextCycle);
});

test('computeServerlessRoomState synchronizes multiple serverless containers cleanly through selecting -> playing -> winner -> next cycle', () => {
  const cycleStart = Math.floor(1_700_000_000_000 / SERVERLESS_CYCLE_MS) * SERVERLESS_CYCLE_MS;

  // Selecting phase at +5.2s -> 25s remaining on all containers
  const s1 = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: cycleStart + 5_200,
  });
  const s2 = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: cycleStart + 5_200,
  });
  assert.equal(s1.room.phase, 'selecting');
  assert.equal(s1.room.roundNumber, s2.room.roundNumber);
  assert.equal(s1.room.phaseEndsAt, s2.room.phaseEndsAt);
  assert.equal(s1.room.phaseEndsAt - cycleStart, SELECTION_DURATION_SECONDS * 1000);
  assert.deepEqual(s1.room, s2.room);

  // Past 30s with ZERO cartelas taken -> stays in selecting and restarts 30s timer
  const pTime = cycleStart + SELECTION_DURATION_SECONDS * 1000 + 3 * SERVERLESS_BALL_INTERVAL_MS + 500;
  const emptyAfter30s = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: pTime,
  });
  assert.equal(emptyAfter30s.room.phase, 'selecting');
  assert.equal(emptyAfter30s.room.calledNumbers.length, 0);
  assert.equal(emptyAfter30s.room.phaseEndsAt, cycleStart + 2 * SELECTION_DURATION_SECONDS * 1000);

  // Playing phase at 30s + 6.5s when a player has taken a cartela -> exact 4 deterministic balls called
  const p1 = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: pTime,
    previousRoom: {
      ...s1.room,
      takenCartelas: { '12': { playerId: 'tg:1', playerName: 'Tester' } },
    },
  });
  assert.equal(p1.room.phase, 'playing');
  assert.equal(p1.room.calledNumbers.length, 4);
  assert.equal(p1.room.currentNumber, p1.room.calledNumbers[3]);
  assert.equal(p1.nextSelectingAt, cycleStart + SERVERLESS_CYCLE_MS);

  // End of playing window without player BINGO claim -> no auto-winner awarded
  const wNoClaim = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: cycleStart + SELECTION_DURATION_SECONDS * 1000 + SERVERLESS_PLAYING_MS + 1000,
    previousRoom: {
      ...p1.room,
      takenCartelas: { '12': { playerId: 'tg:1', playerName: 'Tester' } },
    },
  });
  assert.equal(wNoClaim.room.phase, 'winner');
  assert.equal(wNoClaim.room.calledNumbers.length, SERVERLESS_MAX_BALLS);
  assert.equal(wNoClaim.room.winner?.playerId, 'system');
  assert.equal(wNoClaim.room.winner?.cartelaNumber, null);
  assert.equal(wNoClaim.room.winner?.prize, 0);

  // Explicit player BINGO claim is preserved cleanly through the winner window
  const w1 = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: cycleStart + SELECTION_DURATION_SECONDS * 1000 + SERVERLESS_PLAYING_MS + 1000,
    previousRoom: {
      ...p1.room,
      takenCartelas: { '12': { playerId: 'tg:1', playerName: 'Tester' } },
      winner: { name: 'Tester', playerId: 'tg:1', cartelaNumber: 12, prize: 10 },
    },
  });
  assert.equal(w1.room.phase, 'winner');
  assert.equal(w1.room.winner?.playerId, 'tg:1');
  assert.equal(w1.room.winner?.prize, 10);

  // Next cycle resets cleanly back to selecting for 30s with cleared cartelas
  const nextCycle = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: cycleStart + SERVERLESS_CYCLE_MS + 100,
    previousRoom: w1.room,
  });
  assert.equal(nextCycle.room.phase, 'selecting');
  assert.equal(nextCycle.room.roundNumber, (w1.room.roundNumber + 1) % 10000);
  assert.equal(countTakenPlayers(nextCycle.room.takenCartelas), 0);
});

test('advanceSharedRoomState announces winner before returning to selecting when watch-only round ends', () => {
  const t0 = 1_700_000_000_000;
  const watchPlayingRoom = {
    ...createInitialSharedRoom({
      id: 'room-10',
      name: 'Stake 10 Birr',
      stake: 10,
      now: t0,
    }),
    phase: 'playing' as const,
    phaseStartedAt: t0,
    phaseEndsAt: 0,
    takenCartelas: {},
    calledNumbers: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    currentNumber: 9,
    nextCallAt: t0 + 3000,
  };

  const toWinner = advanceSharedRoomState(watchPlayingRoom, t0 + 3000, () => 0.99);
  assert.equal(toWinner.room.phase, 'winner');
  assert.equal(toWinner.room.roundNumber, 0);
  assert.equal(toWinner.room.winner?.name, 'No BINGO Claimed');
  assert.equal(toWinner.room.phaseEndsAt, t0 + 3000 + WINNER_DISPLAY_SECONDS * 1000);

  // Only AFTER WINNER_DISPLAY_SECONDS elapses does it return to selecting and increment roundNumber
  const toSelecting = advanceSharedRoomState(
    toWinner.room,
    t0 + 3000 + WINNER_DISPLAY_SECONDS * 1000
  );
  assert.equal(toSelecting.room.phase, 'selecting');
  assert.equal(toSelecting.room.roundNumber, 1);
});

test('computeServerlessRoomState stays in playing when hydrated with player cartela for active roundNumber', () => {
  const cycleStart = Math.floor(1_700_000_000_000 / SERVERLESS_CYCLE_MS) * SERVERLESS_CYCLE_MS;
  const roundNumber = Math.floor(cycleStart / SERVERLESS_CYCLE_MS) % 10000;
  const playingNow = cycleStart + SELECTION_DURATION_SECONDS * 1000 + 8_000;

  const coldHydratedRoom = {
    ...createInitialSharedRoom({
      id: 'room-10',
      name: 'Stake 10 Birr',
      stake: 10,
      now: playingNow,
    }),
    roundNumber,
    phaseEndsAt: cycleStart + SELECTION_DURATION_SECONDS * 1000,
    takenCartelas: {
      '12': { playerId: 'tg:123', playerName: 'Abebe' },
    },
  };

  const result = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: playingNow,
    previousRoom: coldHydratedRoom,
  });
  assert.equal(result.room.phase, 'playing');
  assert.equal(result.room.takenCartelas['12']?.playerId, 'tg:123');
});

test('addCoWinnerToRoom splits pot equally across simultaneous co-winners and blocks duplicate claims by same player', () => {
  const t0 = 1_700_000_000_000;
  const playingRoom = {
    ...createInitialSharedRoom({
      id: 'room-10',
      name: 'Stake 10 Birr',
      stake: 10,
      now: t0,
    }),
    phase: 'playing' as const,
    phaseStartedAt: t0,
    phaseEndsAt: 0,
    takenCartelas: {
      '5': { playerId: 'p1', playerName: 'Abebe' },
      '12': { playerId: 'p2', playerName: 'Kebede' },
      '27': { playerId: 'p3', playerName: 'Chaltu' },
    },
    calledNumbers: [1, 2, 3, 4, 5],
    currentNumber: 5,
  };

  // Total pot = 3 * 10 = 30 ETB
  assert.equal(computeRoomPot(playingRoom.takenCartelas, playingRoom.stake), 30);

  // First winner claims BINGO -> receives 30 ETB
  const win1 = addCoWinnerToRoom({
    room: playingRoom,
    playerId: 'p1',
    playerName: 'Abebe',
    cartelaNumber: 5,
    now: t0 + 1000,
    phaseEndsAt: t0 + 6000,
  });
  assert.equal(win1.ok, true);
  if (!win1.ok) return;
  assert.equal(win1.totalPot, 30);
  assert.equal(win1.sharePerWinner, 30);
  assert.equal(win1.room.phase, 'winner');
  assert.equal(win1.room.payoutSettled, false);
  assert.equal(win1.room.winners?.length, 1);
  assert.equal(win1.room.winner?.prize, 30);

  // Same player p1 cannot claim a second time in the same round
  const dup = addCoWinnerToRoom({
    room: { ...win1.room, payoutSettled: true },
    playerId: 'p1',
    playerName: 'Abebe',
    cartelaNumber: 5,
    now: t0 + 1200,
  });
  assert.equal(dup.ok, false);

  // Second simultaneous winner p2 claims BINGO during winner window -> pot split 15 ETB each
  const win2 = addCoWinnerToRoom({
    room: { ...win1.room, payoutSettled: true },
    playerId: 'p2',
    playerName: 'Kebede',
    cartelaNumber: 12,
    now: t0 + 1500,
  });
  assert.equal(win2.ok, true);
  if (!win2.ok) return;
  assert.equal(win2.sharePerWinner, 15);
  assert.equal(win2.room.payoutSettled, false);
  assert.equal(win2.room.phaseStartedAt, t0 + 1000);
  assert.equal(win2.room.phaseEndsAt, t0 + 6000);
  assert.equal(win2.room.winners?.length, 2);
  assert.equal(win2.room.winners?.[0].prize, 15);
  assert.equal(win2.room.winners?.[1].prize, 15);
  assert.equal(win2.room.winner?.prize, 15);

  // Third simultaneous winner p3 joins -> pot split 10 ETB each
  const win3 = addCoWinnerToRoom({
    room: { ...win2.room, payoutSettled: true },
    playerId: 'p3',
    playerName: 'Chaltu',
    cartelaNumber: 27,
    now: t0 + 2000,
  });
  assert.equal(win3.ok, true);
  if (!win3.ok) return;
  assert.equal(win3.sharePerWinner, 10);
  assert.equal(win3.room.winners?.length, 3);
  assert.deepEqual(
    win3.room.winners?.map((w) => w.prize),
    [10, 10, 10]
  );
});

test('mergeRemoteRooms and mergeSharedRoomState combine selections, calls, and co-winners across serverless containers while ignoring stale rounds', () => {
  const t0 = 1_700_000_000_000;
  const baseRoom = {
    ...createInitialSharedRoom({
      id: 'room-10',
      name: 'Stake 10 Birr',
      stake: 10,
      now: t0,
    }),
    roundNumber: 42,
    phase: 'playing' as const,
    phaseStartedAt: t0,
    phaseEndsAt: t0 + 10_000,
    calledNumbers: [5, 19, 33],
    currentNumber: 33,
  };

  // Container A saw p1 win with cartela 5 and took cartelas 5 & 8
  const containerA = addCoWinnerToRoom({
    room: {
      ...baseRoom,
      takenCartelas: {
        '5': { playerId: 'p1', playerName: 'Abebe' },
        '8': { playerId: 'p1', playerName: 'Abebe' },
      },
      stakedPlayerIds: ['p1'],
    },
    playerId: 'p1',
    playerName: 'Abebe',
    cartelaNumber: 5,
    now: t0 + 2_000,
    phaseEndsAt: t0 + 7_000,
  });
  assert.equal(containerA.ok, true);
  if (!containerA.ok) return;

  // Container B saw p2 pick cartela 12, win simultaneously, and call an extra ball 44
  const containerB = addCoWinnerToRoom({
    room: {
      ...baseRoom,
      takenCartelas: {
        '12': { playerId: 'p2', playerName: 'Kebede' },
      },
      stakedPlayerIds: ['p2'],
      calledNumbers: [5, 19, 33, 44],
      currentNumber: 44,
    },
    playerId: 'p2',
    playerName: 'Kebede',
    cartelaNumber: 12,
    now: t0 + 2_100,
    phaseEndsAt: t0 + 7_100,
  });
  assert.equal(containerB.ok, true);
  if (!containerB.ok) return;

  // Merge remote Container B into local Container A (with A's initial share already marked settled)
  const settledContainerARoom = {
    ...containerA.room,
    payoutSettled: true,
    settledWinnerPayouts: { p1: containerA.sharePerWinner },
  };
  const mergedMap = mergeRemoteRooms(
    { 'room-10': settledContainerARoom },
    { 'room-10': containerB.room }
  );
  const merged = mergedMap['room-10'];

  // Total pot = 3 cartelas * 10 = 30 -> equal share = 15 each
  assert.equal(Object.keys(merged.takenCartelas).length, 3);
  assert.deepEqual(merged.stakedPlayerIds?.sort(), ['p1', 'p2']);
  assert.equal(merged.calledNumbers.length, 4);
  assert.equal(merged.currentNumber, 44);
  assert.equal(merged.phase, 'winner');
  assert.equal(merged.winners?.length, 2);
  assert.deepEqual(
    merged.winners?.map((w) => w.prize),
    [15, 15]
  );
  // Payout settlement must reset to false so p1 gets reconciled and p2 gets paid
  assert.equal(merged.payoutSettled, false);

  // Stale round from remote must NOT overwrite active round
  const staleRemote = {
    ...containerB.room,
    roundNumber: 41,
    takenCartelas: { '99': { playerId: 'old', playerName: 'OldPlayer' } },
  };
  const afterStale = mergeSharedRoomState(merged, staleRemote);
  assert.equal(afterStale.roundNumber, 42);
  assert.equal(afterStale.takenCartelas['99'], undefined);

  // Cold empty container must adopt an active remote playing round even across roundNumbers
  const coldLocal = createInitialSharedRoom({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    roundNumber: 0,
    now: t0,
  });
  const adopted = mergeSharedRoomState(coldLocal, baseRoom);
  assert.equal(adopted.roundNumber, 42);
  assert.equal(adopted.phase, 'playing');
  assert.deepEqual(adopted.calledNumbers, [5, 19, 33]);
});

test('computeServerlessRoomState never aborts active playing game back to selecting across cycle boundaries', () => {
  const cycleStart = Math.floor(1_700_000_000_000 / SERVERLESS_CYCLE_MS) * SERVERLESS_CYCLE_MS;
  // Suppose selecting restarted multiple times and someone picked at cycleStart + 100s
  const delayedSelectStart = cycleStart + 90_000;
  const selectingRoom = {
    ...createInitialSharedRoom({
      id: 'room-10',
      name: 'Stake 10 Birr',
      stake: 10,
      roundNumber: 77,
      now: delayedSelectStart,
    }),
    phaseEndsAt: delayedSelectStart + SELECTION_DURATION_SECONDS * 1000,
    takenCartelas: { '15': { playerId: 'tg:555', playerName: 'Selam' } },
  };

  // Game starts at delayedSelectStart + 30s = cycleStart + 120s
  // At cycleStart + SERVERLESS_CYCLE_MS + 10s (wall-clock cycle rolled over!), game MUST still be 'playing'!
  const crossCycleNow = cycleStart + SERVERLESS_CYCLE_MS + 10_000;
  const playingAcrossBoundary = computeServerlessRoomState({
    id: 'room-10',
    name: 'Stake 10 Birr',
    stake: 10,
    now: crossCycleNow,
    previousRoom: selectingRoom,
  });
  assert.equal(playingAcrossBoundary.room.phase, 'playing');
  assert.equal(playingAcrossBoundary.room.roundNumber, 77);
  assert.equal(playingAcrossBoundary.room.takenCartelas['15']?.playerId, 'tg:555');
  assert.ok(playingAcrossBoundary.room.calledNumbers.length >= 1);
  assert.equal(SERVERLESS_MAX_BALLS, 75);
});





