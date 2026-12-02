// Without Pro, a Pro mode is switched off and a trial's end deletes the résumé
// and job description; the overlay now says so (2026-12-02, 3★ review
// 7f11d7b0: "supplementary docs/resume are ignored"). The notice store and the
// banner copy are pure; the wiring is checked against the source. No platform
// branch: the same code runs on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  mergeProStandDownNotice, readProStandDownNotice, recordProStandDown, clearProStandDownNotice,
} from '../proStandDownNotice.ts';
import { proStandDownCopy } from '../../../src/components/overlay/proStandDownCopy.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', '..', '..', rel), 'utf8');

const store = (initial = null) => {
  let value = initial;
  return { get: () => value, set: (_k, v) => { value = v; }, peek: () => value };
};

test('merge: a named mode replaces the earlier one and brings its own pack flag', () => {
  const a = mergeProStandDownNotice(null, { modeName: 'Sales', pack: 'stt' }, 1);
  assert.deepEqual(a, { modeName: 'Sales', pack: 'stt', removedResume: false, removedJd: false, at: 1 });
  const b = mergeProStandDownNotice(a, { modeName: '  Looking   for work ' }, 2);
  assert.equal(b.modeName, 'Looking for work');
  assert.equal(b.pack, null, 'a plain stand-down after a pack pause is not a pack pause');
  assert.equal(mergeProStandDownNotice(null, { modeName: 'Sales', pack: 'nonsense' }, 1).pack, null);
});

test('merge: removed files accumulate and keep the mode', () => {
  const a = mergeProStandDownNotice(null, { modeName: 'Looking for work' }, 1);
  const b = mergeProStandDownNotice(a, { removedResume: true }, 2);
  const c = mergeProStandDownNotice(b, { removedJd: true }, 3);
  assert.deepEqual(c, { modeName: 'Looking for work', pack: null, removedResume: true, removedJd: true, at: 3 });
});

test('merge: nothing to tell is null', () => {
  assert.equal(mergeProStandDownNotice(null, {}, 1), null);
  assert.equal(mergeProStandDownNotice(null, { modeName: '   ' }, 1), null);
  assert.equal(mergeProStandDownNotice(null, { modeName: 42 }, 1), null);
});

test('store: record, read back, clear; a broken value reads as none', () => {
  const s = store();
  assert.equal(readProStandDownNotice(s), null);
  const n = recordProStandDown(s, { modeName: 'Technical Interview' }, 5);
  assert.equal(n.modeName, 'Technical Interview');
  assert.deepEqual(readProStandDownNotice(s), n);
  clearProStandDownNotice(s);
  assert.equal(s.peek(), null);
  assert.equal(readProStandDownNotice(store('nonsense')), null);
  assert.equal(readProStandDownNotice(store({ pack: 'ai' })), null, 'a pack flag alone says nothing');
});

test('store: a failing store never throws', () => {
  const broken = { get() { throw new Error('disk'); }, set() { throw new Error('disk'); } };
  assert.equal(readProStandDownNotice(broken), null);
  assert.doesNotThrow(() => clearProStandDownNotice(broken));
  assert.equal(recordProStandDown(broken, { modeName: 'Sales' }), null);
});

test('copy: a mode switched off points at plans and says what answers lose', () => {
  const c = proStandDownCopy({ modeName: 'Looking for work', pack: null, removedResume: false, removedJd: false });
  assert.equal(c.title, 'Looking for work is off');
  assert.match(c.message, /^Modes need Pro\. Until then, answers use General/);
  assert.match(c.message, /résumé/);
  assert.equal(c.tab, 'plans');
  assert.equal(c.action, 'See plans');
});

test('copy: with the trial data gone, the mode notice says what was deleted', () => {
  const both = proStandDownCopy({ modeName: 'Looking for work', pack: null, removedResume: true, removedJd: true });
  assert.match(both.message, /The résumé and job description from your trial were deleted when it ended\.$/);
  const cv = proStandDownCopy({ modeName: 'Looking for work', pack: null, removedResume: true, removedJd: false });
  assert.match(cv.message, /The résumé from your trial was deleted when it ended\.$/);
});

test('copy: a paused pack mode never sends a paying user to plans, and opens the setting that paused it', () => {
  const base = { modeName: 'Sales', removedResume: false, removedJd: false };
  const ai = proStandDownCopy({ ...base, pack: 'ai' });
  const stt = proStandDownCopy({ ...base, pack: 'stt' });
  const both = proStandDownCopy({ ...base, pack: 'both' });
  for (const c of [ai, stt, both]) {
    assert.equal(c.title, 'Sales is paused');
    assert.doesNotMatch(c.message, /plan|need Pro/i);
  }
  assert.equal(ai.tab, 'ai-providers');
  assert.match(ai.message, /while the AI uses Natively API/);
  assert.equal(stt.tab, 'audio');
  assert.match(stt.message, /while speech-to-text uses Natively API/);
  assert.equal(both.tab, 'ai-providers');
  assert.match(both.message, /AI and speech-to-text both/);
});

