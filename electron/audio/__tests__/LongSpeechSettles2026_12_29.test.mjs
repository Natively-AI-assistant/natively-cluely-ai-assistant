// While somebody talks, a local model was given the whole open sentence again every 0.75 s, so the
// first seconds of it were transcribed up to eighteen times: Cohere Nano kept 1.8 processor cores
// busy (2026-12-29, 23 s of talk on an M4). With Cohere the part that is over is settled at a quiet place and
// only what comes after it is transcribed again. The final text still comes from the whole sentence.
//
// EXECUTED: a real LocalWhisperSTT and its real voice detector against a stand-in worker that knows
// which words lie in the piece of sound it is given. Nothing here depends on the operating system
// except the voice detector's tuning, which is this computer's.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import Module from 'module';
import { EventEmitter } from 'events';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '64';
process.env.NATIVELY_COHERE_SHARED_WORKER = '0';

class FakeWorker extends EventEmitter {
  constructor() { super(); this.posted = []; FakeWorker.instances.push(this); }
  postMessage(msg) { this.posted.push(msg); }
  terminate() { return Promise.resolve(1); }
}
FakeWorker.instances = [];
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'settles-'));
const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') return { app: { getPath: (k) => (k === 'userData' ? userData : os.tmpdir()), isReady: () => true }, BrowserWindow: { getAllWindows: () => [] } };
  if (request === 'worker_threads') return { ...origLoad.apply(this, arguments), Worker: FakeWorker };
  return origLoad.apply(this, arguments);
};
const dist = path.resolve(__dirname, '../../../dist-electron/electron');
const load = (rel) => import(pathToFileURL(path.join(dist, rel)).href);
const { LocalWhisperSTT } = await load('audio/LocalWhisperSTT.js');
const { LocalModelDownloadService } = await load('services/LocalModelDownloadService.js');
const gate = await load('utils/onnxThreadConfig.js');
const { quietestPlace, splitWhereSettled, withoutLoop } = await load('audio/whisper/settledSpeech.js');

const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX', MOONSHINE = 'onnx-community/moonshine-base-ONNX', WHISPER = 'Xenova/whisper-tiny';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const WORD = 8000; // a word every half second: 400 ms of noise, 100 ms of nearly nothing

/** `words` words of speech, 16 kHz Int16. No two places in it are alike, so a piece says where it is from. */
function speech(words) {
  let seed = 7; const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1; };
  const buf = Buffer.alloc(words * WORD * 2);
  for (let i = 0; i < words * WORD; i++) buf.writeInt16LE(Math.round((i % WORD < 6400 ? 9000 : 90) * rnd()), i * 2);
  return buf;
}

let lws = null;
beforeEach(() => { try { lws?.stop(); } catch { /* stopped */ } lws = null; FakeWorker.instances = []; gate.__resetOnnxGateForTests(); LocalModelDownloadService.__resetForTests(); });
after(() => { try { lws?.stop(); } catch { /* stopped */ } });

/** A channel in a long sentence; `step` is one pass of the live text, `answer` what the model says to it. */
async function talk(model, words) {
  lws = new LocalWhisperSTT(model);
  const shown = []; lws.setChannel('system'); lws.setSampleRate(16000); lws.on('error', () => {}); lws.on('transcript', (t) => shown.push(t)); lws.start(); await tick(60);
  const w = FakeWorker.instances.at(-1); w.emit('message', { type: 'ready' }); await tick();
  clearTimeout(lws['streamingTimer']); lws['scheduleNextStreamingTick'] = () => {}; // the test is the clock
  const sound = speech(words); const whole = new Float32Array(sound.length / 2); for (let i = 0; i < whole.length; i++) whole[i] = sound.readInt16LE(i * 2) / 32768;
  const whereIs = (clip) => { let lead = 0; while (clip[lead] === 0) lead++; // silence before the first word
    outer: for (let at = 0; at <= whole.length - 40; at++) { for (let i = 0; i < 40; i++) if (Math.abs(whole[at + i] - clip[lead + i]) > 1e-4) continue outer; return at - lead; } throw new Error('a piece that is not from the talk'); };
  const passes = () => w.posted.filter((m) => m?.type === 'transcribe');
  const heard = (m) => { const at = whereIs(m.audio); const out = []; for (let k = 0; k < words; k++) if (k * WORD + 3000 >= at && k * WORD + 3400 <= at + m.audio.length) out.push('w' + k); const t = out.join(' '); return t && t[0].toUpperCase() + t.slice(1) + '.'; };
  const answer = (m, text = heard(m)) => w.emit('message', { type: m.streaming ? 'partial' : 'result', taskId: m.taskId, text });
  let fed = 0; const feed = (ms) => { lws.write(sound.subarray(fed, fed + ms * 32)); fed += ms * 32; };
  /** One tick, and every pass it leads to: when a part was settled the next pass follows at once. */
  const step = (reply = answer) => { const from = passes().length; lws['streamingTick'](); for (let i = from; i < passes().length; i++) reply(passes()[i]); };
  return { w, shown, passes, whereIs, answer, heard, feed, step };
}
const seconds = (m) => m.audio.length / 16000;

