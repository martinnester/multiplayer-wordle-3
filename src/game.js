import { VALID_WORDS } from './words.js';

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;

const STATE_PRIORITY = {
  absent: 1,
  present: 2,
  correct: 3,
};

/**
 * Normalize raw input to uppercase A-Z string.
 */
export function normalizeWord(input) {
  return String(input || '').trim().toUpperCase();
}

/**
 * Check if a word is a valid 5-letter guess.
 */
export function isValidGuess(rawWord, { allowAnyWord = false } = {}) {
  const word = normalizeWord(rawWord);
  if (!/^[A-Z]{5}$/.test(word)) {
    return { valid: false, reason: 'Word must be 5 letters (A–Z).' };
  }
  if (!allowAnyWord && !VALID_WORDS.has(word)) {
    return { valid: false, reason: 'Not in word list.' };
  }
  return { valid: true, word };
}

/**
 * Exact Wordle two-pass evaluation handling duplicate letters accurately.
 * Returns an array of 5 strings: 'correct' | 'present' | 'absent'.
 */
export function evaluateGuess(rawGuess, rawAnswer) {
  const guess = normalizeWord(rawGuess);
  const answer = normalizeWord(rawAnswer);

  if (guess.length !== WORD_LENGTH || answer.length !== WORD_LENGTH) {
    throw new Error('Both guess and answer must be 5 letters.');
  }

  const states = new Array(WORD_LENGTH).fill('absent');
  const remaining = Object.create(null);

  // Pass 1: exact matches
  for (let i = 0; i < WORD_LENGTH; i++) {
    if (guess[i] === answer[i]) {
      states[i] = 'correct';
    } else {
      remaining[answer[i]] = (remaining[answer[i]] || 0) + 1;
    }
  }

  // Pass 2: misplaced letters up to remaining count
  for (let i = 0; i < WORD_LENGTH; i++) {
    if (states[i] === 'correct') continue;
    const ch = guess[i];
    if (remaining[ch] > 0) {
      states[i] = 'present';
      remaining[ch] -= 1;
    }
  }

  return states;
}

/**
 * Compute highest-priority keyboard key states across all submitted rows.
 */
export function computeKeyboardStates(guesses) {
  const keyStates = Object.create(null);
  for (const { word, states } of guesses) {
    for (let i = 0; i < word.length; i++) {
      const letter = word[i];
      const next = states[i];
      const prev = keyStates[letter];
      if (!prev || STATE_PRIORITY[next] > STATE_PRIORITY[prev]) {
        keyStates[letter] = next;
      }
    }
  }
  return keyStates;
}

/**
 * Create initial state for a single player's round.
 */
export function createRoundState({ roundId, answer, mode = 'race', startedAt = Date.now() }) {
  return {
    roundId,
    mode,
    answer: normalizeWord(answer),
    guesses: [], // Array of { word, states }
    currentInput: '',
    status: 'playing', // 'playing' | 'won' | 'lost'
    startedAt,
    finishedAt: null,
    durationMs: null,
  };
}

/**
 * Submit a guess against a round state. Returns { ok, error?, state, entry? }.
 */
export function applyGuess(roundState, rawGuess, { allowAnyWord = false, now = Date.now() } = {}) {
  if (roundState.status !== 'playing') {
    return { ok: false, error: 'Round is already finished.', state: roundState };
  }

  const check = isValidGuess(rawGuess, { allowAnyWord });
  if (!check.valid) {
    return { ok: false, error: check.reason, state: roundState };
  }

  const word = check.word;
  const states = evaluateGuess(word, roundState.answer);
  const entry = { word, states };
  const guesses = [...roundState.guesses, entry];

  const isWin = states.every((s) => s === 'correct');
  const isLoss = !isWin && guesses.length >= MAX_GUESSES;
  const status = isWin ? 'won' : isLoss ? 'lost' : 'playing';
  const finishedAt = status === 'playing' ? null : now;
  const durationMs = finishedAt !== null ? Math.max(0, finishedAt - roundState.startedAt) : null;

  const nextState = {
    ...roundState,
    guesses,
    currentInput: '',
    status,
    finishedAt,
    durationMs,
  };

  return { ok: true, state: nextState, entry };
}

/**
 * Determine winner once both players have finished the round.
 * Returns null if either player is still playing.
 * Otherwise returns { winner: 'me' | 'opponent' | 'draw', reason: string }.
 */
export function determineRoundWinner(me, opponent) {
  if (!me || !opponent) return null;
  if (me.status === 'playing' || opponent.status === 'playing') return null;

  if (me.status === 'won' && opponent.status !== 'won') {
    return { winner: 'me', reason: `You solved it in ${me.attempts}/6!` };
  }
  if (opponent.status === 'won' && me.status !== 'won') {
    return { winner: 'opponent', reason: `Opponent solved it in ${opponent.attempts}/6.` };
  }
  if (me.status !== 'won' && opponent.status !== 'won') {
    return { winner: 'draw', reason: 'Neither player solved the word.' };
  }

  // Both won: fewer attempts wins
  if (me.attempts < opponent.attempts) {
    return { winner: 'me', reason: `Fewer guesses (${me.attempts} vs ${opponent.attempts})!` };
  }
  if (opponent.attempts < me.attempts) {
    return { winner: 'opponent', reason: `Opponent used fewer guesses (${opponent.attempts} vs ${me.attempts}).` };
  }

  // Tiebreaker: faster solve time
  if (typeof me.durationMs === 'number' && typeof opponent.durationMs === 'number') {
    if (me.durationMs < opponent.durationMs) {
      return { winner: 'me', reason: `Tied at ${me.attempts}/6 — you were faster!` };
    }
    if (opponent.durationMs < me.durationMs) {
      return { winner: 'opponent', reason: `Tied at ${me.attempts}/6 — opponent was faster.` };
    }
  }

  return { winner: 'draw', reason: `Exact tie at ${me.attempts}/6!` };
}

/**
 * Format duration in ms as M:SS.
 */
export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '--:--';
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
