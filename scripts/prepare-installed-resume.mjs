import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { buildInstalledResumeMain } from './port-installed-resume-main.mjs';
import { transformInstalledLegacy } from './port-installed-resume-legacy.mjs';
import {
  INSTALLED_RENDERER_PATH, INSTALLED_PRELOAD_PATH,
  transformInstalledRenderer, transformInstalledPreload, buildInstalledResumeRendererHelper,
} from './port-installed-resume-renderer.mjs';
import { stageAsarPatch } from './stage-asar-patch.mjs';
import { CHECK_BOOTSTRAP_PREFIX } from './check-installed-resume.mjs';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
export const ORIGINAL_ARCHIVE_SHA256 = 'eee67f756ca800ca9d1348591e94a68d9a969d56690a9882bff1f9b3268f6097';
export const ORIGINAL_EXE_SHA256 = '6f3c2677425518a2a8494e23df0e43f28994f6c3470a79e7114cb46be720f5d3';
const MAIN = 'dist-electron/electron/main.js';
const hashText = (text) => createHash('sha256').update(text).digest('hex');

async function hashFile(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function main() {
  if (process.argv.length !== 4) throw new Error('Usage: node scripts/prepare-installed-resume.mjs <original-root> <NEW-staged-root>');
  const originalRoot = await fs.realpath(process.argv[2]);
  const outputRoot = path.resolve(process.argv[3]);
  const archive = path.join(originalRoot, 'resources', 'app.asar');
  assert.equal(await hashFile(archive), ORIGINAL_ARCHIVE_SHA256, 'original installation changed; do not port onto another version');
  assert.equal(await hashFile(path.join(originalRoot, 'Natively.exe')), ORIGINAL_EXE_SHA256, 'original executable changed');
  const readMember = (member) => asar.extractFile(archive, path.join(...member.split('/'))).toString('utf8');
  const mainPort = buildInstalledResumeMain(readMember(MAIN));
  const combinedMain = CHECK_BOOTSTRAP_PREFIX + transformInstalledLegacy(mainPort.source);
  const rendererHelper = await buildInstalledResumeRendererHelper();
  const bootstrap = await fs.readFile(new URL('./installed-resume-check-bootstrap.cjs', import.meta.url), 'utf8');
  const members = {
    [MAIN]: combinedMain,
    [INSTALLED_PRELOAD_PATH]: transformInstalledPreload(readMember(INSTALLED_PRELOAD_PATH)),
    [INSTALLED_RENDERER_PATH]: transformInstalledRenderer(readMember(INSTALLED_RENDERER_PATH)),
    [rendererHelper.path]: rendererHelper.content,
    'dist-electron/electron/chat-resume-install-check.cjs': bootstrap,
    ...Object.fromEntries(Object.entries(mainPort.helperFiles).map(([name, code]) => [`dist-electron/electron/${name}`, code])),
  };
  // Parse the final combined artifacts, including edits from both main-process ports.
  for (const [member, code] of Object.entries(members)) {
    await transform(code, { loader: 'js', sourcefile: member, legalComments: 'none' });
  }
  const patchRoot = await fs.mkdtemp(path.join(path.dirname(outputRoot), 'Natively-resume-patches-'));
  const manifest = {};
  try {
    for (const [member, code] of Object.entries(members)) {
      const filename = path.basename(member);
      await fs.writeFile(path.join(patchRoot, filename), code, { flag: 'wx' });
      manifest[member] = filename;
    }
    const manifestPath = path.join(patchRoot, 'manifest.json');
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), { flag: 'wx' });
    const report = await stageAsarPatch({ originalRoot, outputRoot, manifestPath });
    assert.equal(report.archive.original.sha256, ORIGINAL_ARCHIVE_SHA256);
    assert.equal(report.executable.original.sha256, ORIGINAL_EXE_SHA256);
    assert.equal(report.executable.fuses.unchanged, true);
    const summary = {
      originalRoot, outputRoot, patchRoot,
      mainPatchCounts: mainPort.patchCounts,
      members: Object.entries(members).map(([member, code]) => ({ member, bytes: Buffer.byteLength(code), sha256: hashText(code) })),
      archive: report.archive,
      executable: report.executable,
    };
    await fs.writeFile(path.join(patchRoot, 'prepared-report.json'), JSON.stringify(summary, null, 2), { flag: 'wx' });
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    // Keep a failed build's generated code reviewable; it has never been activated.
    console.error(`Generated artifacts: ${patchRoot}`);
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
