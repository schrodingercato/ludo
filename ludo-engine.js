/* ==========================================================================
 * Ludo Online — Authentic 2-Player Opposite-Corner Ludo Engine
 * Pure deterministic game logic with zero DOM dependencies.
 * ========================================================================== */

(function (global) {
  'use strict';

  /**
   * 52-cell clockwise outer track on a 15x15 Ludo board (row, col are 0-indexed).
   * Index 0  = Player 0 (Bottom-Left) entry tile (13, 6)
   * Index 26 = Player 1 (Top-Right) entry tile (1, 8)
   */
  const TRACK_COORDS = Object.freeze([
    [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],
    [8, 5],  [8, 4],  [8, 3],  [8, 2],  [8, 1],  [8, 0],
    [7, 0],  [6, 0],
    [6, 1],  [6, 2],  [6, 3],  [6, 4],  [6, 5],
    [5, 6],  [4, 6],  [3, 6],  [2, 6],  [1, 6],  [0, 6],
    [0, 7],  [0, 8],
    [1, 8],  [2, 8],  [3, 8],  [4, 8],  [5, 8],
    [6, 9],  [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
    [7, 14], [8, 14],
    [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],
    [9, 8],  [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],
    [14, 7], [14, 6]
  ]);

  /**
   * Safe squares on the 52-cell track (start tiles + star tiles).
   * Pawns on safe squares cannot be captured.
   */
  const SAFE_TRACK_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

  /**
   * Home column coordinates (progress 51..55) for each player.
   * progress 56 is the Home Finish triangle.
   */
  const HOME_COLUMNS = Object.freeze([
    // Player 0 (Bottom-Left): climbs UP column 7
    [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
    // Player 1 (Top-Right): climbs DOWN column 7
    [[1, 7],  [2, 7],  [3, 7],  [4, 7],  [5, 7]]
  ]);

  /**
   * Starting yard slots (progress === -1) for each player's 4 pawns.
   * Fractional row/col coordinates centered in the 4 yard circles.
   */
  const YARD_SLOTS = Object.freeze([
    // Player 0 (Bottom-Left yard: rows 9..14, cols 0..5)
    [[10.65, 1.65], [10.65, 3.35], [12.35, 1.65], [12.35, 3.35]],
    // Player 1 (Top-Right yard: rows 0..5, cols 9..14)
    [[1.65, 10.65], [1.65, 12.35], [3.35, 10.65], [3.35, 12.35]]
  ]);

  /**
   * Finished pawn resting positions inside each player's center home triangle.
   */
  const FINISH_SLOTS = Object.freeze([
    // Player 0 (Bottom triangle of center 3x3: rows 6..8, cols 6..8)
    [[8.05, 6.65], [8.05, 7.0], [8.05, 7.35], [7.62, 7.0]],
    // Player 1 (Top triangle of center 3x3)
    [[5.95, 6.65], [5.95, 7.0], [5.95, 7.35], [6.38, 7.0]]
  ]);

  const START_OFFSETS = Object.freeze([0, 26]);
  const TRACK_LENGTH = 52;
  const FINISH_PROGRESS = 56;
  const HOME_ENTRY_PROGRESS = 50; // Last outer track step before entering home column
  const PAWNS_PER_PLAYER = 4;

  /**
   * Cryptographically fair die roll (1..6) using rejection sampling.
   */
  function rollFairDie() {
    const buf = new Uint8Array(1);
    while (true) {
      global.crypto.getRandomValues(buf);
      // 252 is largest multiple of 6 <= 255
      if (buf[0] < 252) {
        return (buf[0] % 6) + 1;
      }
    }
  }

  /**
   * Create a fresh initial game state.
   */
  function createInitialState(scores) {
    const safeScores = Array.isArray(scores) && scores.length === 2
      ? [Number(scores[0]) || 0, Number(scores[1]) || 0]
      : [0, 0];

    return {
      // Progress per pawn: -1 = in yard, 0..50 = outer track, 51..55 = home col, 56 = finished
      pawns: [
        [-1, -1, -1, -1],
        [-1, -1, -1, -1]
      ],
      turn: 0,                // 0 or 1
      phase: 'ROLL',          // 'ROLL' | 'MOVE' | 'FINISHED'
      dice: null,             // 1..6 or null
      consecutiveSixes: 0,    // 3 sixes in a row forfeits turn
      winner: null,           // 0 | 1 | null
      scores: safeScores,     // [p0Wins, p1Wins]
      lastEvent: 'Permainan dimulai. Giliran pemain pertama.',
      seq: 0                  // Monotonic state sequence number for sync
    };
  }

  /**
   * Deep-clone game state safely.
   */
  function cloneState(state) {
    return {
      pawns: [state.pawns[0].slice(), state.pawns[1].slice()],
      turn: state.turn,
      phase: state.phase,
      dice: state.dice,
      consecutiveSixes: state.consecutiveSixes,
      winner: state.winner,
      scores: state.scores.slice(),
      lastEvent: state.lastEvent,
      seq: state.seq
    };
  }

  /**
   * Convert a player's relative progress (0..50) to global track index (0..51).
   * Returns -1 if not on outer track.
   */
  function progressToTrackIndex(player, progress) {
    if (progress < 0 || progress > HOME_ENTRY_PROGRESS) {
      return -1;
    }
    return (START_OFFSETS[player] + progress) % TRACK_LENGTH;
  }

  /**
   * Convert (player, pawnIndex, progress) to board coordinates [row, col].
   */
  function getPawnCoords(player, pawnIndex, progress) {
    if (progress === -1) {
      return YARD_SLOTS[player][pawnIndex];
    }
    if (progress >= 0 && progress <= HOME_ENTRY_PROGRESS) {
      const idx = progressToTrackIndex(player, progress);
      return TRACK_COORDS[idx];
    }
    if (progress >= 51 && progress <= 55) {
      return HOME_COLUMNS[player][progress - 51];
    }
    return FINISH_SLOTS[player][pawnIndex];
  }

  /**
   * Check whether a specific pawn can legally move given dice value.
   */
  function canPawnMove(progress, dice) {
    if (typeof dice !== 'number' || dice < 1 || dice > 6) return false;
    if (progress === -1) {
      return dice === 6;
    }
    if (progress >= FINISH_PROGRESS) {
      return false;
    }
    return progress + dice <= FINISH_PROGRESS;
  }

  /**
   * Return array of valid pawn indices [0..3] for the given player and dice value.
   */
  function getValidMoves(state, player, dice) {
    const valid = [];
    const list = state.pawns[player];
    for (let i = 0; i < PAWNS_PER_PLAYER; i++) {
      if (canPawnMove(list[i], dice)) {
        valid.push(i);
      }
    }
    return valid;
  }

  /**
   * Apply a dice roll to the state.
   * Returns { state, validMoves, tripleSix, noMoves }.
   */
  function applyRoll(prevState, diceValue) {
    if (prevState.phase !== 'ROLL') {
      return null;
    }
    if (!Number.isInteger(diceValue) || diceValue < 1 || diceValue > 6) {
      return null;
    }

    const next = cloneState(prevState);
    next.dice = diceValue;
    next.seq += 1;

    if (diceValue === 6) {
      next.consecutiveSixes += 1;
      if (next.consecutiveSixes >= 3) {
        // Classic 3-sixes rule: turn passes immediately
        next.consecutiveSixes = 0;
        next.turn = 1 - next.turn;
        next.phase = 'ROLL';
        next.lastEvent = 'Angka 6 tiga kali berturut-turut. Giliran berpindah.';
        return { state: next, validMoves: [], tripleSix: true, noMoves: false };
      }
    } else {
      next.consecutiveSixes = 0;
    }

    const validMoves = getValidMoves(next, next.turn, diceValue);
    if (validMoves.length === 0) {
      next.turn = 1 - next.turn;
      next.phase = 'ROLL';
      next.consecutiveSixes = 0;
      next.lastEvent = 'Dadu ' + diceValue + ' — tidak ada bidak yang bisa jalan.';
      return { state: next, validMoves: [], tripleSix: false, noMoves: true };
    }

    next.phase = 'MOVE';
    next.lastEvent = 'Dadu ' + diceValue + ' — pilih bidak yang ingin dijalankan.';
    return { state: next, validMoves: validMoves, tripleSix: false, noMoves: false };
  }

  /**
   * Apply a pawn move to the state.
   * Returns { state, fromProgress, toProgress, stepsPath, captured, reachedHome, bonusTurn, won }.
   */
  function applyMove(prevState, pawnIndex) {
    if (prevState.phase !== 'MOVE') return null;
    if (!Number.isInteger(pawnIndex) || pawnIndex < 0 || pawnIndex >= PAWNS_PER_PLAYER) {
      return null;
    }

    const player = prevState.turn;
    const dice = prevState.dice;
    const fromProgress = prevState.pawns[player][pawnIndex];
    if (!canPawnMove(fromProgress, dice)) {
      return null;
    }

    const next = cloneState(prevState);
    const toProgress = fromProgress === -1 ? 0 : fromProgress + dice;
    next.pawns[player][pawnIndex] = toProgress;
    next.seq += 1;

    // Build step-by-step progress values for smooth hop animation
    const stepsPath = [];
    if (fromProgress === -1) {
      stepsPath.push(0);
    } else {
      for (let p = fromProgress + 1; p <= toProgress; p++) {
        stepsPath.push(p);
      }
    }

    // Check captures on outer track (unless landing on a safe square)
    const captured = [];
    if (toProgress >= 0 && toProgress <= HOME_ENTRY_PROGRESS) {
      const targetTrack = progressToTrackIndex(player, toProgress);
      if (!SAFE_TRACK_INDICES.has(targetTrack)) {
        const opp = 1 - player;
        for (let j = 0; j < PAWNS_PER_PLAYER; j++) {
          const oppProg = next.pawns[opp][j];
          if (oppProg >= 0 && oppProg <= HOME_ENTRY_PROGRESS) {
            if (progressToTrackIndex(opp, oppProg) === targetTrack) {
              next.pawns[opp][j] = -1;
              captured.push({ player: opp, pawnIndex: j });
            }
          }
        }
      }
    }

    const reachedHome = toProgress === FINISH_PROGRESS;
    const allFinished = next.pawns[player].every(function (p) {
      return p === FINISH_PROGRESS;
    });

    let bonusTurn = false;
    let won = false;

    if (allFinished) {
      won = true;
      next.winner = player;
      next.phase = 'FINISHED';
      next.scores[player] += 1;
      next.lastEvent = 'Semua bidak mencapai garis akhir.';
    } else {
      // Bonus turn for rolling 6, capturing opponent, or reaching home finish
      if (dice === 6 || captured.length > 0 || reachedHome) {
        bonusTurn = true;
        next.phase = 'ROLL';
        if (captured.length > 0) {
          next.lastEvent = 'Bidak lawan tereliminasi — bonus giliran.';
        } else if (reachedHome) {
          next.lastEvent = 'Bidak mencapai garis akhir — bonus giliran.';
        } else {
          next.lastEvent = 'Dapat angka 6 — bonus giliran.';
        }
      } else {
        next.turn = 1 - player;
        next.phase = 'ROLL';
        next.consecutiveSixes = 0;
        next.lastEvent = 'Giliran berikutnya.';
      }
    }

    return {
      state: next,
      player: player,
      pawnIndex: pawnIndex,
      fromProgress: fromProgress,
      toProgress: toProgress,
      stepsPath: stepsPath,
      captured: captured,
      reachedHome: reachedHome,
      bonusTurn: bonusTurn,
      won: won
    };
  }

  /**
   * Smart AI heuristic for Practice vs Bot mode.
   */
  function chooseBotMove(state, player, dice) {
    const valid = getValidMoves(state, player, dice);
    if (valid.length === 0) return -1;
    if (valid.length === 1) return valid[0];

    let bestPawn = valid[0];
    let bestScore = -Infinity;
    const opp = 1 - player;

    for (let i = 0; i < valid.length; i++) {
      const idx = valid[i];
      const cur = state.pawns[player][idx];
      const target = cur === -1 ? 0 : cur + dice;
      let score = 0;

      // 1. Exact finish into home is top priority
      if (target === FINISH_PROGRESS) {
        score += 120;
      }

      // 2. Capturing an opponent pawn is very valuable
      if (target >= 0 && target <= HOME_ENTRY_PROGRESS) {
        const targetTrack = progressToTrackIndex(player, target);
        if (!SAFE_TRACK_INDICES.has(targetTrack)) {
          for (let j = 0; j < PAWNS_PER_PLAYER; j++) {
            const oppProg = state.pawns[opp][j];
            if (oppProg >= 0 && oppProg <= HOME_ENTRY_PROGRESS &&
                progressToTrackIndex(opp, oppProg) === targetTrack) {
              score += 100 + oppProg;
            }
          }
        } else {
          // Safe star tile bonus
          score += 32;
        }
      }

      // 3. Bringing a pawn out of yard
      if (cur === -1) {
        score += 55;
      }

      // 4. Entering safe home column
      if (cur <= HOME_ENTRY_PROGRESS && target > HOME_ENTRY_PROGRESS) {
        score += 65;
      }

      // 5. Escaping danger if opponent is 1..6 steps behind current square
      if (cur >= 0 && cur <= HOME_ENTRY_PROGRESS) {
        const curTrack = progressToTrackIndex(player, cur);
        if (!SAFE_TRACK_INDICES.has(curTrack)) {
          for (let j = 0; j < PAWNS_PER_PLAYER; j++) {
            const oppProg = state.pawns[opp][j];
            if (oppProg >= 0 && oppProg <= HOME_ENTRY_PROGRESS) {
              const oppTrack = progressToTrackIndex(opp, oppProg);
              const dist = (curTrack - oppTrack + TRACK_LENGTH) % TRACK_LENGTH;
              if (dist >= 1 && dist <= 6) {
                score += 45;
              }
            }
          }
        } else {
          // Slight penalty for leaving a safe tile unnecessarily
          score -= 10;
        }
      }

      // 6. Mild preference for advancing further pawns
      score += Math.max(0, target) * 0.4;

      if (score > bestScore) {
        bestScore = score;
        bestPawn = idx;
      }
    }

    return bestPawn;
  }

  /**
   * Strict state validator for untrusted remote snapshots.
   */
  function isValidStateSnapshot(obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (!Array.isArray(obj.pawns) || obj.pawns.length !== 2) return false;
    for (let p = 0; p < 2; p++) {
      if (!Array.isArray(obj.pawns[p]) || obj.pawns[p].length !== 4) return false;
      for (let i = 0; i < 4; i++) {
        const v = obj.pawns[p][i];
        if (!Number.isInteger(v) || v < -1 || v > FINISH_PROGRESS) return false;
      }
    }
    if (obj.turn !== 0 && obj.turn !== 1) return false;
    if (obj.phase !== 'ROLL' && obj.phase !== 'MOVE' && obj.phase !== 'FINISHED') return false;
    if (obj.dice !== null && (!Number.isInteger(obj.dice) || obj.dice < 1 || obj.dice > 6)) return false;
    if (!Number.isInteger(obj.consecutiveSixes) || obj.consecutiveSixes < 0 || obj.consecutiveSixes > 3) return false;
    if (obj.winner !== null && obj.winner !== 0 && obj.winner !== 1) return false;
    if (!Array.isArray(obj.scores) || obj.scores.length !== 2) return false;
    if (!Number.isInteger(obj.scores[0]) || obj.scores[0] < 0 || obj.scores[0] > 999) return false;
    if (!Number.isInteger(obj.scores[1]) || obj.scores[1] < 0 || obj.scores[1] > 999) return false;
    if (!Number.isInteger(obj.seq) || obj.seq < 0 || obj.seq > 1000000) return false;
    if (typeof obj.lastEvent !== 'string' || obj.lastEvent.length > 200) return false;
    return true;
  }

  global.LudoEngine = Object.freeze({
    TRACK_COORDS: TRACK_COORDS,
    SAFE_TRACK_INDICES: SAFE_TRACK_INDICES,
    HOME_COLUMNS: HOME_COLUMNS,
    YARD_SLOTS: YARD_SLOTS,
    FINISH_SLOTS: FINISH_SLOTS,
    FINISH_PROGRESS: FINISH_PROGRESS,
    HOME_ENTRY_PROGRESS: HOME_ENTRY_PROGRESS,
    rollFairDie: rollFairDie,
    createInitialState: createInitialState,
    cloneState: cloneState,
    progressToTrackIndex: progressToTrackIndex,
    getPawnCoords: getPawnCoords,
    canPawnMove: canPawnMove,
    getValidMoves: getValidMoves,
    applyRoll: applyRoll,
    applyMove: applyMove,
    chooseBotMove: chooseBotMove,
    isValidStateSnapshot: isValidStateSnapshot
  });
})(window);
