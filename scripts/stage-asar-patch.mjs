#!/usr/bin/env node
// Stage an opaque runtime copy; never extract or execute application code.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { readArchiveHeaderSync } = require('@electron/asar/lib/disk.js');
const { Pickle } = require('@electron/asar/lib/pickle.js');
const BLOCK_SIZE = 4 * 1024 * 1024;
const REPORT = 'stage-asar-patch-report.json';
const ARCHIVE = path.join('resources', 'app.asar');
const own = (object, key) => Object.hasOwn(object, key);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

// JSON.parse alone silently accepts duplicate keys, including escaped aliases.
function uniqueJson(text, label) {
  const result = JSON.parse(text);
  const stack = [];
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|[{}\[\]]/g;
  for (const token of text.matchAll(tokens)) {
    if (token[0] === '{') stack.push(new Set());
    else if (token[0] === '[') stack.push(null);
    else if (token[0] === '}' || token[0] === ']') stack.pop();
    else if (/^\s*:/.test(text.slice(token.index + token[0].length))) {
      const key = JSON.parse(token[0]);
      const keys = stack.at(-1);
      if (keys.has(key)) throw new Error(`${label}: duplicate JSON key ${JSON.stringify(key)}`);
      keys.add(key);
    }
  }
  return result;
}

function archivePath(value) {
  if (typeof value !== 'string' || !value || !value.isWellFormed() ||
      /[\\\x00-\x1f\x7f:*?"<>|]/.test(value)) {
    throw new Error(`Invalid ASAR path: ${JSON.stringify(value)}`);
  }
  const parts = value.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error(`Invalid ASAR path: ${JSON.stringify(value)}`);
  }
  return parts;
}

const folded = (value) => value.normalize('NFC').toLowerCase();
const isWithin = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
};
const isNative = (name, prefix) => /\.(node|dll|exe|dylib|so(?:\.\d+)*|a|lib|sys|ocx)$/i.test(name) ||
  prefix.subarray(0, 2).toString('ascii') === 'MZ' ||
  ['7f454c46', 'feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', 'bebafeca']
    .includes(prefix.subarray(0, 4).toString('hex'));

function validateTree(header, payloadSize) {
  if (!object(header) || !object(header.files)) throw new Error('ASAR has no files tree');
  function visit(directory) {
    const names = new Set();
    for (const [name, node] of Object.entries(directory.files)) {
      if (archivePath(name).length !== 1 || names.has(folded(name))) {
        throw new Error(`Duplicate or invalid ASAR entry: ${name}`);
      }
      names.add(folded(name));
      if (!object(node)) throw new Error(`Invalid ASAR entry: ${name}`);
      const kinds = ['files', 'link', 'offset'].filter((key) => own(node, key));
      if (kinds.length > 1) throw new Error(`Ambiguous ASAR entry: ${name}`);
      if (own(node, 'files')) {
        if (!object(node.files)) throw new Error(`Invalid ASAR directory: ${name}`);
        visit(node);
      } else if (own(node, 'link')) {
        // Link metadata stays opaque and is never followed while applying patches.
        if (typeof node.link !== 'string') throw new Error(`Invalid ASAR link: ${name}`);
      } else {
        if (!Number.isSafeInteger(node.size) || node.size < 0) throw new Error(`Invalid ASAR size: ${name}`);
        if (!node.unpacked && (typeof node.offset !== 'string' || !/^\d+$/.test(node.offset) ||
            !Number.isSafeInteger(Number(node.offset)) || Number(node.offset) + node.size > payloadSize)) {
          throw new Error(`Invalid ASAR payload offset: ${name}`);
        }
      }
    }
  }
  visit(header);
}

function integrityTracker(blockSize = BLOCK_SIZE) {
  if (!Number.isSafeInteger(blockSize) || blockSize < 1) throw new Error('Invalid integrity block size');
  const fileHash = createHash('sha256');
  let blockHash = createHash('sha256');
  let used = 0;
  const blocks = [];
  return {
    update(chunk) {
      fileHash.update(chunk);
      for (let offset = 0; offset < chunk.length;) {
        const count = Math.min(blockSize - used, chunk.length - offset);
        blockHash.update(chunk.subarray(offset, offset + count));
        offset += count;
        used += count;
        if (used === blockSize) {
          blocks.push(blockHash.digest('hex'));
          blockHash = createHash('sha256');
          used = 0;
        }
      }
    },
    finish() {
      // @electron/asar includes a final empty block for empty files and exact multiples.
      blocks.push(blockHash.digest('hex'));
      return { algorithm: 'SHA256', hash: fileHash.digest('hex'), blockSize, blocks };
    },
  };
}

