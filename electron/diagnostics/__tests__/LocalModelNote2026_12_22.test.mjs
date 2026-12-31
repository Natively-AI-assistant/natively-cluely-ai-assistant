// 2026-12-22: which local models a run carried. Every local-model worker is
// registered with its kind (utils/onnxWorkerShutdown.ts trackOnnxWorker); the
// set goes to the crash notes, the freeze watch and the lifecycle marker, and
// a run that died reports it (app_run_ended local_stt / local_rag /
// local_router / local_other, rss_mb, app_mb).
//
// Run: node scripts/build-electron.js && node --test electron/diagnostics/__tests__/LocalModelNote2026_12_22.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { summarizeRunEnd } from '../../../src/lib/funnel/runEnd.mjs';
import { checkFunnelProps } from '../../../src/lib/funnel/funnelCatalog.mjs';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const SD = require(path.join(repoRoot, 'dist-electron/electron/utils/onnxWorkerShutdown.js'));

class FakeWorker extends EventEmitter {
  postMessage() {}
}

test('the registry knows what each live worker runs, and says when that changes', () => {
  const heard = [];
  const off = SD.onLocalModelsChanged((kinds) => heard.push(kinds));
  const before = SD.liveLocalModelKinds();
  const stt = SD.trackOnnxWorker(new FakeWorker(), 'stt_whisper');
  const embed = SD.trackOnnxWorker(new FakeWorker(), 'embed');
  const unlabelled = SD.trackOnnxWorker(new FakeWorker());
  assert.deepEqual(SD.liveLocalModelKinds(), [...new Set([...before, 'embed', 'other', 'stt_whisper'])].sort());
  stt.emit('exit', 0);
  assert.ok(!SD.liveLocalModelKinds().includes('stt_whisper'));
  embed.emit('exit', 0);
  unlabelled.emit('exit', 0);
  assert.deepEqual(SD.liveLocalModelKinds(), before);
  assert.equal(heard.length, 6, 'three starts, three exits');
  assert.deepEqual(heard.at(-1), before);
  off();
  SD.trackOnnxWorker(new FakeWorker(), 'router').emit('exit', 0);
  assert.equal(heard.length, 6, 'unsubscribed');
});

test('a listener that throws never breaks a worker start', () => {
  const off = SD.onLocalModelsChanged(() => { throw new Error('x'); });
  const w = SD.trackOnnxWorker(new FakeWorker(), 'rerank');
  assert.ok(SD.liveLocalModelKinds().includes('rerank'));
  w.emit('exit', 0);
  off();
});

test('every app worker is labelled where it is started', () => {
  const sites = {
    'electron/llm/routing/RouterModel.ts': "'router'",
    'electron/rag/LocalReranker.ts': "'rerank'",
    'electron/audio/LocalWhisperSTT.ts': "'stt_whisper'",
    'electron/audio/whisper/modelPreloader.ts': "'stt_preload'",
    'electron/audio/whisper/nemotron/sharedWorkerRegistry.ts': "'stt_nemotron'",
    'electron/rag/providers/LocalEmbeddingProvider.ts': "'embed'",
    'electron/services/LocalModelDownloadService.ts': "'model_check'",
  };
  for (const [rel, kind] of Object.entries(sites)) {
    const calls = [...read(rel).matchAll(/trackOnnxWorker\(([^;]*)\);?/g)].map((m) => m[0]);
    assert.ok(calls.length > 0, rel);
    for (const c of calls) assert.ok(c.includes(kind), `${rel}: ${c}`);
  }
});

const START = '2026-12-22T09:00:00.000Z';
const marker = (o = {}) => ({ pid: 501, startedAt: START, lastEvent: 'app-start', lastEventAt: START, quitReason: null, version: '3.3.3', ...o });

test('a run that died says which models it carried, grouped, and its memory', () => {
  const r = summarizeRunEnd(marker({ models: ['stt_nemotron', 'embed', 'decider'], rssMb: 912, appMb: 3411 }), '3.3.3');
  assert.equal(r.props.local_stt, true);
  assert.equal(r.props.local_rag, true);
  assert.equal(r.props.local_router, false);
  assert.equal(r.props.local_other, true);
  assert.equal(r.props.rss_mb, 912);
  assert.equal(r.props.app_mb, 3411);
  assert.deepEqual(checkFunnelProps('app_run_ended', r.props), { ok: true, props: r.props });
  const none = summarizeRunEnd(marker({ models: [] }), '3.3.3').props;
  assert.deepEqual([none.local_stt, none.local_rag, none.local_router, none.local_other], [false, false, false, false]);
  const unknownKind = summarizeRunEnd(marker({ models: ['something_new'] }), '3.3.3').props;
  assert.equal(unknownKind.local_other, true);
});

test('a marker from before 2026-12-22 says nothing about models or memory', () => {
  const p = summarizeRunEnd(marker(), '3.3.3').props;
  for (const k of ['local_stt', 'local_rag', 'local_router', 'local_other', 'rss_mb', 'app_mb', 'frozen', 'freeze_sec']) assert.equal(p[k], undefined, k);
});

test('the app and server funnel catalogues list the new props alike', () => {
  const app = read('src/lib/funnel/funnelCatalog.mjs');
  for (const prop of ['local_stt', 'local_rag', 'local_router', 'local_other', 'rss_mb', 'app_mb', 'frozen', 'freeze_sec']) {
    assert.match(app, new RegExp(`\\n    ${prop}: (BOOL|INT),`), prop);
  }
});

test('wiring: model changes reach the diagnostic state and the lifecycle marker; memory is noted at the heartbeat', () => {
  const main = read('electron/main.ts');
  assert.match(main, /onLocalModelsChanged\(\(models, modelIds\) => \{\n\s+updateDiagnosticState\(\{ models, modelIds \}\);\n\s+try \{ require\('\.\/utils\/lifecycleTracker'\)\.LifecycleTracker\.getInstance\(\)\.noteModels\(models, modelIds\); \}/);
  const tracker = read('electron/utils/lifecycleTracker.ts');
  assert.match(tracker, /noteModels\(models: string\[\], ids: string\[\] = \[\]\): void \{/);
  assert.match(tracker, /this\.noteMemory\(\);\n\s+try \{ this\.writeMarker\(\); \}/);
});
