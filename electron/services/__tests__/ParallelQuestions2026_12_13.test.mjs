// Overlay questions answered at once (2026-12-13): a question asked while an
// earlier one is still being answered no longer stops it. Main keeps both
// streams (ChatStreamRegistry, up to MAX_PARALLEL_CHAT_ANSWERS) and names each
// one's card; the overlay sends each stream's words, done and error to its own
// card. Pure registry and routing helpers, plus the wiring in source (the
// overlay and the IPC handler cannot be mounted under node:test).
// Platform-neutral: the same on macOS and Windows.
//
// Run: npm run build:electron && ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron --test electron/services/__tests__/ParallelQuestions2026_12_13.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const reg = await import(pathToFileURL(path.join(ROOT, 'dist-electron/electron/services/chatStreamRegistry.js')).href);
const pc = await import(pathToFileURL(path.join(ROOT, 'src/lib/parallelChatAnswers.mjs')).href);
const q = await import(pathToFileURL(path.join(ROOT, 'src/lib/streamingTokenQueue.mjs')).href);

const ctrl = () => { const c = { aborted: false, abort() { c.aborted = true; } }; return c; };

describe('ChatStreamRegistry (main)', () => {
  test('an overlay question keeps the earlier one live', () => {
    const r = new reg.ChatStreamRegistry();
    const a = ctrl(); const b = ctrl();
    r.start(7, 1, a, { parallel: true });
    assert.deepEqual(r.start(7, 2, b, { parallel: true }), []);
    assert.equal(a.aborted, false);
    assert.ok(r.isLive(7, 1) && r.isLive(7, 2));
  });
  test('past the limit the oldest is stopped, and only it', () => {
    const r = new reg.ChatStreamRegistry();
    const cs = [ctrl(), ctrl(), ctrl(), ctrl()];
    cs.forEach((c, i) => r.start(7, i + 1, c, { parallel: true, max: reg.MAX_PARALLEL_CHAT_ANSWERS }));
    assert.equal(reg.MAX_PARALLEL_CHAT_ANSWERS, 3);
    assert.deepEqual(cs.map((c) => c.aborted), [true, false, false, false]);
    assert.equal(r.isLive(7, 1), false);
    assert.equal(r.liveCount(7), 3);
  });
  test('without parallel (the launcher, the E2E harness) the previous one is stopped, as before', () => {
    const r = new reg.ChatStreamRegistry();
    const a = ctrl();
    r.start(7, 1, a, { parallel: true });
    r.start(7, 2, ctrl());
    assert.equal(a.aborted, true);
    assert.equal(r.isLive(7, 1), false);
  });
  test('senders are separate; finish removes only its own stream', () => {
    const r = new reg.ChatStreamRegistry();
    const a = ctrl(); const b = ctrl();
    r.start(7, 1, a, { parallel: true });
    r.start(8, 2, ctrl());
    r.start(7, 3, b, { parallel: true });
    r.finish(7, a);
    assert.equal(r.isLive(7, 1), false);
    assert.ok(r.isLive(7, 3) && r.isLive(8, 2));
  });
  test('Stop ends every stream of its window; a mode switch ends them all; a throwing abort still removes', () => {
    const r = new reg.ChatStreamRegistry();
    r.start(7, 1, { abort() { throw new Error('finished'); } }, { parallel: true });
    r.start(7, 2, ctrl(), { parallel: true });
    r.start(8, 3, ctrl());
    assert.equal(r.abortSender(7), 2);
    assert.equal(r.isLive(7, 1) || r.isLive(7, 2), false);
    assert.ok(r.isLive(8, 3));
    assert.equal(r.abortAll(), 1);
    assert.equal(r.isLive(8, 3), false);
  });
});

describe('routing an event to its card (overlay)', () => {
  const rowByStream = new Map([[11, 'q1'], [12, 'q2']]);
  const parked = new Map([['chat:q1', {}]]);
  const route = (streamId, over = {}) => pc.routeBoundChatEvent({ streamId, rowByStream, slotMsgId: 'q2', slotIntent: 'chat', parked, ...over });
  test('the newest question paints in the slot; an earlier one in its own parked card', () => {
    assert.deepEqual(route(12), { kind: 'slot', msgId: 'q2' });
    assert.deepEqual(route(11), { kind: 'parked', msgId: 'q1', key: 'chat:q1' });
  });
  test('a card the idle timer closed is reopened; an untied stream (phone, launcher) keeps the old guards', () => {
    assert.deepEqual(route(11, { parked: new Map() }), { kind: 'sealed', msgId: 'q1', key: 'chat:q1' });
    assert.deepEqual(route(99), { kind: 'unbound' });
    assert.deepEqual(route(undefined), { kind: 'unbound' });
  });
  test('while What to Answer holds the slot, the newest chat question is parked too', () => {
    assert.equal(route(12, { slotIntent: 'what_to_answer', slotMsgId: 'w', parked: new Map([['chat:q2', {}]]) }).kind, 'parked');
  });
  test('only the newest question\'s started moves the stale floor', () => {
    assert.equal(pc.startedIsNewestQuestion('q2', 'q2'), true);
    assert.equal(pc.startedIsNewestQuestion('q1', 'q2'), false);
    assert.equal(pc.startedIsNewestQuestion(undefined, 'q2'), true, 'a started with no card (launcher, older main) behaves as before');
  });
  test('the cards of the streams main stopped are the ones closed; unknown ids are ignored', () => {
    const rows = new Map([[11, 'q1'], [12, 'q2']]);
    assert.deepEqual(pc.cardsOfStoppedStreams([11, 99], rows), ['q1']);
    assert.deepEqual(pc.cardsOfStoppedStreams(undefined, rows), []);
  });
  test('a chat answer is parked for the next chat question only when asked', () => {
    const base = { activeMsgId: 'q1', activeIntent: 'chat', incomingIntent: 'chat', activeStreamDone: false };
    assert.equal(q.shouldParkDisplacedStream(base), false);
    assert.equal(q.shouldParkDisplacedStream({ ...base, parkSameIntent: true }), true);
    assert.equal(q.shouldParkDisplacedStream({ ...base, parkSameIntent: true, activeStreamDone: true }), false);
  });
});

