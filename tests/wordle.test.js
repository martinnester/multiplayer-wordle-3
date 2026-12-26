import test from 'node:test';
import assert from 'node:assert/strict';

import { ANSWER_WORDS, VALID_WORDS, pickWordFromSeed } from '../src/words.js';
import {
  evaluateGuess,
  computeKeyboardStates,
  createRoundState,
  applyGuess,
  determineRoundWinner,
  isValidGuess,
} from '../src/game.js';
import { encodeSignal, decodeSignal } from '../src/webrtc.js';
import { MSG_TYPES, encodeMessage, decodeMessage } from '../src/protocol.js';

test('dictionary integrity: all answer words are 5 uppercase A-Z letters and unique', () => {
  assert.ok(ANSWER_WORDS.length >= 1000, `Expected >= 1000 answer words, got ${ANSWER_WORDS.length}`);
  const seen = new Set();
  for (const word of ANSWER_WORDS) {
    assert.match(word, /^[A-Z]{5}$/, `Invalid answer word: ${word}`);
    assert.ok(!seen.has(word), `Duplicate answer word: ${word}`);
    seen.add(word);
    assert.ok(VALID_WORDS.has(word), `Answer word missing from VALID_WORDS: ${word}`);
  }
  assert.ok(VALID_WORDS.has('ADIEU'));
  assert.ok(VALID_WORDS.has('CRANE'));
  assert.ok(VALID_WORDS.has('SLATE'));
});

test('pickWordFromSeed is deterministic across peers', () => {
  const a = pickWordFromSeed('round-abc-12345');
  const b = pickWordFromSeed('round-abc-12345');
  assert.equal(a, b);
  assert.match(a, /^[A-Z]{5}$/);
});

test('evaluateGuess handles duplicate letters with exact Wordle rules', () => {
  assert.deepEqual(evaluateGuess('CRANE', 'CRANE'), [
    'correct', 'correct', 'correct', 'correct', 'correct',
  ]);

  // ROBOT vs FLOOR: R(present), O(absent - wait: FLOOR has O at 2,3; ROBOT has O at 1,3 -> index 3 is correct, index 1 is present)
  assert.deepEqual(evaluateGuess('ROBOT', 'FLOOR'), [
    'present', 'present', 'absent', 'correct', 'absent',
  ]);

  // SPEED vs ABIDE: first E is absent, second E is present (only one E in ABIDE, not at pos 2 or 3; wait D is at 3 in ABIDE, 4 in SPEED)
  // Actually: ABIDE has E at index 4, SPEED has E at 2,3 -> first E at 2 is present, second E at 3 is absent; D at 4 is present.
  assert.deepEqual(evaluateGuess('SPEED', 'ABIDE'), [
    'absent', 'absent', 'present', 'absent', 'present',
  ]);

  // EERIE vs SPEED: answer SPEED has two Es at 2,3. Guess EERIE has Es at 0,1,4.
  // None are exact matches, so 0 and 1 are present, 4 is absent.
  assert.deepEqual(evaluateGuess('EERIE', 'SPEED'), [
    'present', 'present', 'absent', 'absent', 'absent',
  ]);

  // Only one L in APPLE? No, APPLE has one L at index 3.
  // LLAMA vs APPLE: L at 0 is present, L at 1 is absent, A at 2 is present, M absent, A at 4 is absent.
  assert.deepEqual(evaluateGuess('LLAMA', 'APPLE'), [
    'present', 'absent', 'present', 'absent', 'absent',
  ]);
});

test('computeKeyboardStates respects correct > present > absent priority', () => {
  const states = computeKeyboardStates([
    { word: 'SLATE', states: ['absent', 'present', 'absent', 'absent', 'present'] },
    { word: 'LEMON', states: ['correct', 'absent', 'absent', 'absent', 'absent'] },
  ]);
  assert.equal(states.L, 'correct');
  assert.equal(states.E, 'present');
  assert.equal(states.S, 'absent');
});

