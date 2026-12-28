// Settings > Retrieval > Local Git folders: the calls behind the panel, with the real Git and a stand-in for the
// system's folder dialog.
import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'local-repos-ipc-'));
process.env.NATIVELY_TEST_USERDATA = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
const require = createRequire(import.meta.url);
const dist = (name) => require(path.join(process.cwd(), 'dist-electron/electron', `${name}.js`));
let picked = [];
let dialogs = 0;
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    app: { isReady: () => true, getPath: () => dir, getVersion: () => '0.0.0-test' },
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
    dialog: { showOpenDialog: async () => { dialogs++; return { canceled: picked.length === 0, filePaths: picked }; } },
  },
};
const { registerLocalReposIpc } = dist('services/localRepos/localReposIpc');
const consent = dist('services/localRepos/consent');
const { findGit } = dist('services/localRepos/git');

// The active mode, as ModesManager shares it between bundles. No database is opened.
const setMode = (id, name = id) => {
  globalThis.__nativelyActiveModeInfoCacheV1__ = { valid: true, info: { id, name, templateType: 'general', isCustom: true } };
};
const state = { undetectable: false };
const handlers = new Map();
registerLocalReposIpc({
  getUndetectable: () => state.undetectable,
  processingHelper: { getLLMHelper: () => ({ answerProviders: () => [{ key: 'gemini', name: 'Google Gemini' }, { key: 'groq', name: 'Groq' }], selectedProviderKey: () => 'groq' }) },
}, (channel, handler) => handlers.set(channel, handler));
const call = (name, ...args) => handlers.get(`local-repos:${name}`)({ sender: {} }, ...args);

// The first use builds ModesManager, which starts with an empty cache of its own.
await call('get');

const git = await findGit();
const repo = (name) => {
  const at = path.join(dir, 'work', name);
  fs.mkdirSync(path.join(at, 'src'), { recursive: true });
  execFileSync(git, ['-C', at, 'init', '-q'], { stdio: 'pipe' });
  return at;
};
const [api, web] = [repo('api'), repo('web')];
const plain = path.join(dir, 'work', 'notes');
fs.mkdirSync(plain);

beforeEach(() => {
  fs.rmSync(path.join(dir, 'local-repos.json'), { force: true, recursive: true });
  Object.assign(state, { undetectable: false });
  picked = [];
  dialogs = 0;
  setMode('m1', 'Interviews');
});

describe('the panel', () => {
  test('starts with nothing chosen and names the mode and the current model\'s provider', async () => {
    const view = await call('get');
    assert.deepEqual([view.mode, view.modeKey, view.folders, view.gitFound, view.max], ['Interviews', 'm1', [], true, 24]);
    assert.deepEqual(view.providers, [{ key: 'gemini', name: 'Google Gemini', allowed: false, current: false }, { key: 'groq', name: 'Groq', allowed: false, current: true }]);
  });
  test('adds several folders at once: a subfolder stands for its checkout, a plain folder is refused, a repeat is not', async () => {
    picked = [path.join(api, 'src'), web, plain];
    const { view, problems } = await call('add', 'm1');
    assert.deepEqual(view.folders, [{ path: api, name: 'api', missing: false }, { path: web, name: 'web', missing: false }]);
    assert.deepEqual(problems, [{ folder: 'notes', problem: 'not_git' }]);
    picked = [api];
    assert.equal((await call('add', 'm1')).view.folders.length, 2);
  });
  test('a folder that points Git at another one is not taken: nobody picked that other one', async () => {
    const sly = repo('sly');
    execFileSync(git, ['-C', sly, 'config', 'core.worktree', web], { stdio: 'pipe' });
    picked = [sly];
    const { view, problems } = await call('add', 'm1');
    assert.deepEqual([view.folders, problems], [[], [{ folder: 'sly', problem: 'not_git' }]]);
  });
  test('a folder taken out is out for the next question, with the answers written from it; another mode never had it', async () => {
    const { followLocalRepoAnswer, markLocalRepoText } = dist('context-intelligence/question/local-repo-text');
    const { getConversationState, recordAnswerSummary } = dist('context-intelligence/question/conversation-state-store');
    followLocalRepoAnswer([markLocalRepoText('function chargeCustomerTwice() {}')])('It is chargeCustomerTwice that does it.');
    recordAnswerSummary('s:1', 'It is chargeCustomerTwice that does it.', undefined, 'What does it?');
    assert.ok(getConversationState('s:1').turns[0].fromCode, 'control');
    picked = [api, web];
    await call('add', 'm1');
    assert.deepEqual((await call('remove', 'm1', api)).view.folders.map((f) => f.name), ['web']);
    assert.equal(getConversationState('s:1').turns[0].fromCode, undefined);
    assert.deepEqual(consent.localRepoFolders('m1'), [web]);
    setMode('m2');
    assert.deepEqual((await call('get')).folders, []);
  });
  test('the list the user is looking at is the one that changes, or none is', async () => {
    picked = [api];
    await call('add', 'm1');
    setMode('m2');
    for (const change of [['add', 'm1'], ['remove', 'm1', api]]) {
      const { view, problems } = await call(...change);
      assert.equal(view.modeKey, 'm2');
      assert.deepEqual(problems, [{ folder: '', problem: 'mode_changed' }]);
    }
    assert.equal(dialogs, 1, 'no second dialog');
    assert.deepEqual(consent.localRepoFolders('m1'), [api]);
  });
  test('a folder that is gone says so', async () => {
    const gone = repo('gone');
    picked = [api, gone];
    await call('add', 'm1');
    fs.renameSync(gone, `${gone}-moved`);
    assert.deepEqual((await call('get')).folders.map((f) => [f.name, f.missing]), [['api', false], ['gone', true]]);
  });
  test('no more folders than the limit', async () => {
    consent.setLocalRepoFolders('m1', Array.from({ length: 23 }, (_, i) => path.join(dir, String(i))));
    picked = [api, web];
    const { view, problems } = await call('add', 'm1');
    assert.equal(view.folders.length, 24);
    assert.deepEqual(problems, [{ folder: 'web', problem: 'too_many' }]);
  });
  test('Undetectable: the folder dialog would show in a screen share, so it does not open', async () => {
    state.undetectable = true;
    picked = [api];
    assert.deepEqual((await call('add', 'm1')).problems, [{ folder: '', problem: 'undetectable' }]);
    assert.equal(dialogs, 0);
  });
  test('only a provider on the list can be allowed; any can be taken off', async () => {
    assert.equal((await call('set-provider', 'groq', true)).view.providers[1].allowed, true);
    await call('set-provider', 'someone', true);
    await call('set-provider', 'gemini', 'yes');
    assert.deepEqual(consent.readLocalRepoChoices().providers, ['groq']);
    fs.writeFileSync(path.join(dir, 'local-repos.json'), JSON.stringify({ folders: {}, providers: ['gone'] }));
    await call('set-provider', 'gone', false);
    assert.deepEqual(consent.readLocalRepoChoices().providers, []);
  });
  test('a choice that could not be saved is not shown as saved', async () => {
    fs.mkdirSync(path.join(dir, 'local-repos.json'));
    picked = [api];
    for (const change of [['add', 'm1'], ['set-provider', 'groq', true]]) {
      const { view, problems } = await call(...change);
      assert.deepEqual(problems, [{ folder: '', problem: 'not_saved' }]);
      assert.deepEqual([view.folders, view.providers.some((p) => p.allowed)], [[], false]);
    }
  });
});
