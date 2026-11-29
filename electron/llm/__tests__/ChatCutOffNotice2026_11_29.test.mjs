// A typed-chat answer whose provider broke off mid-answer says so
// (2026-11-29).
//
// Live, Direct Assist off: a Gemini answer cut after its first words stopped
// mid-sentence with no notice. Main had sent `incomplete: true` with
// `incompleteReason: 'provider_failed_after_first_token'` (V3 path), but the
// overlay's chat done handler mapped reasons through ownStopFailure, which only
// knows Natively's own stops. The legacy manual path did not track the
// outcome at all. Both are source-wiring facts, pinned here; the wording
// itself is pinned by liveAnswerCutOffNotice2026_11_13.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const { liveAnswerStopFailure, directAssistNoticeView } = await import(pathToFileURL(path.join(root, 'src/lib/directAssistFailure.mjs')).href);

test('the chat done handler maps a provider break-off to the cut-off notice', () => {
  const overlay = read('src/components/NativelyInterface.tsx');
  const start = overlay.indexOf('window.electronAPI.onGeminiStreamDone((data) => {');
  assert.ok(start > 0, 'the chat done handler is where it was');
  const handler = overlay.slice(start, overlay.indexOf('analytics.trackModelUsed(', start));
  assert.match(handler, /data\?\.incomplete \? liveAnswerStopFailure\(data\.incompleteReason\)/);
  assert.doesNotMatch(handler, /ownStopFailure\(/);
});

test('what that notice says', () => {
  const view = directAssistNoticeView({ failure: liveAnswerStopFailure('provider_failed_after_first_token'), ended: true });
  assert.equal(view.headline, 'Answer cut off');
  assert.deepEqual(view.rows, [{ text: 'The rest of it stopped arriving' }]);
});

test('the legacy manual chat path tracks the outcome and reports a cut on its done', () => {
  const ipc = read('electron/ipcHandlers.ts');
  assert.match(ipc, /const \{ stream, outcome: manualStreamOutcome \} = llmHelper\.streamChatWithOutcome\(\.\.\._manualAnswerArgs\);/);
  assert.doesNotMatch(ipc, /const stream = llmHelper\.streamChat\(\.\.\._manualAnswerArgs\);/);
  const done = ipc.slice(ipc.indexOf('const manualIncomplete ='), ipc.indexOf("observeAnswerJsSyntax(finalText ?? fullResponse, 'manual_chat_legacy')"));
  // Rewrites of the cut text (sanitise, humanise, opener strip) keep the
  // notice; only a regeneration or fixed line that REPLACED it drops it.
  assert.match(done, /const manualIncomplete = manualStreamOutcome\.truncated === true && !manualAnswerReplaced;/);
  assert.match(done, /incomplete: true, incompleteReason: manualStreamOutcome\.reason/);
});

test('every legacy site that replaces the streamed answer marks it replaced', () => {
  const ipc = read('electron/ipcHandlers.ts');
  const legacy = ipc.slice(ipc.indexOf('const { stream, outcome: manualStreamOutcome }'), ipc.indexOf('const manualIncomplete ='));
  const replacements = legacy.match(/fullResponse = (fb|regenTrim|regenerated \?\? honest|propertyRefusalLine);/g) ?? [];
  const marked = legacy.match(/fullResponse = (fb|regenTrim|regenerated \?\? honest|propertyRefusalLine);\s*manualAnswerReplaced = true;/g) ?? [];
  assert.ok(replacements.length >= 7, `found ${replacements.length}`);
  assert.equal(marked.length, replacements.length);
});

test('a cut legacy answer stays out of history, as on V3', () => {
  const ipc = read('electron/ipcHandlers.ts');
  const tail = ipc.slice(ipc.indexOf('const manualIncomplete ='));
  const cutBranch = tail.slice(tail.indexOf('if (manualIncomplete && fullResponse.trim().length > 0'), tail.indexOf('} else if (fullResponse.trim().length > 0'));
  assert.match(cutBranch, /pushUsage\?\.\(\{[\s\S]*synthetic: true/);
  assert.doesNotMatch(cutBranch, /addAssistantMessage|logUsage\(|saveAssistantClaim|_manualConversationMemory\.record/);
  assert.match(tail, /if \(manualIncomplete\) PhoneMirrorService\.getInstance\(\)\.publishError\(String\(myStreamId\), 'it was cut off'\);/);
});

test('the V3 path still sends the same fields the handler reads', () => {
  const ipc = read('electron/ipcHandlers.ts');
  assert.match(ipc, /incomplete: v3Truncated,\s*incompleteReason: v3Truncated \? v3Stream\.outcome\.reason : undefined,/);
});