test('applyGuess tracks win, loss, and dictionary validation', () => {
  let round = createRoundState({ roundId: 'r1', answer: 'CRANE', startedAt: 1000 });

  const invalid = applyGuess(round, 'ZZZZZ');
  assert.equal(invalid.ok, false);

  const relaxed = isValidGuess('ZZZZZ', { allowAnyWord: true });
  assert.equal(relaxed.valid, true);

  const g1 = applyGuess(round, 'SLATE', { now: 5000 });
  assert.equal(g1.ok, true);
  assert.equal(g1.state.status, 'playing');

  const g2 = applyGuess(g1.state, 'CRANE', { now: 9000 });
  assert.equal(g2.ok, true);
  assert.equal(g2.state.status, 'won');
  assert.equal(g2.state.durationMs, 8000);

  // Loss after 6 wrong guesses
  let lossRound = createRoundState({ roundId: 'r2', answer: 'ZEBRA', startedAt: 1000 });
  for (let i = 0; i < 6; i++) {
    const res = applyGuess(lossRound, 'CRANE', { now: 2000 + i * 1000 });
    assert.equal(res.ok, true);
    lossRound = res.state;
  }
  assert.equal(lossRound.status, 'lost');
});

test('determineRoundWinner handles attempts, time tiebreaker, and draws', () => {
  assert.equal(
    determineRoundWinner(
      { status: 'playing', attempts: 2, durationMs: null },
      { status: 'won', attempts: 3, durationMs: 12000 }
    ),
    null
  );

  assert.equal(
    determineRoundWinner(
      { status: 'won', attempts: 3, durationMs: 20000 },
      { status: 'won', attempts: 4, durationMs: 10000 }
    ).winner,
    'me'
  );

  assert.equal(
    determineRoundWinner(
      { status: 'won', attempts: 3, durationMs: 15000 },
      { status: 'won', attempts: 3, durationMs: 12000 }
    ).winner,
    'opponent'
  );

  assert.equal(
    determineRoundWinner(
      { status: 'lost', attempts: 6, durationMs: 30000 },
      { status: 'lost', attempts: 6, durationMs: 25000 }
    ).winner,
    'draw'
  );
});

test('WebRTC signal codec compresses and round-trips offer/answer and invite URLs', async () => {
  const sampleSdp = [
    'v=0',
    'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    'a=candidate:1 1 UDP 2122260223 192.168.1.5 54321 typ host',
    '',
  ].join('\r\n');

  const offerCode = await encodeSignal({ type: 'offer', sdp: sampleSdp });
  assert.match(offerCode, /^MWO[01]\./);

  const decodedOffer = await decodeSignal(offerCode);
  assert.deepEqual(decodedOffer, { type: 'offer', sdp: sampleSdp });

  // Also works when pasted as a full invite URL with surrounding whitespace
  const fromUrl = await decodeSignal(`  https://example.netlify.app/#invite=${offerCode}  `);
  assert.deepEqual(fromUrl, { type: 'offer', sdp: sampleSdp });

  const answerCode = await encodeSignal({ type: 'answer', sdp: sampleSdp });
  assert.match(answerCode, /^MWA[01]\./);
  assert.deepEqual(await decodeSignal(answerCode), { type: 'answer', sdp: sampleSdp });

  await assert.rejects(() => decodeSignal('not-a-valid-code'), /Invalid signal code/);
});

test('protocol encodeMessage and decodeMessage validate message types', () => {
  const raw = encodeMessage(MSG_TYPES.PROGRESS, { roundId: 'abc', row: 0, states: ['absent', 'present', 'correct', 'absent', 'absent'] });
  const parsed = decodeMessage(raw);
  assert.equal(parsed.type, 'progress');
  assert.equal(parsed.roundId, 'abc');
  assert.equal(decodeMessage('{"type":"bogus"}'), null);
  assert.equal(decodeMessage('not-json'), null);
});
