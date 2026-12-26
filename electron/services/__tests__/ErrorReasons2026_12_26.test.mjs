// Reports that said something failed and not why (3.3.3, 2026-12-26):
// ten update errors read only {error_type:'Error'}, on-device speech that could
// not start on nine PCs gave no reason, and neither did a text race in which
// every provider failed. The first and the last now carry the scrubbed message,
// the one free-text field events may have; on-device speech a fixed word. Groq quotes the account's organization id in
// its errors; that goes.
//
// Pure functions and source reads: the same on macOS and Windows.
// Run: npm run build:electron, then node --test on this file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorFields, scrubErrorMessage } from '../telemetry/scrubCore.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('an organization id is not sent; the limit it was quoted with is', () => {
  const said = scrubErrorMessage('413 Request too large for model `qwen/qwen3.8-27b` in organization `org_01abcdefghjkmnpqrstvwxyz00` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 8744');
  assert.ok(!said.includes('org_01'), said);
  assert.match(said, /organization `\[org\]`.*Limit 7000, Requested 8744/);
  assert.equal(scrubErrorMessage('an org_chart field is missing'), 'an org_chart field is missing');
});

test('an update error says what failed, without the user\'s folder', () => {
  const win = Object.assign(new Error("ENOENT: no such file or directory, open 'C:\\Users\\Ann Lee\\AppData\\Local\\natively-updater\\pending\\update-info.json'"), { code: 'ENOENT' });
  const f = errorFields(win);
  assert.equal(f.error_code, 'ENOENT');
  assert.match(f.error_message, /no such file or directory/);
  assert.ok(!/Ann|Lee/.test(f.error_message), f.error_message);
  assert.equal(errorFields(Object.assign(new Error('Cannot find latest.yml'), { statusCode: 404 })).http_status, 404);
  const src = read('electron/main.ts'); const at = src.indexOf("name: 'update_error'");
  assert.match(src.slice(at, at + 500), /error_message: said\.error_message/);
  assert.match(src.slice(at, at + 500), /said\.http_status/);
});

test('on-device speech that cannot start gives a fixed reason; the engine\'s words stay out, as before', () => {
  const src = read('electron/main.ts'); const at = src.indexOf("name: 'stt_error', provider");
  assert.match(src.slice(at, at + 700), /verdict\.kind === 'local_unavailable' && \(err as any\)\.reason \? \{ reason: \(err as any\)\.reason \} : \{\}/);
  // Every reason the two engines can give is one the catalogue lets through.
  const allowed = new Set(JSON.parse(read('electron/services/telemetry/eventCatalogue.json')).events.find((e) => e.name === 'stt_error').fields.reason.values);
  const words = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const kinds = words(read('electron/audio/whisper/loadFailure.ts').split('export type LocalModelLoadFailureKind =')[1].split(';')[0].replace(/\/\/.*/g, '')).map((k) => `load_${k}`);
  const own = words(read('electron/audio/LocalWhisperSTT.ts').match(/type LocalSttFailure = ([^;]+);/)[1]);
  const apple = words(read('electron/audio/AppleSpeechSTT.ts').match(/fail\(message: string, reason: ([^=]+) = /)[1]);
  assert.ok(kinds.length === 7 && own.length === 5 && apple.length === 2, JSON.stringify({ kinds, own, apple }));
  assert.deepEqual([...kinds, ...own, ...apple].filter((r) => !allowed.has(r)), []);
});

test('a race every provider lost says how the last one failed', () => {
  const src = read('electron/LLMHelper.ts'); const at = src.indexOf("stage: 'race_exhausted'");
  assert.match(src.slice(at, at + 200), /\.\.\.errorFields\(raceErr\)/);
});

test('the catalogue names the new fields', () => {
  const cat = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'));
  const fields = (name) => (Array.isArray(cat) ? cat : cat.events).find((e) => e.name === name).fields;
  for (const [event, names] of [['update_error', ['error_message', 'http_status']], ['stt_error', ['reason']], ['provider_error', ['error_type', 'error_message', 'http_status']]]) {
    for (const n of names) assert.ok(fields(event)[n], `${event}.${n}`);
  }
});
