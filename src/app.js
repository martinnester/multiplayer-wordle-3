import {
  WORD_LENGTH,
  MAX_GUESSES,
  normalizeWord,
  isValidGuess,
  computeKeyboardStates,
  createRoundState,
  applyGuess,
  determineRoundWinner,
  formatDuration,
} from './game.js';
import { pickWordFromSeed, pickRandomAnswer } from './words.js';
import { MSG_TYPES, encodeMessage, decodeMessage, randomId } from './protocol.js';
import { PeerSession, LocalTabSignaler } from './webrtc.js';

const KEYBOARD_ROWS = [
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['ENTER', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', 'BACKSPACE'],
];

const EMOJI_TILE = {
  correct: '🟩',
  present: '🟨',
  absent: '⬛',
};

const $ = (id) => document.getElementById(id);

const els = {
  connBadge: $('conn-badge'),
  btnContrast: $('btn-contrast'),
  btnHelp: $('btn-help'),
  btnLeave: $('btn-leave'),
  toastContainer: $('toast-container'),
  reactionFloat: $('reaction-float'),

  viewLobby: $('view-lobby'),
  viewGame: $('view-game'),

  playerName: $('player-name'),
  localHostBanner: $('local-host-banner'),
  localHostLabel: $('local-host-label'),
  btnLocalPair: $('btn-local-pair'),

  hostModeSelect: $('host-mode-select'),
  optAnyWord: $('opt-any-word'),
  btnCreateOffer: $('btn-create-offer'),
  hostOfferSection: $('host-offer-section'),
  hostOfferCode: $('host-offer-code'),
  btnCopyOffer: $('btn-copy-offer'),
  btnCopyLink: $('btn-copy-link'),
  hostAnswerSection: $('host-answer-section'),
  hostAnswerInput: $('host-answer-input'),
  btnAcceptAnswer: $('btn-accept-answer'),

  guestOfferInput: $('guest-offer-input'),
  btnCreateAnswer: $('btn-create-answer'),
  guestAnswerSection: $('guest-answer-section'),
  guestAnswerCode: $('guest-answer-code'),
  btnCopyAnswer: $('btn-copy-answer'),

  btnStartSolo: $('btn-start-solo'),

  meNameLabel: $('me-name-label'),
  meScore: $('me-score'),
  oppPill: $('opp-pill'),
  oppNameLabel: $('opp-name-label'),
  oppScore: $('opp-score'),
  modePill: $('mode-pill'),
  roundTimer: $('round-timer'),

  duelPicker: $('duel-picker'),
  duelOppName: $('duel-opp-name'),
  duelForm: $('duel-form'),
  duelWordInput: $('duel-word-input'),
  btnDuelLock: $('btn-duel-lock'),
  btnDuelRandom: $('btn-duel-random'),
  duelStatus: $('duel-status'),

  arena: $('arena'),
  myBoard: $('my-board'),
  oppPanel: $('opp-panel'),
  oppBoardTitle: $('opp-board-title'),
  oppStatusText: $('opp-status-text'),
  oppBoard: $('opp-board'),

  roundSummary: $('round-summary'),
  summaryHeadline: $('summary-headline'),
  summaryReason: $('summary-reason'),
  summaryAnswers: $('summary-answers'),
  btnShareResult: $('btn-share-result'),
  btnRematch: $('btn-rematch'),
  rematchStatus: $('rematch-status'),

  keyboard: $('keyboard'),
  helpModal: $('help-modal'),
  btnCloseHelp: $('btn-close-help'),
};

// Application State
const state = {
  peerId: randomId(6),
  myName: localStorage.getItem('wordle_p2p_name') || 'Player',
  oppName: 'Opponent',
  isSolo: false,
  isHost: false,
  mode: 'race', // 'race' | 'duel' | 'solo'
  allowAnyWord: false,

  scores: { me: 0, opp: 0 },
  roundId: null,
  round: null, // my RoundState

  // Opponent tracking for current round
  oppRound: {
    rows: [], // array of state arrays ['absent',...]
    words: null, // revealed guesses after both finish
    answer: null, // revealed answer
    status: 'playing', // 'playing' | 'won' | 'lost'
    attempts: 0,
    durationMs: null,
  },

  // Duel setup state
  duelMyWordForOpp: null,
  duelOppWordForMe: null,

  // Rematch sync
  rematchMe: false,
  rematchOpp: false,
  roundScored: false,

  // Local tab discovery
  discoveredHost: null,

  timerInterval: null,
};

let peer = null;
let localSignaler = null;

// --- Utilities ---

function showToast(message, durationMs = 2400) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), durationMs);
}

