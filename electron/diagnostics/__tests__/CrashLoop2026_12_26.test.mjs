// A helper that dies over and over (2026-12-26, production data of 3.3.3).
//
// One Windows PC whose Chromium audio service crashed at every start sent 3,826
// child_gone events in 12 minutes, and no crash dump was ever read: every crash
// put the reading 20 s further away, so it never came.
//
// Pure core, no platform branch: the same on macOS and Windows.
// Run: node --test electron/diagnostics/__tests__/CrashLoop2026_12_26.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childGoneProps, createRepeatGate, crashScanDueAt, CRASH_SCAN_MAX_WAIT_MS } from '../crashReportsCore.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const audio = { type: 'Utility', reason: 'crashed', exitCode: -2147483645, name: 'Audio Service' };

test('3,826 crashes of one helper are 6 events, each with its number', () => {
  const gate = createRepeatGate();
  const sent = [];
  for (let i = 0; i < 3826; i++) {
    const nth = gate(childGoneProps(audio, null));
    if (nth) sent.push(nth);
  }
  assert.deepEqual(sent, [1, 2, 3, 10, 100, 1000]);
});

test('another helper, or the same one dying another way, is counted by itself', () => {
  const gate = createRepeatGate();
  for (let i = 0; i < 50; i++) gate(childGoneProps(audio, null));
  assert.equal(gate(childGoneProps({ type: 'GPU', reason: 'crashed', exitCode: 5 }, null)), 1);
  assert.equal(gate(childGoneProps({ ...audio, name: 'Natively Speech' }, null)), 1);
  assert.equal(gate(childGoneProps({ ...audio, reason: 'oom' }, null)), 1);
});

test('crashes that never stop do not put the reading of the dumps off for ever', () => {
  // Three crashes a second for ten minutes, each asking for a scan 20 s later.
  let first = 0; let due = 0; let ran = 0; let firstRunAt = 0;
  for (let now = 1; now < 600_000; now += 333) {
    if (due && now >= due) { ran++; firstRunAt ||= now; first = 0; due = 0; }
    if (!due) first = now;
    due = crashScanDueAt({ now, delayMs: 20_000, firstAskedAt: first, dueAt: due });
  }
  assert.ok(firstRunAt > 0 && firstRunAt <= CRASH_SCAN_MAX_WAIT_MS + 400, `first scan at ${firstRunAt} ms`);
  assert.ok(ran >= 9 && ran <= 11, `${ran} scans in ten minutes`);
});

test('a short burst is still read once, after the last crash', () => {
  let due = 0;
  for (const now of [1000, 2000, 5000]) due = crashScanDueAt({ now, delayMs: 20_000, firstAskedAt: 1000, dueAt: due });
  assert.equal(due, 25_000);
});

test('a request that is due sooner than the waiting one changes nothing', () => {
  assert.equal(crashScanDueAt({ now: 1000, delayMs: 20_000, firstAskedAt: 500, dueAt: 30_500 }), 30_500);
});

test('main uses both, and the catalogue knows the number', () => {
  const main = read('electron/main.ts');
  const at = main.indexOf("app.on('child-process-gone'");
  const handler = main.slice(at, main.indexOf('\n  });', at));
  assert.match(handler, /const nth = props \? childGoneRepeats\(props\) : 0;/);
  assert.match(handler, /if \(props && nth\)[\s\S]*name: 'child_gone', status: 'error', properties: \{ \.\.\.props, nth, \.\.\.memoryNow\(\) \}/);
  const scan = main.slice(main.indexOf('function scheduleCrashScan('), main.indexOf('function scheduleCrashScan(') + 900);
  assert.match(scan, /crashScanDueAtFor\(/);
  const cat = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'));
  const entry = (Array.isArray(cat) ? cat : cat.events).find((e) => e.name === 'child_gone');
  assert.equal(entry.fields.nth.type, 'number');
});