test('13 s without a pause are no longer transcribed from the start every time', async () => {
  const t = await talk(NANO, 30); let whole = 0;
  for (let ms = 750; ms <= 12750; ms += 750) { t.feed(750); t.step(); whole += ms / 1000; }
  const live = t.passes().filter((m) => m.streaming);
  assert.ok(Math.max(...live.map(seconds)) <= 6.3, `the longest pass had ${Math.max(...live.map(seconds))} s`);
  const sum = live.reduce((s, m) => s + seconds(m), 0);
  assert.ok(sum < whole * 0.6, `${sum.toFixed(1)} s of sound given to the model, ${whole.toFixed(1)} s before`);
});

test('the live text stays one sentence: nothing lost, doubled or taken back at the seams', async () => {
  const t = await talk(NANO, 30); let longest = 0;
  for (let ms = 750; ms <= 12750; ms += 750) { t.feed(750); t.step(); }
  const live = t.shown.filter((x) => !x.isFinal).map((x) => x.text);
  assert.ok(live.length >= 12, `${live.length} updates`);
  for (const text of live) {
    const words = text.replace(/[.]/g, '').split(' ').map((x) => x.toLowerCase());
    assert.deepEqual(words, words.map((_, k) => 'w' + k), text);
    assert.ok(words.length >= longest, `shorter than before: ${text}`); longest = words.length;
    assert.doesNotMatch(text.slice(1), /W/, `a capital in the middle of the sentence: ${text}`);
    assert.doesNotMatch(text.slice(0, -1), /\./, `a full stop in the middle of the sentence: ${text}`);
  }
  assert.ok(longest >= 23, `${longest} words shown of 25`);
});

test('the final text is made from the whole sentence', async () => {
  const t = await talk(NANO, 30);
  for (let ms = 750; ms <= 9000; ms += 750) { t.feed(750); t.step(); }
  lws.write(Buffer.alloc(32000)); lws.finalize();
  const final = t.passes().find((m) => !m.streaming);
  assert.equal(t.whereIs(final.audio), 0); assert.ok(seconds(final) >= 9, `${seconds(final)} s`);
});

test('the next sentence starts from nothing: what was settled belonged to the last one', async () => {
  const t = await talk(NANO, 40);
  for (let ms = 750; ms <= 9000; ms += 750) { t.feed(750); t.step(); }
  lws.write(Buffer.alloc(32000)); for (const m of t.passes().filter((x) => !x.streaming)) t.answer(m);
  const before = t.shown.length; for (let i = 0; i < 3; i++) { t.feed(750); t.step(); }
  const live = t.shown.slice(before).filter((x) => !x.isFinal).map((x) => x.text);
  assert.ok(live.length >= 1); for (const text of live) assert.match(text, /^W1[89]\b/, text);
});

for (const outcome of ['skipped', 'error', 'nothing']) {
  test(`a settling pass that ends as "${outcome}" changes nothing: the text goes on from the same place`, async () => {
    const t = await talk(NANO, 30); let hit = false;
    const reply = (m) => { if (!lws['settling'] || hit) return t.answer(m); hit = true;
      if (outcome === 'skipped') t.w.emit('message', { type: 'partial', taskId: m.taskId, skipped: true, text: '' }); else if (outcome === 'error') t.w.emit('message', { type: 'error', taskId: m.taskId, message: 'x' }); else t.answer(m, ''); };
    for (let ms = 750; ms <= 12000; ms += 750) { t.feed(750); t.step(reply); }
    assert.ok(hit, `a settling pass was sent (${t.passes().length} passes)`); const words = t.shown.at(-1).text.replace(/[.]/g, '').split(' ').map((x) => x.toLowerCase());
    assert.deepEqual(words, words.map((_, k) => 'w' + k), outcome); assert.ok(words.length >= 20, `${words.length} words`);
  });
}

