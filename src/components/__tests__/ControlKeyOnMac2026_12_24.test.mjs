// On a Mac, Control (⌃) and Command (⌘) are two keys. A shortcut saved with Control was
// shown as ⌘ and matched on ⌘: the key the user had set did nothing in the app's own
// windows, and one they had not set did (2026-12-24). On Windows both are "Ctrl".

import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => {
  code = await bundle(`
    import { useShortcuts } from './src/hooks/useShortcuts';
    export function Probe({ onRender }) { onRender(useShortcuts()); return null; }`);
});

const PRESSES = { 'Control K': { ctrlKey: true }, 'Command K': { metaKey: true }, 'Control Command K': { ctrlKey: true, metaKey: true }, 'K alone': {} };

for (const { platform, saved, shown, answersTo } of [
  { platform: 'darwin', saved: 'Control+K', shown: ['⌃', 'K'], answersTo: 'Control K' },
  { platform: 'darwin', saved: 'CommandOrControl+K', shown: ['⌘', 'K'], answersTo: 'Command K' },
  { platform: 'darwin', saved: 'Control+Command+K', shown: ['⌃', '⌘', 'K'], answersTo: 'Control Command K' },
  { platform: 'win32', saved: 'Control+K', shown: ['Ctrl', 'K'], answersTo: 'Control K' },
  { platform: 'win32', saved: 'CommandOrControl+K', shown: ['Ctrl', 'K'], answersTo: 'Control K' },
]) {
  test(`${platform}: ${saved} is shown as ${shown.join(' ')} and answers to ${answersTo} only`, async () => {
    let hook;
    const app = start(code, { platform, api: { getKeybinds: async () => [{ id: 'general:take-screenshot', accelerator: saved }] } });
    await app.show('Probe', { onRender: (value) => { hook = value; } });
    assert.deepEqual(hook.shortcuts.takeScreenshot, shown);
    const none = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    const matched = Object.keys(PRESSES).filter((press) => hook.isShortcutPressed({ key: 'k', code: 'KeyK', ...none, ...PRESSES[press] }, 'takeScreenshot'));
    assert.deepEqual(matched, [answersTo]);
    await app.close();
  });
}
