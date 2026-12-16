// Cohere Transcribe: one worker per audio channel against one shared worker.
//
// Measures the two arrangements the app can run (cohere/sharedWorker.ts; the
// user picks one in Settings > Audio > Local Models) on THIS computer, through the compiled
// speech worker and its own messages, so the figures in the comment on
// 'cohere-transcribe' in electron/utils/onnxThreadConfig.ts can be checked
// on a machine other than the one they were taken on. Those figures are from
// one Apple M4; nothing was measured on Windows or on fewer than 4 fast cores.
//
//   npm run bench:cohere-sharing                      Nano, 3 rounds
//   npm run bench:cohere-sharing -- --model 2b --rounds 4
//   npm run bench:cohere-sharing -- --clip-a a.wav --lang-a english-us --clip-b b.wav --lang-b german
//
// The model must already be on this computer: download it in the app
// (Settings, Audio), or point --models-dir at a folder that holds it.
// Clips are 16 kHz mono 16-bit WAV. Without --clip-a / --clip-b the speech
// clips the tests keep in the repository are used (about 10 s of English on
// one channel, 8 s of French on the other).
//
// Node only: no shell, no platform tools except `footprint` on macOS, which
// is asked for the memory figure the system itself reports. Elsewhere the
// figure is the process's working set (rss), which also counts mapped model
// files and is not comparable with a macOS footprint; compare the two
// arrangements with each other, on one machine.
//
// Each measurement runs in a fresh process, so its memory is that
// arrangement's alone, and the arrangements alternate. Close other heavy
// programs first: a build running beside it made these timings five to ten
// times longer here. Windows has no load average, so the script cannot tell
// you the machine was busy.

import { Worker } from 'node:worker_threads';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(here, '..', 'dist-electron', 'electron');
const workerFile = path.join(distDir, 'audio', 'whisper', 'whisperWorker.js');
// The speech clips the tests already keep in the repository, joined into one
// sentence-length clip per channel: about 10 s of English and 8 s of French.
// Different sentences, never one repeated: the engine drops text that repeats
// itself as a decoding loop.
const fixtures = path.resolve(here, '..', 'electron', 'audio', 'whisper');
const DEFAULT_CLIPS = {
  a: { language: 'english-us', files: [['__tests__', 'fixtures', 'auto-detect-en.wav'], ['nemotron', '__tests__', 'fixtures', 'known-phrase-16k-mono.wav']] },
  b: { language: 'french', files: [['__tests__', 'fixtures', 'auto-detect-fr.wav'], ['nemotron', '__tests__', 'fixtures', 'lang-fr-FR.wav'], ['nemotron', '__tests__', 'fixtures', 'lang-fr-CA.wav']] },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return NaN;
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/** Electron's default userData folder for the app, per platform (this script has no `app`). */
function defaultModelsDir() {
  const appName = 'natively';
  let userData;
  if (process.platform === 'darwin') userData = path.join(os.homedir(), 'Library', 'Application Support', appName);
  else if (process.platform === 'win32') userData = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), appName);
  else userData = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), appName);
  return path.join(userData, 'whisper-models');
}

function readPcm16Mono(wavPath) {
  const buf = fs.readFileSync(wavPath);
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      const count = Math.floor(Math.min(size, buf.length - offset - 8) / 2);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = buf.readInt16LE(offset + 8 + i * 2) / 32768;
      return out;
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error(`${wavPath}: no data chunk (expected 16 kHz mono 16-bit WAV)`);
}

/** One channel's built-in clip: its files end to end, a third of a second of silence between them. */
function builtInClip(which) {
  const parts = DEFAULT_CLIPS[which].files.map((segments) => readPcm16Mono(path.join(fixtures, ...segments)));
  const gap = Math.round(16000 / 3);
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0) + gap * (parts.length - 1));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length + gap; }
  return out;
}

function parseArgs(argv) {
  const opts = { model: 'nano', rounds: 3, modelsDir: defaultModelsDir(), clipA: null, clipB: null, langA: null, langB: null };
  const names = { '--model': 'model', '--rounds': 'rounds', '--models-dir': 'modelsDir', '--clip-a': 'clipA', '--clip-b': 'clipB', '--lang-a': 'langA', '--lang-b': 'langB' };
  for (let i = 0; i < argv.length; i++) {
    const key = names[argv[i]];
    if (!key || i + 1 >= argv.length) throw new Error(`Unknown or incomplete option: ${argv[i]}`);
    opts[key] = argv[++i];
  }
  opts.rounds = Math.max(1, Number(opts.rounds) || 3);
  // A clip of your own is English unless you say otherwise; the built-in clips know their language.
  opts.langA ??= opts.clipA ? 'english-us' : DEFAULT_CLIPS.a.language;
  opts.langB ??= opts.clipB ? 'english-us' : DEFAULT_CLIPS.b.language;
  return opts;
}

