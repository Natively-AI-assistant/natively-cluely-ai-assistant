// A file another program holds for a moment (on Windows a virus scanner or the search
// indexer, right after it was written) loses nothing the user saved (2026-12-25).
//
// Reads and renames were tried once:
// - Shortcuts, "Use in every answer", installed extensions and "this model reads images":
//   one failed read counted as "none saved", and the next change saved that over the file.
// - Keys: one failed read left the session without any; one failed rename wrote the second
//   store next to the first, the "two sets of keys" the app then has to ask about.
// - Settings, calendar logins, the licence: the session ran without them, or lost the change.
// They wait for the file now, and one that stays held is never written over.
// The lock codes are the ones Windows gives; the code has no platform branch.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.NATIVELY_TEST_IPC_ROOT || path.join(HERE, '../../..'), 'dist-electron');
const ROOM = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'natively-held-')));
let userData;

const electron = {
  app: { getPath: () => userData, getAppPath: () => ROOM, getVersion: () => '3.3.3', getName: () => 'natively', isPackaged: false, isReady: () => true, on() {}, once() {}, whenReady: async () => {} },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`ENC:${s}`), decryptString: (b) => Buffer.from(b).toString('utf8').slice(4), getSelectedStorageBackend: () => 'basic_text' },
  globalShortcut: { register: () => true, unregister() {}, unregisterAll() {}, isRegistered: () => false },
  BrowserWindow: { getAllWindows: () => [] }, Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
  ipcMain: { handle() {}, on() {} }, shell: {}, net: {}, nativeTheme: { on() {} },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return electron;
  if (/\.node$/.test(request)) return require(path.join(HERE, '__native_module_stub.cjs'));
  return load.call(this, request, ...rest);
};
const quiet = { warn: console.warn, error: console.error, log: console.log };
Object.assign(console, { warn() {}, error() {}, log() {} });

/** What another program holds: how many more tries at the file fail. */
const held = new Map();
const real = {};
for (const op of ['readFileSync', 'renameSync', 'unlinkSync']) {
  real[op] = fs[op];
  fs[op] = (...args) => {
    const file = op === 'renameSync' ? args[1] : args[0];
    const left = held.get(`${op}:${file}`) ?? 0;
    if (left > 0) { held.set(`${op}:${file}`, left - 1); throw Object.assign(new Error(`EBUSY: resource busy or locked, '${file}'`), { code: 'EBUSY' }); }
    return real[op](...args);
  };
}
const hold = (op, name, times) => held.set(`${op}:${path.join(userData, name)}`, times);
const LONG = 1e9;
after(() => {
  Object.assign(fs, real); Object.assign(console, quiet); Module._load = load;
  fs.rmSync(ROOM, { recursive: true, force: true });
});
beforeEach(() => { held.clear(); userData = fs.mkdtempSync(path.join(ROOM, 'profile-')); process.env.NATIVELY_TEST_USERDATA = userData; });

/** The class as a new launch of the app has it. */
function launch(file) {
  for (const key of Object.keys(require.cache)) if (key.startsWith(ROOT)) delete require.cache[key];
  for (const key of Object.getOwnPropertyNames(globalThis)) if (key.startsWith('__natively')) delete globalThis[key];
  return require(path.join(ROOT, file));
}
const keys = () => { const { CredentialsManager } = launch('electron/services/CredentialsManager.js'); const cm = CredentialsManager.getInstance(); cm.init?.(); return cm; };
const settings = () => launch('electron/services/SettingsManager.js').SettingsManager.getInstance();
const shortcuts = () => launch('electron/services/KeybindManager.js').KeybindManager.getInstance();
const skills = () => { const { SkillsManager } = launch('electron/services/SkillsManager.js'); return SkillsManager.getInstance(); };

test('keys: held at launch, they are there all the same', () => {
  assert.equal(keys().setDeepgramApiKey('dg-1234567890'), true);
  hold('readFileSync', 'credentials.enc', 2);
  const next = keys();
  assert.equal(next.getDeepgramApiKey(), 'dg-1234567890');
  assert.equal(next.setGroqApiKey('gsk-1234567890'), true, 'and new ones can be saved');
});