function showFloatingReaction(emoji) {
  els.reactionFloat.textContent = emoji;
  els.reactionFloat.classList.remove('show');
  void els.reactionFloat.offsetWidth;
  els.reactionFloat.classList.add('show');
}

async function copyToClipboard(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    showToast('Could not access clipboard — please copy manually.');
  }
}

function updateBadge(text, variant = 'idle') {
  els.connBadge.textContent = text;
  els.connBadge.className = `badge badge-${variant}`;
}

function stopTimer() {
  if (state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }
}

function startTimer() {
  stopTimer();
  const update = () => {
    if (!state.round) {
      els.roundTimer.textContent = '0:00';
      return;
    }
    const elapsed = state.round.finishedAt
      ? state.round.durationMs
      : Date.now() - state.round.startedAt;
    els.roundTimer.textContent = formatDuration(elapsed);
  };
  update();
  state.timerInterval = setInterval(update, 500);
}

// --- Rendering ---

function buildEmptyBoards() {
  // Build my 6x5 board
  els.myBoard.innerHTML = '';
  for (let r = 0; r < MAX_GUESSES; r++) {
    const row = document.createElement('div');
    row.className = 'board-row';
    row.dataset.row = String(r);
    for (let c = 0; c < WORD_LENGTH; c++) {
      const tile = document.createElement('div');
      tile.className = 'tile';
      tile.dataset.col = String(c);
      row.appendChild(tile);
    }
    els.myBoard.appendChild(row);
  }

  // Build opponent 6x5 mini board
  els.oppBoard.innerHTML = '';
  for (let r = 0; r < MAX_GUESSES; r++) {
    const row = document.createElement('div');
    row.className = 'mini-row';
    for (let c = 0; c < WORD_LENGTH; c++) {
      const tile = document.createElement('div');
      tile.className = 'mini-tile';
      row.appendChild(tile);
    }
    els.oppBoard.appendChild(row);
  }
}

function buildKeyboard() {
  els.keyboard.innerHTML = '';
  for (const rowKeys of KEYBOARD_ROWS) {
    const rowEl = document.createElement('div');
    rowEl.className = 'kb-row';
    for (const k of rowKeys) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'key' + (k.length > 1 ? ' wide' : '');
      btn.dataset.key = k;
      btn.textContent = k === 'BACKSPACE' ? '⌫' : k;
      btn.addEventListener('click', () => handleKeyInput(k));
      rowEl.appendChild(btn);
    }
    els.keyboard.appendChild(rowEl);
  }
}

function renderMyBoard({ flipRow = -1 } = {}) {
  const round = state.round;
  const rows = els.myBoard.children;

  for (let r = 0; r < MAX_GUESSES; r++) {
    const rowEl = rows[r];
    const submitted = round && round.guesses[r];
    const isCurrent = round && round.status === 'playing' && r === round.guesses.length;

    for (let c = 0; c < WORD_LENGTH; c++) {
      const tile = rowEl.children[c];
      tile.className = 'tile';
      tile.style.animationDelay = '';

      if (submitted) {
        tile.textContent = submitted.word[c];
        tile.classList.add(submitted.states[c]);
        if (r === flipRow) {
          tile.classList.add('flip');
          tile.style.animationDelay = `${c * 75}ms`;
        }
      } else if (isCurrent) {
        const ch = round.currentInput[c] || '';
        tile.textContent = ch;
        if (ch) tile.classList.add('filled');
      } else {
        tile.textContent = '';
      }
    }
  }

  renderKeyboard();
}

