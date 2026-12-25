// The background queue that builds the user's repository briefs (found
// 2026-12-24). A server restart in the middle of a build marked the repository
// failed ("Job not found"). A wait for GitHub's allowance, up to 65 min, held
// up every other repository, also one added meanwhile. And a job that never
// ended was followed for good: the count of failures starts again each time a
// build is accepted.
//
// Scripted client, own clock, temp folder; no network. No platform branches.
import { test } from 'node:test';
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
const { RepoBriefApiError } = dist('repoBriefClient.js');

const result = { repo: { owner: 'a', name: 'b', sha: 'abcdef1' }, tier: 'small', coverage: {}, brief: 'x', index: { files: [], symbols: [], routes: [] }, rawBaseUrl: '', generatedAt: '' };
const forgotten = () => { throw new RepoBriefApiError('job_not_found', 'Job not found', 404); };
const limited = () => { throw new RepoBriefApiError('github_rate_limited', 'GitHub rate limit reached', 503, 3_000_000); };

/** `request(repo, n)` and `status(id, n)` answer the n-th call. Without `held`, waits pass at once on the manager's clock. */
function manager({ request, status = () => null, held }) {
    const calls = { request: 0, status: 0 };
    let t = 1_000_000;
    let waits = 0;
    const m = new RepoBriefManager({
        store: new RepoBriefStore(fs.mkdtempSync(path.join(os.tmpdir(), 'repo-queue-'))),
        client: { request: async (url) => request(url.split('/').pop(), ++calls.request), status: async (id) => status(id, ++calls.status) },
        now: () => t,
        sleep: (ms) => {
            if (held) return new Promise((resolve) => { held.push({ ms, end: () => { t += ms; resolve(); } }); });
            t += ms;
            if (++waits > 3000) m.dispose(); // a queue without an end
            return Promise.resolve();
        },
    });
    const seen = [];
    m.on('changed', (views) => seen.push(...views.map((v) => v.status)));
    const statuses = () => Object.fromEntries(m.list().map((v) => [v.repo, v.status]));
    return { m, calls, seen, statuses };
}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

test('a job the server forgot in the middle of a build is asked for again', async () => {
    const { m, calls, seen, statuses } = manager({
        request: (_repo, n) => ({ id: `j${n}`, status: 'running', stage: 'fetching' }),
        status: (id, n) => (id === 'j2' ? { id, status: 'ready', result } : n === 1 ? { id, status: 'running', stage: 'fetching' } : forgotten()),
    });
    m.add('github.com/a/b');
    await m.kick();
    assert.deepEqual(statuses(), { b: 'ready' });
    assert.equal(calls.request, 2);
    assert.ok(!seen.includes('failed'));
});

test('a wait for GitHub holds up only the repository it is about', async () => {
    const held = [];
    let allowance = false;
    const { m, statuses } = manager({ held, request: (repo) => (repo === 'big' && !allowance ? limited() : { id: repo, status: 'ready', result }) });
    m.add('github.com/a/big');
    m.add('github.com/a/known');
    await settle();
    assert.deepEqual(statuses(), { big: 'building', known: 'ready' });
    m.add('github.com/a/later');
    await settle();
    assert.equal(statuses().later, 'ready', 'one added during the wait');
    assert.deepEqual([held.length, held[0].ms, m.list()[0].error.message], [1, 3_000_000, 'GitHub is limiting requests']);
    allowance = true;
    held[0].end();
    await settle();
    assert.equal(statuses().big, 'ready', 'and it is tried again when its wait ends');
});

test('a build that never finishes is given up, and "Try again" starts afresh', async () => {
    for (const [why, status, message] of [
        ['past its time every time', (id) => ({ id, status: 'running', stage: 'fetching' }), 'The repository took too long to read'],
        ['forgotten every time', forgotten, 'Job not found'],
    ]) {
        let works = false;
        const { m, calls } = manager({ request: (_repo, n) => ({ id: `j${n}`, status: works ? 'ready' : 'running', result }), status });
        m.add('github.com/a/b');
        await m.kick();
        assert.deepEqual([m.list()[0].status, m.list()[0].error?.message], ['failed', message], why);
        assert.ok(calls.request <= 5, `${calls.request} builds asked for`);
        works = true;
        m.refresh('a/b');
        await m.kick();
        assert.equal(m.list()[0].status, 'ready', why);
    }
});

// Also in 3.3.3 (found 2026-12-26): the brief was on disk and no answer used it, until an update succeeded.
for (const [how, during] of [
    ['the update fails', () => { throw new RepoBriefApiError('repo_too_large', 'Too large', 422); }],
    ['the app is closed during the update', () => ({ id: 'k', status: 'running', stage: 'fetching' })],
]) {
    test(`a ready brief is still used after a restart when ${how}`, async () => {
        const store = new RepoBriefStore(fs.mkdtempSync(path.join(os.tmpdir(), 'repo-queue-')));
        let answer = () => ({ id: 'j', status: 'ready', result: { ...result, generatedAt: '2026-12-26T00:00:00Z' } });
        const open = () => new RepoBriefManager({ store, client: { request: async () => answer(), status: async () => answer() }, sleep: () => new Promise((r) => setTimeout(r, 5).unref()) });
        const first = open();
        first.add('github.com/a/b');
        await settle();
        assert.equal(first.readyBriefs().length, 1);
        answer = during;
        first.refresh('a/b');
        await settle();
        first.dispose();
        const again = open();
        await settle();
        assert.equal(again.readyBriefs().length, 1);
        again.dispose();
    });
}
