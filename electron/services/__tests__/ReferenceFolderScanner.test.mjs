import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
    resolveReferenceFolder,
    scanReferenceFolder,
    verifyReferenceFolderEntry,
    watchReferenceFolder,
} from '../../../dist-electron/electron/services/ReferenceFolderScanner.js';

async function fixture(t) {
    const base = await mkdtemp(path.join(os.tmpdir(), 'natively references '));
    t.after(() => rm(base, { recursive: true, force: true }));
    const root = path.join(base, 'Project ñotes');
    await mkdir(root);
    return { base, root: await resolveReferenceFolder(root) };
}

const accepts = (filePath) => path.extname(filePath).toLowerCase() === '.md';
const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir';

test('scan handles nested notes and skips hidden, unsupported, and linked files', async t => {
    const { base, root } = await fixture(t);
    const outside = path.join(base, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'outside.md'), 'Do not read');
    await symlink(outside, path.join(root, 'linked'), directoryLinkType);
    await mkdir(path.join(root, 'decisions'));
    await mkdir(path.join(root, '.hidden'));
    await mkdir(path.join(root, 'node_modules'));
    await writeFile(path.join(root, 'Agenda.MD'), 'agenda');
    await writeFile(path.join(root, 'decisions', 'Approval.md'), 'approved');
    await writeFile(path.join(root, '.private.md'), 'hidden');
    await writeFile(path.join(root, '.hidden', 'notes.md'), 'hidden');
    await writeFile(path.join(root, 'node_modules', 'readme.md'), 'dependency');
    await writeFile(path.join(root, 'image.png'), 'unsupported');

    const files = await scanReferenceFolder(root, accepts);
    assert.deepEqual(files.map(file => file.relativePath).sort(), ['Agenda.MD', 'decisions/Approval.md']);
    for (const file of files) assert.equal(await verifyReferenceFolderEntry(root, file), true);
});

test('verification rejects changed files and an original directory replaced by a symlink', async t => {
    const { base, root } = await fixture(t);
    await mkdir(path.join(root, 'decisions'));
    const original = path.join(root, 'decisions', 'Approval.md');
    await writeFile(original, 'first revision');
    const [first] = await scanReferenceFolder(root, accepts);

    await writeFile(original, 'second revision with a different size');
    assert.equal(await verifyReferenceFolderEntry(root, first), false);
    const [second] = await scanReferenceFolder(root, accepts);
    assert.notEqual(second.fingerprint, first.fingerprint);

    const moved = path.join(base, 'moved');
    await rename(path.join(root, 'decisions'), moved);
    await symlink(moved, path.join(root, 'decisions'), directoryLinkType);
    assert.equal(await verifyReferenceFolderEntry(root, second), false);
    assert.deepEqual(await scanReferenceFolder(root, accepts), []);
});

test('a disappearing file invalidates a scan and a missing root is an error', async t => {
    const { base, root } = await fixture(t);
    const note = path.join(root, 'notes.md');
    await writeFile(note, 'original');
    await assert.rejects(scanReferenceFolder(root, candidate => {
        assert.equal(candidate, note);
        rmSync(candidate);
        return true;
    }), { code: 'ENOENT' });

    const moved = path.join(base, 'moved');
    await rename(root, moved);
    await assert.rejects(scanReferenceFolder(root, accepts), { code: 'ENOENT' });
    await assert.rejects(resolveReferenceFolder(path.parse(root).root), /inside the drive/);
    await symlink(moved, root, directoryLinkType);
    await assert.rejects(resolveReferenceFolder(root), /Select a local reference folder/);
});

test('watcher signals a change in a nested folder', { timeout: 5000 }, async t => {
    const { root } = await fixture(t);
    const nested = path.join(root, 'notes');
    await mkdir(nested);

    let changed;
    const event = new Promise(resolve => { changed = resolve; });
    const stop = watchReferenceFolder(root, changed);
    assert.ok(stop);
    t.after(stop);

    // The product watcher is unref'ed, so keep this test alive until delivery.
    const deadline = new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('Nested change was not delivered')), 4000);
        t.after(() => clearTimeout(timer));
    });
    await writeFile(path.join(nested, 'decision.md'), 'approved');
    await Promise.race([event, deadline]);
});