function renderKeyboard() {
  const keyStates = state.round ? computeKeyboardStates(state.round.guesses) : {};
  const buttons = els.keyboard.querySelectorAll('.key');
  for (const btn of buttons) {
    const k = btn.dataset.key;
    btn.classList.remove('correct', 'present', 'absent');
    if (keyStates[k]) {
      btn.classList.add(keyStates[k]);
    }
  }
}

function renderOpponentBoard() {
  if (state.isSolo) return;

  const opp = state.oppRound;
  const bothDone = state.round && state.round.status !== 'playing' && opp.status !== 'playing';
  const rows = els.oppBoard.children;

  for (let r = 0; r < MAX_GUESSES; r++) {
    const rowEl = rows[r];
    const states = opp.rows[r];
    const word = bothDone && opp.words ? opp.words[r] : null;

    for (let c = 0; c < WORD_LENGTH; c++) {
      const tile = rowEl.children[c];
      tile.className = 'mini-tile';
      if (states && states[c]) {
        tile.classList.add(states[c]);
      }
      tile.textContent = word ? word[c] : '';
    }
  }

  els.oppBoardTitle.textContent = state.oppName;
  if (opp.status === 'won') {
    els.oppStatusText.textContent = `Solved in ${opp.attempts}/6 (${formatDuration(opp.durationMs)})`;
  } else if (opp.status === 'lost') {
    els.oppStatusText.textContent = 'Failed (6/6)';
  } else {
    els.oppStatusText.textContent = opp.attempts > 0
      ? `Guess ${opp.attempts}/6...`
      : 'Thinking...';
  }
}

function renderScores() {
  els.meNameLabel.textContent = state.myName;
  els.oppNameLabel.textContent = state.oppName;
  els.meScore.textContent = String(state.scores.me);
  els.oppScore.textContent = String(state.scores.opp);
  els.modePill.textContent = state.isSolo
    ? 'SOLO'
    : state.mode === 'duel'
      ? 'DUEL'
      : 'RACE';
}

function shakeCurrentRow() {
  if (!state.round) return;
  const rowEl = els.myBoard.children[state.round.guesses.length];
  if (!rowEl) return;
  rowEl.classList.remove('shake');
  void rowEl.offsetWidth;
  rowEl.classList.add('shake');
}

// --- View Switching ---

function showLobby() {
  stopTimer();
  els.viewLobby.classList.remove('hidden');
  els.viewGame.classList.add('hidden');
  els.btnLeave.classList.add('hidden');
  updateBadge('Lobby', 'idle');
}

function showGame() {
  els.viewLobby.classList.add('hidden');
  els.viewGame.classList.remove('hidden');
  els.btnLeave.classList.remove('hidden');

  els.oppPill.classList.toggle('hidden', state.isSolo);
  els.oppPanel.classList.toggle('hidden', state.isSolo);
  renderScores();
}

// --- Round Lifecycle ---

function resetOppRound() {
  state.oppRound = {
    rows: [],
    words: null,
    answer: null,
    status: 'playing',
    attempts: 0,
    durationMs: null,
  };
}

function beginPlayingRound({ roundId, answer, mode }) {
  state.roundId = roundId;
  state.mode = mode;
  state.round = createRoundState({ roundId, answer, mode, startedAt: Date.now() });
  state.rematchMe = false;
  state.rematchOpp = false;
  state.roundScored = false;
  resetOppRound();

  els.duelPicker.classList.add('hidden');
  els.arena.classList.remove('hidden');
  els.roundSummary.classList.add('hidden');
  els.rematchStatus.textContent = '';
  els.btnRematch.disabled = false;
  els.btnRematch.textContent = 'Play Again';

  buildEmptyBoards();
  renderMyBoard();
  renderOpponentBoard();
  renderScores();
  startTimer();
}

function startSoloRound() {
  state.isSolo = true;
  state.mode = 'solo';
  state.allowAnyWord = false;
  showGame();
  updateBadge('Solo Mode', 'idle');
  beginPlayingRound({
    roundId: randomId(6),
    answer: pickRandomAnswer(),
    mode: 'solo',
  });
}

