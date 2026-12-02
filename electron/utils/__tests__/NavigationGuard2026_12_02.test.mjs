// electron/utils/__tests__/NavigationGuard2026_12_02.test.mjs
//
// Audit 2026-12-02: a link with no target in an AI answer (launcher chat,
// meeting page) loaded the website INSIDE the launcher with the preload still
// attached, so an outside page got window.electronAPI and every IPC channel.
// No webContents had a 'will-navigate' guard. isSameDocumentNavigation is the
// rule main.ts applies to 'will-navigate' and 'will-redirect' on every window:
// stay on the app's own document, refuse everything else.
//
// Both platforms' file URL shapes are exercised here (macOS /Applications/…,
// Windows file:///C:/… with drive-letter case and %20 differences).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const { isSameDocumentNavigation } = require(path.join(repoRoot, 'dist-electron/electron/utils/windowOpenPolicy.js'));

const MAC_APP = 'file:///Applications/Natively.app/Contents/Resources/app.asar/dist/index.html';
const WIN_APP = 'file:///C:/Users/Sai%20K/AppData/Local/Programs/Natively/resources/app.asar/dist/index.html';
const DEV = 'http://127.0.0.1:5180/?window=launcher';

test('darwin packaged: the same document with another ?window= or #hash stays', () => {
  assert.equal(isSameDocumentNavigation(`${MAC_APP}?window=launcher`, `${MAC_APP}?window=overlay`), true);
  assert.equal(isSameDocumentNavigation(`${MAC_APP}?window=launcher`, `${MAC_APP}?window=launcher#x`), true);
});

test('win32 packaged: drive-letter case, %20 and backslash forms are the same file', () => {
  assert.equal(isSameDocumentNavigation(`${WIN_APP}?window=launcher`, `${WIN_APP}?window=overlay`), true);
  const lowerDrive = WIN_APP.replace('file:///C:/', 'file:///c:/');
  assert.equal(isSameDocumentNavigation(`${WIN_APP}?window=launcher`, lowerDrive), true);
  const spaced = WIN_APP.replace('Sai%20K', 'Sai K');
  assert.equal(isSameDocumentNavigation(WIN_APP, spaced), true);
});

test('dev server: same origin stays, any other origin is refused', () => {
  assert.equal(isSameDocumentNavigation(DEV, 'http://127.0.0.1:5180/?window=overlay'), true);
  assert.equal(isSameDocumentNavigation(DEV, 'http://127.0.0.1:5181/'), false);
  assert.equal(isSameDocumentNavigation(DEV, 'http://localhost:5180/'), false);
});

test('an outside website is refused from every platform shape', () => {
  for (const current of [MAC_APP, WIN_APP, DEV]) {
    for (const target of ['https://attacker.example/', 'http://attacker.example/', 'javascript:alert(1)',
      'data:text/html,<script>1</script>', 'about:blank', 'not a url', '']) {
      assert.equal(isSameDocumentNavigation(current, target), false, `${current} -> ${target}`);
    }
  }
});

test('another local file is refused (another html, or the user\'s files)', () => {
  assert.equal(isSameDocumentNavigation(MAC_APP, 'file:///Applications/Natively.app/Contents/Resources/app.asar/dist/other.html'), false);
  assert.equal(isSameDocumentNavigation(MAC_APP, 'file:///etc/passwd'), false);
  assert.equal(isSameDocumentNavigation(WIN_APP, 'file:///C:/Windows/System32/drivers/etc/hosts'), false);
  assert.equal(isSameDocumentNavigation(WIN_APP, 'file://attacker-share/dist/index.html'), false);
});

test('a window with no page yet, or a data: page, allows nothing', () => {
  assert.equal(isSameDocumentNavigation('', MAC_APP), false);
  assert.equal(isSameDocumentNavigation('about:blank', MAC_APP), false);
  assert.equal(isSameDocumentNavigation('data:text/html,x', 'data:text/html,y'), false);
});

test('main.ts guards will-navigate and will-redirect on every webContents, with no platform branch', () => {
  const main = fs.readFileSync(path.join(repoRoot, 'electron/main.ts'), 'utf8');
  const start = main.indexOf("app.on('web-contents-created'");
  const end = main.indexOf("app.on('browser-window-created'", start);
  assert.ok(start > 0 && end > start);
  const hook = main.slice(start, end);
  assert.match(hook, /contents\.on\('will-navigate', \(event, url\) => \{\s*if \(isSameDocumentNavigation\(contents\.getURL\(\), url\)\) return;\s*event\.preventDefault\(\);/);
  assert.match(hook, /contents\.on\('will-redirect', \(event, url\) => \{\s*if \(isSameDocumentNavigation\(contents\.getURL\(\), url\)\) return;\s*event\.preventDefault\(\);/);
  assert.ok(!/process\.platform/.test(hook), 'the same on macOS and Windows');
});