/**
 * Memory of this process, worker threads included.
 * macOS: the system's own footprint figure. Elsewhere: working set (rss).
 */
function memoryMb() {
  // BENCH_WORKING_SET=1 takes the figure every other platform gets, to compare like with like.
  if (process.platform === 'darwin' && !process.env.BENCH_WORKING_SET) {
    try {
      const out = execFileSync('footprint', [String(process.pid)], { encoding: 'utf8' });
      const now = Number(/phys_footprint: (\d+) MB/.exec(out)?.[1]);
      const peak = Number(/phys_footprint_peak: (\d+) MB/.exec(out)?.[1]);
      if (Number.isFinite(now)) return { now, peak, metric: 'footprint' };
    } catch { /* fall through to rss */ }
  }
  return {
    now: Math.round(process.memoryUsage().rss / 1048576),
    peak: Math.round(process.resourceUsage().maxRSS / 1024), // maxRSS is in kilobytes
    metric: 'working set',
  };
}

// ── One measurement, in its own process ─────────────────────────────────────

async function measure(job) {
  const { mode, modelId, modelsDir } = job;
  const pcmA = job.clipA ? readPcm16Mono(job.clipA) : builtInClip('a');
  const pcmB = job.clipB ? readPcm16Mono(job.clipB) : builtInClip('b');

  const workers = [];
  const fail = (what, err) => { console.error(`${what}: ${err?.message ?? err}`); process.exit(1); };
  const makeWorker = () => {
    const worker = new Worker(workerFile, { stdout: true, stderr: true });
    worker.stdout.resume();
    worker.stderr.resume();
    worker.setMaxListeners(50);
    worker.on('error', (err) => fail('The speech worker failed', err));
    workers.push(worker);
    return worker;
  };

  // A channel is what one LocalWhisperSTT is to the worker. With a worker of
  // its own it sends no channel id; on a shared worker every message carries one.
  const makeChannel = (worker, channelId, language) => {
    const waiting = new Map();
    let sent = 0;
    let markReady;
    const ready = new Promise((resolve) => { markReady = resolve; });
    worker.on('message', (msg) => {
      if (channelId !== undefined && msg.channelId !== undefined && msg.channelId !== channelId) return;
      if (msg.type === 'ready') markReady(performance.now());
      else if (msg.type === 'error' && !msg.taskId) fail('The model did not load', msg);
      else if (msg.taskId && waiting.has(msg.taskId)) {
        const resolve = waiting.get(msg.taskId);
        waiting.delete(msg.taskId);
        resolve({ ...msg, at: performance.now() });
      }
    });
    worker.postMessage({ type: 'init', sessionLayout: 'cohere-transcribe', modelId, cacheDir: modelsDir, executionProviders: ['cpu'], channelId });
    return {
      ready,
      // Both channels number their tasks from 1, as two LocalWhisperSTT instances do.
      send(pcm, streaming) {
        const taskId = `${streaming ? 's' : 't'}${++sent}`;
        const sentAt = performance.now();
        const audio = pcm.slice();
        const answer = new Promise((resolve) => waiting.set(taskId, resolve)).then((msg) => ({ ...msg, ms: msg.at - sentAt }));
        worker.postMessage({ type: 'transcribe', taskId, audio, language, streaming, nemotronReset: false, channelId }, [audio.buffer]);
        return answer;
      },
    };
  };

  const startedAt = performance.now();
  let A;
  let B;
  if (mode === 'shared') {
    const worker = makeWorker();
    A = makeChannel(worker, 'mic', job.langA);
    B = makeChannel(worker, 'system', job.langB);
  } else {
    A = makeChannel(makeWorker(), undefined, job.langA);
    B = makeChannel(makeWorker(), undefined, job.langB);
  }
  const readyAt = await Promise.all([A.ready, B.ready]);
  const out = { mode, readyMs: Math.max(...readyAt) - startedAt };

  // First pass of each channel: warms the model and gives the text every later pass must repeat.
  const texts = { a: (await A.send(pcmA, false)).text, b: (await B.send(pcmB, false)).text, changed: false };
  const same = (result, expected) => { if (result.text !== expected) texts.changed = true; };
  out.loadedMb = memoryMb().now;

  // One side speaks.
  const alone = [];
  for (let i = 0; i < 3; i++) { const r = await A.send(pcmA, false); alone.push(r.ms); same(r, texts.a); }
  out.aloneMs = median(alone);

  // Both sides end a sentence in the same instant.
  const first = [];
  const second = [];
  for (let i = 0; i < 3; i++) {
    const [x, y] = await Promise.all([A.send(pcmA, false), B.send(pcmB, false)]);
    first.push(Math.min(x.ms, y.ms));
    second.push(Math.max(x.ms, y.ms));
    same(x, texts.a);
    same(y, texts.b);
  }
  out.togetherFirstMs = median(first);
  out.togetherSecondMs = median(second);

  // One side ends a sentence just after the other side's interim pass started.
  const behind = [];
  for (let i = 0; i < 3; i++) {
    const interim = B.send(pcmB, true);
    await sleep(60);
    const r = await A.send(pcmA, false);
    behind.push(r.ms);
    same(r, texts.a);
    await interim;
  }
  out.behindInterimMs = median(behind);

  // Live: the clip arrives at speaking speed. On each tick the channel sends
  // everything said so far as an interim pass, one in flight at a time, then
  // the whole sentence when speech ends. The tick and the minimum audio are
  // the app's own for these models (resolveStreamingProfile in LocalWhisperSTT).
  const tickMs = /nano/i.test(modelId) ? 750 : 1500;
  const minAudioMs = /nano/i.test(modelId) ? 500 : 800;
  const speak = async (channel, pcm) => {
    const began = performance.now();
    const lengthMs = pcm.length / 16;
    let inFlight = false;
    let interims = 0;
    const timer = setInterval(() => {
      const saidMs = Math.min(lengthMs, performance.now() - began);
      if (inFlight || saidMs < minAudioMs || saidMs >= lengthMs) return;
      inFlight = true;
      channel.send(pcm.subarray(0, Math.round(saidMs * 16)), true).then((msg) => {
        inFlight = false;
        if (!msg.skipped && msg.type === 'partial') interims++;
      });
    }, tickMs);
    await sleep(lengthMs);
    clearInterval(timer);
    const final = await channel.send(pcm, false);
    return { finalMs: final.ms, interims, text: final.text };
  };
  const liveOne = await speak(A, pcmA);
  same(liveOne, texts.a);
  out.liveOneFinalMs = liveOne.finalMs;
  out.liveOneInterims = liveOne.interims;
  await sleep(500);
  const [liveA, liveB] = await Promise.all([speak(A, pcmA), speak(B, pcmB)]);
  same(liveA, texts.a);
  same(liveB, texts.b);
  out.liveBothSlowerMs = Math.max(liveA.finalMs, liveB.finalMs);
  out.liveBothFasterMs = Math.min(liveA.finalMs, liveB.finalMs);
  out.liveBothInterims = (liveA.interims + liveB.interims) / 2;

  const memory = memoryMb();
  out.peakMb = memory.peak;
  out.memoryMetric = memory.metric;
  out.texts = texts;
  out.load = os.loadavg()[0];

  // Asked to exit, never terminated: the app does the same (onnxWorkerShutdown.ts).
  await Promise.all(workers.map((worker) => new Promise((resolve) => {
    worker.once('exit', resolve);
    worker.postMessage({ type: 'shutdown' });
    setTimeout(resolve, 5000).unref();
  })));
  console.log('RESULT ' + JSON.stringify(out));
  process.exit(0);
}

