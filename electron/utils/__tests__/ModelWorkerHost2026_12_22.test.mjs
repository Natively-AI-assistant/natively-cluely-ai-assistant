// 2026-12-22 (Evin: "move models out"): local speech models run in their own
// Electron utility process, so a native fault in a model ends that process and
// not the app. utils/modelWorkerHost.ts gives the process the worker_threads
// Worker shape its callers use; utils/workerHostPort.ts is the worker's end.
// child_gone (diagnostics/crashReportsCore.mjs) says when a helper process crashed.
//
// The utility process facts these tests stand in for were measured on macOS with
// Electron 43 (messages before the child listens are dropped, a transfer list
// with an ArrayBuffer throws, kill() reports 0, a crash its signal, an uncaught
// exception code 1 with the stack on stderr). Both platforms share this code;
// the exit description has a branch per platform, tested with each one.
//
// Run: node scripts/build-electron.js && node --test electron/utils/__tests__/ModelWorkerHost2026_12_22.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { childGoneProps } from '../../diagnostics/crashReportsCore.mjs';
import { breakdownFromMetrics } from '../../services/telemetry/resourceCore.mjs';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const H = require(path.join(repoRoot, 'dist-electron/electron/utils/modelWorkerHost.js'));
const P = require(path.join(repoRoot, 'dist-electron/electron/utils/workerHostPort.js'));

/** What a fatal uncaught exception prints in a utility process (captured 2026-12-22, shortened). */
const UNCAUGHT_STDERR = [
  '/app/dist-electron/electron/audio/whisper/whisperWorker.js:9',
  "  const binding = require('../bin/onnxruntime_binding.node');",
  '                  ^',
  '',
  'Error: dlopen(/app/onnxruntime_binding.node, 0x0001): Symbol not found: __ZNSt3__18to_charsEPcS0_d',
  '    at Module._extensions..node (node:internal/modules/cjs/loader:1)',
  '',
  'Node.js v24.21.0',
  '',
].join('\n');

class FakeChild extends EventEmitter {
  constructor(script, options) {
    super();
    this.script = script;
    this.options = options;
    this.pid = 4242;
    this.posted = [];
    this.killed = 0;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
  }
  postMessage(message, ...rest) {
    // Electron: "Port at index 0 is not a valid port" for anything but MessagePorts.
    if (rest.length) throw new Error('Port at index 0 is not a valid port');
    this.posted.push(message);
  }
  kill() {
    this.killed++;
    setImmediate(() => this.exit(0)); // Electron reports 0 for its own kill()
    return true;
  }
  exit(code) {
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit('exit', code));
  }
}

class FakeThread extends EventEmitter {
  constructor(script, env) {
    super();
    this.script = script;
    this.env = env;
    this.posted = [];
  }
  postMessage(message, transfer) { this.posted.push({ message, transfer }); }
  terminate() { setImmediate(() => this.emit('exit', 1)); return Promise.resolve(1); }
}

function setup(extra = {}) {
  H.__resetModelWorkerHostForTests();
  const children = [];
  const threads = [];
  const logs = [];
  const w = H.spawnModelWorker('/app/whisperWorker.js', {
    ...H.SPEECH_WORKER,
    fork: (script, options) => { const c = new FakeChild(script, options); children.push(c); return c; },
    thread: (script, env) => { const t = new FakeThread(script, env); threads.push(t); return t; },
    log: (level, line) => logs.push([level, line]),
    platform: 'darwin',
    ...extra,
  });
  return { w, children, threads, logs };
}

const nextExit = (w) => new Promise((resolve) => w.once('exit', resolve));

