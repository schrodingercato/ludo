/* ==========================================================================
 * Ludo Online — Main UI Controller, SVG Board Renderer, Sound & Sync
 * Security: Zero innerHTML/outerHTML/eval, strict DOM APIs & payload validation.
 * ========================================================================== */

(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const REACTION_EMOJIS = Object.freeze(['👍', '😂', '😱', '🔥', '👀', '🎲']);
  const SOUNDBOARD_ITEMS = Object.freeze([
    { id: 'boom', icon: '💥', label: 'Boom' },
    { id: 'airhorn', icon: '🎺', label: 'Horn' },
    { id: 'rimshot', icon: '🥁', label: 'Rimshot' },
    { id: 'sad', icon: '📉', label: 'Wah-Wah' },
    { id: 'ding', icon: '🔔', label: 'Ding' },
    { id: 'boing', icon: '🌀', label: 'Boing' },
    { id: 'clap', icon: '👏', label: 'Clap' },
    { id: 'fanfare', icon: '🏆', label: 'Tada' }
  ]);
  const SOUNDBOARD_MAP = Object.freeze(
    SOUNDBOARD_ITEMS.reduce(function (acc, item) {
      acc[item.id] = item;
      return acc;
    }, {})
  );

  // 3x3 dice pip layout positions (indices 0..8)
  const DICE_PIPS = Object.freeze({
    1: [4],
    2: [2, 6],
    3: [2, 4, 6],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8]
  });

  /* ---- Synthesized Web Audio Sound Effects, Soundboard & Optional Lo-Fi BGM ---- */
  const SoundFX = (function () {
    let ctx = null;
    let masterGain = null;
    let limiter = null;
    let enabled = true;
    let volumeLevel = 1.0;
    let bgmOn = false;
    let bgmTimer = null;
    let bgmStep = 0;

    function createContext() {
      if (!ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        ctx = new AudioCtx();

        // Master gain feeds a -1 dBFS brickwall limiter so output is full Discord loudness without clipping
        masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(enabled ? volumeLevel * 1.6 : 0, ctx.currentTime);

        limiter = ctx.createDynamicsCompressor();
        limiter.threshold.setValueAtTime(-1, ctx.currentTime);
        limiter.knee.setValueAtTime(0, ctx.currentTime);
        limiter.ratio.setValueAtTime(20, ctx.currentTime);
        limiter.attack.setValueAtTime(0.001, ctx.currentTime);
        limiter.release.setValueAtTime(0.08, ctx.currentTime);

        masterGain.connect(limiter);
        limiter.connect(ctx.destination);
      }
      return ctx;
    }

    function unlockAudio() {
      const c = createContext();
      if (!c) return;
      if (c.state === 'suspended') {
        c.resume().catch(function () {});
      }
      try {
        const buf = c.createBuffer(1, 1, 22050);
        const src = c.createBufferSource();
        src.buffer = buf;
        src.connect(c.destination);
        src.start(0);
      } catch (_e) {}
    }

    ['pointerdown', 'touchstart', 'keydown'].forEach(function (evt) {
      document.addEventListener(evt, unlockAudio, { passive: true, once: true });
    });

    function runAudio(fn, allowWhenMuted) {
      if (!allowWhenMuted && (!enabled || volumeLevel <= 0)) return;
      const c = createContext();
      if (!c) return;
      if (c.state === 'suspended') {
        c.resume().then(function () {
          fn(c, masterGain);
        }).catch(function () {});
      } else {
        fn(c, masterGain);
      }
    }

    /**
     * Proper ADSR tone: holds full peak volume through sustainRatio of duration,
     * then releases smoothly — prevents premature exponential silence.
     */
    function scheduleTone(c, dest, freq, duration, type, volume, delay, endFreq, filterFreq, sustainRatio) {
      const start = c.currentTime + (delay || 0);
      const attack = Math.min(0.012, duration * 0.15);
      const holdUntil = start + Math.max(attack + 0.005, duration * (sustainRatio || 0.65));
      const end = start + duration;
      const peak = volume || 0.7;

      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, start);
      if (typeof endFreq === 'number') {
        osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), end);
      }

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(peak, start + attack);
      gain.gain.setValueAtTime(peak, holdUntil);
      gain.gain.linearRampToValueAtTime(0.0001, end);

      if (filterFreq) {
        const filter = c.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(filterFreq, start);
        osc.connect(filter);
        filter.connect(gain);
      } else {
        osc.connect(gain);
      }

      gain.connect(dest);
      osc.start(start);
      osc.stop(end + 0.03);
    }

    function scheduleNoise(c, dest, duration, volume, delay, filterFreq, filterType) {
      const sampleCount = Math.max(1, Math.floor(c.sampleRate * duration));
      const buffer = c.createBuffer(1, sampleCount, c.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      const src = c.createBufferSource();
      src.buffer = buffer;

      const filter = c.createBiquadFilter();
      filter.type = filterType || 'bandpass';
      filter.frequency.value = filterFreq || 1400;

      const start = c.currentTime + (delay || 0);
      const holdUntil = start + duration * 0.35;
      const end = start + duration;
      const peak = volume || 0.7;

      const gain = c.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.006);
      gain.gain.setValueAtTime(peak, holdUntil);
      gain.gain.linearRampToValueAtTime(0.0001, end);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      src.start(start);
      src.stop(end + 0.03);
    }

    function tone(freq, duration, type, volume, delay, endFreq, filterFreq) {
      runAudio(function (c, dest) {
        scheduleTone(c, dest, freq, duration, type, volume, delay, endFreq, filterFreq, 0.55);
      }, false);
    }

    // Audible chill lo-fi chord loop (Cmaj7 -> Am7 -> Fmaj7 -> G6)
    const BGM_CHORDS = [
      { bass: 130.81, notes: [261.63, 329.63, 392.00, 493.88] },
      { bass: 110.00, notes: [220.00, 261.63, 329.63, 392.00] },
      { bass: 87.31,  notes: [174.61, 220.00, 261.63, 329.63] },
      { bass: 98.00,  notes: [196.00, 246.94, 293.66, 329.63] }
    ];

    function playBgmBar() {
      if (!bgmOn) return;
      runAudio(function (c, dest) {
        const bar = BGM_CHORDS[bgmStep % BGM_CHORDS.length];
        bgmStep += 1;
        scheduleTone(c, dest, bar.bass, 2.25, 'triangle', 0.28, 0, null, 520, 0.7);
        for (let i = 0; i < bar.notes.length; i++) {
          scheduleTone(c, dest, bar.notes[i], 2.15, 'triangle', 0.16, i * 0.05, null, 1400, 0.7);
        }
        // Soft rhythmic pulse
        scheduleTone(c, dest, 145, 0.14, 'sine', 0.26, 0.0, 58, null, 0.4);
        scheduleNoise(c, dest, 0.07, 0.16, 0.6, 2600, 'highpass');
        scheduleTone(c, dest, 140, 0.13, 'sine', 0.24, 1.2, 55, null, 0.4);
        scheduleNoise(c, dest, 0.07, 0.16, 1.8, 2600, 'highpass');
      }, true);
    }

    function playBoardSound(id) {
      runAudio(function (c, dest) {
        switch (id) {
          case 'boom':
            // Loud punchy Vine boom with full mid-bass harmonics for laptop/phone speakers
            scheduleTone(c, dest, 220, 0.62, 'sawtooth', 0.65, 0, 58, 480, 0.35);
            scheduleTone(c, dest, 150, 0.68, 'triangle', 0.90, 0, 48, 360, 0.45);
            scheduleTone(c, dest, 110, 0.72, 'sine', 0.95, 0, 42, null, 0.5);
            scheduleNoise(c, dest, 0.22, 0.75, 0, 380, 'lowpass');
            break;
          case 'airhorn':
            // Full-blast classic MLG triple airhorn
            [0, 0.14, 0.28].forEach(function (d, idx) {
              const dur = idx === 2 ? 0.52 : 0.115;
              scheduleTone(c, dest, 466.16, dur, 'sawtooth', 0.55, d, null, 3400, 0.85);
              scheduleTone(c, dest, 472.50, dur, 'sawtooth', 0.48, d, null, 3400, 0.85);
              scheduleTone(c, dest, 587.33, dur, 'sawtooth', 0.45, d, null, 3400, 0.85);
              scheduleTone(c, dest, 932.33, dur, 'square', 0.26, d, null, 2800, 0.85);
            });
            break;
          case 'rimshot':
            // Punchy Ba-dum-tss!
            scheduleTone(c, dest, 240, 0.12, 'triangle', 0.85, 0, 120, null, 0.45);
            scheduleNoise(c, dest, 0.11, 0.80, 0.005, 1600, 'bandpass');
            scheduleTone(c, dest, 190, 0.14, 'triangle', 0.88, 0.17, 95, null, 0.45);
            scheduleNoise(c, dest, 0.11, 0.76, 0.175, 1300, 'bandpass');
            scheduleNoise(c, dest, 0.55, 0.78, 0.35, 4600, 'highpass');
            break;
          case 'sad':
            // Loud brassy wah-wah-wah-waaaah trombone
            scheduleTone(c, dest, 311.13, 0.26, 'sawtooth', 0.58, 0.00, 302, 2000, 0.78);
            scheduleTone(c, dest, 155.56, 0.26, 'triangle', 0.42, 0.00, 151, null, 0.78);
            scheduleTone(c, dest, 293.66, 0.26, 'sawtooth', 0.58, 0.29, 285, 2000, 0.78);
            scheduleTone(c, dest, 146.83, 0.26, 'triangle', 0.42, 0.29, 142, null, 0.78);
            scheduleTone(c, dest, 277.18, 0.26, 'sawtooth', 0.58, 0.58, 268, 2000, 0.78);
            scheduleTone(c, dest, 138.59, 0.26, 'triangle', 0.42, 0.58, 134, null, 0.78);
            scheduleTone(c, dest, 261.63, 0.78, 'sawtooth', 0.64, 0.87, 220, 1800, 0.72);
            scheduleTone(c, dest, 130.81, 0.78, 'triangle', 0.48, 0.87, 110, null, 0.72);
            break;
          case 'ding':
            // Loud bright bell
            scheduleTone(c, dest, 1174.66, 0.68, 'sine', 0.85, 0, null, null, 0.35);
            scheduleTone(c, dest, 2349.32, 0.48, 'sine', 0.48, 0, null, null, 0.25);
            scheduleTone(c, dest, 3520.00, 0.30, 'sine', 0.26, 0, null, null, 0.2);
            break;
          case 'boing':
            // Loud bouncy cartoon spring boing
            scheduleTone(c, dest, 220, 0.14, 'sawtooth', 0.62, 0.00, 680, 2200, 0.75);
            scheduleTone(c, dest, 680, 0.14, 'sawtooth', 0.58, 0.13, 250, 2200, 0.75);
            scheduleTone(c, dest, 250, 0.16, 'triangle', 0.68, 0.26, 580, null, 0.75);
            scheduleTone(c, dest, 580, 0.20, 'sine', 0.58, 0.41, 310, null, 0.65);
            break;
          case 'clap':
            // Loud applause burst
            [0, 0.07, 0.14, 0.21, 0.285, 0.37, 0.455, 0.545].forEach(function (d, idx) {
              scheduleNoise(c, dest, 0.085, 0.88 - idx * 0.05, d, 1650 + (idx % 3) * 340, 'bandpass');
            });
            break;
          case 'fanfare':
            // Loud triumphant tada fanfare
            scheduleTone(c, dest, 523.25, 0.13, 'sawtooth', 0.46, 0.00, null, 2400, 0.75);
            scheduleTone(c, dest, 659.25, 0.13, 'sawtooth', 0.46, 0.11, null, 2400, 0.75);
            scheduleTone(c, dest, 783.99, 0.13, 'sawtooth', 0.48, 0.22, null, 2400, 0.75);
            scheduleTone(c, dest, 1046.50, 0.56, 'sawtooth', 0.52, 0.33, null, 2800, 0.75);
            scheduleTone(c, dest, 783.99, 0.56, 'triangle', 0.55, 0.33, null, null, 0.75);
            scheduleTone(c, dest, 523.25, 0.56, 'triangle', 0.50, 0.33, null, null, 0.75);
            break;
          default:
            break;
        }
      }, false);
    }

    function applyGain() {
      if (masterGain && ctx) {
        masterGain.gain.setTargetAtTime(enabled ? volumeLevel * 1.6 : 0, ctx.currentTime, 0.015);
      }
    }

    return {
      isEnabled: function () { return enabled; },
      isBgmOn: function () { return bgmOn; },
      setVolume: function (pct) {
        const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
        volumeLevel = clamped / 100;
        if (clamped > 0 && !enabled) enabled = true;
        applyGain();
      },
      toggle: function () {
        enabled = !enabled;
        applyGain();
        if (enabled) tone(587.33, 0.10, 'sine', 0.55, 0);
        return enabled;
      },
      toggleBgm: function () {
        bgmOn = !bgmOn;
        if (bgmOn) {
          if (!enabled) {
            enabled = true;
            applyGain();
          }
          bgmStep = 0;
          playBgmBar();
          bgmTimer = window.setInterval(playBgmBar, 2400);
        } else if (bgmTimer) {
          window.clearInterval(bgmTimer);
          bgmTimer = null;
        }
        return bgmOn;
      },
      playBoardSound: playBoardSound,
      dice: function () {
        tone(320, 0.055, 'triangle', 0.58, 0.00);
        tone(400, 0.055, 'triangle', 0.58, 0.06);
        tone(480, 0.065, 'triangle', 0.62, 0.12);
        tone(580, 0.085, 'sine', 0.66, 0.18);
      },
      hop: function (stepIdx) {
        const base = 440 + Math.min(stepIdx, 8) * 40;
        tone(base, 0.095, 'sine', 0.64, 0);
      },
      capture: function () {
        tone(520, 0.10, 'sawtooth', 0.52, 0.0, null, 2000);
        tone(360, 0.12, 'sawtooth', 0.52, 0.08, null, 1800);
        tone(220, 0.20, 'triangle', 0.68, 0.16, 150);
      },
      home: function () {
        tone(523.25, 0.12, 'sine', 0.64, 0.00);
        tone(659.25, 0.12, 'sine', 0.64, 0.09);
        tone(783.99, 0.20, 'sine', 0.72, 0.18);
      },
      win: function () {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach(function (n, idx) {
          tone(n, 0.28, 'triangle', 0.72, idx * 0.11);
        });
      },
      pop: function () {
        tone(700, 0.085, 'sine', 0.54, 0);
      }
    };
  })();

  /* ---- App State ---- */
  const app = {
    mode: 'idle',          // 'idle' | 'online' | 'local' | 'bot'
    role: 'host',          // 'host' (player 0) | 'guest' (player 1)
    localPlayer: 0,        // 0 or 1 in online/bot mode
    roomCode: '',
    names: ['Player 1', 'Player 2'],
    peerConnected: false,
    netClient: null,
    heartbeatTimer: null,
    peerTimeoutTimer: null,
    state: LudoEngine.createInitialState(),
    animating: false,
    remoteQueue: [],
    pendingInviteCode: '',
    chatMessages: [],
    toastTimer: null,
    chatToastTimer: null,
    lastLocalSfxAt: 0,
    lastRemoteSfxAt: 0,
    sfxBtns: {},
    pawnEls: [[], []]
  };

  /* ---- DOM References ---- */
  const el = {
    lobbyView: document.getElementById('lobbyView'),
    gameView: document.getElementById('gameView'),
    inviteBanner: document.getElementById('inviteBanner'),
    inviteRoomLabel: document.getElementById('inviteRoomLabel'),
    directJoinBox: document.getElementById('directJoinBox'),
    directJoinBtn: document.getElementById('directJoinBtn'),
    cancelInviteBtn: document.getElementById('cancelInviteBtn'),
    standardOnlineBox: document.getElementById('standardOnlineBox'),
    playerNameInput: document.getElementById('playerNameInput'),
    createRoomBtn: document.getElementById('createRoomBtn'),
    joinCodeInput: document.getElementById('joinCodeInput'),
    joinRoomBtn: document.getElementById('joinRoomBtn'),
    lobbyError: document.getElementById('lobbyError'),
    localModeBtn: document.getElementById('localModeBtn'),
    botModeBtn: document.getElementById('botModeBtn'),

    leaveBtn: document.getElementById('leaveBtn'),
    connDot: document.getElementById('connDot'),
    connLabel: document.getElementById('connLabel'),
    shareRoomBtn: document.getElementById('shareRoomBtn'),
    themeBtn: document.getElementById('themeBtn'),
    bgmBtn: document.getElementById('bgmBtn'),
    soundBtn: document.getElementById('soundBtn'),

    waitingBanner: document.getElementById('waitingBanner'),
    waitingCodeText: document.getElementById('waitingCodeText'),
    copyLinkBtn: document.getElementById('copyLinkBtn'),
    waShareBtn: document.getElementById('waShareBtn'),

    playerCardTop: document.getElementById('playerCardTop'),
    playerCardBottom: document.getElementById('playerCardBottom'),
    avatarTop: document.getElementById('avatarTop'),
    avatarBottom: document.getElementById('avatarBottom'),
    nameTop: document.getElementById('nameTop'),
    nameBottom: document.getElementById('nameBottom'),
    scoreTop: document.getElementById('scoreTop'),
    scoreBottom: document.getElementById('scoreBottom'),
    subTop: document.getElementById('subTop'),
    subBottom: document.getElementById('subBottom'),

    boardContainer: document.getElementById('boardContainer'),
    floatingLayer: document.getElementById('floatingLayer'),
    chatToast: document.getElementById('chatToast'),

    turnIndicator: document.getElementById('turnIndicator'),
    sixStreakBadge: document.getElementById('sixStreakBadge'),
    diceBtn: document.getElementById('diceBtn'),
    diceFace: document.getElementById('diceFace'),
    diceActionLabel: document.getElementById('diceActionLabel'),
    eventLog: document.getElementById('eventLog'),

    reactionsRow: document.getElementById('reactionsRow'),
    soundboardGrid: document.getElementById('soundboardGrid'),
    volumeSlider: document.getElementById('volumeSlider'),
    chatCard: document.getElementById('chatCard'),
    chatHistory: document.getElementById('chatHistory'),
    chatForm: document.getElementById('chatForm'),
    chatInput: document.getElementById('chatInput'),

    shareModal: document.getElementById('shareModal'),
    modalRoomCode: document.getElementById('modalRoomCode'),
    modalCopyLinkBtn: document.getElementById('modalCopyLinkBtn'),
    modalWaBtn: document.getElementById('modalWaBtn'),
    closeShareModalBtn: document.getElementById('closeShareModalBtn'),

    leaveModal: document.getElementById('leaveModal'),
    cancelLeaveBtn: document.getElementById('cancelLeaveBtn'),
    confirmLeaveBtn: document.getElementById('confirmLeaveBtn'),

    winModal: document.getElementById('winModal'),
    winModalTitle: document.getElementById('winModalTitle'),
    winModalDesc: document.getElementById('winModalDesc'),
    winScoreBox: document.getElementById('winScoreBox'),
    rematchBtn: document.getElementById('rematchBtn'),
    winExitBtn: document.getElementById('winExitBtn'),

    toast: document.getElementById('toast')
  };

  /* ---- Helpers ---- */

  function sanitizeText(raw, maxLen) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.remove('hidden');
    if (app.toastTimer) window.clearTimeout(app.toastTimer);
    app.toastTimer = window.setTimeout(function () {
      el.toast.classList.add('hidden');
    }, 2400);
  }

  function showLobbyError(msg) {
    if (!msg) {
      el.lobbyError.textContent = '';
      el.lobbyError.classList.add('hidden');
    } else {
      el.lobbyError.textContent = msg;
      el.lobbyError.classList.remove('hidden');
    }
  }

  function extractRoomCode(input) {
    const str = String(input || '').trim();
    const hashMatch = str.match(/#room=([A-Za-z0-9-]{4,24})/);
    if (hashMatch) {
      return LudoNet.normalizeRoomCode(hashMatch[1]);
    }
    return LudoNet.normalizeRoomCode(str);
  }

  function buildInviteUrl(roomCode) {
    const base = window.location.href.split('#')[0].split('?')[0];
    return base + '#room=' + encodeURIComponent(roomCode);
  }

  function isBoardFlipped() {
    return app.mode === 'online' && app.localPlayer === 1;
  }

  function mapCoord(row, col) {
    if (isBoardFlipped()) {
      return [14 - row, 14 - col];
    }
    return [row, col];
  }

  /* ---- SVG Board Builder (100% DOM API, Zero innerHTML) ---- */

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      const keys = Object.keys(attrs);
      for (let i = 0; i < keys.length; i++) {
        node.setAttribute(keys[i], String(attrs[keys[i]]));
      }
    }
    return node;
  }

  function createStarPath(cx, cy, outerR, innerR) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const angle = (Math.PI / 5) * i - Math.PI / 2;
      const r = i % 2 === 0 ? outerR : innerR;
      const x = (cx + Math.cos(angle) * r).toFixed(1);
      const y = (cy + Math.sin(angle) * r).toFixed(1);
      pts.push((i === 0 ? 'M' : 'L') + x + ',' + y);
    }
    return pts.join(' ') + ' Z';
  }

  function renderBoardStructure() {
    const existingSvg = el.boardContainer.querySelector('.board-svg');
    if (existingSvg) existingSvg.remove();
    const existingPawns = el.boardContainer.querySelector('.pawn-layer');
    if (existingPawns) existingPawns.remove();

    const flipped = isBoardFlipped();
    const bottomColor = flipped ? 'var(--p1-main)' : 'var(--p0-main)';
    const bottomSoft = flipped ? 'var(--p1-soft)' : 'var(--p0-soft)';
    const topColor = flipped ? 'var(--p0-main)' : 'var(--p1-main)';
    const topSoft = flipped ? 'var(--p0-soft)' : 'var(--p1-soft)';

    const svg = svgEl('svg', {
      viewBox: '0 0 1500 1500',
      class: 'board-svg',
      role: 'img',
      'aria-label': 'Papan Ludo 15x15'
    });

    svg.appendChild(svgEl('rect', {
      x: 0, y: 0, width: 1500, height: 1500,
      fill: 'var(--board-bg)'
    }));

    // 1. Outer 52 track cells
    for (let idx = 0; idx < LudoEngine.TRACK_COORDS.length; idx++) {
      const raw = LudoEngine.TRACK_COORDS[idx];
      const pos = mapCoord(raw[0], raw[1]);
      const x = pos[1] * 100;
      const y = pos[0] * 100;

      let fill = 'var(--board-cell)';
      if (idx === 0) fill = 'var(--p0-main)';
      else if (idx === 26) fill = 'var(--p1-main)';
      else if (LudoEngine.SAFE_TRACK_INDICES.has(idx)) fill = 'var(--safe-fill)';

      svg.appendChild(svgEl('rect', {
        x: x, y: y, width: 100, height: 100,
        fill: fill,
        stroke: 'var(--board-grid)',
        'stroke-width': 2.5
      }));

      if (LudoEngine.SAFE_TRACK_INDICES.has(idx)) {
        const isStart = idx === 0 || idx === 26;
        svg.appendChild(svgEl('path', {
          d: createStarPath(x + 50, y + 50, 28, 12),
          fill: isStart ? '#ffffff' : 'var(--safe-star)',
          opacity: isStart ? 0.95 : 0.85
        }));
      }
    }

    // 2. Home columns (Player 0 & Player 1)
    for (let p = 0; p < 2; p++) {
      const colCells = LudoEngine.HOME_COLUMNS[p];
      const fill = p === 0 ? 'var(--p0-soft)' : 'var(--p1-soft)';
      const accent = p === 0 ? 'var(--p0-main)' : 'var(--p1-main)';
      for (let i = 0; i < colCells.length; i++) {
        const pos = mapCoord(colCells[i][0], colCells[i][1]);
        const x = pos[1] * 100;
        const y = pos[0] * 100;
        svg.appendChild(svgEl('rect', {
          x: x, y: y, width: 100, height: 100,
          fill: fill,
          stroke: 'var(--board-grid)',
          'stroke-width': 2.5
        }));
        svg.appendChild(svgEl('circle', {
          cx: x + 50, cy: y + 50, r: 12,
          fill: accent,
          opacity: 0.35
        }));
      }
    }

    // 3. Neutral inactive home columns (row 7 left/right)
    const inertCols = [
      [7, 1], [7, 2], [7, 3], [7, 4], [7, 5],
      [7, 9], [7, 10], [7, 11], [7, 12], [7, 13]
    ];
    for (let i = 0; i < inertCols.length; i++) {
      const pos = mapCoord(inertCols[i][0], inertCols[i][1]);
      svg.appendChild(svgEl('rect', {
        x: pos[1] * 100, y: pos[0] * 100, width: 100, height: 100,
        fill: 'var(--idle-yard)',
        stroke: 'var(--board-grid)',
        'stroke-width': 2.5
      }));
    }

    // 4. Four Corner Yards (600 x 600 each)
    function drawActiveYard(ox, oy, mainColor, softColor) {
      svg.appendChild(svgEl('rect', {
        x: ox, y: oy, width: 600, height: 600,
        fill: mainColor,
        stroke: 'var(--board-grid)',
        'stroke-width': 3
      }));
      svg.appendChild(svgEl('rect', {
        x: ox + 70, y: oy + 70, width: 460, height: 460,
        rx: 40, ry: 40,
        fill: 'var(--board-bg)',
        stroke: softColor,
        'stroke-width': 8
      }));
    }

    function drawIdleYard(ox, oy) {
      svg.appendChild(svgEl('rect', {
        x: ox, y: oy, width: 600, height: 600,
        fill: 'var(--idle-yard)',
        stroke: 'var(--board-grid)',
        'stroke-width': 3
      }));
      svg.appendChild(svgEl('rect', {
        x: ox + 85, y: oy + 85, width: 430, height: 430,
        rx: 36, ry: 36,
        fill: 'none',
        stroke: 'var(--idle-yard-stroke)',
        'stroke-width': 5
      }));
    }

    drawActiveYard(0, 900, bottomColor, bottomSoft);
    drawActiveYard(900, 0, topColor, topSoft);
    drawIdleYard(0, 0);
    drawIdleYard(900, 900);

    // 4 circular pawn pads inside each active yard
    for (let p = 0; p < 2; p++) {
      const slots = LudoEngine.YARD_SLOTS[p];
      const padFill = p === 0 ? 'var(--p0-soft)' : 'var(--p1-soft)';
      const padStroke = p === 0 ? 'var(--p0-main)' : 'var(--p1-main)';
      for (let i = 0; i < slots.length; i++) {
        const mapped = mapCoord(slots[i][0], slots[i][1]);
        svg.appendChild(svgEl('circle', {
          cx: (mapped[1] + 0.5) * 100,
          cy: (mapped[0] + 0.5) * 100,
          r: 54,
          fill: padFill,
          stroke: padStroke,
          'stroke-width': 5
        }));
      }
    }

    // 5. Center 3x3 Home Box
    svg.appendChild(svgEl('polygon', {
      points: '600,900 900,900 750,750',
      fill: bottomColor,
      stroke: 'var(--board-bg)',
      'stroke-width': 4
    }));
    svg.appendChild(svgEl('polygon', {
      points: '600,600 900,600 750,750',
      fill: topColor,
      stroke: 'var(--board-bg)',
      'stroke-width': 4
    }));
    svg.appendChild(svgEl('polygon', {
      points: '600,600 600,900 750,750',
      fill: 'var(--idle-yard)',
      stroke: 'var(--board-bg)',
      'stroke-width': 4
    }));
    svg.appendChild(svgEl('polygon', {
      points: '900,600 900,900 750,750',
      fill: 'var(--idle-yard)',
      stroke: 'var(--board-bg)',
      'stroke-width': 4
    }));
    svg.appendChild(svgEl('rect', {
      x: 600, y: 600, width: 300, height: 300,
      fill: 'none',
      stroke: 'var(--board-grid)',
      'stroke-width': 4
    }));
    // Minimal geometric center star badge
    svg.appendChild(svgEl('circle', {
      cx: 750, cy: 750, r: 38,
      fill: 'var(--board-bg)',
      stroke: 'var(--border)',
      'stroke-width': 4
    }));
    svg.appendChild(svgEl('path', {
      d: createStarPath(750, 750, 22, 10),
      fill: 'var(--safe-star)'
    }));

    const pawnLayer = document.createElement('div');
    pawnLayer.className = 'pawn-layer';

    app.pawnEls = [[], []];
    for (let p = 0; p < 2; p++) {
      for (let i = 0; i < 4; i++) {
        const pawnBtn = document.createElement('button');
        pawnBtn.type = 'button';
        pawnBtn.className = 'pawn pawn-p' + p;
        pawnBtn.setAttribute('aria-label', 'Bidak ' + (i + 1));
        (function (playerIdx, pawnIdx) {
          pawnBtn.addEventListener('click', function () {
            handlePawnClick(playerIdx, pawnIdx);
          });
        })(p, i);
        pawnLayer.appendChild(pawnBtn);
        app.pawnEls[p].push(pawnBtn);
      }
    }

    el.boardContainer.insertBefore(pawnLayer, el.floatingLayer);
    el.boardContainer.insertBefore(svg, pawnLayer);
  }

  /* ---- Render Dice Face ---- */

  function renderDiceFace(value) {
    const val = (value >= 1 && value <= 6) ? value : 6;
    const active = new Set(DICE_PIPS[val]);
    el.diceFace.replaceChildren();
    for (let i = 0; i < 9; i++) {
      const slot = document.createElement('span');
      if (active.has(i)) {
        slot.className = 'dice-pip' + (val === 1 || val === 6 ? ' pip-red' : '');
      }
      el.diceFace.appendChild(slot);
    }
  }

  /* ---- Render Pawns & Stacking ---- */

  function renderPawns(overrideCoords) {
    const groups = new Map();
    const coordList = [];

    for (let p = 0; p < 2; p++) {
      for (let i = 0; i < 4; i++) {
        const progress = app.state.pawns[p][i];
        let coord;
        if (overrideCoords && overrideCoords.player === p && overrideCoords.pawnIndex === i) {
          coord = overrideCoords.coord;
        } else {
          coord = LudoEngine.getPawnCoords(p, i, progress);
        }
        const mapped = mapCoord(coord[0], coord[1]);
        const item = { player: p, pawnIndex: i, progress: progress, row: mapped[0], col: mapped[1] };
        coordList.push(item);

        if (progress >= 0 && progress < LudoEngine.FINISH_PROGRESS) {
          const key = mapped[0].toFixed(2) + ',' + mapped[1].toFixed(2);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(item);
        }
      }
    }

    const canLocalAct = isLocalTurn() && !app.animating && app.state.phase === 'MOVE';
    const validMoves = canLocalAct
      ? new Set(LudoEngine.getValidMoves(app.state, app.state.turn, app.state.dice))
      : new Set();

    const clusterOffsets = [
      [[0, 0]],
      [[-0.2, 0], [0.2, 0]],
      [[-0.2, -0.16], [0.2, -0.16], [0, 0.2]],
      [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]
    ];

    for (let k = 0; k < coordList.length; k++) {
      const item = coordList[k];
      const node = app.pawnEls[item.player][item.pawnIndex];
      if (!node) continue;

      let offsetX = 0;
      let offsetY = 0;
      let scale = 1;

      if (item.progress >= 0 && item.progress < LudoEngine.FINISH_PROGRESS) {
        const key = item.row.toFixed(2) + ',' + item.col.toFixed(2);
        const stack = groups.get(key);
        if (stack && stack.length > 1) {
          const idxInStack = stack.indexOf(item);
          const preset = clusterOffsets[Math.min(stack.length, 4) - 1];
          const off = preset[idxInStack % preset.length];
          offsetX = off[0];
          offsetY = off[1];
          scale = 0.82;
        }
      } else if (item.progress === LudoEngine.FINISH_PROGRESS) {
        scale = 0.72;
      }

      const leftPct = ((item.col + 0.5 + offsetX) / 15) * 100;
      const topPct = ((item.row + 0.5 + offsetY) / 15) * 100;

      node.style.left = leftPct.toFixed(3) + '%';
      node.style.top = topPct.toFixed(3) + '%';

      const movable = canLocalAct && item.player === app.state.turn && validMoves.has(item.pawnIndex);
      node.classList.toggle('movable', movable);

      if (!movable && !node.classList.contains('hopping')) {
        node.style.transform = scale !== 1 ? 'scale(' + scale + ')' : '';
      } else {
        node.style.transform = '';
      }
    }
  }

  /* ---- UI Refresh ---- */

  function isLocalTurn() {
    if (app.state.phase === 'FINISHED') return false;
    if (app.mode === 'local') return true;
    if (app.mode === 'bot') return app.state.turn === 0;
    if (app.mode === 'online') {
      return app.peerConnected && app.state.turn === app.localPlayer;
    }
    return false;
  }

  function countFinished(playerIdx) {
    let count = 0;
    for (let i = 0; i < 4; i++) {
      if (app.state.pawns[playerIdx][i] === LudoEngine.FINISH_PROGRESS) count++;
    }
    return count;
  }

  function setAvatarDot(container, playerIdx) {
    container.replaceChildren();
    const dot = document.createElement('span');
    dot.className = 'color-dot ' + (playerIdx === 0 ? 'dot-p0' : 'dot-p1');
    container.appendChild(dot);
  }

  function renderUI() {
    const flipped = isBoardFlipped();
    const bottomPlayer = flipped ? 1 : 0;
    const topPlayer = flipped ? 0 : 1;

    el.nameBottom.textContent = app.names[bottomPlayer];
    el.nameTop.textContent = app.names[topPlayer];
    el.scoreBottom.textContent = String(app.state.scores[bottomPlayer]);
    el.scoreTop.textContent = String(app.state.scores[topPlayer]);
    el.subBottom.textContent = countFinished(bottomPlayer) + '/4 selesai';
    el.subTop.textContent = countFinished(topPlayer) + '/4 selesai';

    setAvatarDot(el.avatarBottom, bottomPlayer);
    setAvatarDot(el.avatarTop, topPlayer);

    el.playerCardBottom.classList.toggle('player-card-p1', bottomPlayer === 0);
    el.playerCardBottom.classList.toggle('player-card-p2', bottomPlayer === 1);
    el.playerCardTop.classList.toggle('player-card-p1', topPlayer === 0);
    el.playerCardTop.classList.toggle('player-card-p2', topPlayer === 1);

    el.playerCardBottom.classList.toggle('active-p0', app.state.turn === bottomPlayer && bottomPlayer === 0);
    el.playerCardBottom.classList.toggle('active-p1', app.state.turn === bottomPlayer && bottomPlayer === 1);
    el.playerCardTop.classList.toggle('active-p0', app.state.turn === topPlayer && topPlayer === 0);
    el.playerCardTop.classList.toggle('active-p1', app.state.turn === topPlayer && topPlayer === 1);

    const currentName = app.names[app.state.turn];
    const myTurn = isLocalTurn();
    el.turnIndicator.textContent = app.mode === 'online'
      ? (myTurn ? 'Giliran Anda' : 'Giliran ' + currentName)
      : 'Giliran ' + currentName;
    el.turnIndicator.classList.toggle('turn-p1', app.state.turn === 1);

    if (app.state.consecutiveSixes > 0) {
      el.sixStreakBadge.textContent = '6×' + app.state.consecutiveSixes;
      el.sixStreakBadge.classList.remove('hidden');
    } else {
      el.sixStreakBadge.classList.add('hidden');
    }

    const canRoll = myTurn && !app.animating && app.state.phase === 'ROLL';
    el.diceBtn.disabled = !canRoll;
    el.diceBtn.classList.toggle('can-roll', canRoll);
    el.diceBtn.classList.toggle('turn-p1', app.state.turn === 1);
    renderDiceFace(app.state.dice || 6);

    if (app.mode === 'online' && !app.peerConnected) {
      el.diceActionLabel.textContent = 'Menunggu pemain kedua...';
    } else if (app.state.phase === 'FINISHED') {
      el.diceActionLabel.textContent = 'Permainan selesai';
    } else if (canRoll) {
      el.diceActionLabel.textContent = 'Klik dadu untuk kocok';
    } else if (myTurn && app.state.phase === 'MOVE') {
      el.diceActionLabel.textContent = 'Pilih bidak yang ingin digerakkan';
    } else {
      el.diceActionLabel.textContent = 'Menunggu ' + currentName + '...';
    }

    el.eventLog.textContent = app.state.lastEvent;

    const showWaiting = app.mode === 'online' && !app.peerConnected;
    el.waitingBanner.classList.toggle('hidden', !showWaiting);
    if (showWaiting) {
      el.waitingCodeText.textContent = app.roomCode;
    }

    renderPawns(null);
  }

  /* ---- Gameplay Actions & Smooth Hop Animation ---- */

  function sleep(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  async function animateDiceRoll(finalValue) {
    el.diceBtn.classList.add('rolling');
    SoundFX.dice();
    for (let i = 0; i < 6; i++) {
      renderDiceFace(((i * 2 + finalValue) % 6) + 1);
      await sleep(55);
    }
    el.diceBtn.classList.remove('rolling');
    renderDiceFace(finalValue);
  }

  async function executeRoll(diceValue, broadcast) {
    if (app.animating || app.state.phase !== 'ROLL') return;
    app.animating = true;
    renderUI();

    if (broadcast && app.mode === 'online' && app.netClient) {
      app.netClient.send({
        type: 'roll',
        player: app.state.turn,
        dice: diceValue,
        seq: app.state.seq
      });
    }

    await animateDiceRoll(diceValue);

    const res = LudoEngine.applyRoll(app.state, diceValue);
    if (!res) {
      app.animating = false;
      renderUI();
      return;
    }

    app.state = res.state;
    app.animating = false;
    renderUI();

    if (drainRemoteQueue()) return;

    // Auto-move if only 1 legal move exists (or all movable pawns are in yard)
    if (app.state.phase === 'MOVE' && isLocalTurn()) {
      const valid = res.validMoves;
      const allInYard = valid.length > 0 && valid.every(function (idx) {
        return app.state.pawns[app.state.turn][idx] === -1;
      });
      if (valid.length === 1 || allInYard) {
        await sleep(320);
        if (app.state.phase === 'MOVE' && isLocalTurn() && !app.animating) {
          executeMove(valid[0], true);
          return;
        }
      }
    }

    maybeTriggerBotTurn();
  }

  async function executeMove(pawnIndex, broadcast) {
    if (app.animating || app.state.phase !== 'MOVE') return;
    const movingPlayer = app.state.turn;
    const res = LudoEngine.applyMove(app.state, pawnIndex);
    if (!res) return;

    app.animating = true;

    if (broadcast && app.mode === 'online' && app.netClient) {
      app.netClient.send({
        type: 'move',
        player: movingPlayer,
        pawnIndex: pawnIndex,
        seq: app.state.seq
      });
    }

    const pawnEl = app.pawnEls[movingPlayer][pawnIndex];
    if (pawnEl) pawnEl.classList.add('hopping');

    for (let s = 0; s < res.stepsPath.length; s++) {
      const prog = res.stepsPath[s];
      const coord = LudoEngine.getPawnCoords(movingPlayer, pawnIndex, prog);
      renderPawns({ player: movingPlayer, pawnIndex: pawnIndex, coord: coord });
      SoundFX.hop(s);
      await sleep(145);
    }

    if (pawnEl) pawnEl.classList.remove('hopping');

    app.state = res.state;
    app.animating = false;

    if (res.captured.length > 0) {
      SoundFX.capture();
    } else if (res.reachedHome) {
      SoundFX.home();
    }

    renderUI();

    if (res.won) {
      SoundFX.win();
      showVictoryModal(res.player);
      return;
    }

    if (drainRemoteQueue()) return;

    maybeTriggerBotTurn();
  }

  function drainRemoteQueue() {
    if (app.animating || app.remoteQueue.length === 0) return false;
    const nextMsg = app.remoteQueue.shift();
    if (!nextMsg) return false;
    handleIncomingNetworkMessage(nextMsg);
    return true;
  }

  function handleDiceClick() {
    if (!isLocalTurn() || app.animating || app.state.phase !== 'ROLL') return;
    const rolled = LudoEngine.rollFairDie();
    executeRoll(rolled, true);
  }

  function handlePawnClick(playerIdx, pawnIdx) {
    if (!isLocalTurn() || app.animating || app.state.phase !== 'MOVE') return;
    if (playerIdx !== app.state.turn) return;
    const valid = LudoEngine.getValidMoves(app.state, playerIdx, app.state.dice);
    if (valid.indexOf(pawnIdx) === -1) return;
    executeMove(pawnIdx, true);
  }

  /* ---- Bot AI Turn ---- */

  function maybeTriggerBotTurn() {
    if (app.mode !== 'bot' || app.animating || app.state.phase === 'FINISHED') return;
    if (app.state.turn !== 1) return;

    window.setTimeout(function () {
      if (app.mode !== 'bot' || app.animating || app.state.turn !== 1) return;
      if (app.state.phase === 'ROLL') {
        const dice = LudoEngine.rollFairDie();
        executeRoll(dice, false);
      } else if (app.state.phase === 'MOVE') {
        const choice = LudoEngine.chooseBotMove(app.state, 1, app.state.dice);
        if (choice >= 0) {
          executeMove(choice, false);
        }
      }
    }, 520);
  }

  /* ---- Victory & Rematch ---- */

  function showVictoryModal(winnerIdx) {
    const winnerName = app.names[winnerIdx];
    el.winModalTitle.textContent = winnerName + ' Menang';
    el.winModalDesc.textContent = 'Semua 4 bidak berhasil mencapai garis akhir.';
    el.winScoreBox.textContent =
      app.names[0] + '  ' + app.state.scores[0] + '  -  ' + app.state.scores[1] + '  ' + app.names[1];
    el.winModal.classList.remove('hidden');
  }

  function startRematch(broadcast) {
    el.winModal.classList.add('hidden');
    const prevScores = app.state.scores.slice();
    const nextStart = app.state.winner === 0 ? 1 : 0;
    app.state = LudoEngine.createInitialState(prevScores);
    app.state.turn = nextStart;
    app.state.lastEvent = 'Ronde baru dimulai. Giliran ' + app.names[nextStart] + '.';
    app.animating = false;

    if (broadcast && app.mode === 'online' && app.netClient) {
      app.netClient.send({
        type: 'rematch',
        state: app.state
      });
    }

    renderUI();
    maybeTriggerBotTurn();
  }

  /* ---- Reactions & Chat ---- */

  function spawnFloatingEmoji(emoji) {
    const node = document.createElement('span');
    node.className = 'floating-emoji';
    node.textContent = emoji;
    const left = 16 + Math.random() * 68;
    node.style.left = left.toFixed(1) + '%';
    el.floatingLayer.appendChild(node);
    window.setTimeout(function () {
      node.remove();
    }, 1850);
  }

  function sendReaction(emoji) {
    if (REACTION_EMOJIS.indexOf(emoji) === -1) return;
    SoundFX.pop();
    spawnFloatingEmoji(emoji);
    if (app.mode === 'online' && app.netClient) {
      app.netClient.send({ type: 'emoji', emoji: emoji });
    }
  }

  function appendChatMessage(senderName, text, isMe) {
    app.chatMessages.push({ sender: senderName, text: text, isMe: isMe });
    if (app.chatMessages.length > 24) {
      app.chatMessages.shift();
    }

    el.chatHistory.replaceChildren();
    for (let i = 0; i < app.chatMessages.length; i++) {
      const m = app.chatMessages[i];
      const bubble = document.createElement('div');
      bubble.className = 'chat-msg ' + (m.isMe ? 'chat-msg-me' : 'chat-msg-peer');

      const senderSpan = document.createElement('span');
      senderSpan.className = 'chat-sender';
      senderSpan.textContent = m.sender;

      const bodySpan = document.createElement('span');
      bodySpan.textContent = m.text;

      bubble.appendChild(senderSpan);
      bubble.appendChild(bodySpan);
      el.chatHistory.appendChild(bubble);
    }
    el.chatHistory.scrollTop = el.chatHistory.scrollHeight;

    if (!isMe) {
      el.chatToast.textContent = senderName + ': ' + text;
      el.chatToast.classList.remove('hidden');
      if (app.chatToastTimer) window.clearTimeout(app.chatToastTimer);
      app.chatToastTimer = window.setTimeout(function () {
        el.chatToast.classList.add('hidden');
      }, 3200);
    }
  }

  function sendChatText(rawText) {
    const clean = sanitizeText(rawText, 120);
    if (!clean) return;
    const myName = app.names[app.localPlayer];
    SoundFX.pop();
    appendChatMessage(myName, clean, true);
    if (app.mode === 'online' && app.netClient) {
      app.netClient.send({ type: 'chat', text: clean });
    }
  }

  function initReactionBar() {
    el.reactionsRow.replaceChildren();
    REACTION_EMOJIS.forEach(function (emoji) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'emoji-btn';
      btn.textContent = emoji;
      btn.setAttribute('aria-label', 'Kirim reaksi ' + emoji);
      btn.addEventListener('click', function () {
        sendReaction(emoji);
      });
      el.reactionsRow.appendChild(btn);
    });

    el.soundboardGrid.replaceChildren();
    app.sfxBtns = {};
    SOUNDBOARD_ITEMS.forEach(function (item) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sfx-btn';
      btn.setAttribute('aria-label', 'Putar suara ' + item.label);

      const iconSpan = document.createElement('span');
      iconSpan.className = 'sfx-icon';
      iconSpan.setAttribute('aria-hidden', 'true');
      iconSpan.textContent = item.icon;

      const labelSpan = document.createElement('span');
      labelSpan.className = 'sfx-label';
      labelSpan.textContent = item.label;

      btn.appendChild(iconSpan);
      btn.appendChild(labelSpan);
      btn.addEventListener('click', function () {
        triggerSoundboard(item.id);
      });

      app.sfxBtns[item.id] = btn;
      el.soundboardGrid.appendChild(btn);
    });
  }

  function showSoundboardBanner(senderName, item) {
    const pill = document.createElement('div');
    pill.className = 'sfx-toast-pill';
    pill.textContent = senderName + '  ' + item.icon + ' ' + item.label;
    el.floatingLayer.appendChild(pill);
    window.setTimeout(function () {
      pill.remove();
    }, 1650);

    const btn = app.sfxBtns[item.id];
    if (btn) {
      btn.classList.add('playing');
      window.setTimeout(function () {
        btn.classList.remove('playing');
      }, 650);
    }
  }

  function triggerSoundboard(soundId) {
    const item = SOUNDBOARD_MAP[soundId];
    if (!item) return;
    const now = Date.now();
    if (now - app.lastLocalSfxAt < 800) return;
    app.lastLocalSfxAt = now;

    SoundFX.playBoardSound(item.id);
    showSoundboardBanner(app.names[app.localPlayer], item);

    if (app.mode === 'online' && app.netClient) {
      app.netClient.send({ type: 'sfx', sound: item.id });
    }
  }

  /* ---- Online Multiplayer Protocol ---- */

  function updateConnectionUI(status, text) {
    el.connDot.className = 'conn-dot';
    if (status === 'peer_ready') {
      el.connDot.classList.add('dot-online');
      el.connLabel.textContent = text || 'Terhubung';
    } else if (status === 'connected' || status === 'connecting' || status === 'reconnecting') {
      el.connDot.classList.add('dot-waiting');
      el.connLabel.textContent = text || 'Menunggu...';
    } else {
      el.connDot.classList.add('dot-offline');
      el.connLabel.textContent = text || 'Offline';
    }
  }

  function markPeerAlive() {
    const wasConnected = app.peerConnected;
    app.peerConnected = true;
    updateConnectionUI('peer_ready', app.names[1 - app.localPlayer] + ' • Online');

    if (app.peerTimeoutTimer) window.clearTimeout(app.peerTimeoutTimer);
    app.peerTimeoutTimer = window.setTimeout(function () {
      app.peerConnected = false;
      updateConnectionUI('connected', 'Lawan terputus...');
      renderUI();
    }, 18000);

    if (!wasConnected) {
      SoundFX.home();
      showToast(app.names[1 - app.localPlayer] + ' bergabung ke room.');
      renderUI();
    }
  }

  function handleIncomingNetworkMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'hello': {
        const peerName = sanitizeText(msg.name, 16) || 'Player 2';
        const peerRole = msg.role === 'host' ? 'host' : 'guest';

        if (peerRole === app.role) {
          if (app.netClient && String(msg.senderId) < app.netClient.clientId) {
            app.role = 'guest';
            app.localPlayer = 1;
            renderBoardStructure();
          } else {
            app.role = 'host';
            app.localPlayer = 0;
          }
        }

        const peerIdx = 1 - app.localPlayer;
        app.names[peerIdx] = peerName;
        markPeerAlive();

        const peerSeq = Number.isInteger(msg.seq) ? msg.seq : 0;
        if (app.netClient && (app.state.seq > peerSeq || (app.role === 'host' && app.state.seq >= peerSeq))) {
          app.netClient.send({
            type: 'sync',
            hostName: app.names[0],
            guestName: app.names[1],
            state: app.state
          });
        }
        renderUI();
        break;
      }

      case 'sync': {
        if (!LudoEngine.isValidStateSnapshot(msg.state)) return;
        const hostName = sanitizeText(msg.hostName, 16);
        const guestName = sanitizeText(msg.guestName, 16);
        if (app.localPlayer === 1 && hostName) app.names[0] = hostName;
        if (app.localPlayer === 0 && guestName && guestName !== 'Menunggu...') app.names[1] = guestName;
        if (!app.animating && (msg.state.seq > app.state.seq || !app.peerConnected)) {
          app.state = LudoEngine.cloneState(msg.state);
        }
        markPeerAlive();
        renderUI();
        break;
      }

      case 'ping': {
        const pName = sanitizeText(msg.name, 16);
        if (pName) app.names[1 - app.localPlayer] = pName;
        markPeerAlive();
        if (Number.isInteger(msg.seq) && msg.seq < app.state.seq && !app.animating && app.netClient) {
          app.netClient.send({
            type: 'sync',
            hostName: app.names[0],
            guestName: app.names[1],
            state: app.state
          });
        }
        break;
      }

      case 'roll': {
        markPeerAlive();
        if (app.animating) {
          if (app.remoteQueue.length < 6) app.remoteQueue.push(msg);
          return;
        }
        if (msg.player !== app.state.turn) return;
        if (!Number.isInteger(msg.dice) || msg.dice < 1 || msg.dice > 6) return;
        if (app.state.phase !== 'ROLL') return;
        executeRoll(msg.dice, false);
        break;
      }

      case 'move': {
        markPeerAlive();
        if (app.animating) {
          if (app.remoteQueue.length < 6) app.remoteQueue.push(msg);
          return;
        }
        if (msg.player !== app.state.turn) return;
        if (!Number.isInteger(msg.pawnIndex) || msg.pawnIndex < 0 || msg.pawnIndex > 3) return;
        if (app.state.phase !== 'MOVE') return;
        executeMove(msg.pawnIndex, false);
        break;
      }

      case 'rematch': {
        markPeerAlive();
        if (LudoEngine.isValidStateSnapshot(msg.state)) {
          el.winModal.classList.add('hidden');
          app.state = LudoEngine.cloneState(msg.state);
          app.animating = false;
          showToast('Ronde baru dimulai.');
          renderUI();
        }
        break;
      }

      case 'emoji': {
        if (typeof msg.emoji === 'string' && REACTION_EMOJIS.indexOf(msg.emoji) !== -1) {
          SoundFX.pop();
          spawnFloatingEmoji(msg.emoji);
        }
        break;
      }

      case 'sfx': {
        const item = typeof msg.sound === 'string' ? SOUNDBOARD_MAP[msg.sound] : null;
        if (item) {
          const now = Date.now();
          if (now - app.lastRemoteSfxAt >= 600) {
            app.lastRemoteSfxAt = now;
            SoundFX.playBoardSound(item.id);
            showSoundboardBanner(app.names[1 - app.localPlayer], item);
          }
        }
        break;
      }

      case 'chat': {
        const text = sanitizeText(msg.text, 120);
        if (text) {
          SoundFX.pop();
          appendChatMessage(app.names[1 - app.localPlayer], text, false);
        }
        break;
      }

      default:
        break;
    }
  }

  function startOnlineSession(roomCode, role) {
    cleanupNetwork();

    const myName = sanitizeText(el.playerNameInput.value, 16) || (role === 'host' ? 'Player 1' : 'Player 2');
    app.mode = 'online';
    app.role = role;
    app.localPlayer = role === 'host' ? 0 : 1;
    app.roomCode = roomCode;
    app.peerConnected = false;
    app.names = role === 'host' ? [myName, 'Menunggu...'] : ['Player 1', myName];
    app.state = LudoEngine.createInitialState([0, 0]);
    app.chatMessages = [];
    app.remoteQueue = [];
    app.animating = false;

    try {
      window.history.replaceState(null, '', '#room=' + encodeURIComponent(roomCode));
    } catch (_e) {}

    enterGameScreen();
    el.shareRoomBtn.classList.remove('hidden');
    el.chatCard.classList.remove('hidden');
    el.chatHistory.replaceChildren();
    const emptyNote = document.createElement('div');
    emptyNote.className = 'chat-empty';
    emptyNote.textContent = 'Belum ada pesan.';
    el.chatHistory.appendChild(emptyNote);

    app.netClient = new LudoNet.EncryptedRoomClient({
      roomCode: roomCode,
      onMessage: handleIncomingNetworkMessage,
      onStatus: function (status, label) {
        if (status === 'connected') {
          updateConnectionUI(
            app.peerConnected ? 'peer_ready' : 'connected',
            app.peerConnected ? app.names[1 - app.localPlayer] + ' • Online' : 'Menunggu lawan...'
          );
          app.netClient.send({
            type: 'hello',
            role: app.role,
            name: app.names[app.localPlayer],
            seq: app.state.seq
          });
        } else {
          updateConnectionUI(status, label);
        }
      }
    });

    app.netClient.connect();

    app.heartbeatTimer = window.setInterval(function () {
      if (!app.netClient || !app.netClient.connected) return;
      if (!app.peerConnected) {
        app.netClient.send({
          type: 'hello',
          role: app.role,
          name: app.names[app.localPlayer],
          seq: app.state.seq
        });
      } else {
        app.netClient.send({
          type: 'ping',
          name: app.names[app.localPlayer],
          seq: app.state.seq
        });
      }
    }, 5000);
  }

  function startOfflineSession(mode) {
    cleanupNetwork();
    const myName = sanitizeText(el.playerNameInput.value, 16) || 'Player 1';
    app.mode = mode;
    app.role = 'host';
    app.localPlayer = 0;
    app.roomCode = '';
    app.peerConnected = true;
    app.names = mode === 'bot' ? [myName, 'Bot'] : [myName, 'Player 2'];
    app.state = LudoEngine.createInitialState([0, 0]);
    app.animating = false;

    try {
      window.history.replaceState(null, '', window.location.pathname);
    } catch (_e) {}

    enterGameScreen();
    el.shareRoomBtn.classList.add('hidden');
    el.chatCard.classList.add('hidden');
    updateConnectionUI('peer_ready', mode === 'bot' ? 'Vs Bot' : '2P Lokal');
  }

  function enterGameScreen() {
    el.lobbyView.classList.add('hidden');
    el.gameView.classList.remove('hidden');
    renderBoardStructure();
    renderUI();
  }

  function cleanupNetwork() {
    if (app.heartbeatTimer) {
      window.clearInterval(app.heartbeatTimer);
      app.heartbeatTimer = null;
    }
    if (app.peerTimeoutTimer) {
      window.clearTimeout(app.peerTimeoutTimer);
      app.peerTimeoutTimer = null;
    }
    if (app.netClient) {
      app.netClient.disconnect();
      app.netClient = null;
    }
  }

  function returnToLobby() {
    cleanupNetwork();
    app.mode = 'idle';
    app.pendingInviteCode = '';
    el.leaveModal.classList.add('hidden');
    el.winModal.classList.add('hidden');
    el.shareModal.classList.add('hidden');
    el.gameView.classList.add('hidden');
    el.lobbyView.classList.remove('hidden');
    el.inviteBanner.classList.add('hidden');
    el.directJoinBox.classList.add('hidden');
    el.standardOnlineBox.classList.remove('hidden');
    try {
      window.history.replaceState(null, '', window.location.pathname);
    } catch (_e) {}
  }

  /* ---- Sharing Helpers ---- */

  async function copyInviteLink() {
    const url = buildInviteUrl(app.roomCode);
    try {
      await navigator.clipboard.writeText(url);
      showToast('Link room disalin.');
    } catch (_err) {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('Link room disalin.');
    }
  }

  function shareViaWhatsApp() {
    const url = buildInviteUrl(app.roomCode);
    const text = 'Main Ludo: ' + url + ' (Kode: ' + app.roomCode + ')';
    const waUrl = 'https://wa.me/?text=' + encodeURIComponent(text);
    window.open(waUrl, '_blank', 'noopener,noreferrer');
  }

  /* ---- Event Bindings ---- */

  function bindEvents() {
    el.createRoomBtn.addEventListener('click', function () {
      showLobbyError('');
      const code = LudoNet.generateRoomCode();
      startOnlineSession(code, 'host');
    });

    el.joinRoomBtn.addEventListener('click', function () {
      const code = extractRoomCode(el.joinCodeInput.value);
      if (!code) {
        showLobbyError('Masukkan kode room yang valid (minimal 4 karakter) atau tempel link room.');
        return;
      }
      showLobbyError('');
      startOnlineSession(code, 'guest');
    });

    el.joinCodeInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.joinRoomBtn.click();
      }
    });

    el.directJoinBtn.addEventListener('click', function () {
      if (!app.pendingInviteCode) return;
      startOnlineSession(app.pendingInviteCode, 'guest');
    });

    el.cancelInviteBtn.addEventListener('click', function () {
      app.pendingInviteCode = '';
      el.inviteBanner.classList.add('hidden');
      el.directJoinBox.classList.add('hidden');
      el.standardOnlineBox.classList.remove('hidden');
    });

    el.localModeBtn.addEventListener('click', function () {
      startOfflineSession('local');
    });

    el.botModeBtn.addEventListener('click', function () {
      startOfflineSession('bot');
    });

    el.diceBtn.addEventListener('click', handleDiceClick);

    el.copyLinkBtn.addEventListener('click', copyInviteLink);
    el.waShareBtn.addEventListener('click', shareViaWhatsApp);
    el.modalCopyLinkBtn.addEventListener('click', copyInviteLink);
    el.modalWaBtn.addEventListener('click', shareViaWhatsApp);

    el.shareRoomBtn.addEventListener('click', function () {
      el.modalRoomCode.textContent = app.roomCode;
      el.shareModal.classList.remove('hidden');
    });

    el.closeShareModalBtn.addEventListener('click', function () {
      el.shareModal.classList.add('hidden');
    });

    el.leaveBtn.addEventListener('click', function () {
      el.leaveModal.classList.remove('hidden');
    });

    el.cancelLeaveBtn.addEventListener('click', function () {
      el.leaveModal.classList.add('hidden');
    });

    el.confirmLeaveBtn.addEventListener('click', returnToLobby);

    el.rematchBtn.addEventListener('click', function () {
      startRematch(true);
    });

    el.winExitBtn.addEventListener('click', returnToLobby);

    el.themeBtn.addEventListener('click', function () {
      const isDark = document.body.getAttribute('data-theme') === 'dark';
      const next = isDark ? 'light' : 'dark';
      document.body.setAttribute('data-theme', next);
      el.themeBtn.textContent = next === 'dark' ? '☀️' : '🌙';
    });

    el.bgmBtn.addEventListener('click', function () {
      const on = SoundFX.toggleBgm();
      el.bgmBtn.classList.toggle('icon-btn-muted', !on);
      el.bgmBtn.classList.toggle('icon-btn-active', on);
      el.soundBtn.textContent = SoundFX.isEnabled() ? '🔊' : '🔇';
      showToast(on ? 'Musik latar aktif' : 'Musik latar dimatikan');
    });

    el.soundBtn.addEventListener('click', function () {
      const on = SoundFX.toggle();
      el.soundBtn.textContent = on ? '🔊' : '🔇';
    });

    el.volumeSlider.addEventListener('input', function () {
      SoundFX.setVolume(el.volumeSlider.value);
      el.soundBtn.textContent = Number(el.volumeSlider.value) > 0 && SoundFX.isEnabled() ? '🔊' : '🔇';
    });

    el.chatForm.addEventListener('submit', function (e) {
      e.preventDefault();
      const val = el.chatInput.value;
      el.chatInput.value = '';
      sendChatText(val);
    });
  }

  /* ---- Bootstrap ---- */

  function checkInitialInviteHash() {
    const code = extractRoomCode(window.location.hash);
    if (code) {
      app.pendingInviteCode = code;
      el.inviteRoomLabel.textContent = code;
      el.inviteBanner.classList.remove('hidden');
      el.directJoinBox.classList.remove('hidden');
      el.standardOnlineBox.classList.add('hidden');
    }
  }

  function init() {
    initReactionBar();
    bindEvents();
    checkInitialInviteHash();
  }

  init();
})();