// ── The comparison ──────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(workerFile)) {
    console.error(`${workerFile} is missing. Run: npm run build:electron`);
    process.exit(1);
  }
  const files = await import(pathToFileURL(path.join(distDir, 'audio', 'whisper', 'cohere', 'modelFiles.js')).href);
  const modelId = { nano: files.COHERE_TRANSCRIBE_2_NANO_ID, '2b': files.COHERE_TRANSCRIBE_2_ID }[String(opts.model).toLowerCase()] ?? opts.model;
  const modelDir = path.join(opts.modelsDir, ...modelId.split('/'));
  if (!files.isCohereModelCached(modelDir, modelId)) {
    console.error(`${modelId} is not complete at ${modelDir}.\nDownload it in the app (Settings, Audio), or pass --models-dir <folder that holds it>.`);
    process.exit(1);
  }

  const cores = os.cpus();
  console.log(`${modelId}`);
  console.log(`${os.platform()} ${os.arch()}, ${cores.length} logical cores (${cores[0]?.model?.trim() ?? 'unknown'}), ${Math.round(os.totalmem() / 1073741824)} GB memory`);
  if (process.platform === 'win32') console.log('Windows reports no load average: close other heavy programs, this script cannot tell that the machine is busy.');
  console.log(`clips: ${opts.clipA ?? 'built-in, about 10 s'} (${opts.langA}) and ${opts.clipB ?? 'built-in, about 8 s'} (${opts.langB}); ${opts.rounds} round${opts.rounds === 1 ? '' : 's'}\n`);

  const results = { two: [], shared: [] };
  for (let round = 0; round < opts.rounds; round++) {
    for (const mode of round % 2 === 0 ? ['two', 'shared'] : ['shared', 'two']) {
      const job = JSON.stringify({ mode, modelId, modelsDir: opts.modelsDir, clipA: opts.clipA, clipB: opts.clipB, langA: opts.langA, langB: opts.langB });
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--measure', job], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const line = (child.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
      if (!line) {
        console.error(`round ${round + 1} (${mode}) failed:\n${(child.stdout ?? '').slice(-2000)}\n${(child.stderr ?? '').slice(-2000)}`);
        process.exit(1);
      }
      const r = JSON.parse(line.slice(7));
      results[mode].push(r);
      const loadNote = process.platform === 'win32' ? '' : `, load ${r.load.toFixed(1)}`;
      console.log(`round ${round + 1} ${mode === 'two' ? 'a worker per channel' : 'one shared worker   '}: one speaker ${Math.round(r.liveOneFinalMs)} ms, both speaking ${Math.round(r.liveBothSlowerMs)} ms, memory ${r.loadedMb} MB${loadNote}`);
    }
  }

  const cell = (rows, pick, unit) => {
    const values = rows.map(pick);
    const lo = Math.round(Math.min(...values));
    const hi = Math.round(Math.max(...values));
    return `${String(Math.round(median(values))).padStart(6)} ${unit} (${lo} to ${hi})`.padEnd(28);
  };
  const row = (label, pick, unit = 'ms') => console.log(`${label.padEnd(46)}${cell(results.two, pick, unit)}${cell(results.shared, pick, unit)}`);
  const metric = results.two[0].memoryMetric;
  console.log(`\nmedian (lowest to highest) of ${opts.rounds} round${opts.rounds === 1 ? '' : 's'}`);
  console.log(`${''.padEnd(46)}${'a worker per channel'.padEnd(28)}one shared worker`);
  row(`memory, both channels loaded (${metric})`, (r) => r.loadedMb, 'MB');
  row(`memory, peak (${metric})`, (r) => r.peakMb, 'MB');
  row('both channels ready', (r) => r.readyMs);
  row('one side speaks: final', (r) => r.aloneMs);
  row('both end a sentence together: first result', (r) => r.togetherFirstMs);
  row('both end a sentence together: second result', (r) => r.togetherSecondMs);
  row("a sentence ends during the other's interim", (r) => r.behindInterimMs);
  row('live, one side: final after speech ends', (r) => r.liveOneFinalMs);
  row('live, one side: interim updates', (r) => r.liveOneInterims, '  ');
  row('live, both speaking: slower final', (r) => r.liveBothSlowerMs);
  row('live, both speaking: faster final', (r) => r.liveBothFasterMs);
  row('live, both speaking: interim updates each', (r) => r.liveBothInterims, '  ');
  const all = results.two.concat(results.shared);
  const identical = all.every((r) => !r.texts.changed && r.texts.a === all[0].texts.a && r.texts.b === all[0].texts.b);
  const heard = Boolean(all[0].texts.a && all[0].texts.b);
  console.log(`\nsame transcripts in every run and arrangement: ${identical ? 'yes' : 'NO'}`);
  console.log(`  channel A: ${all[0].texts.a}\n  channel B: ${all[0].texts.b}`);
  if (!heard) console.log('A channel came back with no text: these timings are of a pass that transcribed nothing. Check the clip and its language.');
  if (!identical || !heard) process.exitCode = 1;
}

if (process.argv[2] === '--measure') await measure(JSON.parse(process.argv[3]));
else await main();