test('keys: held while one is saved, there is still one set of keys', () => {
  const now = keys();
  now.setDeepgramApiKey('dg-1234567890');
  hold('renameSync', 'credentials.enc', 2);
  now.setGroqApiKey('gsk-1234567890');
  assert.deepEqual(fs.readdirSync(userData).filter((f) => /^credentials.*enc/.test(f)), ['credentials.enc']);
  const next = keys();
  assert.deepEqual([next.getDeepgramApiKey(), next.getGroqApiKey()], ['dg-1234567890', 'gsk-1234567890']);
});

test('settings: held at launch or while one is saved', () => {
  assert.equal(settings().set('meetingRetention', 'never'), true);
  hold('readFileSync', 'settings.json', 2);
  const next = settings();
  assert.equal(next.get('meetingRetention'), 'never');
  hold('renameSync', 'settings.json', 2);
  assert.equal(next.set('fastResponseMode', true), true);
  assert.equal(settings().get('fastResponseMode'), true);
});

for (const [how, times] of [['for a moment', 2], ['for long', LONG]]) {
  test(`shortcuts: the file is held ${how} at launch, and one is changed later`, () => {
    const first = shortcuts();
    first.setKeybind('chat:whatToAnswer', 'CommandOrControl+Shift+9');
    first.setKeybind('general:toggle-visibility', 'CommandOrControl+Shift+8');
    hold('readFileSync', 'keybinds.json', times);
    const next = shortcuts();
    if (times === LONG) {
      next.setKeybind('chat:recap', 'CommandOrControl+Shift+6'); // still held: for this session only
      held.clear();
    }
    next.setKeybind('general:process-screenshots', 'CommandOrControl+Shift+7');
    const after = shortcuts();
    assert.deepEqual(['chat:whatToAnswer', 'general:toggle-visibility', 'general:process-screenshots'].map((id) => after.getKeybind(id)),
      ['CommandOrControl+Shift+9', 'CommandOrControl+Shift+8', 'CommandOrControl+Shift+7']);
  });
}

