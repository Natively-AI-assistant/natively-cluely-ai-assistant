// The phone page after it was away, and after an answer that failed. The page's own functions run here on stand-in
// rows; the same was checked in a headless Chrome on macOS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const page = fs.readFileSync(path.join(root, 'electron/services/phoneMirrorClient.ts'), 'utf8').replace(/\r\n/g, '\n');
/** One function of the page's script, from its name to the brace that ends it. */
const own = (name) => {
  const from = page.indexOf(`\n        function ${name}(`);
  assert.ok(from > 0, `${name} is on the page`);
  return page.slice(from, page.indexOf('\n        }\n', from) + 11);
};

function feed(entries) {
  const did = [];
  const box = vm.createContext({
    entries, clearedAt: 0, lives: {}, liveRaf: 0, droppedStreams: {}, did, clearTimeout() {},
    timeOf: (t) => t, rebuildFeed() {}, endLive: () => null, awaitingEntry: () => ({}), validThumbs: () => [],
    removeEntry: (e) => { did.push(['removed', e.key]); box.entries.splice(box.entries.indexOf(e), 1); },
    expirePending: (e) => did.push(['nothing came back', e.key]),
    morph: (e, to) => did.push(['became', e.key, to.key]), appendEntry: (e) => did.push(['added', e.key]),
    el: () => ({}), localSeq: 0,
  });
  vm.runInContext(['takePending', 'takeAnswerPending', 'onHistory', 'onDone', 'onStreamError'].map(own).join('\n').replace(/failed\.el\.querySelector[^\n]*\n/g, '\n'), box);
  return { box, did };
}
const thinking = (key, expect) => ({ key, t: 5, kind: 'pending', action: expect ? 'whatToAnswer' : 'chat', expect, local: true });

test('an answer finished while the phone was away ends the Thinking that waited for it', () => {
  const { box } = feed([{ key: 'old', t: 1, kind: 'assistant' }, thinking('p1', ['What to Answer']), thinking('p2')]);
  box.onHistory([{ id: 'old', role: 'assistant', label: 'What to Answer', content: 'x', createdAt: 1 }]);
  assert.deepEqual([...box.entries].map((e) => e.key), ['p1', 'p2', 'old'], 'an answer it already had ends nothing');
  box.onHistory([{ id: 'old', role: 'assistant', label: 'What to Answer', content: 'x', createdAt: 1 }, { id: 'a:w1', role: 'assistant', label: 'What to Answer', content: 'I led it.', createdAt: 6 }]);
  assert.deepEqual([...box.entries].map((e) => e.key), ['p2', 'old', 'a:w1']);
  box.onHistory([{ id: 'a:q1', role: 'assistant', content: 'Sorted keys.', createdAt: 7 }]);
  assert.deepEqual([...box.entries].map((e) => e.key), ['a:q1']);
});

test('an answer that ended without words is told at once, one the desktop asked just goes', () => {
  const { box, did } = feed([thinking('p2'), { ...thinking('p:9'), action: 'desktop', streamId: '9' }]);
  box.onDone({ streamId: '7', content: '' });
  box.onDone({ streamId: '9', content: '' });
  assert.deepEqual(did, [['nothing came back', 'p2'], ['removed', 'p:9']]);
});

test("a button's failure ends that button's Thinking, and shows nowhere else", () => {
  const tapped = feed([thinking('p1', ['Recap'])]);
  tapped.box.onStreamError({ streamId: 'recap-failed', message: 'no credits', label: 'Recap' });
  assert.equal(tapped.did[0][0], 'became');
  const other = feed([thinking('p2'), thinking('p3', ['Clarify'])]);
  other.box.onStreamError({ streamId: 'recap-failed', message: 'no credits', label: 'Recap' });
  assert.deepEqual(other.did, []);
});

test('after more than 15 s in the dark the page connects again, even when its socket looks open', () => {
  const from = page.indexOf('        var hiddenAt = 0;');
  const listener = page.slice(from, page.indexOf('\n        });\n', from) + 13);
  let now = 1_000; let state = 'visible'; let changed; let connects = 0;
  const box = vm.createContext({ Date: { now: () => now }, socket: { readyState: 1 }, reconnectDelay: 0, requestWakeLock() {}, connect: () => { connects += 1; },
    document: { get visibilityState() { return state; }, addEventListener: (_name, fn) => { changed = fn; } } });
  vm.runInContext(listener, box);
  const away = (ms) => { state = 'hidden'; changed(); now += ms; state = 'visible'; changed(); };
  away(4_000); assert.equal(connects, 0, 'a glance at another app leaves a live connection alone');
  away(20_000); assert.equal(connects, 1);
  box.socket = { readyState: 3 }; away(1_000); assert.equal(connects, 2, 'a closed one is opened at once, as before');
  box.socket = null; away(60_000); assert.equal(connects, 2, 'no connection yet: nothing to renew');
});

test('a button pressed on the phone that fails before its first word tells the phone; one pressed on the desktop does not', async () => {
  const live = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/services/phoneMirrorLiveAnswers.js'));
  const engine = new EventEmitter(); engine.on('error', () => {});
  const sent = [];
  const phone = { isRunning: () => true, hasClients: () => true, publishError: (...a) => sent.push(a), publishDone() {}, publishToken() {}, publishDiscard() {}, publishAssistantMessage() {} };
  const mirror = live.wireLiveAnswersToPhone(engine, () => phone);
  engine.emit('error', new Error('no credits'), 'recap');
  assert.deepEqual(sent, []);
  await live.startPhonePress().run(async () => { engine.emit('error', new Error('no credits'), 'recap'); return null; });
  assert.deepEqual(sent, [['recap-failed', 'no credits', { label: 'Recap' }]]);
  mirror?.dispose?.();
});