test('copy: only trial data gone', () => {
  const both = proStandDownCopy({ modeName: null, pack: null, removedResume: true, removedJd: true });
  assert.equal(both.title, 'Your résumé and job description were removed');
  assert.match(both.message, /use them\. With Pro you can add them again\.$/);
  const jd = proStandDownCopy({ modeName: null, pack: null, removedResume: false, removedJd: true });
  assert.equal(jd.title, 'Your job description was removed');
  assert.match(jd.message, /use it\. With Pro you can add it again\.$/);
  assert.equal(proStandDownCopy({ modeName: null, pack: null, removedResume: false, removedJd: false }), null);
  assert.equal(proStandDownCopy(null), null);
});

test('copy: every string goes through t, the mode name filled in after', () => {
  const seen = [];
  // A translation keeps the placeholder, as the app's other {{n}} strings do.
  const t = (s) => { seen.push(s); return s.replace(' is off', ' ist aus'); };
  const c = proStandDownCopy({ modeName: 'Sales', pack: null, removedResume: true, removedJd: false }, t);
  assert.ok(seen.includes('{{mode}} is off'));
  assert.equal(c.title, 'Sales ist aus');
  assert.ok(seen.includes('See plans') && seen.includes('The résumé from your trial was deleted when it ended.'));
});

test('wiring: the mode clear reads the mode first and records it; deactivate opts out; the pack passes its flag', () => {
  const ipc = read('electron/ipcHandlers.ts');
  const clear = ipc.slice(ipc.indexOf('const clearActiveModeOnLicenseLoss = '), ipc.indexOf('const standDownIfNoPro = '));
  assert.ok(clear.indexOf('getStoredActiveMode()') < clear.indexOf('setActiveMode(null)'), 'the name is read before the clear');
  assert.match(clear, /opts\.notice !== false && stored && modeNeedsPro\(stored\)/);
  assert.match(clear, /noteProStandDown\(\{ modeName: stored\.name, pack: opts\.pack \?\? null \}\)/);
  assert.match(ipc, /block = stored\?\.id \? currentPackProBlock\(\) : null;/);
  assert.match(ipc, /clearActiveModeOnLicenseLoss\(\{ pack: block \}\)/);
  const deactivate = ipc.slice(ipc.indexOf("safeHandle('license:deactivate'"));
  assert.match(deactivate.slice(0, 2000), /clearActiveModeOnLicenseLoss\(\{ notice: false \}\)/);
});

test('wiring: the trial wipe says "removed" only for what was there and only when its step ran clean', () => {
  const ipc = read('electron/ipcHandlers.ts');
  const settle = ipc.slice(ipc.indexOf('const settleExpiredTrial = '), ipc.indexOf('if (decision.clearToken)'));
  assert.ok(settle.indexOf('getStatus') < settle.indexOf('wipeTrialProfileData()'), 'status read before the wipe');
  assert.match(settle, /FROM knowledge_documents WHERE type IN \('resume', 'job_description'\)/, 'read from the table, so an expiry while the app was closed counts');
  assert.match(settle, /\(had\.resume \|\| had\.jd\) && !wiped\.failed\.includes\('knowledge'\) && !wiped\.failed\.includes\('sqlite:knowledge_documents'\)/);
});

test('wiring: Pro back forgets it; the overlay closing it tells main; meeting start re-sends it', () => {
  const ipc = read('electron/ipcHandlers.ts');
  assert.match(ipc, /if \(!allowed\) standDownIfNoPro\('Pro gone'\);\n\s*\/\/[^\n]*\n\s*else forgetProStandDown\(\);/);
  assert.match(ipc, /safeHandle\('pro:stand-down-notice-seen', async \(\) => \{\n\s*forgetProStandDown\(\);/);
  const main = read('electron/main.ts');
  assert.match(main, /if \(notice && isProOrTrialActive\(\)\) \{\n\s*clearProStandDownNotice\(sm\);[\s\S]{0,120}this\._broadcastToAllWindows\('pro:stand-down-notice', null\);\n\s*\} else if \(notice\) setTimeout\(\(\) => this\._broadcastToAllWindows\('pro:stand-down-notice', notice\), 1500\);/);
  // A licence that comes back takes the banner down in the overlay too.
  assert.match(read('src/components/NativelyInterface.tsx'), /if \(isPremium\) \{ setPackEndedReason\(null\); setAutoAnswerAccessNotice\(false\); setProStandDown\(null\); \}/);
  const preload = read('electron/preload.ts');
  assert.match(preload, /ipcRenderer\.on\('pro:stand-down-notice', subscription\)/);
  assert.match(preload, /proStandDownNoticeSeen: \(\) => ipcRenderer\.invoke\('pro:stand-down-notice-seen'\)/);
  const overlay = read('src/components/NativelyInterface.tsx');
  assert.match(overlay, /onProStandDownNotice\?\.\(\(notice\) => setProStandDown\(notice\)\)/);
  assert.match(overlay, /'pro-stand-down': proStandDownBanner !== null,/);
  assert.match(overlay, /proStandDownNoticeSeen\?\.\(\)/);
});

test('the notice channel is not behind the Pro gate (a user without Pro must be able to close it)', () => {
  const gate = read('electron/services/proGate.ts');
  const prefixes = gate.match(/PRO_IPC_PREFIXES = \[([^\]]*)\]/)[1];
  assert.doesNotMatch(prefixes, /'pro:'/);
});