test('messages wait for the hello and then go in order; the hello is not passed on; no transfer list reaches the process', () => {
  const { w, children } = setup();
  assert.equal(children.length, 1);
  const c = children[0];
  assert.equal(c.script, '/app/whisperWorker.js');
  assert.equal(c.options.serviceName, 'Natively Speech', 'the name child-process-gone reports');
  assert.equal(c.options.stdio, 'pipe', 'its output is read, for the app log');
  assert.equal(w.host, 'process');

  const heard = [];
  w.on('message', (m) => heard.push(m));
  const audio = new Float32Array([0.1, 0.2, 0.3]);
  w.postMessage({ type: 'init', modelId: 'm' });
  w.postMessage({ type: 'transcribe', audio }, [audio.buffer]);
  assert.deepEqual(c.posted, [], 'nothing before the hello: the process would drop it');

  c.emit('message', { type: 'hello' });
  assert.deepEqual(c.posted.map((m) => m.type), ['init', 'transcribe']);
  assert.equal(c.posted[1].audio, audio, 'the audio goes as data (Electron copies it), its buffer is not transferred');
  w.postMessage({ type: 'setLanguage' }, []);
  assert.equal(c.posted.length, 3);

  c.emit('message', { type: 'ready' });
  c.emit('message', { type: 'hello' }); // a second hello is just a message
  assert.deepEqual(heard, [{ type: 'ready' }, { type: 'hello' }]);
});

test('terminate() kills the process and reports 1 (worker_threads does); a shutdown message kills it too and reports 0', async () => {
  {
    const { w, children } = setup();
    const c = children[0];
    c.emit('message', { type: 'hello' });
    const exits = [];
    w.on('exit', (code) => exits.push(code));
    assert.equal(await w.terminate(), 1, 'Electron says 0 for its own kill(); a requested stop must not read as a clean exit');
    assert.deepEqual(exits, [1]);
    assert.equal(c.killed, 1);
    assert.equal(await w.terminate(), 1, 'again: already gone');
  }
  {
    // The worker's own process.exit(0) aborts in onnxruntime's teardown and writes
    // a crash dump every time (measured): the host ends the process instead.
    const { w, children } = setup();
    const c = children[0];
    c.emit('message', { type: 'hello' });
    const exit = nextExit(w);
    w.postMessage({ type: 'shutdown' });
    assert.equal(c.killed, 1, 'killed, not asked to run its exit');
    assert.equal(c.posted.length, 0, 'the shutdown message never reaches the process');
    assert.equal(await exit, 0, 'the clean stop the caller asked for');
  }
  {
    // A platform that reports a kill as non-zero (unmeasured on Windows): still the stop that was asked for.
    const { w, children } = setup({ platform: 'win32' });
    const c = children[0];
    c.kill = function () { this.killed++; setImmediate(() => this.exit(1)); return true; };
    c.emit('message', { type: 'hello' });
    const exit = nextExit(w);
    w.postMessage({ type: 'shutdown' });
    assert.equal(await exit, 0);
  }
  {
    // Before its hello: what waited is dropped, nothing falls back to a thread.
    const { w, children, threads } = setup();
    const c = children[0];
    w.postMessage({ type: 'init' });
    const exit = nextExit(w);
    w.postMessage({ type: 'shutdown' });
    assert.equal(await exit, 0);
    assert.equal(c.killed, 1);
    assert.equal(threads.length, 0);
    assert.equal(H.modelWorkerProcessBroken(), null);
  }
});

test('a native crash reports its code and no error event; the log names the signal', async () => {
  const { w, children, logs } = setup();
  const c = children[0];
  c.emit('message', { type: 'hello' });
  const errors = [];
  w.on('error', (e) => errors.push(e));
  const exit = nextExit(w);
  c.exit(11);
  assert.equal(await exit, 11, 'non-zero: LocalWhisperSTT stops the channel and says so');
  assert.deepEqual(errors, []);
  assert.ok(logs.some(([level, line]) => level === 'warn' && /Natively Speech process ended: code 11 \(SIGSEGV\)/.test(line)), JSON.stringify(logs));
});

