// Google ends every speech stream after 305 s, so a meeting changes streams
// every 4.5 minutes. The change destroyed the old stream in the same moment it
// ended it, and with it the final of whatever was being said (2026-12-24).
//
// The compiled class runs on a fake client that "transcribes" the words it is
// sent: interims while they come, the final a moment after a pause or after
// end(), and nothing at all once the stream is destroyed. Timers are stepped.
//
// Platform: no platform branch in this class; one run covers darwin and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/GoogleSttRenewalKeepsWords2026_12_24.test.mjs

import { test, before, after, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// No real client: it would look for credentials on the network.
const Module = require('node:module');
const realLoad = Module._load;
Module._load = function (id, ...rest) {
  return id === '@google-cloud/speech' ? { SpeechClient: class { streamingRecognize(request) { return Object.assign(googleStream(), { language: request.config.languageCode }); } } } : realLoad.call(this, id, ...rest);
};
const { GoogleSTT } = require(path.resolve(__dirname, '../../../dist-electron/electron/audio/GoogleSTT.js'));

/** Every stream Google was asked for. */
let streams = [];
function googleStream() {
  const events = new EventEmitter();
  const s = {
    heard: [],
    ended: false,
    destroyed: false,
    get writable() { return !s.ended && !s.destroyed; },
    on(name, fn) { events.on(name, fn); return s; },
    say(isFinal) {
      if (s.destroyed || !s.heard.length) return;
      const transcript = s.heard.join(' ');
      if (isFinal) s.heard = [];
      events.emit('data', { results: [{ isFinal, alternatives: [{ transcript, confidence: 0.9 }] }] });
    },
    write(pcm) {
      assert.ok(s.writable, 'written to a stream that is over');
      s.heard.push(`w${pcm.readInt16LE(0)}`);
      s.say(false);
      return true;
    },
    /** Google's own endpointing: a pause. */
    pause() { s.say(true); },
    end() {
      if (s.ended) return;
      s.ended = true;
      setTimeout(() => { s.say(true); if (!s.destroyed) { events.emit('end'); events.emit('close'); } }, 400);
    },
    destroy() { s.destroyed = true; queueMicrotask(() => events.emit('close')); },
    /** The connection dies without a word: nothing comes back any more, not even an error. */
    die() { s.dead = true; s.say = () => {}; s.end = () => { s.ended = true; }; },
    /** The call breaks off: no final for what it has heard. */
    fail(code, message) { s.destroyed = true; events.emit('error', Object.assign(new Error(message), { code })); },
  };
  streams.push(s);
  return s;
}

let stt;
let lines;
let errors;
const finals = () => lines.filter((l) => l.isFinal).map((l) => l.text);
const say = (...ns) => { for (const n of ns) { const b = Buffer.alloc(640); b.writeInt16LE(n, 0); stt.write(b); } };
const pass = (ms) => mock.timers.tick(ms);
const settle = () => new Promise((r) => setImmediate(r));

const saved = {};
before(() => { for (const k of ['log', 'warn', 'error']) { saved[k] = console[k]; console[k] = () => {}; } });
after(() => { Object.assign(console, saved); Module._load = realLoad; });
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  streams = [];
  lines = [];
  errors = [];
  stt = new GoogleSTT('test');
  stt.on('transcript', (l) => lines.push(l));
  stt.on('error', (e) => errors.push(e));
  stt.start();
});
afterEach(async () => { stt.stop(); await settle(); mock.timers.reset(); });

test('a normal stretch: one stream, one line per sentence', () => {
  say(1, 2, 3);
  streams[0].pause();
  say(4);
  stt.notifySpeechEnded();
  streams[0].pause();
  pass(200_000);
  assert.deepEqual(finals(), ['w1 w2 w3', 'w4']);
  assert.equal(streams.length, 1);
});

