// What TinyASR costs on this computer, through the real speech worker. Works on macOS and Windows.
//
//   npm run build:native && npm run build:electron
//   node scripts/bench-tinyasr.mjs                                  English pack, the clip in the repository
//   node scripts/bench-tinyasr.mjs --pack ja --lang ja --clips DIR  another pack, DIR/ja/<n>.wav
//
// Plays speech at normal speed on two channels at once, with the live passes
// LocalWhisperSTT makes, and downloads the pack first if it is not there (about
// 40 MB, from Hugging Face). Clips are 16 kHz mono wav, 16-bit or float. With
// DIR/<lang>/refs.json ({"1": "what is said in 1.wav"}) it also counts wrong words.
//
// --models DIR   where the packs are kept (default: a folder in the temp directory)
// --seconds N    how long to play (default 30)
//
// Electron is not needed: the worker runs as a thread
// of this process, so the memory shown includes Node itself. Close other apps;
// on a laptop, note whether it is plugged in.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = (...p) => path.join(root, 'dist-electron', 'electron', 'audio', ...p);
const { values: args } = parseArgs({ options: {
  pack: { type: 'string', default: 'en-ru-uk' }, lang: { type: 'string', default: 'en' }, clips: { type: 'string' },
  models: { type: 'string', default: path.join(os.tmpdir(), 'natively-tinyasr-bench') }, seconds: { type: 'string', default: '30' },
} });
const modelId = `TelegramMessenger/TinyASR/${args.pack}`;

const load = Module._load;
Module._load = function (request) {
  if (request === 'electron') return { app: Object.assign(new EventEmitter(), { getPath: () => args.models, isReady: () => true }) };
  return load.apply(this, arguments);
};
const { LocalWhisperSTT } = await import(pathToFileURL(dist('LocalWhisperSTT.js')).href);
const { tinyAsrPack } = await import(pathToFileURL(dist('whisper', 'tinyasr', 'packs.js')).href);
if (!tinyAsrPack(modelId)) throw new Error(`No pack ${args.pack}; see electron/audio/whisper/tinyasr/packs.ts`);
const profile = LocalWhisperSTT.resolveStreamingProfile(modelId);

