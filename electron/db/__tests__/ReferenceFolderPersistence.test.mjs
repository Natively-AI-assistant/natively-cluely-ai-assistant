import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const dbModule = fileURLToPath(new URL('../../../dist-electron/electron/db/DatabaseManager.js', import.meta.url));
const hybridModule = fileURLToPath(new URL('../../../dist-electron/electron/services/modes/ModeHybridRetriever.js', import.meta.url));

let tempDirectory;
let originalUserData;
let db;

function reopen() {
    db?.close();
    delete require.cache[dbModule];
    db = require(dbModule).DatabaseManager.getInstance();
    assert.ok(db.isAvailable(), 'the fixture requires a real SQLite connection');
}

beforeEach(() => {
    originalUserData = process.env.NATIVELY_TEST_USERDATA;
    tempDirectory = mkdtempSync(join(tmpdir(), 'natively-reference-folder-test-'));
    process.env.NATIVELY_TEST_USERDATA = tempDirectory;
    reopen();
});

afterEach(() => {
    db?.close();
    db = undefined;
    delete require.cache[dbModule];
    if (originalUserData === undefined) delete process.env.NATIVELY_TEST_USERDATA;
    else process.env.NATIVELY_TEST_USERDATA = originalUserData;
    rmSync(tempDirectory, { recursive: true, force: true });
});

function addMode(id) {
    db.createMode({ id, name: id, templateType: 'team-meet', customContext: '' });
}

function reference(id, modeId, content) {
    return { id, modeId, fileName: 'notes/release.md', content, createdAt: '2026-11-29T00:00:00Z' };
}

function source(rootPath, revision) {
    return { rootPath, relativePath: 'notes/release.md', fingerprint: `fingerprint-${revision}`, contentSha256: `hash-${revision}` };
}

test('migration from version 33 preserves manual reference files', () => {
    addMode('mode-old');
    const manual = reference('manual-old', 'mode-old', 'Existing manually uploaded note');
    db.addReferenceFile(manual);
    db.getDb().exec('DROP TABLE mode_reference_folder_files; DROP TABLE mode_reference_folders;');
    db.getDb().pragma('user_version = 33');

    reopen();

    assert.ok(db.getDb().pragma('user_version', { simple: true }) >= 34);
    assert.deepEqual(db.getModeReferenceFolders(), []);
    assert.equal(db.getReferenceFiles('mode-old')[0].content, manual.content);
    assert.equal(db.isModeReferenceFolderManaged(manual.id), false);
});

test('folder ownership and relative names stay isolated across a database restart', () => {
    addMode('mode-a');
    addMode('mode-b');
    const folderA = join(tempDirectory, 'project A');
    const folderB = join(tempDirectory, 'project B');
    db.attachModeReferenceFolder('mode-a', folderA);
    db.attachModeReferenceFolder('mode-b', folderB);
    assert.throws(() => db.attachModeReferenceFolder('mode-a', folderB), /UNIQUE/);
    db.addWatchedReferenceFile(reference('ref_folder_a', 'mode-a', 'Project A release'), source(folderA, 1));
    db.addWatchedReferenceFile(reference('ref_folder_b', 'mode-b', 'Project B release'), source(folderB, 1));
    db.addReferenceFile(reference('manual-a', 'mode-a', 'Manual note with the same name'));
    db.updateModeReferenceFolderFileFingerprint('ref_folder_a', 'observed-new-identity');

    reopen();

    assert.equal(db.getModeReferenceFolder('mode-a'), folderA);
    assert.deepEqual(db.getModeReferenceFolderFiles('mode-a'), [
        { id: 'ref_folder_a', relativePath: 'notes/release.md', fingerprint: 'observed-new-identity', contentSha256: 'hash-1' },
    ]);
    assert.equal(db.countReferenceFiles('mode-a'), 2);
    assert.equal(db.getReferenceFiles('mode-b')[0].content, 'Project B release');
    assert.deepEqual(db.deleteModeReferenceFolder('mode-a'), ['ref_folder_a']);
    assert.deepEqual(db.getReferenceFiles('mode-a').map(file => file.id), ['manual-a']);
    assert.equal(db.countReferenceFiles('mode-a'), 1);
    assert.equal(db.getModeReferenceFolder('mode-a'), null);
    assert.equal(db.getModeReferenceFolder('mode-b'), folderB);
    db.deleteMode('mode-b');
    assert.equal(db.getModeReferenceFolder('mode-b'), null);
    assert.equal(db.isModeReferenceFolderManaged('ref_folder_b'), false);
});

test('replacing a watched file rolls back on failure and refuses a stale folder root', () => {
    addMode('mode-a');
    const root = join(tempDirectory, 'project');
    db.attachModeReferenceFolder('mode-a', root);
    const original = reference('ref_folder_old', 'mode-a', 'Old reference detail');
    db.addWatchedReferenceFile(original, source(root, 1));
    db.addReferenceFile(reference('already-used', 'mode-a', 'Manual reference'));

    assert.throws(() => db.addWatchedReferenceFile(reference('already-used', 'mode-a', 'Collision'), source(root, 2)), /UNIQUE/);
    assert.throws(() => db.addWatchedReferenceFile(reference('ref_folder_wrong_root', 'mode-a', 'Old root'), source(join(root, 'old'), 2)), /folder changed/);
    assert.equal(db.getModeReferenceFolderFiles('mode-a')[0].id, original.id);
    assert.equal(db.getReferenceFiles('mode-a').find(file => file.id === original.id).content, original.content);

    const fresh = reference('ref_folder_new', 'mode-a', 'Corrected reference detail');
    assert.equal(db.addWatchedReferenceFile(fresh, source(root, 2)), original.id);
    assert.equal(db.getReferenceFiles('mode-a').some(file => file.id === original.id), false);
    assert.equal(db.isModeReferenceFolderManaged(fresh.id), true);
    db.deleteReferenceFile(fresh.id);
    assert.deepEqual(db.getModeReferenceFolderFiles('mode-a'), []);
    assert.deepEqual(db.getReferenceFiles('mode-a').map(file => file.id), ['already-used']);
});