test('somebody talks through the change without a pause: every word once and in order', () => {
  const said = [];
  for (let n = 1; n <= 320; n++) { say(n); said.push(`w${n}`); pass(1000); }
  assert.equal(streams.length, 2);
  assert.ok(streams[0].ended && streams[0].heard.length === 0);
  streams[1].pause();
  assert.deepEqual(finals().join(' ').split(' '), said);
  assert.deepEqual(errors, []);
});

test('the change waits for the end of the sentence', () => {
  pass(269_000);
  say(1);
  for (let n = 2; n <= 6; n++) { pass(1000); say(n); }
  assert.equal(streams.length, 1, 'changed in the middle of a sentence');
  stt.notifySpeechEnded();
  assert.equal(streams.length, 2);
  say(7);
  pass(400);
  streams[1].pause();
  assert.deepEqual(finals(), ['w1 w2 w3 w4 w5 w6', 'w7']);
  pass(100_000);
  assert.equal(streams.length, 2, 'the next change is 4.5 minutes away again');
});

test('nobody is talking: it changes at 4:30, once', () => {
  say(1);
  streams[0].pause();
  pass(270_000);
  assert.equal(streams.length, 2);
  stt.notifySpeechEnded();
  pass(100_000);
  assert.equal(streams.length, 2);
});

test('stop right after the change, or after finalize(): the last words do not reach the next meeting', async () => {
  for (const letGo of [() => { pass(270_000); stt.notifySpeechEnded(); }, () => stt.finalize()]) {
    lines = [];
    say(1, 2);
    letGo();
    stt.stop();
    await settle();
    stt.start();
    pass(5000);
    assert.deepEqual(finals(), []);
    say(7);
    streams.at(-1).pause();
    assert.deepEqual(finals(), ['w7']);
  }
});

test('"Answer" in the middle of a sentence: its final still comes, and the next words are on a new stream', () => {
  pass(2000);
  say(1, 2);
  stt.finalize();
  say(3);
  pass(400);
  streams.at(-1).pause();
  assert.deepEqual(finals(), ['w1 w2', 'w3']);
  assert.equal(streams.length, 2);
});

test('the stream is lost in the middle of a sentence when the change is due: one new stream, with all that is said from then on', () => {
  pass(269_000);
  say(1);
  pass(1000);
  say(1);
  pass(1000); // the change is due and waits for the pause
  streams[0].fail(14, 'UNAVAILABLE');
  say(2, 3);
  stt.notifySpeechEnded();
  streams.at(-1).pause();
  pass(100_000);
  assert.deepEqual(finals(), ['w2 w3']);
  assert.equal(streams.length, 2);
  assert.equal(errors.length, 1);
});

test('stop while it is lost: nothing opens and nothing is said any more', () => {
  pass(269_000);
  say(1);
  pass(2000);
  streams[0].fail(14, 'UNAVAILABLE');
  assert.deepEqual(finals(), ['w1'], 'it was asked for its last words already');
  stt.stop();
  stt.notifySpeechEnded();
  say(2);
  pass(300_000);
  assert.equal(streams.length, 1);
  assert.deepEqual(finals(), ['w1']);
});

test('Google refuses for good while the change is due: the next speech end asks no more', () => {
  pass(269_000);
  say(1);
  pass(1000);
  say(1);
  pass(1000);
  streams[0].fail(7, 'PERMISSION_DENIED');
  stt.notifySpeechEnded();
  pass(300_000);
  assert.equal(streams.length, 1);
  assert.equal(errors.length, 1);
});

// Another language, rate or channel count needs another stream too. The old one was destroyed for it,
// with the sentence it was hearing: 79 of 1,051 simulated words with ten changes (2026-12-25).
test('another language in the middle of a sentence: its final still comes, and the next words are in the new one', () => {
  pass(2000);
  say(1, 2);
  stt.setRecognitionLanguage('french');
  say(3);
  pass(250);
  assert.deepEqual(streams.map((s) => s.language), ['en-US', 'fr-FR']);
  say(4);
  pass(400);
  streams.at(-1).pause();
  assert.deepEqual(finals(), ['w1 w2 w3', 'w4']);
  assert.deepEqual(errors, []);
  pass(100_000);
  assert.equal(streams.length, 2);
});

