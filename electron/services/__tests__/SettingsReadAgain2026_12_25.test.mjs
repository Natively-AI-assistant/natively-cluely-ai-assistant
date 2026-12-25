// settings.json held for a moment at the start (virus scanner, backup): the whole session ran on
// defaults, also when the file was free again. The meeting, the files and the résumé went to the cloud
// although the user had switched that off, and every changed setting was refused (2026-12-25).
//
// The failure is injected at Node's fs, so the test means the same on macOS and Windows.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'read-again-'));
const settingsPath = path.join(userData, 'settings.json');
const ep = require.resolve('electron');
require.cache[ep] = { id: ep, filename: ep, loaded: true, exports: { app: { isReady: () => true, getPath: () => userData, getVersion: () => '0' }, safeStorage: { isEncryptionAvailable: () => false } } };
const { SettingsManager } = require(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/services/SettingsManager.js'));

const realRead = fs.readFileSync, realNow = Date.now;
let held = false, reads = 0, ahead = 0;
fs.readFileSync = function read(target, ...rest) {
  if (path.resolve(String(target)) === settingsPath) {
    reads++;
    if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' });
  }
  return realRead.call(this, target, ...rest);
};
Date.now = () => realNow() + ahead;
after(() => { fs.readFileSync = realRead; Date.now = realNow; fs.rmSync(userData, { recursive: true, force: true }); });

const start = (saved) => {
  fs.writeFileSync(settingsPath, typeof saved === 'string' ? saved : JSON.stringify(saved));
  delete globalThis.__nativelySettingsManagerV1__;
  SettingsManager.instance = undefined;
  return SettingsManager.getInstance();
};
const SAVED = { telemetryEnabled: true, providerDataScopes: { transcript: false }, ambientChatResetOnUpgrade: true };

test('the saved settings count as soon as the file is free, and changes are saved again', () => {
  held = true;
  const settings = start(SAVED);
  assert.equal(settings.isDegraded(), true);
  assert.equal(settings.get('telemetryEnabled'), false, 'nothing is counted while the file is unread');
  assert.equal(settings.set('telemetryEnabled', true), false);
  held = false; ahead += 1100;
  assert.deepEqual(settings.get('providerDataScopes'), { transcript: false });
  assert.equal(settings.isDegraded(), false);
  assert.equal(settings.set('telemetryEnabled', false), true);
  assert.deepEqual(JSON.parse(realRead(settingsPath, 'utf8')), { ...SAVED, telemetryEnabled: false }, 'nothing that was saved is lost');
});

test('while it is held the file is looked at once a second, however often a setting is asked for', () => {
  held = true;
  const settings = start(SAVED);
  reads = 0;
  for (let i = 0; i < 500; i++) settings.get('providerDataScopes');
  assert.equal(reads, 0);
  ahead += 1100;
  for (let i = 0; i < 500; i++) settings.get('providerDataScopes');
  assert.equal(reads, 1);
  held = false;
});

test('a free file with nothing usable in it is not taken for settings', () => {
  held = true;
  const settings = start(SAVED);
  fs.writeFileSync(settingsPath, '');
  held = false; ahead += 1100;
  assert.equal(settings.get('telemetryEnabled'), false);
  assert.equal(settings.isDegraded(), true);
});
