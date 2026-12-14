import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { HELP, patchAsarArchive, patchExecutableIntegrity, stageAsarPatch } from '../stage-asar-patch.mjs';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const { readArchiveHeaderSync: readHeaderSync } = require('@electron/asar/lib/disk.js');
// These tests deliberately include future metadata outside the library's current types.
function readArchiveHeaderSync(filename) {
  const result = readHeaderSync(filename);
  return { ...result, header: JSON.parse(result.headerString) };
}
const { Pickle } = require('@electron/asar/lib/pickle.js');
const { getFileIntegrity } = require('@electron/asar/lib/integrity.js');
const { NtExecutable, NtExecutableResource } = require('resedit');
const peRequire = createRequire(require.resolve('resedit'));
const { calculateCheckSumForPE } = peRequire('pe-library');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const FUSES = Buffer.concat([
  Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'),
  Buffer.from([1, 8]), Buffer.from('10101100'),
]);

function encodeArchive(header, payload) {
  const pickle = Pickle.createEmpty();
  pickle.writeString(typeof header === 'string' ? header : JSON.stringify(header));
  const size = Pickle.createEmpty();
  size.writeUInt32(pickle.toBuffer().length);
  return Buffer.concat([size.toBuffer(), pickle.toBuffer(), payload]);
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'asar patch 测试-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const originalRoot = path.join(root, 'original runtime');
  const replacements = path.join(root, 'replacement files');
  await fs.mkdir(path.join(originalRoot, 'resources', 'app.asar.unpacked', 'native'), { recursive: true });
  await fs.mkdir(replacements);
  const payload = [];
  let offset = 0;
  async function packed(bytes, extra = {}) {
    bytes = Buffer.from(bytes);
    const entry = { size: bytes.length, offset: String(offset), integrity: await getFileIntegrity(Readable.from([bytes])), ...extra };
    payload.push(bytes);
    offset += bytes.length;
    return entry;
  }
  /** @type {Record<string, any>} */
  const header = {
    futureHeaderMetadata: { preserved: ['opaque', 1] },
    files: {
      'untouched.txt': await packed('untouched private data\0\xff', { futureMetadata: { a: 7 }, executable: true }),
      dist: { customDirectoryMetadata: 'keep', files: { 'before.js': await packed('old code') } },
      '资料': { files: { '📄.txt': await packed('original unicode data') } },
      native: { unpacked: true, files: { 'binding.node': { size: 6, unpacked: true, integrity: { opaque: 'leave untouched' } } } },
      'worker.js': { size: 7, unpacked: true, custom: true },
      'packed.node': await packed('MZ\0native'),
      alias: { link: path.join('dist', 'before.js'), custom: 'unchanged' },
      linkedDirectory: { link: 'dist' },
    },
  };
  // Unreferenced data must survive too; reconstructing from entries would lose it.
  payload.push(Buffer.from([0, 255, 9, 8, 7, 6]));
  const sourceArchive = path.join(originalRoot, 'resources', 'app.asar');
  const archiveBytes = encodeArchive(header, Buffer.concat(payload));
  await fs.writeFile(sourceArchive, archiveBytes);
  await fs.writeFile(path.join(originalRoot, 'resources', 'app.asar.unpacked', 'native', 'binding.node'), Buffer.from([0, 255, 1, 2, 3, 4]));
  await fs.writeFile(path.join(originalRoot, 'resources', 'app.asar.unpacked', 'worker.js'), 'worker!');
  await fs.writeFile(path.join(originalRoot, 'runtime.dll'), Buffer.from([0, 13, 255, 7]));
  await fs.writeFile(path.join(originalRoot, 'resources', 'opaque.bundle'), Buffer.from([8, 0, 255, 3]));
  await fs.writeFile(path.join(replacements, 'replacement.js'), 'updated feature');
  await fs.writeFile(path.join(replacements, 'empty.js'), '');
  const manifestPath = path.join(replacements, 'manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify({ 'dist/before.js': './replacement.js', 'new/功能.js': './empty.js' }));
  return { root, originalRoot, replacements, sourceArchive, archiveBytes, header, manifestPath };
}

/** @param {string} headerHash @param {{ list?: unknown[], duplicates?: boolean, checksum?: boolean, fuses?: boolean }} [options] */
function syntheticExe(headerHash, { list, duplicates = false, checksum = false, fuses = true } = {}) {
  const exe = NtExecutable.createEmpty(false, false);
  const text = Buffer.concat([Buffer.from('opaque executable section\0'), fuses ? FUSES : Buffer.from('no fuse wire')]);
  exe.setSectionByEntry(1, {
    info: {
      name: '.text', virtualSize: text.length, virtualAddress: 0, sizeOfRawData: 0,
      pointerToRawData: 0, pointerToRelocations: 0, pointerToLineNumbers: 0,
      numberOfRelocations: 0, numberOfLineNumbers: 0, characteristics: 0x60000020,
    },
    data: Uint8Array.from(text).buffer,
  });
  exe.setExtraData(Buffer.from('opaque overlay\0\xff'));
  const resource = NtExecutableResource.from(exe);
  const integrity = {
    type: 'INTEGRITY', id: 'ELECTRONASAR', lang: 1033, codepage: 1200,
    bin: Uint8Array.from(Buffer.from(JSON.stringify(list ?? [{ file: 'resources\\app.asar', alg: 'SHA256', value: headerHash }]))).buffer,
  };
  resource.entries.push(integrity,
    { type: 10, id: 111, lang: 1041, codepage: 932, bin: Uint8Array.from([0, 255, 42, 1]).buffer },
    { type: 'CUSTOM', id: 'OPAQUE', lang: 1033, codepage: 1200, bin: Uint8Array.from([19, 3, 2, 1]).buffer });
  if (duplicates) resource.entries.push({ ...integrity, lang: 1041 });
  resource.outputResource(exe);
  if (checksum) exe.newHeader.optionalHeader.checkSum = 1;
  return Buffer.from(exe.generate());
}

function entryResources(bytes) {
  return NtExecutableResource.from(NtExecutable.from(bytes)).entries.map((entry) => ({
    ...entry, bin: Buffer.from(entry.bin),
  }));
}

async function assertAbsent(filename) {
  await assert.rejects(fs.lstat(filename), { code: 'ENOENT' });
}

test('archive preserves every untouched entry and payload byte, including Unicode, links, metadata, and unpacked refs', async (t) => {
  const f = await fixture(t);
  const outputArchive = path.join(f.root, 'patched.asar');
  const result = await patchAsarArchive({ ...f, outputArchive });
  const old = readArchiveHeaderSync(f.sourceArchive);
  const next = readArchiveHeaderSync(outputArchive);
  const output = await fs.readFile(outputArchive);
  const originalPayload = f.archiveBytes.subarray(8 + old.headerSize);
  assert.deepEqual(output.subarray(8 + next.headerSize, 8 + next.headerSize + originalPayload.length), originalPayload);
  assert.deepEqual(await fs.readFile(f.sourceArchive), f.archiveBytes);
  for (const key of ['untouched.txt', '资料', 'native', 'worker.js', 'packed.node', 'alias', 'linkedDirectory']) {
    assert.deepEqual(next.header.files[key], old.header.files[key]);
  }
  assert.equal(next.header.futureHeaderMetadata.preserved[0], 'opaque');
  assert.equal(next.header.files.dist.customDirectoryMetadata, 'keep');
  assert.equal(asar.extractFile(outputArchive, path.join('dist', 'before.js')).toString(), 'updated feature');
  assert.equal(asar.extractFile(outputArchive, path.join('new', '功能.js')).length, 0);
  assert.equal(asar.extractFile(outputArchive, path.join('资料', '📄.txt')).toString(), 'original unicode data');
  assert.equal(next.header.files.dist.files['before.js'].offset, String(originalPayload.length));
  assert.equal(result.original.sha256, digest(f.archiveBytes));
  assert.equal(result.staged.sha256, digest(output));
  assert.equal(result.staged.size, output.length);
  assert.equal(result.original.headerSha256, digest(Buffer.from(old.headerString)));
  assert.equal(result.staged.headerSha256, digest(Buffer.from(next.headerString)));
  assert.equal(output.readUInt32LE(12), Buffer.byteLength(next.headerString));
  for (const name of [path.join('dist', 'before.js'), path.join('new', '功能.js')]) {
    const info = asar.statFile(outputArchive, name);
    assert.ok('integrity' in info);
    assert.deepEqual(info.integrity, await getFileIntegrity(Readable.from([asar.extractFile(outputArchive, name)])));
  }
  assert.deepEqual(result.patches.map(({ path: name, action }) => [name, action]), [['dist/before.js', 'replace'], ['new/功能.js', 'add']]);
  assert.deepEqual((await fs.readdir(f.root)).filter((name) => name.endsWith('.tmp')), []);
});

test('integrity follows the installed ASAR convention at a 4 MiB block boundary', async (t) => {
  const f = await fixture(t);
  const bytes = Buffer.alloc(4 * 1024 * 1024, 42);
  await fs.writeFile(path.join(f.replacements, 'boundary.js'), bytes);
  await fs.writeFile(f.manifestPath, JSON.stringify({ 'dist/before.js': './boundary.js' }));
  const outputArchive = path.join(f.root, 'boundary.asar');
  await patchAsarArchive({ ...f, outputArchive });
  const info = asar.statFile(outputArchive, path.join('dist', 'before.js'));
  assert.ok('integrity' in info);
  assert.deepEqual(info.integrity, await getFileIntegrity(Readable.from([bytes])));
  assert.equal(info.integrity.blocks.length, 2);
  assert.equal(info.integrity.blocks[1], digest(Buffer.alloc(0)));
});

test('replacement keeps existing custom integrity block size and other entry metadata', async (t) => {
  const f = await fixture(t);
  f.header.files.dist.files['before.js'].integrity.blockSize = 8;
  f.header.files.dist.files['before.js'].integrity.futureIntegrity = 'preserve';
  f.header.files.dist.files['before.js'].futureEntry = { keep: true };
  const old = readArchiveHeaderSync(f.sourceArchive);
  await fs.writeFile(f.sourceArchive, encodeArchive(f.header, f.archiveBytes.subarray(8 + old.headerSize)));
  const bytes = Buffer.from('1234567890123456');
  await fs.writeFile(path.join(f.replacements, 'replacement.js'), bytes);
  await fs.writeFile(f.manifestPath, JSON.stringify({ 'dist/before.js': './replacement.js' }));
  const outputArchive = path.join(f.root, 'custom.asar');
  await patchAsarArchive({ ...f, outputArchive });
  const info = readArchiveHeaderSync(outputArchive).header.files.dist.files['before.js'];
  assert.deepEqual(info.futureEntry, { keep: true });
  assert.equal(info.integrity.futureIntegrity, 'preserve');
  assert.deepEqual(info.integrity.blocks, [digest(bytes.subarray(0, 8)), digest(bytes.subarray(8)), digest(Buffer.alloc(0))]);
  assert.equal(info.integrity.hash, digest(bytes));
  assert.equal(info.integrity.blockSize, 8);
});

test('invalid manifests are rejected without creating an output archive', async (t) => {
  const f = await fixture(t);
  const replacement = './replacement.js';
  const invalid = [
    '[]', '{}', 'null', '"file"', '{broken}',
    '{"dist/before.js":"./replacement.js","dist/before.js":"./empty.js"}',
    '{"dist/before.js":"./replacement.js","dist/\\u0062efore.js":"./empty.js"}',
    JSON.stringify({ 'dist/before.js': replacement, 'dist/BEFORE.js': replacement }),
    ...['../escape.js', '/absolute.js', 'C:/drive.js', 'dist\\before.js', 'x/../y', 'x//y', './x', 'x/', 'nul.txt', 'trailing./x', 'bad\0.js', 'bad\ud800.js']
      .map((name) => JSON.stringify({ [name]: replacement })),
    ...['alias', 'linkedDirectory/new.js', 'alias/child.js', 'native/binding.node', 'native/new.js', 'worker.js', 'dist', 'packed.node', 'new.node']
      .map((name) => JSON.stringify({ [name]: replacement })),
    JSON.stringify({ 'new.js': 7 }), JSON.stringify({ 'new.js': '' }),
    JSON.stringify({ 'new.js': './missing.js' }), JSON.stringify({ 'new.js': '.' }),
    JSON.stringify({ 'new.js': f.sourceArchive }),
    JSON.stringify({ 'new.js': path.join(f.originalRoot, 'resources', 'app.asar.unpacked', 'worker.js') }),
    JSON.stringify({ 'ancestor': replacement, 'ancestor/child.js': replacement }),
    JSON.stringify({ 'ancestor/child.js': replacement, ancestor: replacement }),
    JSON.stringify({ 'é.js': replacement, 'é.js': replacement }),
  ];
  for (let index = 0; index < invalid.length; index++) {
    await fs.writeFile(f.manifestPath, invalid[index]);
    const outputArchive = path.join(f.root, `invalid-${index}.asar`);
    await assert.rejects(patchAsarArchive({ ...f, outputArchive }), undefined, `manifest ${invalid[index]}`);
    await assertAbsent(outputArchive);
  }
  assert.deepEqual(await fs.readFile(f.sourceArchive), f.archiveBytes);
});

test('rejects native payloads hidden behind script filenames and native original contents', async (t) => {
  const f = await fixture(t);
  const outputArchive = path.join(f.root, 'native.asar');
  await fs.writeFile(path.join(f.replacements, 'replacement.js'), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
  await assert.rejects(patchAsarArchive({ ...f, outputArchive }), /native/);
  await assertAbsent(outputArchive);
  await fs.writeFile(path.join(f.replacements, 'replacement.js'), 'safe JS');
  const payload = Buffer.from('MZ hidden binary');
  await fs.writeFile(f.sourceArchive, encodeArchive({ files: { 'hidden.js': { size: payload.length, offset: '0' } } }, payload));
  await fs.writeFile(f.manifestPath, JSON.stringify({ 'hidden.js': './replacement.js' }));
  await assert.rejects(patchAsarArchive({ ...f, outputArchive }), /native/);
  await assertAbsent(outputArchive);
});

test('duplicate archive entries, traversal names, and out-of-range offsets are rejected', async (t) => {
  const f = await fixture(t);
  const headers = [
    '{"files":{"a":{"size":1,"offset":"0"},"a":{"size":1,"offset":"0"}}}',
    { files: { 'bad/name': { size: 1, offset: '0' } } },
    { files: { '../': { size: 1, offset: '0' } } },
    { files: { a: { size: 1, offset: '0' }, A: { size: 1, offset: '0' } } },
    { files: { a: { size: 10, offset: '999' } } },
  ];
  for (let index = 0; index < headers.length; index++) {
    await fs.writeFile(f.sourceArchive, encodeArchive(headers[index], Buffer.from('a')));
    const outputArchive = path.join(f.root, `bad-header-${index}.asar`);
    await assert.rejects(patchAsarArchive({ ...f, outputArchive }));
    await assertAbsent(outputArchive);
  }
});

test('archive output must be new; an existing file is never replaced', async (t) => {
  const f = await fixture(t);
  const outputArchive = path.join(f.root, 'exists.asar');
  await fs.writeFile(outputArchive, 'keep existing output');
  await assert.rejects(patchAsarArchive({ ...f, outputArchive }), /already exists/);
  assert.equal(await fs.readFile(outputArchive, 'utf8'), 'keep existing output');
  await assert.rejects(patchAsarArchive({ ...f, outputArchive: f.sourceArchive }), /already exists/);
});

test('PE update changes only the 64-byte resource hash; preserves fuses, resources, sections, and overlay', () => {
  const beforeHash = digest('original header');
  const afterHash = digest('new header');
  const original = syntheticExe(beforeHash);
  const staged = patchExecutableIntegrity(original, beforeHash, afterHash, 'win32');
  const offset = original.indexOf(beforeHash);
  const expected = Buffer.from(original);
  expected.write(afterHash, offset, 64, 'ascii');
  assert.deepEqual(staged, expected);
  assert.equal(staged.length, original.length);
  const oldResources = entryResources(original);
  const newResources = entryResources(staged);
  assert.deepEqual(newResources.filter((entry) => entry.type !== 'INTEGRITY'), oldResources.filter((entry) => entry.type !== 'INTEGRITY'));
  const integrity = newResources.filter((entry) => entry.type === 'INTEGRITY');
  assert.equal(integrity.length, 1);
  assert.equal(integrity[0].id, 'ELECTRONASAR');
  assert.equal(JSON.parse(integrity[0].bin.toString('utf8'))[0].value, afterHash);
  assert.equal(staged.indexOf(FUSES), original.indexOf(FUSES));
  assert.notEqual(staged.indexOf(FUSES), -1);
  const certificate = NtExecutable.from(staged).newHeader.optionalHeaderDataDirectory.get(4);
  assert.deepEqual(certificate, { virtualAddress: 0, size: 0 });
});

test('PE update maintains a nonzero checksum and rejects signed, mismatched, duplicate, and missing resources/fuses', () => {
  const oldHash = digest('old');
  const newHash = digest('new');
  const original = syntheticExe(oldHash, { checksum: true });
  const staged = patchExecutableIntegrity(original, oldHash, newHash, 'win32');
  const actualChecksum = NtExecutable.from(staged).newHeader.optionalHeader.checkSum;
  assert.equal(actualChecksum, calculateCheckSumForPE(Uint8Array.from(staged).buffer));
  assert.notEqual(actualChecksum, 0);
  assert.throws(() => patchExecutableIntegrity(syntheticExe(oldHash), newHash, oldHash, 'win32'), /matching/);
  assert.throws(() => patchExecutableIntegrity(syntheticExe(oldHash, { duplicates: true }), oldHash, newHash, 'win32'), /exactly one/);
  assert.throws(() => patchExecutableIntegrity(Buffer.from(NtExecutable.createEmpty().generate()), oldHash, newHash, 'win32'), /exactly one/);
  assert.throws(() => patchExecutableIntegrity(syntheticExe(oldHash, { fuses: false }), oldHash, newHash, 'win32'), /fuse/);
  assert.throws(() => patchExecutableIntegrity(syntheticExe(oldHash, { list: [
    { file: 'resources\\app.asar', alg: 'SHA256', value: oldHash },
    { file: 'resources\\other.asar', alg: 'SHA256', value: oldHash },
  ] }), oldHash, newHash, 'win32'), /one SHA256/);
  const signed = Buffer.from(syntheticExe(oldHash));
  const exe = NtExecutable.from(signed);
  const certificateOffset = exe.dosHeader.newHeaderAddress + exe.newHeader.getDataDirectoryOffset() + 4 * 8;
  signed.writeUInt32LE(signed.length, certificateOffset);
  signed.writeUInt32LE(24, certificateOffset + 4);
  assert.throws(() => patchExecutableIntegrity(signed, oldHash, newHash, 'win32'), /signed/i);
});

test('stages an opaque full runtime copy and report without modifying the original installation', async (t) => {
  const f = await fixture(t);
  const originalHash = digest(Buffer.from(readArchiveHeaderSync(f.sourceArchive).headerString));
  const executable = syntheticExe(originalHash);
  await fs.writeFile(path.join(f.originalRoot, 'Natively.exe'), executable);
  const uninstaller = Buffer.from(NtExecutable.createEmpty().generate());
  await fs.writeFile(path.join(f.originalRoot, 'Uninstall.exe'), uninstaller);
  const outputRoot = path.join(f.root, 'new stage');
  const result = await stageAsarPatch({ ...f, outputRoot, platform: 'win32' });
  for (const relative of [
    'runtime.dll', 'Uninstall.exe', 'resources/opaque.bundle',
    'resources/app.asar.unpacked/native/binding.node', 'resources/app.asar.unpacked/worker.js',
  ]) {
    assert.deepEqual(await fs.readFile(path.join(outputRoot, relative)), await fs.readFile(path.join(f.originalRoot, relative)));
  }
  assert.deepEqual(await fs.readFile(f.sourceArchive), f.archiveBytes);
  assert.deepEqual(await fs.readFile(path.join(f.originalRoot, 'Natively.exe')), executable);
  const report = JSON.parse(await fs.readFile(path.join(outputRoot, 'stage-asar-patch-report.json'), 'utf8'));
  assert.deepEqual(report, result);
  const stagedArchive = await fs.readFile(path.join(outputRoot, 'resources', 'app.asar'));
  const stagedExe = await fs.readFile(path.join(outputRoot, 'Natively.exe'));
  assert.equal(result.archive.original.sha256, digest(f.archiveBytes));
  assert.equal(result.archive.staged.sha256, digest(stagedArchive));
  assert.equal(result.archive.staged.size, stagedArchive.length);
  assert.equal(result.executable.original.sha256, digest(executable));
  assert.equal(result.executable.staged.sha256, digest(stagedExe));
  assert.equal(result.executable.original.size, executable.length);
  assert.equal(result.executable.staged.size, stagedExe.length);
  assert.equal(result.executable.fuses.unchanged, true);
  assert.equal(result.executable.fuses.wireSha256, digest(FUSES));
  assert.equal(result.executable.signature.original, 'NotSigned');
  assert.equal(result.executable.signature.staged, 'NotSigned');
  const resource = entryResources(stagedExe).find((entry) => entry.type === 'INTEGRITY');
  assert.equal(JSON.parse(resource.bin.toString('utf8'))[0].value, digest(Buffer.from(readArchiveHeaderSync(path.join(outputRoot, 'resources', 'app.asar')).headerString)));
});

test('stage refuses existing/overlapping output roots and cleans up its own failed stage', async (t) => {
  const f = await fixture(t);
  const hash = digest(Buffer.from(readArchiveHeaderSync(f.sourceArchive).headerString));
  await fs.writeFile(path.join(f.originalRoot, 'Natively.exe'), syntheticExe(hash));
  const outputRoot = path.join(f.root, 'existing');
  await fs.mkdir(outputRoot);
  await fs.writeFile(path.join(outputRoot, 'marker'), 'keep');
  await assert.rejects(stageAsarPatch({ ...f, outputRoot, platform: 'win32' }), /already exists/);
  assert.equal(await fs.readFile(path.join(outputRoot, 'marker'), 'utf8'), 'keep');
  await assert.rejects(stageAsarPatch({ ...f, outputRoot: path.join(f.originalRoot, 'child'), platform: 'win32' }), /overlap/);
  await fs.writeFile(f.manifestPath, JSON.stringify({ alias: './replacement.js' }));
  const failedRoot = path.join(f.root, 'failed');
  await assert.rejects(stageAsarPatch({ ...f, outputRoot: failedRoot, platform: 'win32' }), /symlink/);
  await assertAbsent(failedRoot);
  assert.deepEqual(await fs.readFile(f.sourceArchive), f.archiveBytes);
});

test('macOS and unsupported executable staging fail explicitly before touching files; archive helper has no platform restriction', async () => {
  for (const platform of ['darwin', 'linux']) {
    await assert.rejects(stageAsarPatch({ originalRoot: 'unused', outputRoot: 'unused', manifestPath: 'unused', platform }), /Windows-only; macOS signed packaging is not implemented/);
    assert.throws(() => patchExecutableIntegrity(Buffer.alloc(0), '', '', platform), /Windows-only/);
  }
  assert.match(HELP, /macOS signed packaging is not implemented/);
  assert.match(HELP, /must NOT exist/);
});