test('another sample rate and channel count: the same', () => {
  say(1);
  stt.setSampleRate(48_000);
  say(2);
  stt.setAudioChannelCount(2);
  say(3);
  pass(400);
  streams.at(-1).pause();
  assert.deepEqual(finals().sort(), ['w1', 'w2', 'w3']);
  assert.equal(streams.length, 3);
});

test('the language given before the start is the first stream\'s, and no second one takes its place in the first word', () => {
  const other = new GoogleSTT('other');
  other.setRecognitionLanguage('german');
  other.start();
  other.write(Buffer.alloc(640, 1));
  pass(5000);
  assert.deepEqual(streams.slice(1).map((s) => s.language), ['de-DE']);
  other.stop();
  // Google v1 does not know the shared 'zh-CN'.
  other.setRecognitionLanguage('chinese');
  other.start();
  other.write(Buffer.alloc(640, 1));
  assert.equal(streams.at(-1).language, 'cmn-Hans-CN');
  other.stop();
});

test('the language it has already: nothing is opened', () => {
  stt.setRecognitionLanguage('french');
  pass(250);
  const opened = streams.length;
  stt.setRecognitionLanguage('french');
  say(1);
  pass(250);
  assert.equal(streams.length, opened);
});

test('a language changed right before Stop is the next meeting\'s', async () => {
  stt.setRecognitionLanguage('french');
  stt.stop();
  await settle();
  pass(5000);
  const opened = streams.length;
  stt.start();
  say(1);
  assert.deepEqual(streams.slice(opened).map((s) => s.language), ['fr-FR']);
});

test('Google refused the last language for good: another one tries again', () => {
  say(1);
  streams[0].fail(3, 'INVALID_ARGUMENT: language not supported');
  pass(1000);
  const opened = streams.length;
  stt.setRecognitionLanguage('french');
  pass(250);
  say(2);
  streams.at(-1).pause();
  assert.ok(streams.length > opened);
  assert.equal(finals().at(-1), 'w2');
});

// Google hears half a second of a pause: the zeros the capture sends after it are not passed on.
// A sentence that was not over for Google by then stayed open until the next sound, and was lost
// when it closed the stream after 10 s without one: 1,263 of 2,096 simulated words of the user's,
// who says something and then listens (2026-12-25).
const SILENCE = () => stt.write(Buffer.alloc(640));
test('a sentence Google has not ended 1.5 s after the last sound is asked for, and the next one has its own stream', () => {
  say(1, 2);
  pass(1_000);
  say(3);
  for (let i = 0; i < 14; i++) { SILENCE(); pass(100); }
  assert.equal(streams[0].ended, false, 'too early');
  for (let i = 0; i < 6; i++) { SILENCE(); pass(100); }
  assert.deepEqual(finals(), ['w1 w2 w3']);
  pass(20_000);
  assert.equal(streams.length, 1, 'nothing is opened for silence');
  say(4);
  streams.at(-1).pause();
  assert.deepEqual(finals(), ['w1 w2 w3', 'w4']);
  assert.equal(streams.length, 2);
  assert.deepEqual(errors, []);
});

test('its text comes later than the last sound: asked for all the same', () => {
  const { say: answer } = streams[0];
  streams[0].say = () => {};
  say(1);
  pass(4_000);
  streams[0].say = answer;
  streams[0].say(false);
  pass(1_500);
  pass(400);
  assert.deepEqual(finals(), ['w1']);
});

test('one Google has ended itself, and a noise without a word: the stream stays', () => {
  say(1, 2);
  streams[0].pause();
  pass(9_000);
  streams[0].say = () => {};
  say(3);
  pass(9_000);
  assert.equal(streams[0].ended, false);
  assert.equal(streams.length, 1);
});