test('skills: a switch that cannot be saved says so, and the others stay', () => {
  for (const name of ['one', 'two']) {
    fs.mkdirSync(path.join(userData, 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(userData, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nSay ${name}.`);
  }
  const s = skills();
  assert.equal(s.setSkillAlwaysOn('one', true).success, true);
  hold('readFileSync', path.join('skills', '.skills-state.json'), LONG);
  assert.deepEqual(s.setSkillAlwaysOn('two', true), { success: false, error: 'Could not update this skill.' });
  held.clear();
  assert.match(s.getAlwaysOnPromptBlock(), /Say one/);
  hold('readFileSync', path.join('skills', '.skills-state.json'), 2);
  assert.equal(s.setSkillAlwaysOn('two', true).success, true);
  hold('renameSync', path.join('skills', '.skills-state.json'), LONG);
  assert.equal(s.setSkillAlwaysOn('one', false).success, false, 'a write that failed is not "saved"');
  held.clear();
  assert.match(s.getAlwaysOnPromptBlock(), /Say one[\s\S]*Say two/);
});

test('extensions: installed ones stay installed', () => {
  const { ExtensionRegistry } = launch('electron/services/extensions/ExtensionRegistry.js');
  const filePath = path.join(userData, 'extensions', 'registry.json');
  const registry = () => new ExtensionRegistry({ filePath, appVersion: '3.3.3', rootOverride: userData });
  const record = (id) => {
    fs.mkdirSync(path.join(userData, 'extensions', id), { recursive: true });
    return {
      id, source: `github:x/${id}@v1`, installedAt: '2026-12-01T00:00:00.000Z', enabled: false, grantedPermissions: [], config: {},
      manifest: { id, name: id, version: '1.0.0', apiVersion: '1', type: 'reranker', entrypoint: 'index.js', author: 'x', homepage: 'https://github.com/x/y', engines: { natively: '>=3.0.0' }, permissions: [], models: [], config: {} },
    };
  };
  const first = registry();
  first.upsert(record('one'));
  hold('readFileSync', path.join('extensions', 'registry.json'), LONG);
  const next = registry();
  assert.deepEqual(next.list(), []);
  assert.throws(() => next.upsert(record('two')), /EBUSY/);
  held.clear();
  assert.deepEqual(next.list().map((r) => r.id), ['one'], 'read again as soon as it can be');
  next.upsert(record('two'));
  assert.deepEqual(registry().list().map((r) => r.id), ['one', 'two']);
});

test('"this model reads images": the choices of before stay', () => {
  const { VisionCapabilityStore } = launch('electron/llm/visionCapabilityStore.js');
  const open = () => new VisionCapabilityStore({ filePath: path.join(userData, 'vision.json') });
  assert.equal(open().setOverride('openai', '', 'a', true), true);
  hold('readFileSync', 'vision.json', 2);
  assert.equal(open().override('openai', '', 'a'), true);
  hold('readFileSync', 'vision.json', LONG);
  const next = open();
  assert.equal(next.setOverride('openai', '', 'b', false), false, 'not saved');
  assert.equal(next.override('openai', '', 'b'), false, 'but used until Natively quits');
  held.clear();
  assert.equal(open().override('openai', '', 'a'), true);
});

test('calendar and Gmail logins: read and saved while held for a moment', () => {
  const { saveSecretJson, loadSecretJson } = launch('electron/services/calendar/providers/secureFile.js');
  const deps = { userDataDir: userData, safeStorage: electron.safeStorage };
  hold('renameSync', 'login.enc', 2);
  assert.equal(saveSecretJson(deps, 'login.enc', { refreshToken: 'r2' }), true);
  hold('readFileSync', 'login.enc', 2);
  assert.deepEqual(loadSecretJson(deps, 'login.enc'), { refreshToken: 'r2' });
  assert.deepEqual(fs.readdirSync(userData), ['login.enc'], 'no temp file is left');
});

test('shortcuts: changed while the file is held, they are written once it is free (2026-12-27)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = shortcuts();
  first.setKeybind('chat:whatToAnswer', 'CommandOrControl+Shift+9');
  hold('readFileSync', 'keybinds.json', LONG);
  const next = shortcuts();
  next.setKeybind('general:process-screenshots', 'CommandOrControl+Shift+7');
  next.setKeybind('chat:clarify', 'CommandOrControl+Shift+6');
  assert.deepEqual(['general:process-screenshots', 'chat:clarify'].map((id) => next.getKeybind(id)), ['CommandOrControl+Shift+7', 'CommandOrControl+Shift+6'], 'the second change keeps the first');
  t.mock.timers.tick(5000);
  held.clear();
  t.mock.timers.tick(10_000);
  const after = shortcuts();
  assert.deepEqual(['chat:whatToAnswer', 'general:process-screenshots', 'chat:clarify'].map((id) => after.getKeybind(id)),
    ['CommandOrControl+Shift+9', 'CommandOrControl+Shift+7', 'CommandOrControl+Shift+6']);
});

test('shortcuts: the last of several changes made meanwhile is the one that is kept', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  shortcuts().setKeybind('chat:whatToAnswer', 'CommandOrControl+Shift+9');
  hold('readFileSync', 'keybinds.json', LONG);
  const next = shortcuts();
  for (const id of ['chat:clarify', 'general:process-screenshots', 'chat:clarify']) next.setKeybind(id, 'CommandOrControl+Shift+7');
  held.clear();
  t.mock.timers.tick(5000);
  for (const m of [next, shortcuts()]) {
    assert.equal(m.getKeybind('chat:clarify'), 'CommandOrControl+Shift+7');
    assert.notEqual(m.getKeybind('general:process-screenshots'), 'CommandOrControl+Shift+7');
  }
});

test('shortcuts: a file that may be read but not replaced is tried again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const now = shortcuts();
  hold('renameSync', 'keybinds.json', LONG);
  now.setKeybind('chat:clarify', 'CommandOrControl+Shift+7');
  held.clear();
  t.mock.timers.tick(5000);
  assert.equal(shortcuts().getKeybind('chat:clarify'), 'CommandOrControl+Shift+7');
});

test('shortcuts: a reset while the file is held is written once it is free, or when the app quits (2026-12-28)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const usual = shortcuts().getKeybind('chat:clarify');
  for (const free of [(m) => { held.clear(); t.mock.timers.tick(5000); }, (m) => { held.clear(); m.writeNow(); }]) {
    const now = shortcuts();
    now.setKeybind('chat:clarify', 'CommandOrControl+Shift+7');
    assert.equal(shortcuts().getKeybind('chat:clarify'), 'CommandOrControl+Shift+7');
    hold('renameSync', 'keybinds.json', LONG);
    now.resetKeybinds();
    assert.equal(now.getKeybind('chat:clarify'), usual);
    free(now);
    assert.equal(shortcuts().getKeybind('chat:clarify'), usual, 'the old shortcut does not come back');
  }
});

test('shortcuts: waiting for the file never holds the app up, and it ends', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  shortcuts().setKeybind('chat:whatToAnswer', 'CommandOrControl+Shift+9');
  hold('readFileSync', 'keybinds.json', LONG);
  const next = shortcuts();
  next.setKeybind('chat:clarify', 'CommandOrControl+Shift+7');
  let chords = 0;
  next.notifyChordsChanged = () => { chords++; };
  const looks = fs.readFileSync; let asked = 0;
  fs.readFileSync = (file, ...rest) => { if (String(file).endsWith('keybinds.json')) asked++; return looks(file, ...rest); };
  const waits = t.mock.method(Atomics, 'wait').mock;
  try { for (let i = 0; i < 1000; i++) t.mock.timers.tick(5000); } finally { fs.readFileSync = looks; }
  assert.equal(asked, 60, 'one look each time, for half an hour');
  assert.equal(waits.callCount(), 0, 'no waiting inside'); // the clock also counts a busy disk
  assert.equal(chords, 0);
  next.setKeybind('chat:clarify', 'CommandOrControl+Shift+6');
  held.clear();
  t.mock.timers.tick(5000);
  assert.equal(chords, 1, 'the keyboard hook of Windows gets the saved shortcuts too');
  assert.equal(shortcuts().getKeybind('chat:whatToAnswer'), 'CommandOrControl+Shift+9');
});

test('shortcuts: held for three minutes, or until the app quits, nothing is lost', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const now = shortcuts();
  hold('renameSync', 'keybinds.json', LONG);
  now.setKeybind('chat:clarify', 'CommandOrControl+Shift+7');
  for (let i = 0; i < 36; i++) { hold('readFileSync', 'keybinds.json', LONG); t.mock.timers.tick(5000); }
  held.clear();
  for (let i = 0; i < 6; i++) t.mock.timers.tick(5000);
  assert.equal(shortcuts().getKeybind('chat:clarify'), 'CommandOrControl+Shift+7');
  hold('renameSync', 'keybinds.json', LONG);
  now.setKeybind('chat:clarify', 'CommandOrControl+Shift+6');
  held.clear();
  now.writeNow();
  assert.equal(shortcuts().getKeybind('chat:clarify'), 'CommandOrControl+Shift+6');
});

test('shortcuts: a file that may be read but not replaced does not hold the app up either', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const now = shortcuts();
  hold('renameSync', 'keybinds.json', LONG);
  now.setKeybind('chat:clarify', 'CommandOrControl+Shift+7');
  const waits = t.mock.method(Atomics, 'wait').mock;
  for (let i = 0; i < 3; i++) { held.clear(); hold('renameSync', 'keybinds.json', LONG); t.mock.timers.tick(30_000); }
  assert.equal(waits.callCount(), 0, 'no waiting inside'); // the clock also counts a busy disk
  held.clear();
  t.mock.timers.tick(30_000);
  assert.equal(shortcuts().getKeybind('chat:clarify'), 'CommandOrControl+Shift+7');
});
