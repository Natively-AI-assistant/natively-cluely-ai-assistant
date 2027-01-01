// electron/services/__tests__/OllamaOwnProcess2026_12_24.test.mjs
//
// Review 2026-12-24: the `ollama serve` this app starts must be the one it stops.
//   - Picking another Ollama model found it running and disowned it, so it kept
//     running after the app was quit.
//   - A second ask while it was still starting started a second one; that one
//     failed on the port, and its exit made the app forget the first.
//   - Its exit during a wanted restart counted as a failed start and put the new
//     start on hold.
// `ollama` is never started: every spawn is a harmless node process, on macOS and
// Windows alike.

import { test, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import cp from 'node:child_process';
import Module, { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { isReady: () => true, getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } };
  return originalLoad.call(this, request, ...rest);
};
const realSpawn = cp.spawn;
const started = [];
cp.spawn = (file, args, options) => {
  if (!(args || []).includes('serve')) return realSpawn(file, args, options);
  const child = realSpawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...options, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  started.push(child);
  return child;
};
syncBuiltinESMExports();
const { OllamaManager } = require(path.join(repoRoot, 'dist-electron/electron/services/OllamaManager.js'));
const manager = OllamaManager.getInstance();
let answering = false;
manager.checkIsRunning = async () => answering;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (pid) => {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
};
const ask = (reason, selectedModel) => manager.ensureRunning({ reason, selectedModel });
afterEach(() => {
  for (const c of started.splice(0)) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  manager.__resetForTests();
  answering = false;
});
after(() => { cp.spawn = realSpawn; Module._load = originalLoad; });

test('asked for again while it runs, the Ollama this app started is still stopped on quit', async () => {
  await ask('startup-selected', 'qwen');
  const { pid } = started[0];
  answering = true;
  const status = await ask('selected-model', 'llama3');
  assert.equal(status.health, 'ready');
  assert.equal(manager.getIsAppManaged(), true, 'it was disowned here');
  manager.stop();
  assert.ok(await gone(pid), 'still running after the quit');
});

test('an Ollama the user runs is not ours and is left alone', async () => {
  answering = true;
  await ask('selected-model', 'llama3');
  assert.equal(manager.getIsAppManaged(), false);
  assert.equal(started.length, 0);
});

test('asked for again while it is still starting: one process, still ours', async () => {
  await ask('startup-selected', 'qwen');
  const second = await ask('selected-model', 'llama3');
  assert.equal(started.length, 1);
  assert.equal(second.health, 'degraded', 'still waiting for it');
  assert.equal(manager.getIsAppManaged(), true);
});

test('a wanted restart: its exit is no failure, and a new one starts', async () => {
  await ask('startup-selected', 'qwen');
  const first = started[0];
  const closed = new Promise((r) => first.once('close', r));
  first.kill('SIGKILL');               // stopOllamaPid, for the one on the port
  manager.forgetFailedStart(first.pid);
  await closed;
  await new Promise((r) => setImmediate(r));
  assert.notEqual(manager.getLastStatus()?.health, 'unavailable');
  const status = await ask('user-action', 'qwen');
  assert.equal(started.length, 2, 'the restart was put on hold');
  assert.equal(status.health, 'degraded');
  assert.equal(manager.getIsAppManaged(), true);
});

test('a restart also ends one of ours that never got the port', async () => {
  await ask('startup-selected', 'qwen');
  const { pid } = started[0];
  manager.endOwnProcess();
  await ask('user-action', 'qwen');
  assert.equal(started.length, 2);
  assert.ok(await gone(pid), 'two were left running');
});

test('one that dies by itself is still reported, and the next try waits', async () => {
  await ask('startup-selected', 'qwen');
  const closed = new Promise((r) => started[0].once('close', r));
  started[0].kill('SIGKILL');
  await closed;
  await new Promise((r) => setImmediate(r));
  assert.equal(manager.getLastStatus()?.health, 'unavailable');
  assert.equal(manager.getIsAppManaged(), false);
  assert.equal((await ask('user-action', 'qwen')).health, 'missing_optional_dependency');
  assert.equal(started.length, 1);
});
