// 2026-12-28 (Evin: a meeting should end by itself when all its windows were ended from outside, after a short wait).
// One 3.3.3 install on Windows: every page ended in the Task Manager, and the app went on taking in the system sound for
// hours with no window to see it or stop it by.
//
// No platform branch in the code, so one run covers both. The real thing: scripts/ci/windows-app-check.mjs.
//
// Run: node scripts/build-electron.js && node --test electron/utils/__tests__/WindowlessMeeting2026_12_28.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readSource, repoRoot } from './_sourceSlices.mjs';

const { createWindowlessMeetingWatch, WINDOWLESS_WAIT_MS } = createRequire(import.meta.url)(path.join(repoRoot, 'dist-electron/electron/utils/windowlessMeeting.js'));

function app({ pages = 4, meeting = true } = {}) {
  let now = 0, next = 1, timers = [];
  const s = { pages, meeting, ended: [] };
  const watch = createWindowlessMeetingWatch({
    meetingActive: () => s.meeting,
    anyLivePage: () => s.pages > 0,
    end: () => { s.ended.push(now); s.meeting = false; },
    setTimer: (fn, ms) => { timers.push({ id: next, fn, at: now + ms }); return next++; },
    clearTimer: (id) => { timers = timers.filter((t) => t.id !== id); },
  });
  return Object.assign(s, {
    kill(n = 1) { while (n--) { s.pages--; watch.pageGone(); } },
    wait(ms) { now += ms; const due = timers.filter((t) => t.at <= now); timers = timers.filter((t) => t.at > now); due.forEach((t) => t.fn()); },
    waiting: () => timers.length,
  });
}

test('all pages ended at once: the meeting ends once, after the wait and not before', () => {
  const a = app();
  a.kill(4);
  a.wait(WINDOWLESS_WAIT_MS - 1); assert.deepEqual(a.ended, []);
  a.wait(1); assert.deepEqual(a.ended, [WINDOWLESS_WAIT_MS]);
  a.wait(10 * WINDOWLESS_WAIT_MS); assert.equal(a.ended.length, 1);
});

test('one by one, as in the Task Manager: the whole wait counts from the last one', () => {
  const a = app();
  for (let i = 0; i < 4; i++) { a.kill(); a.wait(20_000); }
  assert.deepEqual(a.ended, []);
  a.wait(10_000);
  assert.equal(a.ended.length, 1);
});

test('a window that is left, or the app opened again in time: the meeting goes on', () => {
  const left = app();
  left.kill(3); left.wait(10 * WINDOWLESS_WAIT_MS);
  assert.deepEqual(left.ended, []);
  const opened = app();
  opened.kill(4); opened.wait(10_000); opened.pages = 4; opened.wait(10 * WINDOWLESS_WAIT_MS);
  assert.deepEqual(opened.ended, []);
});

test('no meeting, or one that was stopped meanwhile: nothing to end, no timer left', () => {
  const none = app({ meeting: false });
  none.kill(4);
  assert.equal(none.waiting(), 0);
  const stopped = app();
  stopped.kill(4); stopped.meeting = false; stopped.wait(WINDOWLESS_WAIT_MS);
  assert.deepEqual([stopped.ended.length, stopped.waiting()], [0, 0]);
});

test('main.ts: told of every page that goes, ends through Stop with nothing coming up, and a new meeting gets its windows back', () => {
  const main = readSource('electron/main.ts');
  const has = (s, from = 0) => { const i = main.indexOf(s, from); assert.ok(i > 0, s); return i; };
  // Before the return for pages that were ended from outside.
  const gone = has("app.on('render-process-gone', (_event, webContents, details) => {");
  assert.ok(has('appState.windowlessMeeting.pageGone()', gone) < has("reason === 'crashed' ||", gone));
  assert.match(main, /this\.endMeeting\(\{ windowless: true \}\)/);
  assert.match(main, /hidden: quietStop \|\| opts\?\.windowless === true \|\| this\.notesWindowHelper\.isVisible\(\)/);
  // Quitting ends the pages too: the quit saves the meeting itself.
  const watch = main.slice(has('readonly windowlessMeeting = '), has('readonly windowlessMeeting = ') + 900);
  assert.match(watch, /this\.isMeetingActive && !this\._isQuitting/);
  for (const w of ['getLauncherWindow', 'getOverlayWindow', 'getPillWindow', 'getToggleWindow', 'notesWindowHelper']) assert.ok(watch.includes(w), w);
  const start = has('private async startMeetingTransition');
  assert.ok(has('this.windowHelper.reviveDeadPages()', start) < has("this.windowHelper.setWindowMode('overlay', undefined, { hidden: startPlan.overlayHidden })", start));
});
