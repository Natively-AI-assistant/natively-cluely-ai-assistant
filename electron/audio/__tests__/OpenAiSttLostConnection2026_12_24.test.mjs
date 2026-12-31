// OpenAI speech when the connection goes away in the middle of a meeting (2026-12-24).
//
//   - The socket died in the middle of a sentence: the words already heard stayed
//     "pending", were glued to every later interim, and became a line only at
//     stop(), after everything said since.
//   - Somebody finished a sentence while the class was reconnecting: the live
//     model's turn is ended by the client, and that end was dropped, so the
//     sentence had no final until the next one ended.
//   - No network for ~17 s: nine failed connects walked down all three models to
//     whisper-1 uploads, which the class never leaves again in that meeting.
//   - "Answer", or the end of a dictation, right after a sentence had ended asked
//     for an empty turn. OpenAI answers that with an error, which main counts and
//     for which a dictation throws its text away.
//
// The compiled class runs against a local server that stands in for
// api.openai.com and really "transcribes": every word is 200 ms of its own
// loudness, so a lost, doubled or misplaced word shows. Timers are stepped.
//
// Platform: no platform branch in this class; one run covers darwin and win32.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/OpenAiSttLostConnection2026_12_24.test.mjs

import './_noNetwork.mjs';   // nothing here leaves the computer
import { test, describe, before, after, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const repoRoot = path.resolve(__dirname, '../../..');
const { WebSocketServer } = require(require.resolve('ws', { paths: [repoRoot] }));

// ── The network between the class and OpenAI ─────────────────────────────────

/** up; 'offline': no route; 'hangs': packets go nowhere; 'ws-blocked': only the upgrade is cut off. */
let network = 'up';
let serverPort = 0;
let dials = 0;
const realHttpsRequest = https.request;
https.request = function (opts, ...rest) {
  if (opts?.host !== 'api.openai.com' && opts?.hostname !== 'api.openai.com') return realHttpsRequest.call(this, opts, ...rest);
  const local = { ...opts, host: '127.0.0.1', hostname: '127.0.0.1', port: serverPort, protocol: 'http:', agent: undefined, lookup: undefined };
  local.createConnection = () => {
    dials++;
    if (network === 'offline') {
      const s = new net.Socket();
      process.nextTick(() => s.destroy(Object.assign(new Error('connect ENETUNREACH 192.0.2.1:443'), { code: 'ENETUNREACH', syscall: 'connect' })));
      return s;
    }
    if (network === 'hangs') return Object.assign(new net.Socket(), { connecting: true });
    return net.connect(serverPort, '127.0.0.1');
  };
  return http.request(local, ...rest);
};

const { OpenAIStreamingSTT } = require(path.join(repoRoot, 'dist-electron/electron/audio/OpenAIStreamingSTT.js'));

// ── Words as sound ───────────────────────────────────────────────────────────

const loudness = (n) => 2000 + n * 100;
const word = (n, rate = 16_000) => {
  const b = Buffer.alloc((rate / 5) * 2); // 200 ms
  for (let i = 0; i < b.length; i += 2) b.writeInt16LE(loudness(n), i);
  return b;
};
/** Hears the words in PCM that arrives in pieces: 20 ms of one loudness is a word. */
function ear(rate) {
  let value = 0;
  let run = 0;
  return (pcm) => {
    const heard = [];
    for (let i = 0; i + 1 < pcm.length; i += 2) {
      const v = pcm.readInt16LE(i);
      if (v !== value) { value = v; run = 0; }
      if (++run === rate / 50 && v !== 0) heard.push(`w${(v - 2000) / 100}`);
    }
    return heard;
  };
}

// ── A stand-in for OpenAI ────────────────────────────────────────────────────

/** Realtime sockets that behave like gpt-live-transcribe, and the whisper-1 upload. */
async function startServer() {
  const sockets = [];
  const uploads = [];
  const server = http.createServer((req, res) => {
    const body = [];
    req.on('data', (d) => body.push(d));
    req.on('end', () => {
      const raw = Buffer.concat(body);
      const wav = raw.subarray(raw.indexOf('data', raw.indexOf('WAVE'), 'latin1') + 8);
      const text = ear(16_000)(wav.subarray(0, wav.length & ~1)).join(' ');
      uploads.push(text);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ text }));
    });
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (network === 'ws-blocked') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const s = { ws, model: '', commits: 0, item: 1, text: [], bytes: 0, tell: (m) => ws.send(JSON.stringify(m)) };
      const listen = ear(24_000);
      sockets.push(s);
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        const item_id = `s${sockets.indexOf(s)}-${s.item}`;
        if (m.type === 'session.update') { s.model = m.session.audio.input.transcription.model; s.tell({ type: 'session.updated' }); }
        if (m.type === 'input_audio_buffer.append') {
          s.bytes += Buffer.from(m.audio, 'base64').length;
          for (const w of listen(Buffer.from(m.audio, 'base64'))) {
            s.tell({ type: 'conversation.item.input_audio_transcription.delta', item_id, delta: `${s.text.length ? ' ' : ''}${w}` });
            s.text.push(w);
          }
        }
        if (m.type === 'input_audio_buffer.commit') {
          s.commits++;
          const enough = s.bytes >= 4_800; // 100 ms
          s.bytes = 0;
          if (!enough) { s.tell({ type: 'error', error: { type: 'invalid_request_error', code: 'input_audio_buffer_commit_empty', message: 'buffer too small' } }); return; }
          s.tell({ type: 'conversation.item.input_audio_transcription.completed', item_id, transcript: s.text.join(' ') });
          s.item++;
          s.text = [];
        }
      });
      s.tell({ type: 'session.created', session: {} });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  serverPort = server.address().port;
  return {
    sockets,
    uploads,
    get socket() { return sockets.at(-1); },
    close: () => new Promise((r) => { for (const s of sockets) s.ws.terminate(); server.closeAllConnections?.(); server.close(r); }),
  };
}