function startHostMultiplayerRound() {
  const roundId = randomId(6);
  if (state.mode === 'race') {
    const seed = `${roundId}-${randomId(8)}`;
    sendPeer(MSG_TYPES.START_RACE, {
      roundId,
      seed,
      allowAnyWord: state.allowAnyWord,
    });
    beginPlayingRound({
      roundId,
      answer: pickWordFromSeed(seed),
      mode: 'race',
    });
  } else {
    sendPeer(MSG_TYPES.START_DUEL, {
      roundId,
      allowAnyWord: state.allowAnyWord,
    });
    openDuelPicker(roundId);
  }
}

function openDuelPicker(roundId) {
  stopTimer();
  state.roundId = roundId;
  state.round = null;
  state.duelMyWordForOpp = null;
  state.duelOppWordForMe = null;
  state.rematchMe = false;
  state.rematchOpp = false;
  state.roundScored = false;
  resetOppRound();

  els.arena.classList.add('hidden');
  els.roundSummary.classList.add('hidden');
  els.duelPicker.classList.remove('hidden');
  els.duelOppName.textContent = state.oppName;
  els.duelWordInput.value = '';
  els.duelWordInput.disabled = false;
  els.btnDuelLock.disabled = false;
  els.btnDuelRandom.disabled = false;
  els.duelStatus.textContent = '';
  els.roundTimer.textContent = '0:00';
  els.duelWordInput.focus();
}

function checkDuelReady() {
  if (state.duelMyWordForOpp && state.duelOppWordForMe) {
    beginPlayingRound({
      roundId: state.roundId,
      answer: state.duelOppWordForMe,
      mode: 'duel',
    });
    showToast('Both words locked in — GO!');
  }
}

function evaluateEndOfRound() {
  const me = state.round;
  if (!me || me.status === 'playing') return;

  if (state.isSolo) {
    stopTimer();
    els.roundSummary.classList.remove('hidden');
    if (me.status === 'won') {
      state.scores.me += 1;
      els.summaryHeadline.textContent = `Solved in ${me.guesses.length}/6!`;
      els.summaryReason.textContent = `Time: ${formatDuration(me.durationMs)}`;
    } else {
      els.summaryHeadline.textContent = 'Out of Guesses';
      els.summaryReason.textContent = 'Better luck next round!';
    }
    els.summaryAnswers.innerHTML = `<span class="answer-chip">Word: <strong>${me.answer}</strong></span>`;
    renderScores();
    return;
  }

  // Multiplayer: wait for opponent if they are still playing
  const opp = state.oppRound;
  if (opp.status === 'playing') {
    els.roundSummary.classList.remove('hidden');
    els.summaryHeadline.textContent = me.status === 'won'
      ? `You solved it in ${me.guesses.length}/6!`
      : 'You ran out of guesses!';
    els.summaryReason.textContent = `Waiting for ${state.oppName} to finish their board...`;
    els.summaryAnswers.innerHTML = `<span class="answer-chip">Your word: <strong>${me.answer}</strong></span>`;
    els.btnRematch.disabled = true;
    return;
  }

  // Both finished!
  stopTimer();
  renderOpponentBoard();
  els.btnRematch.disabled = false;

  const outcome = determineRoundWinner(
    { status: me.status, attempts: me.guesses.length, durationMs: me.durationMs },
    { status: opp.status, attempts: opp.attempts, durationMs: opp.durationMs }
  );

  if (outcome && !state.roundScored) {
    state.roundScored = true;
    if (outcome.winner === 'me') state.scores.me += 1;
    else if (outcome.winner === 'opponent') state.scores.opp += 1;
    renderScores();
  }

  els.roundSummary.classList.remove('hidden');
  if (outcome?.winner === 'me') {
    els.summaryHeadline.textContent = '🏆 You Win the Round!';
  } else if (outcome?.winner === 'opponent') {
    els.summaryHeadline.textContent = `${state.oppName} Wins the Round`;
  } else {
    els.summaryHeadline.textContent = '🤝 Round Draw!';
  }
  els.summaryReason.textContent = outcome?.reason || '';

  if (state.mode === 'duel') {
    const oppAns = opp.answer || state.duelMyWordForOpp || '?????';
    els.summaryAnswers.innerHTML = `
      <span class="answer-chip">Your word: <strong>${me.answer}</strong></span>
      <span class="answer-chip">${state.oppName}'s word: <strong>${oppAns}</strong></span>
    `;
  } else {
    els.summaryAnswers.innerHTML = `<span class="answer-chip">Secret word: <strong>${me.answer}</strong></span>`;
  }
}