test('an uncaught exception reaches error listeners as worker_threads would, then exit 1; with no listener it is only logged', async () => {
  {
    const { w, children } = setup();
    const c = children[0];
    c.emit('message', { type: 'hello' });
    const order = [];
    w.on('error', (e) => order.push(`error:${e.message}`));
    w.on('exit', (code) => order.push(`exit:${code}`));
    // The exit can come before the rest of stderr: the stack is waited for.
    c.emit('exit', 1);
    setTimeout(() => { c.stderr.write(UNCAUGHT_STDERR); c.stderr.end(); }, 20);
    await new Promise((resolve) => w.once('exit', resolve));
    assert.equal(order.length, 2, JSON.stringify(order));
    assert.match(order[0], /^error:Error: dlopen\(.*Symbol not found/, 'LocalWhisperSTT reads "Symbol not found" as an onnxruntime that cannot run on this Mac');
    assert.equal(order[1], 'exit:1');
  }
  {
    const { w, children, logs } = setup();
    const c = children[0];
    c.emit('message', { type: 'hello' });
    c.stderr.write(UNCAUGHT_STDERR);
    const exit = nextExit(w);
    c.exit(1);
    assert.equal(await exit, 1, 'no error listener: no throw in the main process');
    assert.ok(logs.some(([, line]) => line.includes('Symbol not found')));
  }
});

test('a process that ends before its hello is replaced by a thread with the same messages, and the run keeps to threads', async () => {
  const { w, children, threads, logs } = setup();
  const c = children[0];
  const heard = [];
  const exits = [];
  w.on('message', (m) => heard.push(m));
  w.on('exit', (code) => exits.push(code));
  w.postMessage({ type: 'init', modelId: 'm' });
  c.exit(1); // never said hello: blocked, or the script could not load
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(threads.length, 1, 'a worker thread took over');
  assert.equal(threads[0].script, '/app/whisperWorker.js');
  assert.deepEqual(threads[0].posted.map((p) => p.message.type), ['init'], 'with what the process never got');
  assert.equal(w.host, 'thread');
  assert.deepEqual(exits, [], 'the callers see no exit: their worker is still there');

  threads[0].emit('message', { type: 'ready' });
  assert.deepEqual(heard, [{ type: 'ready' }]);
  const audio = new Float32Array(4);
  w.postMessage({ type: 'transcribe', audio }, [audio.buffer]);
  assert.deepEqual(threads[0].posted.at(-1).transfer, [audio.buffer], 'a thread still takes the buffer without a copy');

  assert.match(H.modelWorkerProcessBroken(), /exited before it was ready \(code 1\)/);
  assert.ok(logs.some(([level, line]) => level === 'warn' && /worker threads for the rest of this run/.test(line)));

  const next = H.spawnModelWorker('/app/whisperWorker.js', {
    ...H.SPEECH_WORKER,
    fork: () => { throw new Error('must not try a process again this run'); },
    thread: (script) => { const t = new FakeThread(script); threads.push(t); return t; },
    log: () => {},
  });
  assert.equal(next, threads[1], 'the next speech worker of this run starts as a thread');

  threads[0].emit('exit', 0);
  assert.deepEqual(exits, [0], "the thread's exit reaches the callers");
  assert.equal(await w.terminate().catch(() => 'n/a'), 1, 'terminate() goes to the thread');
});

test('a process asked to stop before its hello is not replaced; one that cannot start falls back at once', async () => {
  {
    const { w, children, threads } = setup();
    const exit = nextExit(w);
    const code = await w.terminate();
    assert.equal(code, 1);
    assert.equal(await exit, 1);
    assert.equal(children[0].killed, 1);
    assert.equal(threads.length, 0);
    assert.equal(H.modelWorkerProcessBroken(), null, 'a stop we asked for says nothing about processes');
  }
  {
    H.__resetModelWorkerHostForTests();
    const threads = [];
    const logs = [];
    const w = H.spawnModelWorker('/app/whisperWorker.js', {
      ...H.SPEECH_WORKER,
      env: { HTTPS_PROXY: 'http://proxy:8080' },
      fork: () => { throw new Error('spawn EPERM'); },
      thread: (script, env) => { const t = new FakeThread(script, env); threads.push(t); return t; },
      log: (level, line) => logs.push([level, line]),
    });
    assert.equal(w, threads[0]);
    assert.deepEqual(threads[0].env, { HTTPS_PROXY: 'http://proxy:8080' }, 'the download worker keeps its proxy');
    assert.match(H.modelWorkerProcessBroken(), /could not be started \(spawn EPERM\)/);
  }
});

test('the process gets the environment it is given (the system proxy for downloads), or none', () => {
  const withEnv = setup({ env: { HTTPS_PROXY: 'http://proxy:8080' } });
  assert.deepEqual(withEnv.children[0].options.env, { HTTPS_PROXY: 'http://proxy:8080' });
  const without = setup();
  assert.equal('env' in without.children[0].options, false, 'no env option: the process inherits the app environment');
});

test("the process's output goes to the app log line by line, tagged; stderr as warnings", async () => {
  const { w, children, logs } = setup();
  const c = children[0];
  c.emit('message', { type: 'hello' });
  c.stdout.write('[WhisperWorker] Loading x\n[Whisper');
  c.stdout.write('Worker] ready\r\npartial');
  c.stderr.write('[WhisperWorker] Prompt tokenization failed: x\n');
  await new Promise((resolve) => setImmediate(resolve));
  const exit = nextExit(w);
  w.postMessage({ type: 'shutdown' });
  await exit;
  const lines = logs.filter(([, line]) => line.startsWith('[speech] '));
  assert.deepEqual(lines, [
    ['log', '[speech] [WhisperWorker] Loading x'],
    ['log', '[speech] [WhisperWorker] ready'],
    ['warn', '[speech] [WhisperWorker] Prompt tokenization failed: x'],
    ['log', '[speech] partial'],
  ]);
  assert.ok(logs.some(([, line]) => /whisperWorker\.js runs in its own process \(pid 4242\)/.test(line)), 'one line says where the model runs');
});

test('a message after the end is dropped, as worker_threads does', async () => {
  const { w, children } = setup();
  const c = children[0];
  c.emit('message', { type: 'hello' });
  const exit = nextExit(w);
  c.exit(6);
  assert.equal(await exit, 6);
  assert.doesNotThrow(() => w.postMessage({ type: 'transcribe' }));
  assert.equal(c.posted.length, 0);
});

test('where a worker runs: NATIVELY_MODEL_WORKER, whether a process can be started, and whether processes failed this run', () => {
  const choose = H.chooseModelWorkerHost;
  assert.equal(choose({}, true, null), 'process');
  assert.equal(choose({ NATIVELY_MODEL_WORKER: 'thread' }, true, null), 'thread');
  assert.equal(choose({ NATIVELY_MODEL_WORKER: ' Thread ' }, true, null), 'thread');
  assert.equal(choose({}, true, 'exited before it was ready'), 'thread');
  assert.equal(choose({ NATIVELY_MODEL_WORKER: 'process' }, true, 'exited before it was ready'), 'process', 'forced, for comparing the two');
  assert.equal(choose({}, false, null), 'thread', 'outside the Electron main process');
  assert.equal(choose({ NATIVELY_MODEL_WORKER: 'process' }, false, null), 'thread');
});

test('a process is forked only from the Electron main process, and only once the app is ready', () => {
  const calls = [];
  const utilityProcess = { fork(script, args, options) { calls.push({ self: this, script, args, options }); return 'child'; } };
  let ready = false;
  const electron = { utilityProcess, app: { isReady: () => ready } };
  assert.equal(H.forkFromElectron(electron), null, 'before ready Electron refuses to fork: a thread for that one');
  ready = true;
  const fork = H.forkFromElectron(electron);
  assert.equal(fork('/app/w.js', { serviceName: 'Natively Speech', stdio: 'pipe' }), 'child');
  assert.deepEqual(calls[0].args, []);
  assert.equal(calls[0].self, utilityProcess, 'called on utilityProcess');
  assert.equal(H.forkFromElectron('/path/to/electron'), null, 'the npm package (ELECTRON_RUN_AS_NODE, worker threads)');
  assert.equal(H.forkFromElectron({ app: { isReady: () => true } }), null, 'an Electron without utilityProcess');
  assert.equal(H.forkFromElectron(null), null);
});

test('outside the Electron main process (this test runner) a real worker thread is started', async () => {
  H.__resetModelWorkerHostForTests();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-worker-host-'));
  const script = path.join(dir, 'worker.js');
  fs.writeFileSync(script, "require('worker_threads').parentPort.postMessage({ type: 'up' });\n");
  try {
    const w = H.spawnModelWorker(script, { ...H.SPEECH_WORKER, log: () => {} });
    assert.ok(w instanceof Worker, 'no utilityProcess here: worker_threads, as before');
    const first = await new Promise((resolve, reject) => { w.once('message', resolve); w.once('error', reject); });
    assert.deepEqual(first, { type: 'up' });
    await w.terminate();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('exit codes are described per platform', () => {
  assert.equal(H.describeExitCode(11, 'darwin'), 'code 11 (SIGSEGV)');
  assert.equal(H.describeExitCode(6, 'darwin'), 'code 6 (SIGABRT)');
  assert.equal(H.describeExitCode(1, 'darwin'), 'code 1');
  assert.equal(H.describeExitCode(-1073741819, 'win32'), 'code 0xC0000005');
  assert.equal(H.describeExitCode(3221226505, 'win32'), 'code 0xC0000409');
  assert.equal(H.describeExitCode(11, 'win32'), 'code 11', 'no signals on Windows');
  assert.equal(H.describeExitCode(1, 'win32'), 'code 1');
});

test('the error an uncaught exception printed', () => {
  assert.equal(H.uncaughtErrorFrom('[WhisperWorker] Loading x\n'), null, 'no fatal trailer: nothing');
  assert.match(H.uncaughtErrorFrom(UNCAUGHT_STDERR).message, /^Error: dlopen\(.*Symbol not found/);
  assert.equal(
    H.uncaughtErrorFrom("x.js:1\nfoo()\n^\n\nRangeError [ERR_OUT_OF_RANGE]: bad\n    at x\n\nNode.js v24.21.0\n").message,
    'RangeError [ERR_OUT_OF_RANGE]: bad',
  );
  assert.match(H.uncaughtErrorFrom("x.js:1\nthrow 'x'\n^\nx\n\nNode.js v24.21.0\n").message, /uncaught exception in the worker/);
});

test("the worker's end: a thread port passes through, a utility port is unwrapped, the hello goes only to a utility host", () => {
  const threadSent = [];
  const threadListeners = [];
  const threadPort = { postMessage: (m, t) => threadSent.push([m, t]), on: (e, l) => threadListeners.push([e, l]) };
  const tp = P.hostPortFor(threadPort, {});
  assert.equal(tp.utility, false);
  const got = [];
  tp.on('message', (m) => got.push(m));
  threadListeners[0][1]({ type: 'init' });
  assert.deepEqual(got, [{ type: 'init' }]);
  const buf = new ArrayBuffer(8);
  tp.postMessage({ type: 'result' }, [buf]);
  assert.deepEqual(threadSent, [[{ type: 'result' }, [buf]]]);
  P.announceToHost(tp);
  assert.equal(threadSent.length, 1, 'a thread gets no hello');

  const utilitySent = [];
  const utilityListeners = [];
  const parentPort = { postMessage: (...args) => utilitySent.push(args), on: (e, l) => utilityListeners.push([e, l]) };
  const up = P.hostPortFor(null, { parentPort });
  assert.equal(up.utility, true);
  const got2 = [];
  up.on('message', (m) => got2.push(m));
  assert.equal(utilityListeners[0][0], 'message');
  utilityListeners[0][1]({ data: { type: 'transcribe' } });
  assert.deepEqual(got2, [{ type: 'transcribe' }], 'the value, not the { data } event');
  up.postMessage({ type: 'result' }, [new ArrayBuffer(8)]);
  assert.deepEqual(utilitySent, [[{ type: 'result' }]], 'no transfer list: it would throw');
  P.announceToHost(up);
  assert.deepEqual(utilitySent.at(-1), [{ type: 'hello' }]);

  assert.equal(P.hostPortFor(null, {}), null, 'neither: the worker refuses to run');
});

test('after a failure it reported, a thread exits with its code; a utility process is killed a moment later (its own exit aborts in onnxruntime)', () => {
  const calls = [];
  const proc = { pid: 77, exit: (c) => calls.push(['exit', c]), kill: (pid, sig) => calls.push(['kill', pid, sig]) };
  const timers = [];
  const later = (fn, ms) => timers.push([fn, ms]);
  P.endWorkerAfterFailure(P.hostPortFor({ postMessage() {}, on() {} }, {}), 1, proc, later);
  assert.deepEqual(calls, [['exit', 1]]);
  assert.equal(timers.length, 0);

  calls.length = 0;
  P.endWorkerAfterFailure(P.hostPortFor(null, { parentPort: { postMessage() {}, on() {} } }), 1, proc, later);
  assert.deepEqual(calls, [], 'not at once: its error message leaves first');
  assert.equal(timers[0][1], P.FAILURE_EXIT_DELAY_MS);
  timers[0][0]();
  assert.deepEqual(calls, [['kill', 77, 'SIGKILL']], 'no exit(): no teardown, no dump');

  const src = read('electron/audio/whisper/whisperWorker.ts');
  assert.match(src, /Parakeet Neural Engine helper stopped[\s\S]{0,300}endWorkerAfterFailure\(parentPort, 1\);/);
  assert.deepEqual(src.match(/^\s*process\.exit\(.*$/gm)?.map((l) => l.trim()), ['process.exit(0);'], 'the one process.exit left is the shutdown answer, which a utility process never receives');
});

test('an uncaught error in a utility process is written as Node writes it, then the process is killed; a thread keeps Node\'s behaviour', () => {
  const listeners = {};
  const written = [];
  const calls = [];
  const timers = [];
  const proc = {
    pid: 41, version: 'v24.21.0',
    stderr: { write: (t) => written.push(t) },
    on: (ev, fn) => { listeners[ev] = fn; },
    exit: (c) => calls.push(['exit', c]),
    kill: (pid, sig) => calls.push(['kill', pid, sig]),
  };
  const later = (fn, ms) => timers.push([fn, ms]);

  P.endOnUncaughtError(P.hostPortFor({ postMessage() {}, on() {} }, {}), proc, later);
  assert.deepEqual(Object.keys(listeners), [], 'a thread: no handlers, Node ends it as before');

  P.endOnUncaughtError(P.hostPortFor(null, { parentPort: { postMessage() {}, on() {} } }), proc, later);
  assert.deepEqual(Object.keys(listeners).sort(), ['uncaughtException', 'unhandledRejection']);
  listeners.uncaughtException(new TypeError('bad audio frame'));
  assert.equal(written.length, 1);
  assert.match(written[0], /^TypeError: bad audio frame\n/);
  assert.match(written[0], /\n\nNode\.js v24\.21\.0\n$/);
  assert.equal(H.uncaughtErrorFrom(written[0])?.message, 'TypeError: bad audio frame', 'the host reads it as the worker\'s error');
  assert.deepEqual(calls, [], 'no exit(): its teardown would abort');
  timers[0][0]();
  assert.deepEqual(calls, [['kill', 41, 'SIGKILL']]);

  listeners.unhandledRejection('late');
  assert.equal(written.length, 1, 'only the first failure is written');
  assert.equal(timers.length, 1);

  const src = read('electron/audio/whisper/whisperWorker.ts');
  assert.match(src, /const parentPort = hostPortFor\(threadPort, [^\n]+\n(?:\/\/[^\n]*\n)*endOnUncaughtError\(parentPort\);/, 'installed right after the port, before any model code runs');
});

test('the four speech worker spawns go through spawnModelWorker and stay registered', () => {
  const spawns = [
    ['electron/audio/LocalWhisperSTT.ts', "trackOnnxWorker(spawnModelWorker(workerPath, SPEECH_WORKER), 'stt_whisper')"],
    ['electron/audio/whisper/modelPreloader.ts', "trackOnnxWorker(spawnModelWorker(workerPath, SPEECH_WORKER), 'stt_preload')"],
    ['electron/audio/whisper/nemotron/sharedWorkerRegistry.ts', "trackOnnxWorker(spawnModelWorker(workerPath, SPEECH_WORKER), 'stt_nemotron')"],
    ['electron/services/LocalModelDownloadService.ts', "trackOnnxWorker(spawnModelWorker(resolveWhisperWorkerPath(), env ? { ...SPEECH_WORKER, env } : SPEECH_WORKER), 'model_check')"],
  ];
  for (const [rel, line] of spawns) {
    const src = read(rel);
    assert.ok(src.includes(line), `${rel}: ${line}`);
    assert.doesNotMatch(src, /new Worker\(\s*(workerPath|resolveWhisperWorkerPath\(\))/, `${rel} starts no speech worker thread itself`);
  }
});

test('the speech worker listens on either host, says hello last, and keeps speech text out of its log unless asked', () => {
  const src = read('electron/audio/whisper/whisperWorker.ts');
  assert.match(src, /const parentPort = hostPortFor\(threadPort, process as \{ parentPort\?: any \}\);/);
  assert.match(src.trimEnd(), /announceToHost\(parentPort\);$/, 'the hello is the last statement: every listener is attached by then');
  assert.equal(src.match(/JSON\.stringify\(text\.slice\(/g)?.length, 1, 'only speechForLog shows text');
  assert.match(src, /const LOG_SPEECH_TEXT = process\.env\.NATIVELY_STT_LOG_TEXT === '1';/);
  assert.equal(src.match(/speechForLog\(text, (80|60)\)/g)?.length, 4);
});

test('every helper this app starts for a model has a name of its own in both reports', () => {
  const allowed = JSON.parse(read('electron/services/telemetry/eventCatalogue.json')).events.find((e) => e.name === 'child_gone').fields.service.values;
  for (const { serviceName } of [H.SPEECH_WORKER, H.SEARCH_WORKER]) {
    const { service } = childGoneProps({ type: 'Utility', reason: 'crashed', exitCode: 6, name: serviceName }, null);
    assert.notEqual(service, 'other', serviceName);
    // A name the catalogue does not know is dropped on the way out: the search process's was, until 2026-12-30.
    assert.ok(allowed.includes(service), service);
    assert.equal(breakdownFromMetrics([{ type: 'Utility', name: serviceName, memory: { workingSetSize: 200 * 1024 } }]).other_mb, undefined, serviceName);
  }
});

test('child_gone: how long the helper lived and how long the app had run; not said when unknown', () => {
  const before = Date.now();
  setup();
  const at = H.helperStartedAt('Natively Speech');
  assert.ok(at >= before && at <= Date.now());
  assert.equal(H.helperStartedAt('Audio Service'), undefined);
  assert.equal(H.helperStartedAt(undefined), undefined);
  const gone = { type: 'Utility', reason: 'crashed', exitCode: -2147483645, name: 'Natively Speech' };
  const props = childGoneProps(gone, { meeting: false, childStartedAt: Date.now() - 400, runStartedAt: Date.now() - 65_000 });
  assert.ok(props.lived_sec >= 0.4 && props.lived_sec < 2, JSON.stringify(props));
  assert.ok(props.run_sec >= 65 && props.run_sec < 67, JSON.stringify(props));
  const unknown = childGoneProps(gone, { meeting: false, childStartedAt: undefined });
  assert.equal('lived_sec' in unknown || 'run_sec' in unknown, false);
});

test('child_gone: which helper crashed, why, its code; the speech process by name', () => {
  assert.deepEqual(
    childGoneProps({ type: 'Utility', reason: 'crashed', exitCode: 11, name: 'Natively Speech', serviceName: 'node.mojom.NodeService' }, { meeting: true }),
    { process: 'utility', reason: 'crashed', exit_code: 11, meeting: true, service: 'speech' },
  );
  assert.deepEqual(
    childGoneProps({ type: 'Utility', reason: 'oom', exitCode: -536870904, name: 'Natively Auto Answer' }, { meeting: false }),
    { process: 'utility', reason: 'oom', exit_code: -536870904, meeting: false, service: 'auto_answer' },
  );
  assert.deepEqual(childGoneProps({ type: 'GPU', reason: 'crashed', exitCode: -1073741819 }, null),
    { process: 'gpu', reason: 'crashed', exit_code: -1073741819, meeting: false });
  assert.deepEqual(childGoneProps({ type: 'Utility', reason: 'something-new', name: 'Some Service' }, null),
    { process: 'utility', reason: 'unknown', exit_code: 0, meeting: false, service: 'other' });
  assert.equal(childGoneProps({ type: 'Zygote', reason: 'crashed', exitCode: 1 }).process, 'other');
  assert.equal(childGoneProps(null), null);

  const catalogue = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'));
  const entries = Array.isArray(catalogue) ? catalogue : catalogue.events;
  const entry = entries.find((e) => e.name === 'child_gone');
  assert.ok(entry, 'child_gone is in the catalogue');
  const samples = [
    childGoneProps({ type: 'Utility', reason: 'launch-failed', exitCode: 1, name: 'Natively Speech' }, { meeting: true, childStartedAt: 1, runStartedAt: 1 }),
    childGoneProps({ type: 'GPU', reason: 'abnormal-exit', exitCode: 5 }, null),
    childGoneProps({ type: 'Utility', reason: 'integrity-failure', name: 'Network Service' }, null),
  ];
  for (const props of samples) {
    for (const [key, value] of Object.entries(props)) {
      const field = entry.fields[key];
      assert.ok(field, `child_gone.${key} is in the catalogue`);
      if (field.values) assert.ok(field.values.includes(value), `child_gone.${key}=${value} is a listed value`);
    }
  }
  assert.match(read('electron/services/telemetry/TelemetryService.ts'), /\| 'child_gone'/);

  const main = read('electron/main.ts');
  const at = main.indexOf("app.on('child-process-gone'");
  const handler = main.slice(at, main.indexOf('\n  });', at));
  assert.match(handler, /if \(appState\.isQuitting\?\.\(\)\) \{[\s\S]*?return;\s*\}/, 'nothing while quitting');
  assert.match(handler, /if \(isProcessCrashReason\(details\?\.reason\)\) \{[\s\S]*childGoneProps\(details, \{ \.\.\.getDiagnosticState\(\), lastEvents: lastEvents\(\), childStartedAt: require\('\.\/utils\/modelWorkerHost'\)\.helperStartedAt\(details\?\.name\), runStartedAt: RUN_STARTED_AT_MS \}\)[\s\S]*name: 'child_gone', status: 'error'[\s\S]*scheduleCrashScan\(20_000\);/);
});
