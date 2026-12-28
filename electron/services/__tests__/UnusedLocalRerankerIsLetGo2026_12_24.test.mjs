// A local reranker that is not used is not kept in memory.
//
// A model from the list (llama.cpp, 410-484 MB) stayed loaded until quit after a
// switch to a hosted reranker, and the built-in one (50-90 MB) was loaded at every
// mode switch although a hosted or another local model had taken its place.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import workers from 'node:worker_threads';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const compiled = (file) => require(path.join(root, 'dist-electron/electron', file));

// The model threads, counted instead of started.
const started = []; const ended = []; const threads = [];
const RealWorker = workers.Worker;
workers.Worker = class {
  constructor(file) { this.file = path.basename(String(file)); this.on1 = new Map(); started.push(this.file); threads.push(this); }
  on(name, fn) { this.on1.set(name, [...(this.on1.get(name) ?? []), fn]); return this; }
  once(name, fn) { return this.on(name, fn); }
  off() { return this; }
  removeListener() { return this; }
  emit(name, ...args) { for (const fn of this.on1.get(name) ?? []) fn(...args); }
  postMessage(message) {
    setImmediate(() => {
      this.emit('message', { type: message.type === 'dispose' ? 'disposed' : 'loaded', requestId: message.requestId, results: [] });
      if (message.type === 'dispose') { ended.push(this.file); this.emit('exit', 0); }
    });
  }
  unref() {} ref() {}
  async terminate() { return 0; }
};
process.once('exit', () => { workers.Worker = RealWorker; });

const { RerankerRegistry, getRerankerRegistry, resetRerankerRegistry } = compiled('services/reranking/RerankerRegistry.js');
const { isBuiltInRerankerUsed } = compiled('services/reranking/rerankerConfig.js');
const settle = () => new Promise((done) => setTimeout(done, 150));

const settings = {};
globalThis.__nativelySettingsManagerV1__ = { get: (key) => settings[key], set: (key, value) => { settings[key] = value; return true; } };
process.env.OPENROUTER_API_KEY = 'made-up-for-this-test';
process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '16'; // whatever this machine has free
const HOSTED = { provider: 'openrouter', openrouterModel: 'cohere/rerank-v3.5' };
beforeEach(() => { started.length = 0; ended.length = 0; settings.reranker = undefined; resetRerankerRegistry(); });

const port = { rerank: async () => null };
const registry = (options) => { const let_go = []; return { let_go, made: new RerankerRegistry({ isEnabled: () => true, source: null, releaseLocalGguf: () => let_go.push('list'), releaseBuiltIn: () => let_go.push('built-in'), ...options }) }; };

test('whatever takes the seam lets go of what it replaces, and of nothing it needs', () => {
  const hosted = registry({ hostedPort: () => port });
  assert.ok(hosted.made.resolvePort());
  assert.deepEqual(hosted.let_go, ['list', 'built-in']);

  const withFallback = registry({ hostedPort: () => port, hostedFallbackPort: () => port });
  withFallback.made.resolvePort();
  assert.deepEqual(withFallback.let_go, ['list'], 'the built-in one is its fallback');

  const extension = registry({ source: { list: () => [{ id: 'x', enabled: true, manifest: { type: 'reranker' } }], running: () => [], load: async () => {}, rerank: async () => null } });
  extension.made.resolvePort();
  assert.deepEqual(extension.let_go, ['list'], 'the built-in one takes over when an extension fails');

  const local = registry({ localGgufPort: () => port });
  assert.equal(local.made.resolvePort(), port);
  assert.deepEqual(local.let_go, [], 'the model from the list is in use');
  const none = registry({});
  assert.equal(none.made.resolvePort(), null);
  assert.deepEqual(none.let_go, [], 'the built-in one is in use');
});

test('the built-in model is loaded ahead only when something asks it', () => {
  assert.equal(isBuiltInRerankerUsed(), true, 'nothing chosen');
  settings.reranker = HOSTED;
  assert.equal(isBuiltInRerankerUsed(), false, 'a hosted one is in use');
  settings.reranker = { ...HOSTED, fallbackToLocal: true };
  assert.equal(isBuiltInRerankerUsed(), true, 'the user asked for it as the fallback');
  settings.reranker = { ...HOSTED, openrouterModel: undefined };
  assert.equal(isBuiltInRerankerUsed(), true, 'a hosted one that cannot run does not count');
  settings.reranker = { provider: 'local' };
  assert.equal(isBuiltInRerankerUsed(), true);
});

test('through the real modules: a mode switch loads nothing for a hosted reranker, and a loaded one ends', async () => {
  const { ModesManager } = compiled('services/ModesManager.js');
  // Large enough to be searched: a small one is read whole, and loads no model at all (2026-12-29).
  const file = { id: 'f', modeId: 'm', fileName: 'f.txt', content: 'The harbour opens at nine. '.repeat(8000), createdAt: '' };
  const manager = Object.create(ModesManager.prototype);
  Object.assign(manager, { getReferenceFiles: () => [file], reportReferenceIndexStatus() {}, modeContextRetriever: { getReferenceFileIndexStatus: () => ({ status: 'ready' }), referenceFileNeedsReindex: () => false } });

  settings.reranker = HOSTED;
  await manager.prewarmModeReferenceIndex('m'); await settle();
  assert.deepEqual(started, [], 'the built-in model is not loaded for nothing');

  settings.reranker = undefined;
  await manager.prewarmModeReferenceIndex('m'); await settle();
  assert.deepEqual(started, ['localRerankerWorker.js'], 'and is when it is the one in use');
  threads.at(-1).emit('exit', 0); // one model at a time: make room for the next

  // The registry's own wiring: the built-in model it has loaded ends, and so does the list's.
  const own = compiled('services/reranking/RerankerRegistry.js');
  started.length = 0;
  void own.getRerankerRegistry().options.builtInPort().rerank('q', ['p']); await settle();
  assert.deepEqual(started, ['localRerankerWorker.js']);
  let disposed = 0;
  const { setProcessSingleton, peekProcessSingleton } = compiled('services/extensions/singleton.js');
  const KEY = 'natively.reranker.ggufPort';
  setProcessSingleton(KEY, { id: 'any', port: { rerank: async () => null, dispose: async () => { disposed++; } } });
  settings.reranker = { ...HOSTED, localModelId: 'any' };
  assert.ok(getRerankerRegistry().resolvePort(), 'the hosted one is in use');
  assert.equal(disposed, 1);
  await settle();
  assert.deepEqual(ended, ['localRerankerWorker.js'], 'its thread is asked to stop');
  assert.ok(!peekProcessSingleton(KEY));
});