// --- Gameplay Input ---

function handleKeyInput(key) {
  if (!state.round || state.round.status !== 'playing') return;
  if (!els.duelPicker.classList.contains('hidden')) return;

  if (key === 'BACKSPACE') {
    if (state.round.currentInput.length > 0) {
      state.round = {
        ...state.round,
        currentInput: state.round.currentInput.slice(0, -1),
      };
      renderMyBoard();
    }
    return;
  }

  if (key === 'ENTER') {
    if (state.round.currentInput.length < WORD_LENGTH) {
      shakeCurrentRow();
      showToast('Not enough letters');
      return;
    }

    const result = applyGuess(state.round, state.round.currentInput, {
      allowAnyWord: state.allowAnyWord,
    });

    if (!result.ok) {
      shakeCurrentRow();
      showToast(result.error);
      return;
    }

    const submittedRowIndex = state.round.guesses.length;
    state.round = result.state;
    renderMyBoard({ flipRow: submittedRowIndex });

    if (!state.isSolo) {
      sendPeer(MSG_TYPES.PROGRESS, {
        roundId: state.round.roundId,
        row: submittedRowIndex,
        states: result.entry.states,
        status: state.round.status,
        attempts: state.round.guesses.length,
        durationMs: state.round.durationMs,
      });

      if (state.round.status !== 'playing') {
        sendPeer(MSG_TYPES.REVEAL, {
          roundId: state.round.roundId,
          guesses: state.round.guesses.map((g) => g.word),
          answer: state.round.answer,
        });
      }
    }

    if (state.round.status !== 'playing') {
      evaluateEndOfRound();
    }
    return;
  }

  if (/^[A-Z]$/.test(key) && state.round.currentInput.length < WORD_LENGTH) {
    state.round = {
      ...state.round,
      currentInput: state.round.currentInput + key,
    };
    renderMyBoard();
  }
}

function buildShareText() {
  if (!state.round) return '';
  const score = state.round.status === 'won' ? `${state.round.guesses.length}/6` : 'X/6';
  const grid = state.round.guesses
    .map((g) => g.states.map((s) => EMOJI_TILE[s]).join(''))
    .join('\n');
  const header = state.isSolo
    ? `Wordle P2P (Solo) ${score}`
    : `Wordle P2P (${state.mode.toUpperCase()}) vs ${state.oppName} — ${score} (${formatDuration(state.round.durationMs)})`;
  return `${header}\n\n${grid}`;
}

// --- WebRTC Messaging ---

function sendPeer(type, payload = {}) {
  if (!peer) return false;
  return peer.send(encodeMessage(type, payload));
}

