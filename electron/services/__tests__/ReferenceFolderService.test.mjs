import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import {
    ReferenceFolderService,
} from '../../../dist-electron/electron/services/ReferenceFolderService.js';

async function waitFor(predicate) {
    for (let attempt = 0; attempt < 200; attempt++) {
        if (predicate()) return;
        await sleep(25);
    }
    assert.fail('Reference folder did not reach the expected state');
}

async function harness(t, { extract, folders = new Map() } = {}) {
    const directory = await mkdtemp(path.join(tmpdir(), 'natively-reference-service-'));
    const files = new Map();
    const writes = [];
    let sequence = 0;
    const service = new ReferenceFolderService({
        canSync: () => true,
        accepts: (filePath) => filePath.endsWith('.md'),
        extract: extract ?? (async (filePath) => ({ content: await readFile(filePath, 'utf8') })),
        onStatus: () => {},
        store: {
            list: () => [...folders].map(([modeId, rootPath]) => ({ modeId, rootPath })),
            get: (modeId) => folders.get(modeId) ?? null,
            attach: (modeId, rootPath) => {
                if (folders.has(modeId)) throw new Error('Already attached');
                folders.set(modeId, rootPath);
            },
            disconnect: (modeId) => {
                folders.delete(modeId);
                for (const [id, file] of files) {
                    if (file.modeId === modeId) files.delete(id);
                }
            },
            files: (modeId) => [...files.values()].filter(file => file.modeId === modeId),
            updateFingerprint: (id, fingerprint) => { files.get(id).fingerprint = fingerprint; },
            replace: async ({ modeId, fileName, content, watchedSource }) => {
                assert.equal(folders.get(modeId), watchedSource.rootPath);
                for (const [id, file] of files) {
                    if (file.modeId === modeId && file.relativePath === fileName) files.delete(id);
                }
                const id = String(++sequence);
                files.set(id, { id, modeId, content, ...watchedSource });
                writes.push(content);
            },
            remove: (id) => { files.delete(id); },
        },
    });
    t.after(async () => {
        service.dispose();
        await rm(directory, { recursive: true, force: true });
    });
    return { directory, folders, service, files, writes };
}

test('one mode tracks adds, edits and deletes without affecting another mode', async (t) => {
    const { directory, service, files, writes } = await harness(t);
    const alpha = path.join(directory, 'alpha');
    const beta = path.join(directory, 'beta');
    await Promise.all([mkdir(alpha), mkdir(beta)]);
    const first = path.join(alpha, 'decision.md');
    const other = path.join(beta, 'decision.md');
    await Promise.all([writeFile(first, 'alpha Tuesday'), writeFile(other, 'beta Monday')]);
    await service.attach('alpha', alpha);
    await service.attach('beta', beta);
    await waitFor(() => files.size === 2);
    assert.deepEqual([...files.values()].map(file => [file.modeId, file.content]).sort(), [
        ['alpha', 'alpha Tuesday'], ['beta', 'beta Monday'],
    ]);

    await writeFile(first, 'alpha Thursday');
    await waitFor(() => [...files.values()].some(file => file.content === 'alpha Thursday'));
    assert.equal(files.size, 2);
    await writeFile(first, 'alpha Thursday');
    service.refresh('alpha');
    await waitFor(() => service.getStatus('alpha')?.state === 'ready');
    assert.equal(writes.filter(value => value === 'alpha Thursday').length, 1);

    await unlink(first);
    await waitFor(() => files.size === 1);
    assert.equal([...files.values()][0].content, 'beta Monday');
});

test('an unavailable folder and a failed parse preserve its last indexed version', async (t) => {
    const { directory, service, files } = await harness(t, {
        extract: async (filePath) => {
            const content = await readFile(filePath, 'utf8');
            if (content === 'broken') throw new Error('Cannot parse');
            return { content };
        },
    });
    const root = path.join(directory, 'project');
    const file = path.join(root, 'decision.md');
    await mkdir(root);
    await writeFile(file, 'good version');
    await service.attach('mode', root);
    await waitFor(() => files.size === 1);

    await writeFile(file, 'broken');
    service.refresh('mode');
    await waitFor(() => service.getStatus('mode')?.failedCount === 1);
    assert.equal([...files.values()][0].content, 'good version');

    await rename(root, path.join(directory, 'offline'));
    service.refresh('mode');
    await waitFor(() => service.getStatus('mode')?.state === 'unavailable');
    assert.equal([...files.values()][0].content, 'good version');
});

test('disconnect invalidates an in-flight parse even if the same folder is reattached', async (t) => {
    let parsing = false;
    const { promise: unblock, resolve: release } = Promise.withResolvers();
    t.after(release);
    const { directory, service, files, writes } = await harness(t, {
        extract: async (filePath) => {
            const content = await readFile(filePath, 'utf8');
            if (content === 'old version') {
                parsing = true;
                await unblock;
            }
            return { content };
        },
    });
    const file = path.join(directory, 'decision.md');
    await writeFile(file, 'old version');
    await service.attach('mode', directory);
    await waitFor(() => parsing);
    service.disconnect('mode');
    assert.equal(service.getStatus('mode'), null);
    await writeFile(file, 'new version');
    await service.attach('mode', directory);
    release();
    await waitFor(() => files.size === 1);
    assert.deepEqual(writes, ['new version']);
});

test('starting the service reconciles a previously attached folder', async (t) => {
    const { directory, service, files, folders } = await harness(t);
    const { realpath } = await import('node:fs/promises');
    folders.set('mode', await realpath(directory));
    await writeFile(path.join(directory, 'added-while-closed.md'), 'decision after restart');
    service.start();
    await waitFor(() => service.getStatus('mode')?.state === 'ready');
    assert.equal([...files.values()][0]?.content, 'decision after restart');
});