// ── Time ─────────────────────────────────────────────────────────────────────

const realSetTimeout = setTimeout;
/** Lets sockets on this machine deliver what is on its way. */
const io = (ms = 15) => new Promise((r) => realSetTimeout(r, ms));
/** Waits for something that must happen, for at most 2 s of real time. */
async function until(done) {
  for (let i = 0; i < 400 && !done(); i++) await io(5);
}
/** Moves the class's timers in steps, with real I/O in between. */
async function pass(ms) {
  for (let left = ms; left > 0; left -= 500) {
    mock.timers.tick(Math.min(500, left));
    await io(3);
  }
  await io();
}

let server;
let stt;
let lines;
let errors;
const finals = () => lines.filter((l) => l.isFinal).map((l) => l.text);
const say = async (...ns) => { for (const n of ns) for (let b = word(n), i = 0; i < b.length; i += 640) stt.write(b.subarray(i, i + 640)); await io(); };

const saved = {};
before(() => { for (const k of ['log', 'warn', 'error']) { saved[k] = console[k]; console[k] = () => {}; } });
after(() => { Object.assign(console, saved); https.request = realHttpsRequest; });

async function begin(model = 'gpt-live-transcribe') {
  stt = new OpenAIStreamingSTT('sk-test', undefined, model);
  lines = [];
  errors = [];
  stt.on('transcript', (l) => lines.push({ text: l.text, isFinal: l.isFinal, ...(l.cut ? { cut: true } : {}) }));
  stt.on('error', (e) => errors.push(e));
  stt.setSampleRate(16_000);
  stt.setAudioChannelCount(1);
  stt.start();
  await until(() => network !== 'up' || stt.isSessionReady);
}
beforeEach(async () => {
  network = 'up';
  dials = 0;
  server = await startServer();
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
});
afterEach(async () => {
  stt.stop();
  await server.close();
  await io(); // a socket still closing clears its timer: before the next test has any
  mock.timers.reset();
});

// ── Tests ────────────────────────────────────────────────────────────────────

/** The capture reports the end of a sentence; its line is number `n`. */
async function sentenceEnds(n) {
  stt.notifySpeechEnded();
  await until(() => finals().length >= n);
}
async function lose() {
  server.socket.ws.terminate();
  await until(() => !stt.ws);
}
/** The wait before the next attempt, and that attempt. */
async function reconnects(ms) {
  await pass(ms);
  await until(() => stt.isSessionReady);
  await io();
}