function handlePeerMessage(raw) {
  const msg = decodeMessage(raw);
  if (!msg) return;

  switch (msg.type) {
    case MSG_TYPES.HELLO: {
      state.oppName = String(msg.name || 'Opponent').slice(0, 16);
      renderScores();
      renderOpponentBoard();
      break;
    }

    case MSG_TYPES.START_RACE: {
      state.allowAnyWord = Boolean(msg.allowAnyWord);
      beginPlayingRound({
        roundId: msg.roundId,
        answer: pickWordFromSeed(msg.seed),
        mode: 'race',
      });
      showToast('New Race round started!');
      break;
    }

    case MSG_TYPES.START_DUEL: {
      state.allowAnyWord = Boolean(msg.allowAnyWord);
      state.mode = 'duel';
      openDuelPicker(msg.roundId);
      break;
    }

    case MSG_TYPES.DUEL_WORD: {
      if (msg.roundId !== state.roundId) return;
      state.duelOppWordForMe = normalizeWord(msg.word);
      if (!state.duelMyWordForOpp) {
        els.duelStatus.textContent = `${state.oppName} has locked in their word! Your turn.`;
      }
      checkDuelReady();
      break;
    }

    case MSG_TYPES.PROGRESS: {
      if (msg.roundId !== state.roundId) return;
      state.oppRound.rows[msg.row] = msg.states;
      state.oppRound.status = msg.status;
      state.oppRound.attempts = msg.attempts;
      state.oppRound.durationMs = msg.durationMs;
      renderOpponentBoard();

      if (msg.status === 'won' && state.round?.status === 'playing') {
        showToast(`${state.oppName} solved it in ${msg.attempts}/6! Finish your board!`);
      } else if (msg.status === 'lost' && state.round?.status === 'playing') {
        showToast(`${state.oppName} ran out of guesses!`);
      }

      if (state.round && state.round.status !== 'playing') {
        evaluateEndOfRound();
      }
      break;
    }

    case MSG_TYPES.REVEAL: {
      if (msg.roundId !== state.roundId) return;
      state.oppRound.words = msg.guesses;
      state.oppRound.answer = msg.answer;
      if (state.round && state.round.status !== 'playing') {
        evaluateEndOfRound();
      }
      break;
    }

    case MSG_TYPES.REMATCH: {
      if (msg.roundId !== state.roundId) return;
      state.rematchOpp = true;
      if (state.rematchMe) {
        if (state.isHost) startHostMultiplayerRound();
      } else {
        els.rematchStatus.textContent = `${state.oppName} wants a rematch! Click Play Again.`;
        showToast(`${state.oppName} is ready for a rematch!`);
      }
      break;
    }

    case MSG_TYPES.REACTION: {
      if (typeof msg.emoji === 'string') {
        showFloatingReaction(msg.emoji);
        showToast(`${state.oppName}: ${msg.emoji}`, 1600);
      }
      break;
    }

    default:
      break;
  }
}

function initPeerSession() {
  if (peer) peer.close({ silent: true });

  peer = new PeerSession({
    onStateChange: (next) => {
      if (next === 'gathering') {
        updateBadge('Gathering ICE...', 'waiting');
      } else if (next === 'waiting') {
        updateBadge('Waiting for Peer', 'waiting');
      } else if (next === 'connecting') {
        updateBadge('Connecting...', 'waiting');
      } else if (next === 'connected') {
        localSignaler?.stopAdvertising();
        updateBadge('Connected P2P', 'connected');
        state.isSolo = false;
        state.scores = { me: 0, opp: 0 };
        showGame();
        sendPeer(MSG_TYPES.HELLO, { name: state.myName, peerId: state.peerId });
        showToast('Connected peer-to-peer!');

        if (state.isHost) {
          // Small delay so HELLO arrives first
          setTimeout(() => startHostMultiplayerRound(), 180);
        }
      } else if (next === 'disconnected') {
        updateBadge('Disconnected', 'disconnected');
        showToast('Peer disconnected.', 3500);
      }
    },
    onMessage: handlePeerMessage,
    onError: (err) => {
      showToast(err.message || 'Connection error');
    },
  });

  return peer;
}

// --- Event Wiring ---

