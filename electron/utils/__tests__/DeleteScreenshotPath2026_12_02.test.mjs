// electron/utils/__tests__/DeleteScreenshotPath2026_12_02.test.mjs
//
// Audit 2026-12-02: 'delete-screenshot' only checked that the path began with
// userData, so the renderer could delete natively.db, credentials or settings;
// and on Windows the startsWith test was case-sensitive, refusing a real
// screenshot whose drive letter or folder case differed. isDeletableScreenshotPath
// allows only a file directly inside ScreenshotHelper's own folders, using
// path.win32 / path.posix by injected platform, so both branches run here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const { isDeletableScreenshotPath } = require(path.join(repoRoot, 'dist-electron/electron/utils/screenshotPathPolicy.js'));

const MAC_UD = '/Users/sam/Library/Application Support/natively';
const MAC_DIRS = [`${MAC_UD}/screenshots`, `${MAC_UD}/extra_screenshots`];
const WIN_UD = 'C:\\Users\\Sai K\\AppData\\Roaming\\natively';
const WIN_DIRS = [`${WIN_UD}\\screenshots`, `${WIN_UD}\\extra_screenshots`];

test('darwin: a screenshot in either folder may be deleted', () => {
  assert.equal(isDeletableScreenshotPath(`${MAC_UD}/screenshots/0b1c.png`, MAC_DIRS, 'darwin'), true);
  assert.equal(isDeletableScreenshotPath(`${MAC_UD}/extra_screenshots/phone-0b1c.jpg`, MAC_DIRS, 'darwin'), true);
});

test('darwin: the database, settings, credentials and traversal are refused', () => {
  for (const p of [`${MAC_UD}/natively.db`, `${MAC_UD}/settings.json`, `${MAC_UD}/credentials.enc`,
    `${MAC_UD}/screenshots/../natively.db`, `${MAC_UD}/screenshots`, `${MAC_UD}/screenshots/sub/x.png`,
    `${MAC_UD}/screenshots-evil/x.png`, '/etc/passwd', 'screenshots/x.png', '', `${MAC_UD}/screenshots/x\0.png`]) {
    assert.equal(isDeletableScreenshotPath(p, MAC_DIRS, 'darwin'), false, p);
  }
  for (const bad of [undefined, null, 42, {}]) assert.equal(isDeletableScreenshotPath(bad, MAC_DIRS, 'darwin'), false);
});

test('win32: drive-letter and folder case, and forward slashes, still match', () => {
  assert.equal(isDeletableScreenshotPath(`${WIN_UD}\\screenshots\\0b1c.png`, WIN_DIRS, 'win32'), true);
  assert.equal(isDeletableScreenshotPath('c:\\users\\sai k\\appdata\\roaming\\NATIVELY\\Screenshots\\0b1c.png', WIN_DIRS, 'win32'), true);
  assert.equal(isDeletableScreenshotPath('C:/Users/Sai K/AppData/Roaming/natively/extra_screenshots/a.jpg', WIN_DIRS, 'win32'), true);
});

test('win32: the database, another drive, UNC and traversal are refused', () => {
  for (const p of [`${WIN_UD}\\natively.db`, `${WIN_UD}\\screenshots\\..\\natively.db`, `${WIN_UD}\\screenshots`,
    `${WIN_UD}\\screenshots\\sub\\x.png`, 'D:\\Users\\Sai K\\AppData\\Roaming\\natively\\screenshots\\x.png',
    '\\\\server\\share\\screenshots\\x.png', 'C:\\Windows\\System32\\drivers\\etc\\hosts', 'screenshots\\x.png']) {
    assert.equal(isDeletableScreenshotPath(p, WIN_DIRS, 'win32'), false, p);
  }
});

test('no folders known: nothing may be deleted', () => {
  assert.equal(isDeletableScreenshotPath(`${MAC_UD}/screenshots/x.png`, [], 'darwin'), false);
  assert.equal(isDeletableScreenshotPath(`${MAC_UD}/screenshots/x.png`, [''], 'darwin'), false);
});

test('the IPC handler and ScreenshotHelper both apply the rule with process.platform', () => {
  const ipc = fs.readFileSync(path.join(repoRoot, 'electron/ipcHandlers.ts'), 'utf8');
  const h = ipc.slice(ipc.indexOf("safeHandle('delete-screenshot'"), ipc.indexOf("safeHandle('take-screenshot'"));
  assert.match(h, /isDeletableScreenshotPath\(filePath, appState\.getScreenshotDirectories\(\), process\.platform\)/);
  assert.ok(!/startsWith\(userDataDir/.test(h), 'the old userData-prefix test is back');
  const helper = fs.readFileSync(path.join(repoRoot, 'electron/ScreenshotHelper.ts'), 'utf8');
  assert.match(helper, /if \(!isDeletableScreenshotPath\(path, this\.getScreenshotDirectories\(\), process\.platform\)\)/);
});