test('an embedding request already in flight cannot repopulate a disconnected file', { timeout: 5000 }, async () => {
    addMode('mode-a');
    const root = join(tempDirectory, 'project');
    db.attachModeReferenceFolder('mode-a', root);
    const original = reference('ref_folder_old', 'mode-a', 'The planned release requires a synthetic review.');
    db.addWatchedReferenceFile(original, source(root, 1));

    let entered;
    let finish;
    const embeddingStarted = new Promise(resolve => { entered = resolve; });
    const embeddingResult = new Promise(resolve => { finish = resolve; });
    const space = 'test:folder:3';
    let providerCalls = 0;
    const pipeline = {
        isReady: () => true,
        getActiveSpaceKey: () => space,
        async getEmbeddingsWithFallback(chunks) {
            providerCalls++;
            entered();
            await embeddingResult;
            return { embeddings: chunks.map(() => [1, 0, 0]), space };
        },
    };

    const { ModeHybridRetriever } = require(hybridModule);
    const retriever = new ModeHybridRetriever(db.getDb(), {}, pipeline);
    const indexing = retriever.indexFile(original);
    await embeddingStarted;
    db.deleteModeReferenceFolder('mode-a');
    retriever.removeFileIndex(original.id);
    finish();
    await indexing;
    await retriever.indexFile(original);

    assert.equal(providerCalls, 1);
    assert.equal(db.getDb().prepare('SELECT count(*) AS count FROM mode_reference_chunks WHERE file_id = ?').get(original.id).count, 0);
    assert.equal(db.getDb().prepare('SELECT count(*) AS count FROM mode_reference_index_state WHERE file_id = ?').get(original.id).count, 0);
});

test('retrieval uses the edited source passage and stops returning it after deletion', { timeout: 10_000 }, async (t) => {
    const { ReferenceFolderService } = require('../../../dist-electron/electron/services/ReferenceFolderService.js');
    const { extractSafeDocumentText } = require('../../../dist-electron/electron/services/SafeDocumentTextExtractor.js');
    const { ModeHybridRetriever } = require(hybridModule);
    const modeId = 'mode-a';
    addMode(modeId);
    const root = join(tempDirectory, 'project');
    mkdirSync(root);
    const file = join(root, 'release.md');
    writeFileSync(file, 'The release approval is scheduled for Tuesday at 2 p.m. Eastern.');

    // Real file extraction, SQLite and retrieval. No model or network is needed
    // to test which original passage the live answer path receives.
    const pipeline = { isReady: () => false, getActiveSpaceKey: () => undefined };
    const retriever = new ModeHybridRetriever(db.getDb(), {}, pipeline);
    let revision = 0;
    const service = new ReferenceFolderService({
        canSync: () => true,
        accepts: (filePath) => filePath.endsWith('.md'),
        extract: extractSafeDocumentText,
        onStatus: () => {},
        store: {
            list: () => db.getModeReferenceFolders(),
            get: (id) => db.getModeReferenceFolder(id),
            attach: (id, rootPath) => db.attachModeReferenceFolder(id, rootPath),
            disconnect: (id) => db.deleteModeReferenceFolder(id),
            files: (id) => db.getModeReferenceFolderFiles(id),
            updateFingerprint: (id, fingerprint) => db.updateModeReferenceFolderFileFingerprint(id, fingerprint),
            replace: async (input) => {
                const { watchedSource, ...document } = input;
                const value = { ...document, id: `ref_folder_live_${++revision}`, createdAt: new Date().toISOString() };
                const previous = db.addWatchedReferenceFile(value, watchedSource);
                if (previous) retriever.removeFileIndex(previous);
                await retriever.indexFile(value);
            },
            remove: (id) => {
                db.deleteReferenceFile(id);
                retriever.removeFileIndex(id);
            },
        },
    });
    t.after(() => service.dispose());
    const waitFor = async (predicate) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            if (predicate()) return;
            await sleep(25);
        }
        assert.fail('Reference folder did not reach the expected state');
    };
    const retrieve = () => retriever.retrieve({
        query: 'When is the release approval scheduled?',
        modeId,
        files: db.getReferenceFiles(modeId).map(row => ({
            id: row.id, modeId: row.mode_id, fileName: row.file_name, content: row.content, createdAt: row.created_at,
        })),
        tokenBudget: 1000,
        topK: 3,
    });

    await service.attach(modeId, root);
    await waitFor(() => service.getStatus(modeId)?.state === 'ready');
    assert.ok((await retrieve()).chunks.some(chunk => chunk.fileName === 'release.md' && chunk.text.includes('Tuesday')));

    writeFileSync(file, 'The release approval is scheduled for Thursday at 4 p.m. Eastern.');
    await waitFor(() => revision === 2 && service.getStatus(modeId)?.state === 'ready');
    const current = (await retrieve()).chunks.map(chunk => chunk.text).join(' ');
    assert.match(current, /Thursday/);
    assert.doesNotMatch(current, /Tuesday/);

    unlinkSync(file);
    await waitFor(() => db.countReferenceFiles(modeId) === 0 && service.getStatus(modeId)?.state === 'ready');
    assert.deepEqual((await retrieve()).chunks, []);
});