function setupLobbyEvents() {
  els.playerName.value = state.myName;
  els.playerName.addEventListener('input', () => {
    state.myName = els.playerName.value.trim() || 'Player';
    localStorage.setItem('wordle_p2p_name', state.myName);
  });

  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-selected', String(b === btn));
      });
      ['host', 'join', 'solo'].forEach((name) => {
        $(`tab-${name}`).classList.toggle('hidden', name !== target);
      });
    });
  });

  // Host mode selector
  els.hostModeSelect.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      els.hostModeSelect.querySelectorAll('.seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });

  els.optAnyWord.addEventListener('change', () => {
    state.allowAnyWord = els.optAnyWord.checked;
  });

  // Host: Generate Invite
  els.btnCreateOffer.addEventListener('click', async () => {
    try {
      state.isHost = true;
      els.btnCreateOffer.disabled = true;
      els.btnCreateOffer.textContent = 'Generating Invite (gathering ICE)...';

      const session = initPeerSession();
      const offerCode = await session.createOffer();

      els.hostOfferCode.value = offerCode;
      els.hostOfferSection.classList.remove('hidden');
      els.hostAnswerSection.classList.remove('hidden');
      localSignaler?.advertiseHost(state.myName, offerCode);
      showToast('Invite ready! Share it with your friend.');
    } catch (err) {
      showToast(err.message || 'Failed to create invite.');
    } finally {
      els.btnCreateOffer.disabled = false;
      els.btnCreateOffer.textContent = 'Regenerate Invite Code';
    }
  });

  els.btnCopyOffer.addEventListener('click', () => {
    copyToClipboard(els.hostOfferCode.value, 'Invite code copied!');
  });

  els.btnCopyLink.addEventListener('click', () => {
    const base = `${location.origin}${location.pathname}`;
    const inviteUrl = `${base}#invite=${els.hostOfferCode.value}`;
    copyToClipboard(inviteUrl, 'Invite link copied!');
  });

  // Host: Accept Guest Reply
  els.btnAcceptAnswer.addEventListener('click', async () => {
    try {
      els.btnAcceptAnswer.disabled = true;
      await peer.acceptAnswer(els.hostAnswerInput.value);
    } catch (err) {
      showToast(err.message || 'Invalid reply code.');
      els.btnAcceptAnswer.disabled = false;
    }
  });

  // Guest: Accept Offer & Create Reply
  els.btnCreateAnswer.addEventListener('click', async () => {
    try {
      state.isHost = false;
      els.btnCreateAnswer.disabled = true;
      els.btnCreateAnswer.textContent = 'Generating Reply (gathering ICE)...';

      const session = initPeerSession();
      const answerCode = await session.acceptOfferAndCreateAnswer(els.guestOfferInput.value);

      els.guestAnswerCode.value = answerCode;
      els.guestAnswerSection.classList.remove('hidden');
      showToast('Reply code ready! Send it back to the host.');
    } catch (err) {
      showToast(err.message || 'Invalid invite code.');
    } finally {
      els.btnCreateAnswer.disabled = false;
      els.btnCreateAnswer.textContent = 'Generate Reply Code';
    }
  });

  els.btnCopyAnswer.addEventListener('click', () => {
    copyToClipboard(els.guestAnswerCode.value, 'Reply code copied!');
  });

  // Quick Pair Local Tab
  els.btnLocalPair.addEventListener('click', async () => {
    if (!state.discoveredHost) return;
    try {
      state.isHost = false;
      els.btnLocalPair.disabled = true;
      els.btnLocalPair.textContent = 'Pairing...';

      const session = initPeerSession();
      const answerCode = await session.acceptOfferAndCreateAnswer(state.discoveredHost.offerCode);
      localSignaler?.sendAnswerToHost(state.discoveredHost.hostId, answerCode);
    } catch (err) {
      showToast(err.message || 'Local pair failed.');
      els.btnLocalPair.disabled = false;
      els.btnLocalPair.textContent = 'Quick Pair (WebRTC)';
    }
  });

  // Solo
  els.btnStartSolo.addEventListener('click', startSoloRound);
}