describe('the live model', () => {
  test('a normal meeting: one line per sentence', async () => {
    await begin();
    await say(1, 2, 3);
    await sentenceEnds(1);
    await say(4, 5);
    await sentenceEnds(2);
    assert.deepEqual(finals(), ['w1 w2 w3', 'w4 w5']);
    assert.equal(server.sockets.length, 1);
    assert.deepEqual(errors, []);
  });

  test('"Answer" pressed, or a dictation ended, when the sentence has its end already: one line, no error', async () => {
    await begin();
    await say(1);
    stt.notifySpeechEnded();
    stt.finalize(); // a dictation ends with both
    await until(() => finals().length >= 1);
    for (let i = 0; i < 5; i++) stt.finalize(); // five errors would give the channel up
    await io();
    assert.deepEqual(errors, []);
    await say(2);
    stt.finalize(); // "Answer" in the middle of a sentence
    await until(() => finals().length >= 2);
    assert.deepEqual(finals(), ['w1', 'w2']);
  });

  test('the socket dies in the middle of a sentence: its words are a line at once, and are in no later line', async () => {
    await begin();
    await say(1, 2, 3);
    await lose();
    assert.deepEqual(finals(), ['w1 w2 w3'], 'what was heard before the cut is final');
    const cut = lines.length;
    await say(4);
    await reconnects(1000);
    await say(5);
    await sentenceEnds(2);
    assert.deepEqual(finals(), ['w1 w2 w3', 'w4 w5']);
    // Taken for a sign that the connection works, it hid the seconds nothing had come of before the cut.
    assert.deepEqual(lines.filter((l) => l.isFinal).map((l) => !!l.cut), [true, false], 'told apart from a line OpenAI finished');
    assert.ok(lines.slice(cut).every((l) => !l.text.includes('w1')), `glued to later text: ${JSON.stringify(lines.slice(cut))}`);
    stt.stop();
    assert.deepEqual(finals(), ['w1 w2 w3', 'w4 w5'], 'nothing left over at the end of the meeting');
    assert.deepEqual(errors, [], 'one lost socket that comes back is not an error');
  });

  test('the same on a model with its own voice detection', async () => {
    await begin('gpt-4o-transcribe');
    await say(1, 2, 3);
    await lose();
    await reconnects(1000);
    await say(4, 5);
    server.socket.tell({ type: 'input_audio_buffer.speech_stopped' });
    await until(() => finals().length >= 2);
    assert.deepEqual(finals(), ['w1 w2 w3', 'w4 w5']);
  });

  test('another language in the middle of a sentence: the same', async () => {
    await begin();
    await say(1, 2);
    stt.setRecognitionLanguage('french');
    assert.deepEqual(finals(), ['w1 w2']);
    await until(() => stt.isSessionReady);
    await say(3);
    await sentenceEnds(2);
    assert.deepEqual(finals(), ['w1 w2', 'w3']);
  });

  test('sentences that end while it reconnects are lines as soon as it is back, in order', async () => {
    await begin();
    await lose();
    await say(1, 2);
    stt.notifySpeechEnded();
    await say(3, 4);
    stt.finalize(); // "Answer" pressed
    await say(5);
    await reconnects(1000);
    await until(() => lines.at(-1)?.text === 'w5');
    assert.deepEqual(finals(), ['w1 w2', 'w3 w4'], 'without waiting for the next sentence to end');
    assert.deepEqual(lines.at(-1), { text: 'w5', isFinal: false }, 'the sentence still being spoken is not cut');
    await sentenceEnds(3);
    assert.deepEqual(finals(), ['w1 w2', 'w3 w4', 'w5']);
  });

  test('the server says goodbye: what is said until the socket is gone comes with the next one', async () => {
    await begin();
    await say(1);
    await sentenceEnds(1);
    const tcp = server.socket.ws._socket;
    tcp.pause(); // it does not read our answer yet, so the socket stays half closed
    tcp.write(Buffer.from([0x88, 0x02, 0x03, 0xe9])); // close, 1001
    await until(() => stt.ws?.readyState === 2);
    await say(2, 3);
    stt.notifySpeechEnded();
    tcp.resume();
    await until(() => !stt.ws);
    await reconnects(1000);
    await until(() => finals().length >= 2);
    assert.deepEqual(finals(), ['w1', 'w2 w3']);
  });

  test('a speech end with nothing said since the last one asks for no empty line when it is back', async () => {
    await begin();
    await lose();
    stt.notifySpeechEnded();
    stt.write(Buffer.alloc(6400)); // the capture's keepalive zeros
    stt.notifySpeechEnded();
    await reconnects(1000);
    assert.equal(server.socket.commits, 0);
    assert.deepEqual(errors, []);
  });
});