test('a sentence that ended while there was no worker leaves nothing behind for the next one', async () => {
  const t = await talk(NANO, 40);
  for (let ms = 750; ms <= 9000; ms += 750) { t.feed(750); t.step(); }
  assert.ok(lws['settledSamples'] > 0); const w = lws['worker']; lws['worker'] = null; lws['spawnsInFlight'] = 0;
  lws.write(Buffer.alloc(32000)); lws['worker'] = w; const before = t.passes().length;
  t.feed(1500); t.step(); const m = t.passes()[before]; assert.ok(m, 'a pass was sent'); assert.ok(seconds(m) >= 1.4, `${seconds(m)} s of 1.5 s`);
});

test('a worker that cannot be asked right after a part was settled does not end the app', async () => {
  const t = await talk(NANO, 30); const post = t.w.postMessage.bind(t.w); let thrown = 0;
  for (let ms = 750; ms <= 12000; ms += 750) { t.feed(750); t.step((m) => { if (lws['settling'] && !thrown) t.w.postMessage = () => { thrown++; t.w.postMessage = post; throw new Error('gone'); }; t.answer(m); }); lws['streamingTaskInFlight'] = false; }
  assert.equal(thrown, 1); const words = t.shown.at(-1).text.replace(/[.]/g, '').split(' ').map((x) => x.toLowerCase());
  assert.deepEqual(words, words.map((_, k) => 'w' + k)); assert.ok(words.length >= 20, `${words.length} words`);
});

// Whisper's encoder costs the same for one second as for thirty; Moonshine writes worse with less to go by.
for (const model of [WHISPER, MOONSHINE]) test(`${model.split('/')[1]} still gets the whole sentence every time`, async () => {
  const t = await talk(model, 30);
  for (let ms = 750; ms <= 12000; ms += 750) { t.feed(750); t.step(); }
  for (const m of t.passes()) assert.equal(t.whereIs(m.audio), 0);
});

test('the quiet place: the middle of the quietest 150 ms, only inside the given stretch', () => {
  const s = new Float32Array(16000 * 4).fill(0.2); s.fill(0.001, 16000, 16000 + 4800); s.fill(0, 3000, 8000);
  const at = quietestPlace(s, 12000, 60000); assert.ok(at >= 16000 && at <= 20800, String(at)); assert.equal(at % 480, 0);
  assert.equal(quietestPlace(s, 100, 200), 0, 'no room for one');
});

test('which words of the last live text are settled', () => {
  const p = 'We had one large repository, and every change had to wait';
  assert.deepEqual(splitWhereSettled(p, 'We had one large repository.'), { done: 'We had one large repository,', rest: 'and every change had to wait' });
  assert.deepEqual(splitWhereSettled(p, 'we had 1 large repository'), { done: 'We had one large repository,', rest: 'and every change had to wait' }, 'one word written in another way');
  assert.equal(splitWhereSettled(p, 'Something else was said here.'), null);
  assert.equal(splitWhereSettled(p, 'We had one large repository and then'), null, 'the last word is another one');
  assert.equal(splitWhereSettled('短い文です', '短い'), null, 'written without spaces'); assert.equal(splitWhereSettled('', 'a'), null);
});

// Said by the real Moonshine to sound that stops in the middle of a word (2026-12-29); the last three are real speech.
for (const [said, shown] of [
  ['of old connections that that that that that that', 'of old connections that'],
  ['never changes which means which means which means which means', 'never changes which means'],
  ['in front of them and every request of them and every request of them and every', 'in front of them and every request'],
  ['run most often, add an index for the slow ones, and add an index for the slow ones,', 'run most often, add an index for the slow ones,'],
  ['the graphs shhhh shhhh shhh shhhh shhhh shhhh shhhh', 'the graphs shhhh shhhh shhh shhhh'],
  ['it was a very very very good year', 'it was a very very very good year'],
  ['No, no, no', 'No, no, no'],
  ['we had one queue and one worker and one table', 'we had one queue and one worker and one table'],
]) test(`a model that says the same thing over and over: "${said.slice(-34)}"`, () => assert.equal(withoutLoop(said), shown));

test('the loop is not shown, and the sentence goes on after it', async () => {
  const t = await talk(MOONSHINE, 30); let n = 0;
  for (let ms = 750; ms <= 9000; ms += 750) { t.feed(750); t.step((m) => t.answer(m, ++n % 3 === 0 && !lws['settling'] ? `${t.heard(m).slice(0, -1)} that that that that that that` : undefined)); }
  const live = t.shown.filter((x) => !x.isFinal).map((x) => x.text);
  for (const text of live) assert.doesNotMatch(text, /that that/); assert.ok(live.at(-1).split(' ').length >= 16, live.at(-1));
});
