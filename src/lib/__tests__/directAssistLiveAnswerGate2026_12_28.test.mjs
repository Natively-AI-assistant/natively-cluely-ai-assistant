// Automatic answers after a Direct Assist press (2026-12-28).
//
// A press closed the automatic-answer lane so an OLDER answer could not land in
// its row. The event meant to open it again was never sent by the main process,
// so after one press no Auto Answer was shown for the rest of the meeting.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createLiveAnswerGate } from '../directAssistLiveAnswerGate.mjs';

const read = (p) => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');

describe('live answer gate', () => {
  test('everything passes until Direct Assist is used', () => {
    const g = createLiveAnswerGate();
    assert.equal(g.allowsToken(3, false), true);
    assert.equal(g.allowsFinal(3, false), true);
    assert.equal(g.allowsFinal(undefined, false), true);
  });

  test('an answer started before the press stays hidden, one started after it is shown', () => {
    const g = createLiveAnswerGate();
    g.close();
    g.openAfter(7);
    assert.equal(g.allowsToken(7, false), false);
    assert.equal(g.allowsFinal(6, false), false);
    assert.equal(g.allowsToken(8, false), true);
    assert.equal(g.allowsFinal(8, false), true);
  });

  test('nothing passes between the press and the main process naming its newest answer', () => {
    const g = createLiveAnswerGate();
    g.close();
    assert.equal(g.allowsToken(8, false), false);
    assert.equal(g.allowsFinal(8, false), false);
  });

  test('an answer without a number cannot be dated, so it stays hidden after a press', () => {
    const g = createLiveAnswerGate();
    g.close();
    g.openAfter(7);
    assert.equal(g.allowsToken(undefined, false), false);
    assert.equal(g.allowsFinal(undefined, false), false);
  });

  test('an answer whose first words were missed is shown whole, never from the middle', () => {
    const g = createLiveAnswerGate();
    g.close();
    g.openAfter(7);
    assert.equal(g.allowsToken(8, true), false, 'Direct Assist is still writing');
    assert.equal(g.allowsToken(8, false), false, 'the rest of it would start mid-sentence');
    assert.equal(g.allowsFinal(8, false), true);
    assert.equal(g.allowsToken(9, false), true);
  });

  test('a main process that names no answer keeps the lane closed', () => {
    const g = createLiveAnswerGate();
    g.close();
    g.openAfter(undefined);
    assert.equal(g.allowsFinal(99, false), false);
  });

  test('another button opens it', () => {
    const g = createLiveAnswerGate();
    g.close();
    g.open();
    assert.equal(g.allowsFinal(undefined, false), true);
  });
});

describe('wiring', () => {
  const ui = read('src/components/NativelyInterface.tsx');
  const ipc = read('electron/ipcHandlers.ts');

  test('the main process names its newest answer when it accepts a Direct Assist request', () => {
    const start = ipc.indexOf("safeHandle('direct-assist-stream'");
    const body = ipc.slice(start, ipc.indexOf("'direct-assist-cancel'", start));
    const read = body.indexOf('getLatestAnswerGeneration');
    assert.ok(read > 0 && read < body.indexOf('await '), 'read before anything is awaited, so an answer that starts later is newer');
    assert.match(body, /return \{ accepted: true, requestId: request\.requestId, liveAnswerGeneration \}/);
  });

  test('the overlay opens the lane from that reply, and when the request was refused', () => {
    const start = ui.indexOf('const beginDirectAssist = useCallback(async ({');
    const body = ui.slice(start, ui.indexOf('const cancelActiveChatStream = useCallback(', start));
    assert.match(body, /liveAnswerGateRef\.current\.close\(\)/);
    assert.match(body, /liveAnswerGateRef\.current\.openAfter\(response\.liveAnswerGeneration\)/);
    assert.equal((body.match(/reopenLiveAnswers\(\)/g) || []).length, 2, 'refused, and thrown');
  });

  test('an answer that ends while Direct Assist is still being typed out waits for it', () => {
    const at = ui.indexOf('const showLiveAnswer = (data: SuggestedAnswerEvent) => {');
    assert.match(ui.slice(at, at + 700), /if \(activeDirectAssistRef\.current && liveAnswerGateRef\.current\.allowsFinal\(data\.generationId, false\)\) holdLiveAnswer\(data\);/);
    const reset = ui.indexOf('speechTurnRef.current.reset();');
    assert.match(ui.slice(reset, reset + 300), /dropHeldLiveAnswer\(\)/, 'and never moves into the next meeting');
  });

  test('a press on speech tells Auto Answer that speech is taken, and gives it back when it failed', () => {
    const begin = ui.slice(ui.indexOf('const beginDirectAssist = useCallback(async ({'), ui.indexOf('const cancelActiveChatStream = useCallback('));
    assert.match(begin, /\.\.\.\(speechTakeId !== undefined \? \{ answersHeardSpeech: true \} : \{\}\)/);
    const start = ipc.indexOf("safeHandle('direct-assist-stream'");
    const body = ipc.slice(start, ipc.indexOf("'direct-assist-cancel'", start));
    assert.match(body, /request\.answersHeardSpeech \? appState\.onManualWhatToAnswer\(\) : 0/);
    assert.match(body, /onManualWhatToAnswerEnded\(autoAnswerPress, pressKind\)/);
    assert.match(ipc, /answersHeardSpeech: candidate\.answersHeardSpeech === true/, 'only the exact flag counts');
  });

  for (const [marker, call] of [
    ['const showLiveAnswer = (data: SuggestedAnswerEvent) => {', /liveAnswerGateRef\.current\.allowsFinal\(/],
    ['window.electronAPI.onIntelligenceSuggestedAnswerDiscard?.((data) => {', /liveAnswerGateRef\.current\.allowsFinal\(/],
    ['window.electronAPI.onIntelligenceTokenBatch((data) => {', /liveAnswerGateRef\.current\.allowsToken\(/],
  ]) {
    test(`${/on\w+|showLiveAnswer/.exec(marker)[0]} asks the gate, not the press-long flag`, () => {
      const at = ui.indexOf(marker);
      assert.ok(at > 0);
      const head = ui.slice(at, at + 1500);
      assert.match(head, call);
      assert.doesNotMatch(head.slice(0, 700), /legacyIntelligenceTombstonedRef\.current\) return/);
    });
  }
});
