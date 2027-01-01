// Settings offers Apple Speech only where it can run (2026-12-26): three users
// on macOS 14 and 15 had it selected and got no transcript.
// Run: node --experimental-strip-types --test src/lib/audio/__tests__/appleSpeechSupport2026_12_26.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { macRunsAppleSpeech } from '../appleSpeechSupport.ts';

const read = (p) => fs.readFileSync(new URL(`../../../../${p}`, import.meta.url), 'utf8');

test('macOS 26 and later; an unknown version is not held back', () => {
  for (const v of ['macOS 13', 'macOS 14', 'macOS 15']) assert.equal(macRunsAppleSpeech(v), false, v);
  for (const v of ['macOS 26', 'macOS 27', null, undefined, '', 'unknown']) assert.equal(macRunsAppleSpeech(v), true, String(v));
});

test('the tile is for a Mac that can run it, or one that has it selected already', () => {
  const src = read('src/components/SettingsOverlay.tsx');
  assert.match(src, /\.\.\.\(isMac && \(appleSpeechRuns \|\| sttProvider === 'apple-speech'\) \? \[\{ id: 'apple-speech'/);
  assert.match(src, /appleSpeechRuns \? t\('Transcribes on this Mac\./);
});

test('the note for an older Mac is translated in every language', () => {
  const note = 'Apple Speech needs macOS 26 or later. Choose another speech provider.';
  assert.ok(read('src/components/SettingsOverlay.tsx').includes(`t('${note}')`));
  for (const l of ['es', 'pt', 'ja', 'ru', 'zh']) assert.ok(read(`src/i18n.${l}.generated.ts`).includes(`"${note}": "`), l);
});

test('the version Settings reads is the system\'s own number', () => {
  const src = read('electron/ipcHandlers.ts');
  const at = src.indexOf("safeHandle('get-os-version'");
  const handler = src.slice(at, src.indexOf("platform === 'win32'", at));
  assert.match(handler, /\.getSystemVersion\?\.\(\)/);
  assert.match(handler, /macOS \$\{version\.split\('\.'\)\[0\]/);
  assert.doesNotMatch(handler, /os\.release\(\)\.split/, 'worked out from the kernel, macOS 27 came out as 28');
});
