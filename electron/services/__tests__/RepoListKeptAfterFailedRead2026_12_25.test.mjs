// repos.json that could not be read for a moment (a Windows scanner holding it) was taken for "no
// repositories", for the whole session: the next one added was saved over all the others (2026-12-25).
// The connections file had the same flaw: ConnectionsKeptAfterFailedRead2026_12_24.
//
// The real store and queue, a temp folder, a scripted client and a simulated lock, so the same
// assertions hold on macOS and Windows. No platform branches.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => require(path.join(REPO, 'dist-electron/electron/services/repoBrief', p));
const { RepoBriefManager } = dist('RepoBriefManager.js');
const { RepoBriefStore } = dist('RepoBriefStore.js');

const brief = { repo: { owner: 'a', name: 'shop', sha: 'abcdef1' }, tier: 'small', coverage: {}, brief: 'x', index: { files: [], symbols: [], routes: [] }, rawBaseUrl: '', generatedAt: '' };
const readFileSync = fs.readFileSync;
let dir;
let locked;
let reads;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-repos-kept-'));
    const store = new RepoBriefStore(dir);
    const saved = (repo, status) => ({ key: `a/${repo}`, owner: 'a', repo, url: `https://github.com/a/${repo}`, addedAt: 1, updatedAt: 1, status });
    store.saveList([saved('shop', 'ready'), saved('maps', 'failed')]);
    store.saveResult('a/shop', brief);
    locked = true;
    reads = 0;
    fs.readFileSync = (file, ...rest) => {
        if (String(file).startsWith(dir)) reads++;
        if (locked && String(file).endsWith('repos.json')) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        return readFileSync(file, ...rest);
    };
    mock.method(Atomics, 'wait', () => 'timed-out'); // the short waits between tries, without the waiting
});
afterEach(() => {
    fs.readFileSync = readFileSync;
    mock.restoreAll();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** A launch of the app. Its waits end when the test ends them. */
function launch() {
    const waits = [];
    const m = new RepoBriefManager({
        store: new RepoBriefStore(dir),
        client: { request: async () => ({ id: 'j', status: 'ready', result: brief }), status: async () => null },
        sleep: (ms) => new Promise((end) => { waits.push({ ms, end }); }),
    });
    return { m, waits };
}
const shown = (m) => m.list().map((r) => r.repo);
const onDisk = () => JSON.parse(readFileSync(path.join(dir, 'repos.json'), 'utf8')).repos.map((r) => r.repo);
const settle = () => new Promise((r) => setImmediate(r));

test('a repository added while the list cannot be read never replaces the saved ones', async () => {
    const { m } = launch();
    assert.deepEqual(shown(m), [], 'not known right now, and no failure either');
    // Project Intel keeps the link in its box and shows this below it.
    assert.deepEqual(m.add('github.com/a/new'), { ok: false, error: 'Could not add this repository.' });
    assert.deepEqual(onDisk(), ['shop', 'maps']);
    locked = false;
    assert.equal(m.add('github.com/a/new').ok, true);
    await settle();
    assert.deepEqual(onDisk(), ['shop', 'maps', 'new']);
    m.dispose();
});

test('the list comes back in the same session, for the page and for answers', async () => {
    const { m, waits } = launch();
    const seen = [];
    m.on('changed', (views) => seen.push(views.map((r) => r.repo)));
    reads = 0;
    assert.deepEqual(m.readyBriefs(), []);
    assert.equal(reads, 0, 'an answer never waits for the disk');
    locked = false;
    assert.deepEqual(waits.map((w) => w.ms), [3_000]);
    waits[0].end();
    await settle();
    assert.deepEqual(seen, [['shop', 'maps']], 'an open page is told');
    assert.deepEqual(m.readyBriefs().map((b) => b.entry.repo), ['shop']);
    m.dispose();
});

test('a list still held then is read when the page is opened', () => {
    const { m } = launch();
    assert.deepEqual(shown(m), []);
    locked = false;
    assert.deepEqual(shown(m), ['shop', 'maps']);
    assert.equal(m.readyBriefs().length, 1);
    m.dispose();
});