async function fileSummary(filename) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(filename)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { sha256: hash.digest('hex'), size };
}

async function absent(filename) {
  try {
    await fs.lstat(filename);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`Output already exists: ${filename}`);
}

async function regularFile(filename) {
  const stat = await fs.lstat(filename);
  if (!stat.isFile()) throw new Error(`Expected a regular file (no symlinks): ${filename}`);
  return stat;
}

// Link publishes a completed file without rename's overwrite-on-POSIX behavior.
async function atomicFile(filename, mode, write) {
  await absent(filename);
  const temporary = path.join(path.dirname(filename), `.asar-patch-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(temporary, 'wx', mode & 0o777);
    await write(handle);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fs.link(temporary, filename);
  } finally {
    await handle?.close();
    await fs.rm(temporary, { force: true });
  }
}

async function writeAll(handle, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
    if (bytesWritten === 0) throw new Error('Unable to write staged file');
    offset += bytesWritten;
  }
}

async function copyRange(source, start, size, destination, tracker) {
  const buffer = Buffer.alloc(Math.min(1024 * 1024, size));
  for (let position = 0; position < size;) {
    const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, size - position), start + position);
    if (bytesRead === 0) throw new Error('Source file changed or was truncated');
    const chunk = buffer.subarray(0, bytesRead);
    tracker?.update(chunk);
    if (destination) await writeAll(destination, chunk);
    position += bytesRead;
  }
}

async function readPrefix(handle, start, size) {
  const buffer = Buffer.alloc(Math.min(4, size));
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
  return buffer.subarray(0, bytesRead);
}

async function readHeader(sourceArchive) {
  const stat = await regularFile(sourceArchive);
  const { headerString, headerSize } = readArchiveHeaderSync(sourceArchive);
  if (headerSize + 8 > stat.size) throw new Error('ASAR header exceeds archive size');
  const header = uniqueJson(headerString, 'ASAR header');
  const source = await fs.open(sourceArchive, 'r');
  try {
    const raw = Buffer.alloc(8 + headerSize);
    let offset = 0;
    while (offset < raw.length) {
      const { bytesRead } = await source.read(raw, offset, raw.length - offset, offset);
      if (!bytesRead) throw new Error('Truncated ASAR header');
      offset += bytesRead;
    }
    const jsonLength = raw.readUInt32LE(12);
    if (raw.readUInt32LE(0) !== 4 || raw.readUInt32LE(8) !== headerSize - 4 ||
        jsonLength > headerSize - 8 || decode(raw.subarray(16, 16 + jsonLength)) !== headerString) {
      throw new Error('Invalid UTF-8 ASAR header or Pickle framing');
    }
    const payloadSize = stat.size - raw.length;
    validateTree(header, payloadSize);
    return { header, headerString, payloadSize, payloadStart: raw.length, stat };
  } finally {
    await source.close();
  }
}

async function planPatches(sourceArchive, manifestPath, original) {
  const manifest = uniqueJson(decode(await fs.readFile(manifestPath)), 'Patch manifest');
  if (!object(manifest) || Object.keys(manifest).length === 0) throw new Error('Patch manifest must be a nonempty JSON object');
  const names = new Set();
  const plans = [];
  const unpacked = `${await fs.realpath(sourceArchive)}.unpacked`;
  const header = original.header;
  for (const [target, replacement] of Object.entries(manifest)) {
    const parts = archivePath(target);
    if (names.has(folded(target))) throw new Error(`Duplicate manifest path: ${target}`);
    names.add(folded(target));
    if (typeof replacement !== 'string' || !replacement || replacement.includes('\0')) {
      throw new Error(`Replacement must be a file path: ${target}`);
    }
    let parent = header;
    for (const part of parts.slice(0, -1)) {
      if (parent.unpacked || own(parent, 'link') || !object(parent.files)) {
        throw new Error(`Cannot patch through a symlink, file, or unpacked directory: ${target}`);
      }
      const alias = Object.keys(parent.files).find((name) => folded(name) === folded(part));
      if (alias !== undefined && alias !== part) throw new Error(`ASAR path case/Unicode collision: ${target}`);
      if (!own(parent.files, part)) Object.defineProperty(parent.files, part, {
        value: { files: {} }, enumerable: true, writable: true, configurable: true,
      });
      parent = parent.files[part];
    }
    if (parent.unpacked || own(parent, 'link') || !object(parent.files)) {
      throw new Error(`Cannot patch through a symlink, file, or unpacked directory: ${target}`);
    }
    const leaf = parts.at(-1);
    const alias = Object.keys(parent.files).find((name) => folded(name) === folded(leaf));
    if (alias !== undefined && alias !== leaf) throw new Error(`ASAR path case/Unicode collision: ${target}`);
    const previous = own(parent.files, leaf) ? parent.files[leaf] : undefined;
    if (previous && (own(previous, 'files') || own(previous, 'link') || previous.unpacked)) {
      throw new Error(`Cannot replace directory, symlink, or unpacked entry: ${target}`);
    }
    const source = await fs.realpath(path.resolve(path.dirname(manifestPath), replacement));
    const stat = await regularFile(source);
    if ((stat.dev === original.stat.dev && stat.ino === original.stat.ino) || isWithin(unpacked, source)) {
      throw new Error(`Replacement must be outside the source archive and its unpacked files: ${target}`);
    }
    if (stat.size > 0xffffffff) throw new Error(`Replacement exceeds ASAR file size limit: ${target}`);
    if (previous?.integrity && previous.integrity.algorithm !== 'SHA256') {
      throw new Error(`Unsupported entry integrity algorithm: ${target}`);
    }
    const blockSize = previous?.integrity?.blockSize ?? BLOCK_SIZE;
    const input = await fs.open(source, 'r');
    let integrity;
    try {
      if (isNative(target, await readPrefix(input, 0, stat.size))) throw new Error(`Cannot patch native file: ${target}`);
      const tracker = integrityTracker(blockSize);
      await copyRange(input, 0, stat.size, undefined, tracker);
      integrity = tracker.finish();
    } finally {
      await input.close();
    }
    const entry = previous ? { ...previous } : {};
    entry.size = stat.size;
    entry.integrity = { ...previous?.integrity, ...integrity };
    // Reserve the leaf now so conflicting ancestor/descendant patches are rejected.
    Object.defineProperty(parent.files, leaf, { value: entry, enumerable: true, writable: true, configurable: true });
    plans.push({ path: target, source, size: stat.size, previous, entry, integrity });
  }
  return plans;
}

/** Cross-platform archive helper. Output must not exist; unpacked sidecars are not opened or changed. */
export async function patchAsarArchive({ sourceArchive, outputArchive, manifestPath }) {
  sourceArchive = path.resolve(sourceArchive);
  outputArchive = path.resolve(outputArchive);
  manifestPath = path.resolve(manifestPath);
  await absent(outputArchive);
  const original = await readHeader(sourceArchive);
  const oldSummary = await fileSummary(sourceArchive);
  const plans = await planPatches(sourceArchive, manifestPath, original);
  const source = await fs.open(sourceArchive, 'r');
  try {
    let offset = original.payloadSize;
    for (const plan of plans) {
      if (plan.previous && isNative(plan.path, await readPrefix(source,
          original.payloadStart + Number(plan.previous.offset), plan.previous.size))) {
        throw new Error(`Cannot patch native file: ${plan.path}`);
      }
      plan.entry.offset = String(offset);
      offset += plan.size;
      if (!Number.isSafeInteger(offset)) throw new Error('ASAR payload exceeds safe offset range');
    }
    const headerString = JSON.stringify(original.header);
    const headerPickle = Pickle.createEmpty();
    headerPickle.writeString(headerString);
    const headerBuffer = headerPickle.toBuffer();
    const sizePickle = Pickle.createEmpty();
    sizePickle.writeUInt32(headerBuffer.length);
    const headerBytes = Buffer.concat([sizePickle.toBuffer(), headerBuffer]);
    const newHash = createHash('sha256');
    await atomicFile(outputArchive, original.stat.mode, async (output) => {
      await writeAll(output, headerBytes);
      newHash.update(headerBytes);
      await copyRange(source, original.payloadStart, original.payloadSize, output, newHash);
      for (const plan of plans) {
        const input = await fs.open(plan.source, 'r');
        try {
          const tracker = integrityTracker(plan.integrity.blockSize);
          await copyRange(input, 0, plan.size, output, {
            update(chunk) { tracker.update(chunk); newHash.update(chunk); },
          });
          if ((await input.stat()).size !== plan.size ||
              JSON.stringify(tracker.finish()) !== JSON.stringify(plan.integrity)) {
            throw new Error(`Replacement changed while staging: ${plan.path}`);
          }
        } finally {
          await input.close();
        }
      }
      // Detect concurrent archive writes before publishing a completed file.
      const current = await source.stat();
      if (current.size !== original.stat.size || current.mtimeMs !== original.stat.mtimeMs ||
          (await fileSummary(sourceArchive)).sha256 !== oldSummary.sha256) {
        throw new Error('Source archive changed while staging');
      }
    });
    return {
      original: { ...oldSummary, headerSha256: sha256(Buffer.from(original.headerString, 'utf8')) },
      staged: { sha256: newHash.digest('hex'), size: headerBytes.length + offset, headerSha256: sha256(Buffer.from(headerString, 'utf8')) },
      patches: plans.map((plan) => ({
        path: plan.path, source: plan.source, action: plan.previous ? 'replace' : 'add',
        oldSize: plan.previous?.size ?? null, size: plan.size, sha256: plan.integrity.hash,
      })),
    };
  } finally {
    await source.close();
  }
}

function requireWindows(platform) {
  if (platform !== 'win32') throw new Error('Executable resource updates are Windows-only; macOS signed packaging is not implemented.');
}

function fuseWire(bytes) {
  const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
  const offset = bytes.indexOf(sentinel);
  if (offset < 0 || bytes.indexOf(sentinel, offset + 1) !== -1 || offset + sentinel.length + 2 > bytes.length) {
    throw new Error('Expected exactly one original Electron fuse sentinel');
  }
  const start = offset + sentinel.length;
  const end = start + 2 + bytes[start + 1];
  if (end > bytes.length) throw new Error('Truncated Electron fuse wire');
  return { offset, bytes: bytes.subarray(offset, end), version: bytes[start], count: bytes[start + 1] };
}

function integrityResource(bytes, oldHeaderHash) {
  const { NtExecutable, NtExecutableResource } = require('resedit');
  // Default parsing rejects signed PE files. Do not remove or ignore certificates.
  const executable = NtExecutable.from(bytes);
  const certificate = executable.newHeader.optionalHeaderDataDirectory.get(4);
  if (certificate.size !== 0 || certificate.virtualAddress !== 0) throw new Error('Signed Windows executables are not supported');
  const resource = NtExecutableResource.from(executable);
  const matches = resource.entries.filter((entry) => entry.type === 'INTEGRITY' && entry.id === 'ELECTRONASAR');
  if (matches.length !== 1) throw new Error('Expected exactly one original INTEGRITY/ELECTRONASAR resource');
  const entry = matches[0];
  const bin = Buffer.from(entry.bin);
  const list = uniqueJson(decode(bin), 'Electron integrity resource');
  if (!Array.isArray(list) || list.length !== 1 || !object(list[0]) ||
      !['resources\\app.asar', 'resources/app.asar'].includes(list[0].file) ||
      list[0].alg !== 'SHA256' || list[0].value !== oldHeaderHash) {
    throw new Error('Expected one SHA256 resources/app.asar integrity entry matching the original header');
  }
  return { executable, entry, bin };
}

/**
 * Windows-only. Change the fixed-width hash in place, retaining the PE layout and all other resources/fuses.
 * @param {Buffer} bytes
 * @param {string} oldHeaderHash
 * @param {string} newHeaderHash
 * @param {string} [platform]
 */
export function patchExecutableIntegrity(bytes, oldHeaderHash, newHeaderHash, platform = process.platform) {
  requireWindows(platform);
  if (![oldHeaderHash, newHeaderHash].every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) {
    throw new Error('Expected SHA256 header hashes');
  }
  if (!Buffer.isBuffer(bytes)) throw new Error('Expected executable bytes as a Buffer');
  const { executable, bin } = integrityResource(bytes, oldHeaderHash);
  const originalFuses = fuseWire(bytes);
  const section = executable.getSectionByEntry(2); // IMAGE_DIRECTORY_ENTRY_RESOURCE
  if (!section?.data) throw new Error('Missing PE resource section');
  const sectionBytes = Buffer.from(section.data);
  const resourceOffset = sectionBytes.indexOf(bin);
  const hashOffset = bin.indexOf(oldHeaderHash, 0, 'ascii');
  if (resourceOffset < 0 || sectionBytes.indexOf(bin, resourceOffset + 1) !== -1 ||
      hashOffset < 0 || bin.indexOf(oldHeaderHash, hashOffset + 1, 'ascii') !== -1) {
    throw new Error('Integrity resource/hash must have one unambiguous byte location');
  }
  const offset = section.info.pointerToRawData + resourceOffset + hashOffset;
  if (!bytes.subarray(offset, offset + 64).equals(Buffer.from(oldHeaderHash, 'ascii'))) {
    throw new Error('Integrity resource offset does not match executable bytes');
  }
  // Use an exact ArrayBuffer for pe-library's checksum API (no Buffer pool offsets).
  const binary = Uint8Array.from(bytes).buffer;
  const output = Buffer.from(binary);
  output.write(newHeaderHash, offset, 64, 'ascii');
  if (executable.newHeader.optionalHeader.checkSum !== 0) {
    const peRequire = createRequire(require.resolve('resedit'));
    peRequire('pe-library').calculateCheckSumForPE(binary, true);
  }
  integrityResource(output, newHeaderHash);
  const stagedFuses = fuseWire(output);
  if (originalFuses.offset !== stagedFuses.offset || !originalFuses.bytes.equals(stagedFuses.bytes)) {
    throw new Error('Electron fuse preservation check failed');
  }
  return output;
}

/**
 * Stage only. Reserves a NEW output directory and removes it on failure. Never launches an app.
 * @param {{ originalRoot: string, outputRoot: string, manifestPath: string, platform?: string }} options
 */
export async function stageAsarPatch({ originalRoot, outputRoot, manifestPath, platform = process.platform }) {
  requireWindows(platform);
  originalRoot = await fs.realpath(path.resolve(originalRoot));
  outputRoot = path.resolve(outputRoot);
  manifestPath = path.resolve(manifestPath);
  await absent(outputRoot);
  // Resolve parent symlinks before checking overlap or reserving output.
  const outputParent = await fs.realpath(path.dirname(outputRoot));
  outputRoot = path.join(outputParent, path.basename(outputRoot));
  if (isWithin(originalRoot, outputRoot) || isWithin(outputRoot, originalRoot)) {
    throw new Error('Original and output runtime roots must not overlap');
  }
  const resources = await fs.lstat(path.join(originalRoot, 'resources'));
  if (!resources.isDirectory()) throw new Error('resources must be a real directory, not a symlink');
  const sourceArchive = path.join(originalRoot, ARCHIVE);
  await regularFile(sourceArchive);
  await absent(path.join(originalRoot, REPORT));
  const originalHeader = await readHeader(sourceArchive);
  const oldHeaderHash = sha256(Buffer.from(originalHeader.headerString, 'utf8'));
  const candidates = [];
  for (const name of await fs.readdir(originalRoot)) {
    if (!name.toLowerCase().endsWith('.exe')) continue;
    const filename = path.join(originalRoot, name);
    await regularFile(filename);
    const bytes = await fs.readFile(filename);
    const { NtExecutable, NtExecutableResource } = require('resedit');
    // Other executables (e.g. the uninstaller) are copied unchanged.
    const executable = NtExecutable.from(bytes, { ignoreCert: true });
    if (NtExecutableResource.from(executable).entries.some((entry) => entry.type === 'INTEGRITY' && entry.id === 'ELECTRONASAR')) {
      integrityResource(bytes, oldHeaderHash);
      candidates.push({ name, filename, bytes });
    }
  }
  if (candidates.length !== 1) throw new Error('Expected exactly one root executable with Electron ASAR integrity');
  const executable = candidates[0];
  const executableStat = await regularFile(executable.filename);
  await fs.mkdir(outputRoot); // Exclusive reservation; existing directories are never reused.
  try {
    await fs.cp(originalRoot, outputRoot, {
      recursive: true, force: false, errorOnExist: true, preserveTimestamps: true,
      dereference: false, verbatimSymlinks: true,
      filter: (source) => source !== sourceArchive && source !== executable.filename,
    });
    const archive = await patchAsarArchive({ sourceArchive, outputArchive: path.join(outputRoot, ARCHIVE), manifestPath });
    if (archive.original.headerSha256 !== oldHeaderHash) throw new Error('Original archive header changed before staging');
    const stagedExecutable = patchExecutableIntegrity(executable.bytes, oldHeaderHash, archive.staged.headerSha256, platform);
    if ((await fileSummary(executable.filename)).sha256 !== sha256(executable.bytes)) {
      throw new Error('Original executable changed while staging');
    }
    await atomicFile(path.join(outputRoot, executable.name), executableStat.mode, (handle) => writeAll(handle, stagedExecutable));
    const preservedFuses = fuseWire(executable.bytes);
    const report = {
      version: 1, originalRoot, outputRoot, archivePath: ARCHIVE.split(path.sep).join('/'),
      archive: { original: archive.original, staged: archive.staged }, patches: archive.patches,
      executable: {
        path: executable.name,
        original: { sha256: sha256(executable.bytes), size: executable.bytes.length },
        staged: { sha256: sha256(stagedExecutable), size: stagedExecutable.length },
        fuses: {
          unchanged: true, wireSha256: sha256(preservedFuses.bytes),
          version: preservedFuses.version, count: preservedFuses.count,
        },
        signature: {
          original: 'NotSigned', staged: 'NotSigned',
          basis: 'No embedded PE certificate table; no signing performed',
        },
      },
    };
    await atomicFile(path.join(outputRoot, REPORT), 0o600, (handle) => writeAll(handle, Buffer.from(`${JSON.stringify(report, null, 2)}\n`)));
    return report;
  } catch (error) {
    await fs.rm(outputRoot, { recursive: true, force: true });
    throw error;
  }
}

export const HELP = `Usage: node scripts/stage-asar-patch.mjs <original-root> <NEW-output-root> <manifest.json>

Manifest: a nonempty JSON object mapping ASAR-relative paths (forward slashes) to
replacement file paths. Relative replacement paths resolve beside the manifest.
Example: {"dist/feature.js":"./patches/feature.js","dist/new.js":"./patches/new.js"}

Copies the original Windows runtime opaquely; keeps the complete original ASAR
payload and appends patches. Rejects symlink, native, and unpacked targets.
Requires exactly one existing Electron INTEGRITY/ELECTRONASAR resource and a
matching original header hash. Preserves fuses and all other PE resource bytes.
Signed Windows executables are rejected; no signing is performed or claimed.
Executable resource updates are Windows-only. macOS signed packaging is not implemented.
The output parent must exist. The output root must NOT exist and must be outside
the original root. A failed stage is removed; the source is never written.
Writes stage-asar-patch-report.json with archive/header/executable SHA256 hashes,
sizes, and patch paths. Does not install, activate, or launch the staged runtime.
`;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) process.stdout.write(HELP);
  else if (args.length !== 3 || args.some((arg) => arg.startsWith('--'))) {
    process.stderr.write(HELP);
    process.exitCode = 1;
  } else {
    stageAsarPatch({ originalRoot: args[0], outputRoot: args[1], manifestPath: args[2] })
      .then((report) => process.stdout.write(`${JSON.stringify(report, null, 2)}\n`))
      .catch((error) => { process.stderr.write(`stage-asar-patch: ${error.message}\n`); process.exitCode = 1; });
  }
}