function setupGameEvents() {
  // Duel form
  els.duelForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const check = isValidGuess(els.duelWordInput.value, { allowAnyWord: state.allowAnyWord });
    if (!check.valid) {
      showToast(check.reason);
      return;
    }
    state.duelMyWordForOpp = check.word;
    els.duelWordInput.disabled = true;
    els.btnDuelLock.disabled = true;
    els.btnDuelRandom.disabled = true;
    els.duelStatus.textContent = `Locked in "${check.word}". Waiting for ${state.oppName}...`;

    sendPeer(MSG_TYPES.DUEL_WORD, {
      roundId: state.roundId,
      word: check.word,
    });
    checkDuelReady();
  });

  els.btnDuelRandom.addEventListener('click', () => {
    els.duelWordInput.value = pickRandomAnswer();
  });

  // Reactions
  document.querySelectorAll('.react-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const emoji = btn.dataset.emoji;
      showFloatingReaction(emoji);
      sendPeer(MSG_TYPES.REACTION, { emoji });
    });
  });

  // Summary actions
  els.btnShareResult.addEventListener('click', () => {
    copyToClipboard(buildShareText(), 'Result grid copied!');
  });

  els.btnRematch.addEventListener('click', () => {
    if (state.isSolo) {
      startSoloRound();
      return;
    }
    state.rematchMe = true;
    els.btnRematch.disabled = true;
    els.btnRematch.textContent = 'Waiting for opponent...';
    sendPeer(MSG_TYPES.REMATCH, { roundId: state.roundId });

    if (state.rematchOpp) {
      if (state.isHost) {
        startHostMultiplayerRound();
      }
    } else {
      els.rematchStatus.textContent = `Waiting for ${state.oppName} to click Play Again...`;
    }
  });

  // Header controls
  els.btnLeave.addEventListener('click', () => {
    peer?.close();
    peer = null;
    localSignaler?.stopAdvertising();
    state.isSolo = false;
    state.round = null;
    els.hostOfferSection.classList.add('hidden');
    els.hostAnswerSection.classList.add('hidden');
    els.guestAnswerSection.classList.add('hidden');
    els.btnAcceptAnswer.disabled = false;
    els.btnLocalPair.disabled = false;
    els.btnLocalPair.textContent = 'Quick Pair (WebRTC)';
    showLobby();
  });

  els.btnContrast.addEventListener('click', () => {
    document.body.classList.toggle('high-contrast');
    const enabled = document.body.classList.contains('high-contrast');
    localStorage.setItem('wordle_p2p_contrast', enabled ? '1' : '0');
    showToast(enabled ? 'High-contrast colors ON' : 'Classic Wordle colors ON', 1500);
  });

  els.btnHelp.addEventListener('click', () => els.helpModal.classList.remove('hidden'));
  els.btnCloseHelp.addEventListener('click', () => els.helpModal.classList.add('hidden'));
  els.helpModal.addEventListener('click', (e) => {
    if (e.target === els.helpModal) els.helpModal.classList.add('hidden');
  });

  // Physical keyboard
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!els.viewGame || els.viewGame.classList.contains('hidden')) return;
    if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      handleKeyInput('ENTER');
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      handleKeyInput('BACKSPACE');
    } else if (/^[a-zA-Z]$/.test(e.key)) {
      handleKeyInput(e.key.toUpperCase());
    }
  });
}

function setupLocalDiscoveryAndInviteUrl() {
  localSignaler = new LocalTabSignaler({
    peerId: state.peerId,
    onHostDiscovered: (host) => {
      if (!els.viewLobby.classList.contains('hidden') && (!peer || peer.state === 'idle' || peer.state === 'closed')) {
        state.discoveredHost = host;
        els.localHostLabel.textContent = ` — ${host.hostName} is hosting in another tab`;
        els.localHostBanner.classList.remove('hidden');
      }
    },
    onAnswerReceived: async (answerCode) => {
      if (state.isHost && peer && peer.state === 'waiting') {
        try {
          await peer.acceptAnswer(answerCode);
        } catch (err) {
          showToast(err.message || 'Auto-pair failed.');
        }
      }
    },
  });
  localSignaler.discoverHosts();

  // Check if opened via #invite=... URL
  const hashMatch = location.hash.match(/invite=([A-Za-z0-9._-]+)/);
  if (hashMatch) {
    const inviteCode = hashMatch[1];
    // Switch to Join tab and pre-fill
    document.querySelector('.tab-btn[data-tab="join"]')?.click();
    els.guestOfferInput.value = inviteCode;
    showToast('Invite link detected! Click "Generate Reply Code".', 3500);
    // Clean hash so refreshing doesn't confuse state
    history.replaceState(null, '', location.pathname + location.search);
  }
}

// --- Bootstrap ---

function init() {
  if (localStorage.getItem('wordle_p2p_contrast') === '1') {
    document.body.classList.add('high-contrast');
  }
  buildEmptyBoards();
  buildKeyboard();
  setupLobbyEvents();
  setupGameEvents();
  setupLocalDiscoveryAndInviteUrl();
}

init();
