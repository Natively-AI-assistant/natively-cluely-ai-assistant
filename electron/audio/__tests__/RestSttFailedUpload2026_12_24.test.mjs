// Speech that goes up clip by clip (Groq, OpenAI, ElevenLabs, Azure, IBM Watson, and OpenAI's
// own fallback): words that were lost (2026-12-24).
//
//   - One failed upload (no network for a moment, a timeout, a 500) dropped its
//     clip: up to ~10 s of speech, in both classes that upload.
//   - IBM Watson answers with one result per phrase; only the first was read.
//   - An upload still on its way at stop() put its text into the next meeting.
//
// The compiled classes run against a local server that really "transcribes":
// every word has its own loudness, so a lost, doubled or misplaced word shows.
// Timers are stepped.
//
// Platform: no platform branch in these classes; one run covers darwin and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/RestSttFailedUpload2026_12_24.test.mjs

import { test, describe, before, after, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const distDir = path.resolve(__dirname, '../../../dist-electron/electron/audio');

let serverPort = 0;
const realHttpsRequest = https.request;
https.request = function (opts, ...rest) {
  const local = { ...opts, host: '127.0.0.1', hostname: '127.0.0.1', port: serverPort, protocol: 'http:', agent: undefined, lookup: undefined };
  local.createConnection = () => net.connect(serverPort, '127.0.0.1');
  return http.request(local, ...rest);
};

const { RestSTT } = require(path.join(distDir, 'RestSTT.js'));
const { OpenAIStreamingSTT } = require(path.join(distDir, 'OpenAIStreamingSTT.js'));

// ── Words as sound ───────────────────────────────────────────────────────────

const RATE = 16_000;
/** 180 ms of one loudness, then 20 ms of nothing, where a long clip may be cut. */
const word = (n, base = 2000) => {
  const b = Buffer.alloc((RATE / 5) * 2);
  for (let i = 0; i < b.length * 0.9; i += 2) b.writeInt16LE(base + n * 100, i);
  return b;
};
function wordsIn(pcm) {
  const heard = [];
  for (let i = 0, value = 0, run = 0; i + 1 < pcm.length; i += 2) {
    const v = pcm.readInt16LE(i);
    if (v !== value) { value = v; run = 0; }
    if (++run === RATE / 50 && v > 0) heard.push(`w${v >= 2000 ? (v - 2000) / 100 : v}`);
  }
  return heard;
}

// ── The provider ─────────────────────────────────────────────────────────────

/** What the next requests get, in order: a status, 'cut', 'silence', or a function; then text. */
let replies = [];
let uploads = [];
let server;
async function startServer() {
  replies = [];
  uploads = [];
  server = http.createServer((req, res) => {
    const body = [];
    req.on('data', (d) => body.push(d));
    req.on('end', () => {
      const raw = Buffer.concat(body);
      const wav = raw.subarray(raw.indexOf('data', raw.indexOf('WAVE'), 'latin1') + 8);
      const words = wordsIn(wav);
      uploads.push(words.join(' '));
      const reply = replies.shift();
      if (reply === 'cut') { req.socket.destroy(); return; }
      if (reply === 'silence') return;
      const { status = 200, headers = {}, json = { text: words.join(' ') } } = typeof reply === 'number' ? { status: reply, json: { error: { message: 'no' } } } : (reply ?? {});
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  serverPort = server.address().port;
}

// ── Time ─────────────────────────────────────────────────────────────────────

const realSetTimeout = setTimeout;
const io = (ms = 15) => new Promise((r) => realSetTimeout(r, ms));
async function until(done) {
  for (let i = 0; i < 400 && !done(); i++) await io(5);
}
async function pass(ms) {
  for (let left = ms; left > 0; left -= 500) {
    mock.timers.tick(Math.min(500, left));
    await io(3);
  }
  await io();
}

// ── The class under test ─────────────────────────────────────────────────────

let stt;
let finals;
let errors;
const feed = (pcm) => { for (let i = 0; i < pcm.length; i += 640) stt.write(pcm.subarray(i, i + 640)); };
const say = (...ns) => { for (const n of ns) feed(word(n)); };
const quiet = (ms) => feed(Buffer.alloc((RATE / 1000) * ms * 2));
/** The capture reports the end of a sentence, and its upload is answered. */
async function sentenceEnds() {
  const n = uploads.length;
  stt.notifySpeechEnded();
  await until(() => uploads.length > n);
  await io();
}
function begin(create) {
  stt = create();
  finals = [];
  errors = [];
  stt.on('transcript', (l) => { assert.equal(l.isFinal, true); finals.push(l.text); });
  stt.on('error', (e) => errors.push(e));
  stt.setSampleRate(RATE);
  stt.setAudioChannelCount(1);
  stt.start();
}

const saved = {};
before(() => { for (const k of ['log', 'warn', 'error']) { saved[k] = console[k]; console[k] = () => {}; } });
after(() => { Object.assign(console, saved); https.request = realHttpsRequest; });
beforeEach(async () => {
  await startServer();
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
});
afterEach(async () => {
  stt.stop();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  await io();
  mock.timers.reset();
});

const CLASSES = {
  'RestSTT': () => new RestSTT('openai', 'sk-test'),
  'OpenAIStreamingSTT on uploads': () => new OpenAIStreamingSTT('sk-test', 'https://speech.example.test/v1'),
};

for (const [name, create] of Object.entries(CLASSES)) {
  describe(name, () => {
    test('a normal meeting: one line per sentence', async () => {
      begin(create);
      say(1, 2, 3);
      await sentenceEnds();
      say(4, 5);
      await sentenceEnds();
      assert.deepEqual(finals, ['w1 w2 w3', 'w4 w5']);
      assert.deepEqual(errors, []);
      assert.equal(stt.hasPendingWork(), false);
    });

    test('Stop right after the last sentence: the meeting is saved with it', async () => {
      begin(create);
      let answer;
      replies = ['silence'];
      server.prependListener('request', (_req, res) => { answer ??= () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ text: 'w1' })); }; });
      say(1);
      await sentenceEnds();
      assert.equal(stt.hasPendingWork(), true);
      const main = readFileSync(path.resolve(__dirname, '../../main.ts'), 'utf8');
      const waitedFor = /const restStts = \[this\.googleSTT, this\.googleSTT_User\]\.filter\(\(s\): s is ([\w |]+) =>/.exec(main)[1].split(' | ');
      assert.ok(waitedFor.includes(name.split(' ')[0]), `the end of a meeting waits for ${waitedFor.join(', ')} only`);
      answer();
      await io(40);
      assert.deepEqual(finals, ['w1']);
      assert.equal(stt.hasPendingWork(), false, 'and no longer than that');
    });

    for (const [what, reply] of [['a server error', 503], ['a cut connection', 'cut'], ['no answer in 30 s', 'silence'], ['a rate limit', 429]]) {
      test(`one upload fails (${what}): its words come with the next one, once and in order`, async () => {
        begin(create);
        replies = [reply];
        say(1, 2, 3);
        await sentenceEnds();
        say(4);
        if (reply === 'silence') await pass(30_000);
        else {
          assert.deepEqual(finals, []);
          assert.equal(stt.hasPendingWork(), true, 'the end of the meeting waits for it');
        }
        assert.equal(errors.length, 1, 'main counts it');
        assert.ok(!errors[0].terminal);
        await pass(5000); // nobody pauses: it goes up again by itself
        assert.deepEqual(finals, ['w1 w2 w3 w4']);
        say(5);
        await sentenceEnds();
        assert.deepEqual(finals, ['w1 w2 w3 w4', 'w5']);
        assert.equal(errors.length, 1);
      });
    }

    test('the next speech end takes the failed clip along at once', async () => {
      begin(create);
      replies = [500];
      say(1, 2);
      await sentenceEnds();
      say(3);
      await sentenceEnds();
      assert.deepEqual(finals, ['w1 w2 w3']);
      await pass(12_000);
      assert.equal(uploads.length, 2, 'and it goes up no third time');
    });

    test('a rate limit that names its time is waited out', async () => {
      begin(create);
      replies = [{ status: 429, headers: { 'retry-after': '7' } }];
      say(1);
      await sentenceEnds();
      say(2);
      stt.notifySpeechEnded();
      await pass(6000);
      assert.equal(uploads.length, 1);
      await pass(1500);
      assert.deepEqual(finals, ['w1 w2']);
    });

    test('a quiet voice, then silence: the clip is not taken for silence the second time', async () => {
      begin(create);
      replies = [500, 500, 500];
      feed(word(0, 90));
      await sentenceEnds();
      quiet(3000);
      await pass(15_000);
      assert.deepEqual(finals, ['w90']);
    });

    test('a request the server refuses for what it is does not go up again', async () => {
      begin(create);
      replies = [400];
      say(1);
      await sentenceEnds();
      await pass(15_000);
      assert.equal(uploads.length, 1);
      assert.equal(errors.length, 1);
      say(2);
      await sentenceEnds();
      assert.deepEqual(finals, ['w2']);
    });

    /** Somebody talks on for `seconds`, five words a second. */
    let said = 0;
    const talk = async (seconds) => { for (let t = 0; t < seconds; t++) { for (let i = 0; i < 5; i++) say(++said); await pass(1000); } };

    test('no network for 15 s while somebody talks on: every word once and in order', async () => {
      begin(create);
      said = 0;
      await talk(12);
      replies = Array(40).fill('cut');
      await talk(15);
      replies = [];
      await talk(12);
      await sentenceEnds();
      assert.deepEqual(finals.join(' ').split(' '), Array.from({ length: said }, (_, i) => `w${i + 1}`));
      assert.ok(errors.length >= 1 && errors.length < 5, `${errors.length} errors: five and main hands over`);
    });

    test('no network for longer: main hears five errors, and what others transcribe from then on is not sent again', async () => {
      begin(create);
      said = 0;
      replies = Array(60).fill('cut');
      await talk(40);
      assert.ok(errors.length >= 5 && errors.length <= 8, `${errors.length} errors`);
      assert.equal(uploads.length, errors.length);
      await sentenceEnds();
      replies = [];
      const before = said;
      await talk(2);
      await sentenceEnds();
      assert.deepEqual(finals.join(' ').split(' '), Array.from({ length: 10 }, (_, i) => `w${before + i + 1}`), 'a stand-in or gap recovery has the rest');
    });

    test('stop while it waits to try again: nothing more goes up, and the next meeting starts empty', async () => {
      begin(create);
      replies = [500];
      say(1, 2);
      await sentenceEnds();
      stt.stop();
      await pass(20_000);
      assert.equal(uploads.length, 1);
      assert.equal(errors.length, 1);
      stt.start();
      say(7);
      await sentenceEnds();
      assert.deepEqual(finals, ['w7']);
    });

    test('an upload on its way at stop() says nothing in the next meeting, and does not hold that one up', async () => {
      begin(create);
      let answer;
      replies = ['silence'];
      server.prependListener('request', (_req, res) => { answer ??= () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ text: 'old' })); }; });
      say(1);
      await sentenceEnds();
      stt.stop();
      await io();
      stt.start();
      say(2);
      await sentenceEnds();
      answer();
      await io(40);
      say(3);
      await sentenceEnds();
      assert.deepEqual(finals, ['w2', 'w3']);
      assert.deepEqual(errors, []);
    });

    test('stop and start in one go is main reconnecting in the same meeting: the words on their way still count', async () => {
      begin(create);
      let answer;
      replies = ['silence'];
      server.prependListener('request', (_req, res) => { answer ??= () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ text: 'w1' })); }; });
      say(1);
      await sentenceEnds();
      stt.stop();
      stt.start();
      await io();
      answer();
      await io(40);
      say(2);
      await sentenceEnds();
      assert.deepEqual(finals, ['w1', 'w2']);
    });
  });
}

describe('IBM Watson', () => {
  const phrase = (transcript) => ({ final: true, alternatives: [{ transcript, confidence: 0.9 }] });
  for (const [what, results, expected] of [
    ['a pause inside the clip: every phrase is read', [phrase('so tell me '), phrase('about yourself '), phrase(' %HESITATION ')], ['so tell me about yourself %HESITATION']],
    ['one phrase: the text exactly as it came', [phrase('so  tell me ')], ['so  tell me']],
    ['no speech in it', [], []],
    ['a phrase without text', [{ alternatives: [] }, phrase('yes ')], ['yes']],
  ]) {
    test(what, async () => {
      begin(() => new RestSTT('ibmwatson', 'key', undefined, 'us-south'));
      replies = [{ json: { result_index: 0, results } }];
      say(1, 2);
      await sentenceEnds();
      assert.deepEqual(finals, expected);
      assert.deepEqual(errors, []);
    });
  }
});
