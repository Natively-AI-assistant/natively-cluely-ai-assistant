// One failed read of connections.enc (a Windows scanner holding it, a closed
// Keychain) was remembered as "no connections". Opening Settings > Connectors
// then saved a port for the local MCP server into that empty state, over every
// Slack, Notion and CRM connection (found 2026-12-24). The writing samples of a
// mode had the same flaw: the next sample replaced all the others.
//
// The outputs IPC runs with a stub for `electron`; the lock and the Keychain are
// simulated, so the same assertions hold on macOS and Windows.
//
// Run (after `npm run build:electron`):
//   node scripts/run-with-env.mjs --default-tmpdir NATIVELY_TEST_USERDATA=natively-test-userdata \
//     --set ELECTRON_RUN_AS_NODE=1 -- electron --test <this file>
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OUT = path.join(REPO, 'dist-electron/electron/services/outputs');
const { ConnectionsStore, CONNECTIONS_FILE } = require(path.join(OUT, 'connectionsStore.js'));
const { WritingStyleService, styleFileForMode } = require(path.join(OUT, 'writingStyle.js'));

const flip = (b) => Buffer.from(b.map((v) => v ^ 0x5a));
const goodSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => flip(Buffer.from(s, 'utf8')),
    decryptString: (b) => flip(b).toString('utf8'),
};
/** What the running app sees; a test swaps parts of it. */
let safe;
let dir;
let locked;
const originalLoad = Module._load;
const readFileSync = fs.readFileSync;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-connections-kept-'));
    safe = { ...goodSafe };
    locked = null;
    // A file another program holds: every read of it fails until the test lets go.
    fs.readFileSync = (file, ...rest) => {
        if (locked && String(file).endsWith(locked)) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        return readFileSync(file, ...rest);
    };
    // The short waits between tries, without the waiting.
    mock.method(Atomics, 'wait', () => 'timed-out');
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-24T10:00:00.000Z') });
    Module._load = function load(request, ...rest) {
        if (request !== 'electron') return originalLoad.call(this, request, ...rest);
        return {
            app: { getPath: () => dir, isPackaged: false, isReady: () => true, getVersion: () => '0.0.0', getLocale: () => 'en-US', on() {}, once() {}, whenReady: () => Promise.resolve(), focus() {} },
            BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
            safeStorage: { isEncryptionAvailable: () => safe.isEncryptionAvailable(), encryptString: (s) => safe.encryptString(s), decryptString: (b) => safe.decryptString(b) },
            dialog: {}, shell: {}, clipboard: {}, ipcMain: { handle() {}, on() {} },
            Notification: class { static isSupported() { return false; } on() {} show() {} },
        };
    };
});
afterEach(() => {
    fs.readFileSync = readFileSync;
    Module._load = originalLoad;
    mock.timers.reset();
    mock.restoreAll();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** A launch of the app: the outputs IPC with nothing in memory yet. */
function launch() {
    const file = require.resolve(path.join(OUT, 'outputsIpc.js'));
    delete require.cache[file];
    const sender = {};
    const handlers = new Map();
    require(file).registerOutputsIpc({
        getWindowHelper: () => ({ getLauncherWindow: () => ({ isDestroyed: () => false, webContents: sender }) }),
        getUndetectable: () => false,
        processingHelper: { getLLMHelper: () => null },
    }, (channel, fn) => handlers.set(channel, fn), { connectorsAllowed: () => true });
    return (channel, ...args) => handlers.get(channel)({ sender }, ...args);
}
const savedFile = () => readFileSync(path.join(dir, CONNECTIONS_FILE)).toString('base64');
const shown = (s) => ({ slack: s.slack.webhooks.length, notion: s.notion.connected, hubspot: s.hubspot.connected, address: s.mcp.url });
/** A user with three connections, who has looked at Settings > Connectors before. */
async function connectedUser() {
    const store = new ConnectionsStore({ userDataDir: dir, safeStorage: goodSafe });
    store.addSlackWebhook('team', 'https://hooks.slack.com/services/T/B/x');
    store.setToken('notion', 'secret_notion');
    store.setToken('hubspot', 'pat-1');
    const before = shown(await launch()('outputs:get-connections'));
    assert.deepEqual({ ...before, address: typeof before.address }, { slack: 1, notion: true, hubspot: true, address: 'string' });
    return before;
}

for (const [what, start, end] of [
    ['the file is held by another program', () => { locked = CONNECTIONS_FILE; }, () => { locked = null; }],
    ['the Keychain is closed', () => { safe.isEncryptionAvailable = () => false; }, () => { safe = { ...goodSafe }; }],
    ['the file does not decrypt', () => { safe.decryptString = () => { throw new Error('refused'); }; }, () => { safe = { ...goodSafe }; }],
]) {
    test(`opening Connectors while ${what} changes nothing, and the connections come back`, async () => {
        const before = await connectedUser();
        const file = savedFile();
        start();
        const call = launch();
        assert.equal((await call('outputs:get-connections')).notion.connected, false, 'not known right now');
        assert.equal(savedFile(), file, 'the saved connections are not touched');
        end();
        mock.timers.tick(3_000);
        assert.deepEqual(shown(await call('outputs:get-connections')), before, 'the same session shows them again');
        assert.deepEqual(shown(await launch()('outputs:get-connections')), before, 'and so does the next launch');
    });
}

test('a connection added while the file is locked lasts for the session; the saved ones stay on disk', async () => {
    const before = await connectedUser();
    const file = savedFile();
    locked = CONNECTIONS_FILE;
    const store = new ConnectionsStore({ userDataDir: dir, safeStorage: safe });
    assert.equal(store.setToken('attio', 'at-1'), false, 'the caller says it is kept until Natively quits');
    locked = null;
    assert.equal(store.setToken('affinity', 'af-1'), false);
    assert.equal(store.token('attio'), 'at-1');
    assert.equal(savedFile(), file);
    assert.deepEqual(shown(await launch()('outputs:get-connections')), before);
});

test('a file from another Keychain key never decrypts: the next connection the user adds replaces it', async () => {
    await connectedUser();
    safe.decryptString = (b) => { if (b[0] !== 0x21) throw new Error('other key'); return goodSafe.decryptString(b.subarray(1)); };
    safe.encryptString = (s) => Buffer.concat([Buffer.from([0x21]), goodSafe.encryptString(s)]);
    const store = new ConnectionsStore({ userDataDir: dir, safeStorage: safe });
    assert.equal(store.token('notion'), null);
    assert.equal(store.setToken('notion', 'ntn_new'), true, 'saved, not only for this session');
    assert.equal(new ConnectionsStore({ userDataDir: dir, safeStorage: safe }).token('notion'), 'ntn_new');
});

test('a writing sample added while the samples are locked never replaces the saved ones', () => {
    const text = (n) => `Hi all, sample number ${n}: thanks for the call, I will send the sheet on Friday.`;
    const count = () => new WritingStyleService({ dir, modeId: 'm1' }).status().sampleCount;
    const first = new WritingStyleService({ dir, modeId: 'm1' });
    first.addSample(text(1), 'pasted');
    first.addSample(text(2), 'pasted');

    locked = styleFileForMode('m1');
    const svc = new WritingStyleService({ dir, modeId: 'm1' });
    assert.equal(svc.status().sampleCount, 0, 'nothing to show, and no failure either');
    // Settings keeps the pasted text in its box and says "Something went wrong. Try again."
    assert.throws(() => svc.addSample(text(3), 'pasted'));
    assert.equal(svc.recordFollowUp(text(4), text(5)), false, 'a sent follow-up is only not learned from');
    locked = null;
    assert.equal(count(), 2, 'both samples are still on disk');
    assert.equal(svc.recordFollowUp(text(4), text(5)), true);
    svc.addSample(text(3), 'pasted');
    assert.equal(count(), 4);
});
