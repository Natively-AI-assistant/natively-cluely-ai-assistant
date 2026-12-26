// Capture Screen & Ask AI sends its screenshot with the question (user report,
// 2026-12-24, macOS): two of five presses asked "What should I say?" without
// it, one asked nothing at all, and each time it stayed in the tray and rode
// along with the next question.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../components/NativelyInterface.tsx', import.meta.url), 'utf8');
/** The body of a function of the component, up to the next one at its level. */
const bodyOf = (start) => {
  const from = source.indexOf(start);
  assert.ok(from > 0, start);
  return source.slice(from, source.indexOf('\n  };\n', from));
};

test('the screenshot is read before the first await: the shortcut clears it once the call has returned', () => {
  const ask = bodyOf('const handleWhatToSay = async (');
  const read = ask.indexOf('const pending = pendingCaptureRef.current;');
  assert.ok(read > 0);
  assert.ok(read < ask.indexOf('await '), 'nothing is awaited before it');
  const shortcut = source.slice(source.indexOf('onCaptureAndProcess((data) =>'));
  assert.match(shortcut.slice(0, 1600), /handlersRef\.current\.handleWhatToSay\(\);\s*\} finally \{\s*pendingCaptureRef\.current = null;/);
});

test('a press during an answer is remembered, and asked about when that answer is done', () => {
  const ask = bodyOf('const handleWhatToSay = async (');
  const blocked = ask.slice(ask.indexOf("postChatHint('what_to_say');"), ask.indexOf('return;'));
  assert.match(blocked, /waitingCaptureRef\.current = pendingCaptureRef\.current\?\.path \?\? waitingCaptureRef\.current;/);
  const done = ask.slice(ask.lastIndexOf("endOverlayAction('what_to_say');"));
  assert.match(done, /if \(waitingCaptureRef\.current\) requestAnimationFrame\(\(\) => handlersRef\.current\.handleWaitingCapture\(\)\);/);
});

test('only while it is still in the tray: not after another question took it, or the user removed it', () => {
  const waiting = bodyOf('const handleWaitingCapture = () => {');
  assert.match(waiting, /const path = waitingCaptureRef\.current;\s*waitingCaptureRef\.current = null;/);
  assert.match(waiting, /if \(attachedContext\.some\(\(shot\) => shot\.path === path\)\) void handleWhatToSay\(\);/);
  // The handler of the last render, so it sees the tray as it is by then.
  assert.equal(source.match(/handleWhatToSay,\n    handleWaitingCapture,/g).length, 2);
});