describe('no network', () => {
  for (const [kind, state] of [['no route', 'offline'], ['packets go nowhere', 'hangs']]) {
    test(`40 s without it (${kind}): the same model carries on, every word once and in order`, async () => {
      await begin();
      await say(1);
      await sentenceEnds(1);
      network = state;
      await lose();
      await say(2, 3);
      stt.notifySpeechEnded();
      await pass(20_000);
      await say(4);
      await pass(20_000);
      network = 'up';
      await reconnects(31_000); // at most the longest wait between two attempts
      await say(5);
      await sentenceEnds(3);
      assert.deepEqual(server.uploads, [], 'no whisper-1 upload');
      assert.equal(server.socket.model, 'gpt-live-transcribe');
      assert.deepEqual(finals(), ['w1', 'w2 w3', 'w4 w5']);
      assert.ok(errors.length >= 1, 'main is told, or it could neither say "reconnecting" nor hand over');
      assert.ok(errors.every((e) => e instanceof Error && e.syscall === 'connect' && !e.terminal), String(errors[0]));
    });
  }

  test('five errors in ~30 s: main hands over to a stand-in, and only the last 10 s are kept for the way back', async () => {
    await begin();
    network = 'offline';
    await lose();
    for (let t = 0; t < 32; t++) { await say(t + 1); await pass(1000); }
    assert.equal(errors.length, 5);
    for (let i = 0; i < 600; i++) stt.write(word(50).subarray(0, 640)); // 12 s
    assert.ok(stt.ringBufferBytes <= 16_000 * 2 * 10, `${stt.ringBufferBytes / 32_000} s kept: the stand-in's words would come a second time`);
  });

  // 2026-12-25: the wait between two attempts grew to 30 s, so the live text stayed away for up
  // to that long after the network was back. Nothing reaches a server that would have to be spared.
  test('80 s without it: tried again every second or two, main hears of it as rarely as before', async () => {
    await begin();
    network = 'offline';
    await lose();
    const lostAt = Date.now();
    const heardOf = [];
    stt.on('error', () => heardOf.push(Math.round((Date.now() - lostAt) / 1000)));
    dials = 0;
    await pass(80_000);
    assert.ok(dials >= 38 && dials <= 45, `${dials} attempts`);
    for (const [i, about] of [1, 3, 7, 15, 31, 61].entries()) assert.ok(Math.abs(heardOf[i] - about) <= 2, `told after ${heardOf.join(', ')} s`);
    assert.equal(heardOf.length, 6);
    network = 'up';
    await pass(2_500);
    assert.equal(stt.isSessionReady, true);
    assert.equal(server.socket.model, 'gpt-live-transcribe');
  });

  test('stop while it reconnects: nothing more is said, dialled or kept for the next meeting', async () => {
    await begin();
    network = 'offline';
    await lose();
    await say(1, 2);
    stt.notifySpeechEnded();
    await pass(4000);
    stt.stop();
    const [said, failed, dialled] = [lines.length, errors.length, dials];
    await pass(60_000);
    assert.deepEqual([lines.length, errors.length, dials], [said, failed, dialled]);

    network = 'up';
    stt.start();
    await until(() => stt.isSessionReady);
    await say(7);
    await sentenceEnds(1);
    assert.deepEqual(finals(), ['w7']);
  });

  test('WebSockets blocked on a network that works: still ends on uploads, with nothing lost', async () => {
    network = 'ws-blocked';
    await begin();
    await say(1, 2);
    await pass(25_000);
    await say(3);
    await sentenceEnds(1);
    assert.deepEqual(finals(), ['w1 w2 w3']);
    assert.deepEqual(errors.map((e) => e.message), ['All WebSocket transcription models failed — falling back to whisper-1 REST']);
  });
});
