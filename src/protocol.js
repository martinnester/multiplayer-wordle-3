// Message protocol exchanged directly over the WebRTC DataChannel.

export const MSG_TYPES = Object.freeze({
  HELLO: 'hello',
  MODE_CHANGE: 'mode_change',
  START_RACE: 'start_race',
  START_DUEL: 'start_duel',
  DUEL_WORD: 'duel_word',
  PROGRESS: 'progress',
  REVEAL: 'reveal',
  REMATCH: 'rematch',
  REACTION: 'reaction',
});

const VALID_TYPES = new Set(Object.values(MSG_TYPES));

export function encodeMessage(type, payload = {}) {
  if (!VALID_TYPES.has(type)) {
    throw new Error(`Unknown message type: ${type}`);
  }
  return JSON.stringify({ type, ...payload, ts: Date.now() });
}

export function decodeMessage(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !VALID_TYPES.has(parsed.type)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function randomId(bytes = 8) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}