function readWav(file) {
  const b = fs.readFileSync(file);
  let at = 12, float = false;
  while (b.toString('ascii', at, at + 4) !== 'data') {
    if (b.toString('ascii', at, at + 4) === 'fmt ') float = b.readUInt16LE(at + 8) === 3;
    at += 8 + b.readUInt32LE(at + 4);
  }
  const bytes = Math.min(b.readUInt32LE(at + 4), b.length - at - 8), width = float ? 4 : 2;
  return Float32Array.from({ length: Math.floor(bytes / width) }, (_, i) => (float ? b.readFloatLE(at + 8 + i * 4) : b.readInt16LE(at + 8 + i * 2) / 32768));
}
const folder = args.clips && path.join(args.clips, args.lang);
const files = folder ? fs.readdirSync(folder).filter((f) => f.endsWith('.wav')).sort() : ['auto-detect-en.wav'];
const clips = files.map((f) => ({ name: path.parse(f).name, audio: readWav(folder ? path.join(folder, f) : path.join(root, 'electron', 'audio', 'whisper', '__tests__', 'fixtures', f)).slice(0, 16000 * 14) }));
const refs = folder && fs.existsSync(path.join(folder, 'refs.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'refs.json'), 'utf8')) : {};

/** [wrong, all] words; characters for languages written without spaces. */
function wrongWords(said, heard) {
  const units = (s) => {
    const t = s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ');
    return ['zh', 'ja', 'ko', 'th'].includes(args.lang) ? [...t.replace(/\s+/g, '')] : t.split(/\s+/).filter(Boolean);
  };
  const a = units(said), b = units(heard);
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  a.forEach((x, i) => {
    const next = [i + 1];
    b.forEach((y, j) => next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (x === y ? 0 : 1))));
    row = next;
  });
  return [row[b.length], a.length];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mb = () => Math.round(process.memoryUsage().rss / 1048576);
const middle = (list) => Math.round([...list].sort((x, y) => x - y)[list.length >> 1] ?? NaN);
const waiting = new Map();
let ready = 0, tasks = 0, peak = 0;

const before = mb();
const worker = new Worker(dist('whisper', 'whisperWorker.js'), { stdout: true });
const spawned = performance.now();
let loadedFrom = spawned;
worker.on('message', (m) => {
  if (m.type === 'progress') loadedFrom = performance.now(); // a download: do not count it as loading
  else if (m.type === 'ready') ready++;
  else if (m.taskId) waiting.get(m.taskId)?.(m);
  else if (m.type === 'error') { console.error(m.message); process.exit(1); }
});
for (const channelId of ['mic', 'system']) worker.postMessage({ type: 'init', modelId, cacheDir: args.models, sessionLayout: 'tinyasr', dtype: 'fp32', channelId });
while (ready < 2) await sleep(5);
const loadMs = Math.round(performance.now() - loadedFrom);

const send = (channelId, audio, streaming, from = 0) => new Promise((resolve) => {
  const taskId = `${streaming ? 's' : 't'}${tasks++}`;
  waiting.set(taskId, (m) => { waiting.delete(taskId); if (m.type === 'error') console.error(m.message); resolve(m); });
  worker.postMessage({ type: 'transcribe', taskId, audio: audio.slice(), language: args.lang, streaming, channelId, from });
});
const passes = [], firsts = [], finals = [], wrong = [0, 0];
const stopAt = performance.now() + Number(args.seconds) * 1000;
async function talk(channelId, first) {
  for (let i = first; performance.now() < stopAt; i++) {
    const { name, audio } = clips[i % clips.length];
    const start = performance.now();
    const heardBy = () => Math.floor(((performance.now() - start) * 16) / 480) * 480;
    let read = 0, shown = false, last = '';
    await sleep(profile.minAudioMs);
    while (heardBy() < audio.length) {
      const m = await send(channelId, audio.subarray(read, heardBy()), true, read);
      read = m.heard ?? 0;
      passes.push(m.passMs);
      // With agreement on, text is shown once two passes begin alike.
      if (!shown && m.text && (profile.skipAgreement || (last && last.slice(0, 3) === m.text.slice(0, 3)))) { shown = true; firsts.push(performance.now() - start); }
      last = m.text;
      peak = Math.max(peak, mb());
      await sleep(LocalWhisperSTT.interimPauseMs(m.passMs, profile.intervalMs, shown));
    }
    const ended = performance.now();
    const { text } = await send(channelId, audio, false);
    finals.push(performance.now() - ended);
    if (refs[name]) wrongWords(refs[name], text).forEach((n, k) => { wrong[k] += n; });
    else if (i < clips.length) console.log(`  ${name}: ${text}`);
  }
}
const cpu = process.cpuUsage(), from = performance.now();
await Promise.all([talk('mic', 0), talk('system', 1)]);
const used = process.cpuUsage(cpu), wall = performance.now() - from;

console.log([
  `${os.cpus()[0].model.trim()} (${os.cpus().length} threads), ${process.platform}-${process.arch}, ${Math.round(os.totalmem() / 2 ** 30)} GB`,
  `${args.pack} in ${args.lang}, ${profile.skipAgreement ? 'live text streams' : 'live text reads again'}, two channels talking for ${Math.round(wall / 1000)} s`,
  `CPU                ${((used.user + used.system) / wall / 10).toFixed(1)}% of one core`,
  `loaded in          ${loadMs} ms`,
  `memory             ${before} MB before, ${peak} MB at most`,
  `live pass          ${passes.length} passes, middle ${middle(passes)} ms, longest ${Math.round(Math.max(...passes))} ms`,
  `first words after  ${middle(firsts)} ms (from the start of the clip, silence included)`,
  `final after speech ${middle(finals)} ms, longest ${Math.round(Math.max(...finals))} ms`,
  ...(wrong[1] ? [`words wrong        ${((100 * wrong[0]) / wrong[1]).toFixed(1)}% of ${wrong[1]}`] : []),
].join('\n'));
await worker.terminate();
process.exit(0);
