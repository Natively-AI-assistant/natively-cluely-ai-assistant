// Speak ⇄ Stop (2026-12-12, customer video): a Stop pressed while the previous
// spoken answer was still arriving was ignored. The 'answer_now' overlay lock
// was held until main's chat stream resolved, i.e. until the whole answer had
// arrived, so the button stayed on "Stop", the mic kept recording and the
// question was never sent, while What to answer / Follow Up (own locks) worked.
// Live-reproduced 2/2 before the fix, 3/3 sent after it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const code = readFileSync(path.join(here, '..', 'NativelyInterface.tsx'), 'utf8');
const start = code.indexOf('const handleAnswerNow = async () => {');
const end = code.indexOf('const selectSkill = useCallback(', start);
const handler = code.slice(start, end);

test('the voice Stop handler exists and takes the answer_now lock', () => {
  assert.ok(start > 0 && end > start);
  assert.match(handler, /if \(!tryBeginOverlayAction\('answer_now'\)\) return;/);
});

test('the lock is released once the recording became a question, before any answer is awaited', () => {
  const release = handler.indexOf('releaseAnswerLock();', handler.indexOf("manualTranscriptRef.current = '';"));
  assert.ok(release > 0, 'released after the recording is consumed');
  for (const awaited of ['window.electronAPI.streamGeminiChat(', 'window.electronAPI.ragQueryLive', 'await beginDirectAssist(']) {
    const at = handler.indexOf(awaited);
    assert.ok(at > 0, `missing ${awaited}`);
    assert.ok(release < at, `lock released before ${awaited}`);
  }
  // The tail wait (where a second Stop must be absorbed) stays inside the lock.
  assert.ok(handler.indexOf('answerTailWaiterRef.current!.wait(') < release);
});

test('released at most once, so a finished press never clears a newer press\'s lock', () => {
  assert.match(handler, /const releaseAnswerLock = \(\) => \{\s*if \(answerLockReleased\) return;\s*answerLockReleased = true;/);
  assert.match(handler, /\} finally \{\s*releaseAnswerLock\(\);\s*\}/);
  assert.equal((handler.match(/endOverlayAction\('answer_now'\)/g) || []).length, 1);
});
