// Two ways a webhook's row in Settings said something untrue (found 2026-12-24).
// A failed delivery waits 30 s or 2 min for its next try, and that wait lived
// only in memory: quitting in it lost the delivery, and the row said
// "Sending…" for good. And a receiver that took the notes but answered with a
// page over 64 KB was reported as "too large to send".
//
// Fake fetch, timers and safeStorage, userData under os.tmpdir(); a "launch" is
// a new registration on the same folder. No platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ipc = require(path.join(REPO, 'dist-electron/electron/services/outputs/connectorsDeliveryIpc.js'));

const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s, 'utf8').reverse(),
    decryptString: (b) => Buffer.from(b).reverse().toString('utf8'),
};
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'natively-webhook-quit-'));
const HOOK = { kind: 'webhook', label: 'CRM', url: 'https://hooks.example.com/in', events: ['note.generated'], folderId: null, includeTranscript: false };
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

/** The app started on `dir`. `waits` is how many waits between tries end; the next one is cut off by the quit. */
function launch(dir, { answer = () => new Response(''), waits = 0, gone = [], folders = {}, pro = true } = {}) {
    const calls = [];
    const timers = [];
    const { webhooks } = ipc.registerConnectorsDeliveryIpc({
        safeHandle: () => {},
        guard: (_fallback, fn) => fn,
        userDataDir: dir,
        safeStorage,
        loadDoc: async (id) => (gone.includes(id) ? null : {
            meetingId: id, title: `Meeting ${id}`, dateIso: '2026-12-23T18:00:00.000Z', dateLabel: '', attendees: [], participants: [],
            sections: [{ heading: 'Summary', bullets: ['Held the price.'] }], actionItems: [], transcript: [],
        }),
        foldersOfMeeting: (id) => folders[id] ?? [],
        listFolders: () => [],
        autoSendSender: async () => ({ ok: true }),
        connectorsAllowed: () => pro,
        fetchImpl: async (_url, init) => {
            calls.push({ id: init.headers['webhook-id'], body: JSON.parse(init.body) });
            return answer(calls.length);
        },
        wait: () => (waits-- > 0 ? Promise.resolve() : new Promise(() => {})),
        timers: { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {} },
    });
    return {
        webhooks, calls, timers,
        row: () => webhooks.list()[0].lastDelivery,
        ready: async (id) => { void ipc.connectorsDelivery.notesReady(id); await settle(); },
        /** The first half minute after the launch. */
        halfMinute: async () => { for (const t of timers.splice(0)) { assert.equal(t.ms, 30_000); t.fn(); } await settle(); },
    };
}
const down = () => new Response('', { status: 503 });

/** A first session that failed once and was quit in the wait. */
async function quitWhileWaiting(opts = {}, hook = HOOK) {
    const dir = tempDir();
    const app = launch(dir, { answer: down, ...opts });
    assert.equal(app.webhooks.create(hook).ok, true);
    assert.equal(app.timers.length, 0, 'no webhooks yet: nothing to do after a launch');
    await app.ready('m1');
    assert.equal(app.row().status, 'pending');
    return { dir, app };
}

test('a try cut off by a quit is made after the next launch, as the same message', async () => {
    const { dir, app: before } = await quitWhileWaiting();
    const app = launch(dir);
    assert.equal(app.calls.length, 0, 'not while the app starts');
    await app.halfMinute();
    assert.equal(app.calls.length, 1);
    assert.deepEqual(app.calls[0], before.calls[0], 'same id, same time, same notes');
    assert.equal(app.row().status, 'success');
    assert.equal(app.row().meetingTitle, 'Meeting m1');

    const later = launch(dir);
    await later.halfMinute();
    assert.equal(later.calls.length, 0, 'delivered once');
});

test('the tries go on where they stopped: three in all', async () => {
    const { dir } = await quitWhileWaiting({ waits: 1 });
    const app = launch(dir, { answer: down, waits: 9 });
    await app.halfMinute();
    assert.equal(app.calls.length, 1, 'two before the quit, one after');
    assert.deepEqual([app.row().status, app.row().message], ['failed', 'hooks.example.com is having trouble right now. Tried 3 times.']);
});

test('what is not wanted any more is not sent, and the row stops saying "Sending"', async () => {
    const inFolder = { ...HOOK, folderId: 'f1' };
    for (const [why, opts, hook, change] of [
        ['the meeting was deleted', { gone: ['m1'] }],
        ['Pro ended', { pro: false }],
        ['it was taken out of the folder', { folders: {} }, inFolder],
        ['the webhook was switched off', {}, HOOK, (w) => w.update(w.list()[0].id, { enabled: false })],
    ]) {
        const { dir } = await quitWhileWaiting({ folders: { m1: ['f1'] } }, hook);
        const app = launch(dir, opts);
        change?.(app.webhooks);
        await app.halfMinute();
        assert.equal(app.calls.length, 0, why);
        assert.deepEqual([app.row().status, app.row().message], ['failed', 'hooks.example.com is having trouble right now.'], why);
    }
});

test('a delivery begun just after the launch is not sent a second time', async () => {
    const { dir } = await quitWhileWaiting();
    const app = launch(dir, { answer: down });
    await app.ready('m2');
    await app.halfMinute();
    assert.deepEqual(app.calls.map((c) => c.body.data.meeting_id), ['m2', 'm1'], 'one try each');
});

test('a row left on "Sending" by an earlier version is put right', async () => {
    const dir = tempDir();
    launch(dir).webhooks.create(HOOK);
    const file = path.join(dir, 'webhooks.enc');
    const saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
    saved.endpoints[0].lastDelivery = { at: 1, status: 'pending', meetingTitle: 'Old', message: 'Could not reach hooks.example.com. Check your internet connection. Trying again shortly.' };
    fs.writeFileSync(file, safeStorage.encryptString(JSON.stringify(saved)));
    const app = launch(dir);
    await app.halfMinute();
    assert.equal(app.calls.length, 0);
    assert.deepEqual(app.row(), { at: 1, status: 'failed', meetingTitle: 'Old', message: 'Could not reach hooks.example.com. Check your internet connection.' });
});

test('the size of the answer does not decide whether the notes arrived', async () => {
    const page = 'x'.repeat(70 * 1024);
    for (const headers of [{}, { 'content-length': String(page.length) }]) {
        const app = launch(tempDir(), { answer: () => new Response(page, { headers }) });
        app.webhooks.create(HOOK);
        await app.ready('m1');
        assert.equal(app.row().status, 'success');
        assert.deepEqual(await app.webhooks.test(app.webhooks.list()[0].id), { ok: true });
    }
    const app = launch(tempDir(), { answer: (n) => new Response(page, { status: n === 1 ? 503 : 200 }), waits: 1 });
    app.webhooks.create(HOOK);
    await app.ready('m1');
    assert.equal(app.calls.length, 2, 'an error page of any size is tried again');
    assert.equal(app.row().status, 'success');
});