test('Stop in that pause: nothing is asked for any more, and nothing reaches the next meeting', async () => {
  say(1);
  stt.stop();
  await settle();
  stt.start();
  pass(10_000);
  assert.deepEqual(finals(), []);
  assert.equal(streams.at(-1).ended, false);
});

test('its connection has died: what was heard of the sentence is kept as cut off, and the recovery is told', () => {
  let lost = 0;
  stt.on('stream-lost', () => lost++);
  say(1, 2);
  streams[0].die();
  say(3);
  pass(1_500);
  assert.equal(streams[0].ended, true);
  pass(4_900);
  assert.deepEqual(finals(), [], 'a slow answer may still come');
  pass(200);
  assert.deepEqual(lines.filter((l) => l.isFinal), [{ text: 'w1 w2', isFinal: true, confidence: 1, cut: true }]);
  assert.equal(lost, 1);
  assert.equal(streams[0].destroyed, true);
  say(4);
  streams.at(-1).pause();
  pass(60_000);
  assert.deepEqual(finals(), ['w1 w2', 'w4']);
  assert.equal(lost, 1);
});

test('it breaks right after its last words were asked for: they are kept at once, and the recovery is told', () => {
  let lost = 0;
  stt.on('stream-lost', () => lost++);
  say(1, 2);
  stt.finalize();
  pass(200);
  streams[0].fail(14, '14 UNAVAILABLE: read ECONNRESET');
  streams[0].destroy();
  assert.deepEqual(lines.filter((l) => l.isFinal), [{ text: 'w1 w2', isFinal: true, confidence: 1, cut: true }]);
  assert.equal(lost, 1);
  assert.deepEqual(errors, [], 'the next stream is not in trouble');
  pass(2_000);
  say(3);
  streams.at(-1).pause();
  pass(60_000);
  assert.deepEqual(finals(), ['w1 w2', 'w3']);
  assert.equal(lost, 1);
});

test('one that owes nothing breaks: nothing happens', async () => {
  let lost = 0;
  stt.on('stream-lost', () => lost++);
  say(1);
  streams[0].pause();
  stt.finalize();
  streams[0].fail(14, '14 UNAVAILABLE: read ECONNRESET');
  streams[0].destroy();
  await settle();
  pass(60_000);
  assert.deepEqual([finals(), lost, errors], [['w1'], 0, []]);
});

test('the user goes on talking meanwhile: their new sentence is not taken for the lost one', () => {
  let lost = 0;
  stt.on('stream-lost', () => lost++);
  say(1);
  streams[0].die();
  pass(1_500);
  for (let n = 2; n <= 12; n++) { say(n); pass(500); }
  assert.deepEqual(finals(), ['w1']);
  assert.equal(lost, 0);
  streams.at(-1).pause();
  assert.deepEqual(finals(), ['w1', 'w2 w3 w4 w5 w6 w7 w8 w9 w10 w11 w12']);
});

test('an answer that comes in time is no lost connection', () => {
  let lost = 0;
  stt.on('stream-lost', () => lost++);
  say(1);
  stt.finalize();
  pass(30_000);
  assert.deepEqual(finals(), ['w1']);
  assert.equal(lost, 0);
});

test('Stop while a dead stream is waited for: it says nothing in the next meeting', async () => {
  let lost = 0;
  stt.on('stream-lost', () => lost++);
  say(1);
  streams[0].die();
  pass(1_500);
  stt.stop();
  await settle();
  stt.start();
  pass(30_000);
  assert.deepEqual(finals(), []);
  assert.equal(lost, 0);
});

test('main tells the recovery, not the diagnostics', () => {
  const main = fs.readFileSync(path.resolve(__dirname, '../../main.ts'), 'utf8');
  assert.match(main, /stt\.on\('stream-lost', \(\) => \{ if \(!failover\.active\) this\.sttGap\.onConnected\(gapSource, 'closed'\); \}\);/);
  assert.equal(main.split("'stream-lost'").length, 2);
});
