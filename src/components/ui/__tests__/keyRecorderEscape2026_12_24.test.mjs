// 2026-12-24: Escape while a shortcut was being recorded did not cancel. It was saved as the
// shortcut, and a global shortcut is taken from every app: Escape then did nothing anywhere
// else, on macOS and Windows alike.
//
// The real recorder runs on a stand-in DOM, once per platform, with real key events, so the
// test also sees what reaches the window, where Settings listens for Escape to close itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from '../../__tests__/mountRealFixture.mjs';

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: Escape cancels the recording and the shortcut stays`, async () => {
    const app = await loadReal(`export { KeyRecorder } from './src/components/ui/KeyRecorder';`, { platform });
    const saved = [];
    let reachedWindow = 0;
    app.win.addEventListener('keydown', () => { reachedWindow += 1; });
    const page = await app.mount(app.KeyRecorder, { currentKeys: ['Ctrl', 'K'], onSave: (keys) => saved.push(keys) });
    const field = () => app.body.querySelectorAll('div').find((el) => el.textContent === 'Press keys...' && el.tabIndex === 0);
    const start = () => app.click(app.body.querySelectorAll('span').find((el) => el.textContent === 'K'));
    const press = (el, key, mods = {}) => app.act(async () => { el.dispatchEvent(new app.win.KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods })); });

    await start();
    assert.ok(field(), 'recording');
    await press(field(), 'Escape');
    assert.equal(!!field(), false, 'no longer recording');
    assert.deepEqual(saved, [], 'nothing is saved');
    assert.equal(reachedWindow, 0, 'the same Escape does not also close Settings');
    assert.match(app.body.textContent, /CtrlK/, 'the old shortcut is shown');

    // With a modifier it is a shortcut like any other, and the next recording works.
    await start();
    await press(field(), 'Escape', { ctrlKey: true, altKey: true });
    await start();
    await press(app.body.querySelectorAll('div').find((el) => el.tabIndex === 0), 'j', { ctrlKey: true });
    assert.deepEqual(saved, [['⌃', '⌥', 'ESCAPE'], ['⌃', 'J']]);
    await page.unmount();
  });
}
