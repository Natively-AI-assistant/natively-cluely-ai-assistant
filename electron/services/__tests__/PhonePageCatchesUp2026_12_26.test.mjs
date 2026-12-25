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
    pinned: true, unseen: 0, updateJump() {}, timeOf: (t) => t, rebuildFeed() {}, endLive: () => null, awaitingEntry: (id, t) => ({ key: `p:${id}`, t, kind: 'pending', action: 'desktop', streamId: id, local: true }), validThumbs: () => [],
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

test('a question typed here has one Thinking after the phone was away, and stands there once', () => {
  const mine = (over) => ({ key: 'u:8', t: 4, kind: 'user', content: 'Why Kafka?', local: false, ...over });
  const question = { id: 'u:8', role: 'user', awaiting: true, content: 'Why Kafka?', createdAt: 4 };
  const confirmed = feed([mine(), thinking('p2')]);
  confirmed.box.onHistory([question]);
  assert.deepEqual([...confirmed.box.entries].map((e) => e.key), ['u:8', 'p:8']);
  const sending = feed([mine({ key: 'u:local:1', local: true, state: 'sending' }), thinking('p2')]);
  sending.box.onHistory([question]);
  assert.deepEqual([...sending.box.entries].map((e) => e.key), ['u:8', 'p:8']);
  // The same words asked before are another question.
  const again = feed([mine({ key: 'u:3' }), mine({ key: 'u:local:1', local: true, state: 'sending' }), thinking('p2')]);
  again.box.onHistory([{ ...question, id: 'u:3', awaiting: false }]);
  assert.deepEqual([...again.box.entries].map((e) => e.key), ['u:local:1', 'p2', 'u:3']);
});

test('somebody reading further up keeps the place when the page connects again, and is told what is new', () => {
  const run = (pinned, count) => {
    const rows = []; const jumps = [];
    // The browser puts the feed at its top when its rows are taken out.
    const box = vm.createContext({ entries: Array.from({ length: count }, (_, i) => ({ key: `a:${i}`, t: i + 1, kind: 'assistant' })), clearedAt: 0, lives: {}, liveRaf: 0, pinned, unseen: 0, clearTimeout() {}, timeOf: (t) => t, updateEmpty() {}, validThumbs: () => [],
      updateJump: () => jumps.push(box.unseen), feed: { scrollTop: 300, scrollHeight: 2_000 }, stick() { box.feed.scrollTop = 1_400; }, empty: {}, buildEntry: (e) => ({ key: e.key, remove() { rows.splice(rows.indexOf(this), 1); box.feed.scrollTop = 0; } }), feedInner: { get children() { return rows; }, appendChild: (n) => rows.push(n) } });
    vm.runInContext(['takePending', 'rebuildFeed', 'onHistory'].map(own).join('\n'), box);
    vm.runInContext('entries.forEach(function (e) { feedInner.appendChild(buildEntry(e)); });', box);
    box.onHistory(Array.from({ length: 6 }, (_, i) => ({ id: `a:${i}`, role: 'assistant', content: 'x', createdAt: i + 1 })));
    return { at: box.feed.scrollTop, rows: rows.length, pinned: box.pinned, jumps };
  };
  assert.deepEqual(run(false, 4), { at: 300, rows: 6, pinned: false, jumps: [2] });
  assert.deepEqual(run(false, 6), { at: 300, rows: 6, pinned: false, jumps: [] });
  assert.deepEqual(run(true, 4), { at: 1_400, rows: 6, pinned: true, jumps: [] });
  assert.deepEqual(run(true, 0), { at: 1_400, rows: 6, pinned: true, jumps: [] }, 'opened for the first time');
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
