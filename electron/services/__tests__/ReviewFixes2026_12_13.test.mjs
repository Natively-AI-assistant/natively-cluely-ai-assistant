// Code review of the overlay / diagram / transcript-search fixes (2026-12-13): one test group per finding.
// Findings 5-6 (Claude stop_reason on the relay and direct chat routes) are in ClaudeStopReasonRelays2026_12_13.test.mjs.
// Pure helpers and the real Anthropic SDK against a local server; the overlay component's wiring is
// checked in its source (its logic lives in refs and handlers no test can mount without the app).
// Platform-neutral string, stream and data work: same on macOS and Windows.
//
// Run: npm run build:electron && ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron --test electron/services/__tests__/ReviewFixes2026_12_13.test.mjs
import { test, describe, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const dist = (p) => path.join(ROOT, 'dist-electron/electron', p);
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ── 1-4: overlay answer rows ──────────────────────────────────────────────────
const q = await import(pathToFileURL(path.join(ROOT, 'src/lib/streamingTokenQueue.mjs')).href);
const UI = src('src/components/NativelyInterface.tsx');
const section = (start, len = 4000) => { const i = UI.indexOf(start); assert.ok(i !== -1, start); return UI.slice(i, i + len); };

describe('1. a spoken question asked again before the first word', () => {
  test('the voice path parks the earlier answer, then closes every other open row before its placeholder', () => {
    const s = section('const releaseAnswerLock = () => {', 18000);
    const park = s.indexOf('parkChatForNewQuestion();');
    const seal = s.indexOf('setMessages((prev) => sealStreamingRowsExcept(prev, parkedRowIds(parkedStreamsRef.current)));');
    const placeholder = s.indexOf('const placeholderId = genMessageId();');
    assert.ok(park !== -1 && seal > park && placeholder > seal, `${park} ${seal} ${placeholder}`);
  });
  test('the sealed empty row of the first question is closed, a parked row stays open', () => {
    const rows = [
      { id: 'q1', role: 'system', intent: 'chat', text: '', isStreaming: true },
      { id: 'wta', role: 'system', intent: 'what_to_answer', text: 'So the plan', isStreaming: true },
    ];
    const out = q.sealStreamingRowsExcept(rows, new Set(['wta']));
    assert.equal(out[0].isStreaming, false);
    assert.equal(out[1].isStreaming, true);
  });
});

describe('2. a parked chat answer the idle timer sealed', () => {
  test('a late done brings the row back when the seal removed it as empty', () => {
    const rows = [{ id: 'other', role: 'system', intent: 'what_to_answer', text: 'x', isStreaming: true }];
    const sealed = q.finalizeParkedStreamRow([...rows, { id: 'c1', role: 'system', intent: 'chat', text: '', isStreaming: true }], 'c1', '');
    assert.equal(sealed.some((m) => m.id === 'c1'), false, 'the idle seal removes an empty row');
    const out = q.finalizeOrRestoreParkedRow(sealed, 'c1', 'The final answer.', 'chat');
    assert.deepEqual(out.at(-1), { id: 'c1', role: 'system', intent: 'chat', text: 'The final answer.', isStreaming: false });
    assert.equal(out[0], rows[0], 'the other answer is untouched');
  });
  test('a late done on a row that is still there finalizes it in place', () => {
    const rows = [{ id: 'c1', role: 'system', intent: 'chat', text: 'part', isStreaming: false }];
    assert.deepEqual(q.finalizeOrRestoreParkedRow(rows, 'c1', 'part and the rest', 'chat'), [{ ...rows[0], text: 'part and the rest', isStreaming: false }]);
  });
  test('a late error with no row adds the failure line; with nothing to show, nothing changes', () => {
    const failure = { text: 'The model timed out.', failure: { kind: 'error' } };
    assert.deepEqual(q.finalizeOrRestoreParkedRow([], 'c1', '', 'chat', failure), [{ id: 'c1', role: 'system', intent: 'chat', text: 'The model timed out.', failure: { kind: 'error' }, isStreaming: false }]);
    const none = [];
    assert.equal(q.finalizeOrRestoreParkedRow(none, 'c1', '', 'chat'), none);
  });
  test('late words reopen the sealed row (or add it back) instead of starting a second one', () => {
    const rows = [{ id: 'c1', role: 'system', intent: 'chat', text: 'First half', isStreaming: false }];
    assert.deepEqual(q.reopenParkedStreamRow(rows, 'c1', 'First half', 'chat'), [{ ...rows[0], isStreaming: true }]);
    assert.deepEqual(q.reopenParkedStreamRow([], 'c1', '', 'chat'), [{ id: 'c1', role: 'system', intent: 'chat', text: '', isStreaming: true }]);
  });
  test('wiring: the seal keeps its text, a late token re-parks the row, done and error restore it', () => {
    assert.match(UI, /idleSealedChatRef\.current = \{ msgId: parked\.msgId, streamId: parked\.streamId \?\? null, text: parked\.text \}/);
    const tok = section('const idleSealedTok = idleSealedChatRef.current;', 1200);
    assert.match(tok, /parkedStreamsRef\.current\.set\('chat', entry\)/);
    assert.match(tok, /reopenParkedStreamRow\(prev, entry\.msgId/);
    assert.match(tok, /appendParkedToken\('chat', token\);\n\s+return;/);
    assert.ok(UI.indexOf('const idleSealedTok') < UI.indexOf("queueToken('chat', token);"), 'checked before the slot path');
    assert.match(UI, /finalizeOrRestoreParkedRow\(prev, idleSealed\.msgId, withDiagramRepairs\(lateFinal\), 'chat'\)/);
    assert.match(UI, /finalizeOrRestoreParkedRow\(rows, idleSealedErr\.msgId, '', 'chat', lateFailure\)/);
  });
});

describe('3. a parked What to Answer that already showed words, then a discard', () => {
  test('words shown are sealed as they stand; only an empty parked row is removed', () => {
    const s = section('window.electronAPI.onIntelligenceSuggestedAnswerDiscard?.((data) => {', 1800);
    assert.match(s, /if \(parkedStreamsRef\.current\.get\('what_to_answer'\)!\.text\.trim\(\)\) sealParkedStream\('what_to_answer'\);\n\s+else dropParkedStream\('what_to_answer'\);\n\s+return;/);
    assert.doesNotMatch(s, /streamingIntentRef\.current !== 'what_to_answer' && dropParkedStream\('what_to_answer'\)\) return;/);
  });
});

describe('4. an earlier spoken question\'s error while a newer one is starting', () => {
  // Since 2026-12-13 (questions answered at once) "a newer question started" is
  // the newest card, which covers typed and spoken alike (ParallelQuestions2026_12_13).
  test('the catch marks its own row by id, and resets the shared refs only for the newest question', () => {
    const s = section('const releaseAnswerLock = () => {', 18000);
    const c = s.slice(s.indexOf('} catch (err) {'));
    assert.match(c, /const idx = prev\.findIndex\(\(m\) => m\.id === placeholderId\);/);
    const guard = c.indexOf('if (newestChatRowRef.current !== placeholderId) {');
    const reset = c.indexOf('awaitingChatStreamStartRef.current = false;');
    assert.ok(guard !== -1 && reset > guard, 'the shared refs are reset only after the newer-question check');
    assert.match(c.slice(guard, reset), /setMessages\(showFailure\);\n\s+return;/);
    assert.doesNotMatch(c, /const last = prev\[prev\.length - 1\];/);
  });
  test('the voice press does not bump the typed sequence (that would leave typed send locked)', () => {
    const s = section('const releaseAnswerLock = () => {', 18000);
    assert.doesNotMatch(s, /\+\+manualSubmitSeqRef\.current/);
  });
});

// ── 7: spoken turns sent to the transcript search ──────────────────────────────
describe('7. behavioural questions are not meeting searches', async () => {
  const { spokenTurnAsksAboutMeeting } = await import(pathToFileURL(path.join(ROOT, 'src/lib/liveRagFollowUpGate.mjs')).href);
  for (const t of ['Tell me about a time the client asked for something out of scope', 'Describe a situation where the customer wanted a refund',
    'We decided to use Kafka here, how would it scale?', 'Netflix said they use chaos engineering, how does that work'])
    test(`answer: ${t}`, () => assert.equal(spokenTurnAsksAboutMeeting(t), false));
  for (const t of ['what did john say about the api gateway', 'did priya mention the deadline', 'The interviewer mentioned a deadline, when is it?'])
    test(`recall: ${t}`, () => assert.equal(spokenTurnAsksAboutMeeting(t), true));
});

// ── 8: diagram size on the phone mirror ─────────────────────────────────────────
// import() needs a file:// URL: a bare D:\ path fails on Windows (ERR_UNSUPPORTED_ESM_URL_SCHEME).
const broker = await import(pathToFileURL(dist('services/diagram/PhoneDiagramBroker.js')).href);
const md = await import(pathToFileURL(dist('services/phoneMirrorMarkdown.js')).href);
const { DIAGRAM_SVG_MAX_CHARS } = await import(pathToFileURL(path.join(ROOT, 'src/lib/diagram/diagramPolicy.mjs')).href);

describe('8. large diagrams on the phone', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10"><path d="M0 0L10 10"/><text>Queue</text></svg>';
  const big = (n) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10">${'<path d="M0 0L10 10"/>'.repeat(n)}</svg>`;
  function harness() {
    const sent = []; const settled = [];
    const b = new broker.PhoneDiagramBroker({
      pickTarget: () => ({ id: 7, send: (channel, payload) => sent.push({ channel, payload }) }),
      onSettled: (key, dataUrl) => settled.push({ key, dataUrl }),
      setTimer: () => ({}), clearTimer: () => {},
    });
    return { b, sent, settled };
  }
  test('a picture whose URL is over the phone budget is shown as not drawn, never cached', () => {
    const svg = big(30_000);
    assert.ok(svg.length < DIAGRAM_SVG_MAX_CHARS, 'still a drawing the desktop accepts');
    assert.ok(broker.phoneDiagramDataUrl(svg).length > broker.PHONE_DIAGRAM_MAX_URL_CHARS);
    const h = harness();
    const key = h.b.key('flowchart LR\n a --> b');
    h.b.request(key, 'flowchart LR\n a --> b');
    assert.equal(h.b.receive(7, { requestId: h.sent[0].payload.requestId, key, ok: true, svg }), false);
    assert.equal(h.b.lookup(key), undefined);
    assert.deepEqual(h.settled, [{ key, dataUrl: null }]);
    assert.equal(h.b.failed(key), true);
  });
  test('a picture under the budget is cached as before', () => {
    const h = harness();
    const key = h.b.key('flowchart LR\n c --> d');
    h.b.request(key, 'flowchart LR\n c --> d');
    assert.equal(h.b.receive(7, { requestId: h.sent[0].payload.requestId, key, ok: true, svg: SVG }), true);
    assert.equal(h.b.lookup(key), broker.phoneDiagramDataUrl(SVG));
  });

  describe('live re-renders leave drawn pictures to the phone', () => {
    const SOURCE = 'flowchart LR\n    producer["Producer"] --> queue["Queue"]';
    const answer = '```mermaid\n' + SOURCE + '\n```\n\nThe worker owns delivery.';
    const images = new Map();
    beforeEach(() => {
      images.clear();
      md.setPhoneDiagramProvider({ enabled: () => true, lookup: (k) => images.get(k), failed: () => false, request: () => {} });
    });
    after(() => md.setPhoneDiagramProvider(null));
    test('inlineDiagrams: false gives the keyed figure without the image; the default still inlines it', () => {
      const key = /data-diagram="([^"]+)"/.exec(md.renderPhoneAnswer(answer).html)[1];
      images.set(key, broker.phoneDiagramDataUrl(SVG));
      const live = md.renderPhoneAnswer(answer, { streaming: true, inlineDiagrams: false }).html;
      assert.ok(live.includes(`data-diagram="${key}"`));
      assert.doesNotMatch(live, /data:image\/svg\+xml/);
      assert.match(md.renderPhoneAnswer(answer, { streaming: true }).html, /<img class="diagram-img"[^>]+src="data:image\/svg\+xml/);
      assert.match(md.renderPhoneAnswer(answer).html, /<img class="diagram-img"/);
    });
  });

  test('wiring: the live timer renders without inline pictures, the phone page keeps pictures it got inline', () => {
    const svc = src('electron/services/PhoneMirrorService.ts');
    const timer = svc.slice(svc.indexOf('private scheduleLiveRender(): void {'));
    assert.match(timer.slice(0, 1200), /this\.renderAnswer\(stream\.content, true, false\)/);
    assert.match(svc, /inlineDiagrams \? \{ streaming \} : \{ streaming, inlineDiagrams: false \}/);
    const client = src('electron/services/phoneMirrorClient.ts');
    assert.match(client, /figure\.diagram\.is-ready\[data-diagram\] img\.diagram-img/);
    assert.match(client, /if \(key && src\.indexOf\('data:image\/svg\+xml;charset=utf-8,'\) === 0\) diagramImages\[key\] = src;/);
  });
  test('wiring: history HTML is kept within its budget, newest answer always whole', () => {
    const svc = src('electron/services/PhoneMirrorService.ts');
    assert.match(svc, /export const PHONE_HISTORY_HTML_CHARS = 6_000_000;/);
    const trim = svc.slice(svc.indexOf('private trimHistoryHtml(): void {'), svc.indexOf('private trimHistoryHtml(): void {') + 500);
    assert.match(trim, /if \(!newest && chars > PHONE_HISTORY_HTML_CHARS\) delete msg\.html;/);
    assert.equal((svc.match(/this\.trimHistoryHtml\(\);/g) || []).length, 2, 'after recording history and after a picture re-render');
  });
});
