// The overlay is hidden (Cmd/Ctrl+B, or Hide on the phone) and something opens it
// again: it must not take the keyboard from the call or the page in front. Only the
// user's own toggle may.
//
// Until 3.3.3 each caller had to mark its reveal as quiet, and a 500 ms timer took the
// mark away: a screenshot that needed longer, an area picked with the mouse, a pasted
// picture or a question from the phone brought the overlay back WITH the focus.
//
// The real overlay runs here, on a small fake DOM and a mocked clock (mountInFakeDom.mjs).
// showWindow(true) = without focus; what main does with it is the same call on macOS
// and Windows (WindowHelper.switchToOverlay).

import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => { code = await bundle(`export { default as Overlay } from './src/components/NativelyInterface';`); });

const never = () => new Promise(() => {});
const SHOT = { path: '/shots/1.png', preview: 'data:image/png;base64,AA' };
const later = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

async function hiddenOverlay(api = {}) {
  const app = start(code, {
    search: '?window=overlay',
    api: { getDirectAssistEnabled: async () => false, streamGeminiChat: never, stopLiveAnswer: async () => ({ stoppedThrough: 0 }), generateRecap: never, generateWhatToSay: never, ...api },
  });
  await app.show('Overlay');
  await app.pass(100);
  await app.emit('onToggleExpand');
  await app.pass(1000);
  assert.equal(app.callsTo('hideWindow').length, 1, 'hidden');
  const seen = app.callsTo('showWindow').length;
  return { ...app, shows: () => app.callsTo('showWindow').slice(seen).map(([withoutFocus]) => withoutFocus) };
}

describe('what opens a hidden overlay by itself leaves the focus where it is', () => {
  for (const [action, call] of [['takeScreenshot', 'takeScreenshot'], ['selectiveScreenshot', 'takeSelectiveScreenshot'], ['activeWindowScreenshot', 'takeActiveWindowScreenshot']]) {
    for (const ms of [200, 4000]) {
      test(`${action} by shortcut, done after ${ms} ms`, async () => {
        const shot = later();
        const app = await hiddenOverlay({ [call]: () => shot.promise });
        await app.emit('onGlobalShortcut', { action });
        await app.pass(ms);
        await app.act(() => shot.resolve({ success: true, ...SHOT }));
        await app.pass(1000);
        assert.deepEqual(app.shows(), [true]);
        await app.close();
      });
    }
  }

  for (const [what, event, data] of [
    ['a question from the phone', 'onPhoneMirrorIncomingChat', { message: 'What is Rust?', streamId: '5' }],
    ['a picture that main attaches', 'onScreenshotAttached', SHOT],
    ['a button pressed by shortcut or on the phone', 'onGlobalShortcut', { action: 'recap' }],
    ['main switching to the overlay', 'onEnsureExpanded', undefined],
    ['stealth typing', 'onStealthTapState', { active: true }],
  ]) {
    test(what, async () => {
      const app = await hiddenOverlay();
      await app.emit(event, data);
      await app.pass(1000);
      assert.deepEqual(app.shows(), [true]);
      await app.close();
    });
  }

  test('a picture the phone sent does not open it at all', async () => {
    const app = await hiddenOverlay();
    await app.emit('onScreenshotAttached', { ...SHOT, quiet: true });
    await app.pass(1000);
    assert.deepEqual(app.shows(), []);
    await app.close();
  });
});

test('the toggle brings it back ready to type in, and only the toggle', async () => {
  const app = await hiddenOverlay();
  await app.emit('onToggleExpand');
  await app.pass(1000);
  assert.deepEqual(app.shows(), [false], 'with the focus');
  await app.emit('onOverlayUiAction', { type: 'toggle-expand' }); // Hide on the pill
  await app.pass(1000);
  await app.emit('onScreenshotAttached', SHOT);
  await app.pass(1000);
  assert.deepEqual(app.shows(), [false, true], 'the next one is quiet again');
  await app.close();
});

test('two toggles before the overlay is drawn change nothing, also not who may take the focus next', async () => {
  const app = await hiddenOverlay();
  await app.act(() => { app.send('onToggleExpand'); app.send('onToggleExpand'); });
  await app.pass(1000);
  assert.deepEqual(app.shows(), []);
  await app.emit('onGlobalShortcut', { action: 'recap' });
  await app.pass(1000);
  assert.deepEqual(app.shows(), [true]);
  await app.close();
});