describe('wiring', () => {
  const ipc = src('electron/ipcHandlers.ts');
  const ui = src('src/components/NativelyInterface.tsx');
  test('main: no "newest only" check is left; overlay questions opt in; started carries the card', () => {
    assert.doesNotMatch(ipc, /_chatStreamsBySender\.(get|set|delete)\(/);
    assert.ok((ipc.match(/_chatStreams\.isLive\(senderId, myStreamId\)/g) || []).length >= 19);
    assert.match(ipc, /parallel: options\?\.parallel === true && answerSurface === 'live',/);
    assert.match(ipc, /\? \{ streamId: myStreamId, clientRequestId, \.\.\.\(stoppedStreams\.length \? \{ stoppedStreamIds: stoppedStreams \} : \{\}\) \}\n\s+: \{ streamId: myStreamId \}\);/);
    assert.match(ipc, /_chatStreams\.abortSender\(senderId\);/);
    assert.match(ipc, /_chatStreams\.abortAll\(\);/);
    assert.match(ipc, /_chatStreams\.finish\(event\.sender\.id, myController\);/);
  });
  test('overlay: both send paths park the earlier answer, register the card and send it', () => {
    // Typed, spoken, and since 2026-12-25 a question asked on the phone.
    assert.equal((ui.match(/parkChatForNewQuestion\(\);/g) || []).length, 3);
    assert.equal((ui.match(/desktopChatRowsRef\.current\.add\(placeholderId\);/g) || []).length, 3);
    assert.equal((ui.match(/parallel: true, clientRequestId: placeholderId/g) || []).length, 3);
  });
  test('overlay: token, done and error route a tied stream before the stale guard drops it', () => {
    for (const [start, guard] of [
      ['window.electronAPI.onGeminiStreamToken((token, meta) => {', "if (staleDesktopChatEvent(meta?.streamId, (meta as any)?.source)) return;"],
      ['window.electronAPI.onGeminiStreamDone((data) => {', 'if (staleDesktopChatEvent(data?.streamId, (data as any)?.source)) return;'],
      ['window.electronAPI.onGeminiStreamError((error, meta', 'if (staleDesktopChatEvent(meta?.streamId, meta?.source)) return;'],
    ]) {
      const body = ui.slice(ui.indexOf(start), ui.indexOf(start) + 6000);
      const r = body.indexOf('routeBoundChatEvent({');
      assert.ok(r !== -1 && r < body.indexOf(guard), start);
    }
  });
  test('overlay: a card closed by a flush or the idle timer keeps its text for late words', () => {
    assert.match(ui, /if \(msgId && desktopChatRowsRef\.current\.has\(msgId\)\) sealedBoundChatTextRef\.current\.set\(msgId, text\);/);
    assert.match(ui, /if \(isBoundChatKey\(intent\)\) sealedBoundChatTextRef\.current\.set\(parked\.msgId, parked\.text\);/);
    assert.match(ui, /text: sealedBoundChatTextRef\.current\.get\(routed\.msgId\) \?\? ''/);
  });
  test('overlay: main decides which answer stops past the limit; the overlay closes exactly that card', () => {
    const started = ui.slice(ui.indexOf('window.electronAPI.onGeminiStreamStarted((data) => {'), ui.indexOf('window.electronAPI.onGeminiStreamStarted((data) => {') + 1200);
    assert.match(started, /closeStoppedChatCards\(data\.stoppedStreamIds\);/);
    assert.ok(started.indexOf('closeStoppedChatCards(') < started.indexOf('startedIsNewestQuestion('));
  });
  test('overlay: a spoken question resumed after the transcript search claims the stream only if still the newest', () => {
    // The slot's claim only while the card holds it: a phone question may have taken it (2026-12-25).
    assert.match(ui, /const claimDesktopChat = \(\) => \{\n\s+if \(newestChatRowRef\.current !== placeholderId\) return;\n(?:\s+\/\/[^\n]*\n)*\s+if \(streamingMsgIdRef\.current === placeholderId\) \{\n\s+chatStreamIdRef\.current = null;\n\s+chatStreamSourceRef\.current = 'desktop';\n\s+\}[\s\S]{0,200}awaitingChatStreamStartRef\.current = true;/);
    assert.match(ui, /if \(ragResult\?\.success \|\| !desktopChatRowsRef\.current\.has\(placeholderId\)\) \{\n\s+endBoundChatRow\(placeholderId\);\n\s+return;/);
  });
  test('overlay: both catches decide "a newer question exists" by the newest card, and mark their own card by id', () => {
    assert.equal((ui.match(/if \(newestChatRowRef\.current !== placeholderId\) \{\n\s+setMessages\(showFailure\);\n\s+return;/g) || []).length, 2);
    assert.doesNotMatch(ui, /answerNowSeqRef/);
  });
  test('overlay: Stop and a reset close every tied card', () => {
    assert.equal((ui.match(/cancelChatStream\?\.\(\);\n\s+endAllBoundChatsRef\.current\(\);/g) || []).length, 2);
    // The reset at the end of a meeting ends every answer through Stop's own function (2026-12-24).
    const reset = ui.slice(ui.indexOf('window.electronAPI.onSessionReset((payload) => {'));
    assert.match(reset.slice(0, 1500), /\n\s+cancelActiveChatStream\(\);/);
  });
});
