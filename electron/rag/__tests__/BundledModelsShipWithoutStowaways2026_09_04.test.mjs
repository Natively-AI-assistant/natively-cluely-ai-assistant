/**
 * extraResources copies resources/models/ into the installer, and it does NOT
 * honour .gitignore.
 *
 * electron-builder's getFileMatchers() handles extraResources without injecting
 * the default ignores (fileMatcher.ts adds no node_modules exclusion and does
 * not call getDefaultIgnoredPatterns()). Anything sitting in that directory
 * ships, gitignored or not.
 *
 * MEASURED on a developer machine, 2026-09-04: resources/models held 814MB, of
 * which 553MB was Xenova/bge-reranker-large - the model deliberately un-bundled
 * that day, left behind by an earlier download-models run and gitignored, so a
 * clean checkout and CI never saw it. A local `npm run dist` would have shipped
 * it, and `dist:signed` uploads the artifact automatically.
 *
 * A filter fixes that, but an allow-list can fail the other way: omit a needed
 * path and the app ships with no embedder and no reranker. So this checks BOTH
 * directions against the canonical list in scripts/download-models.js.
 *
 * Run: node --test electron/rag/__tests__/BundledModelsShipWithoutStowaways2026_09_04.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const entry = (pkg.build.extraResources ?? []).find(r => r.from === 'resources/models/');

/** The files download-models.js guarantees, read from the script itself. */
function canonicalFiles() {
  const src = fs.readFileSync(path.join(repoRoot, 'scripts/download-models.js'), 'utf8');
  const grab = (name) => {
    const i = src.indexOf('const ' + name + ' = [');
    assert.notEqual(i, -1, name + ' is gone from download-models.js');
    const block = src.slice(i, src.indexOf('];', i));
    return [...block.matchAll(/'([^']+\/[^']+)'/g)].map(m => m[1]);
  };
  const files = grab('REQUIRED_MODEL_FILES');
  // Nine: five of the embedder, four of the reranker. The floor guards the
  // regex above going blind, not the catalogue size, so it tracks the real count.
  assert.ok(files.length >= 9, 'expected the full model list, found ' + files.length);
  return files;
}

/**
 * Deliberately NOT a general glob engine.
 *
 * Every pattern here is a directory subtree, so the match is a prefix test and
 * needs no regex. A general converter is where these matchers go wrong - the
 * asar one silently matched nothing because its escape pass mangled the regex
 * its own expansion had just produced. An unsupported pattern throws instead of
 * quietly returning false, which would have read as "correctly excluded".
 */
function matches(pattern, relPath) {
  if (pattern === '**' || pattern === '**/*') return true;
  if (pattern.endsWith('/**')) {
    const prefix = pattern.slice(0, -3);
    return relPath === prefix || relPath.startsWith(prefix + '/');
  }
  if (!pattern.includes('*')) return pattern === relPath;
  throw new Error('unsupported glob shape in extraResources filter: ' + pattern);
}
const shipped = (relPath) => (entry.filter ?? ['**/*']).some(p => matches(p, relPath));

test('the models entry is filtered at all', () => {
  assert.ok(entry, 'resources/models/ is not in extraResources');
  assert.ok(Array.isArray(entry.filter) && entry.filter.length > 0,
    'without a filter, everything in resources/models/ ships, including gitignored strays');
});

test('every file download-models.js requires is still shipped', () => {
  // The failure mode of an allow-list: an installer with no embedder.
  for (const rel of canonicalFiles()) {
    assert.ok(shipped(rel), rel + ' would NOT be copied into the installer by the filter');
  }
});

test('a model that is not bundled does not ride along', () => {
  for (const rel of [
    'Xenova/bge-reranker-large/onnx/model_quantized.onnx',
    'Xenova/bge-reranker-large/config.json',
    // The intent classifier's model. Removed 2026-09-05, but its filter line
    // outlived the code that loaded it, so a build kept shipping 121 MB nothing
    // opened. Pinned here so the filter cannot drift back.
    'Xenova/mobilebert-uncased-mnli/onnx/model_quantized.onnx',
    'Xenova/mobilebert-uncased-mnli/config.json',
    'Xenova/some-future-experiment/onnx/model.onnx',
    // The 2026-09-21 bake-off downloaded 13 candidates. multilingual-e5-small is
    // the bundled default (since 2026-09-22); its siblings — including the
    // briefly-bundled, never-released e5-base, and the 1024d large, which is over
    // the 500 MiB cap — must not be dragged into an installer by a broadened filter.
    'Xenova/multilingual-e5-base/onnx/model_quantized.onnx',
    'Xenova/multilingual-e5-large/onnx/model_quantized.onnx',
    'Xenova/e5-small-v2/onnx/model_quantized.onnx',
    'Xenova/bge-large-en-v1.5/onnx/model_quantized.onnx',
    // The embedder bundled until 2026-09-21. Unshipped 2026-09-22 once nothing
    // loaded it: a saved MiniLM selection resolves to the bundled model and
    // old vectors are re-embedded. The reranker's ms-marco-MiniLM stays.
    'Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx',
    'Xenova/all-MiniLM-L6-v2/config.json',
    // Smart Turn, the end-of-turn model of the old Auto Answer engine. The engine
    // went (5fc608e68), its model shipped on: 8.7 MB nothing opened, until 2026-12-29.
    'pipecat-ai/smart-turn-v3/smart-turn-v3.1-cpu.onnx',
    'pipecat-ai/smart-turn-v3/manifest.json',
  ]) {
    assert.equal(shipped(rel), false, rel + ' would be shipped - the filter is too broad');
  }
});

test('the installer step, the release check and the app name no file that is not shipped', () => {
  // A release check that still asks for a removed model stops the release; an installer step
  // that still fetches it costs every checkout the download.
  for (const file of ['scripts/download-models.js', 'scripts/verify-packaged-local-assets.mjs', 'electron/services/LocalFallbackAssets.ts']) {
    const named = [...fs.readFileSync(path.join(repoRoot, file), 'utf8').matchAll(/['"]([\w.-]+\/[\w.-]+\/[\w./-]+\.(?:onnx|json))['"]/g)].map((m) => m[1]);
    assert.deepEqual(named.filter((rel) => !shipped(rel)), [], file);
  }
});

test('the matcher itself works, or this file proves nothing', () => {
  assert.equal(matches('Xenova/ms-marco-MiniLM-L-6-v2/**', 'Xenova/ms-marco-MiniLM-L-6-v2/onnx/model_quantized.onnx'), true);
  assert.equal(matches('Xenova/ms-marco-MiniLM-L-6-v2/**', 'Xenova/bge-reranker-large/config.json'), false);
  // A prefix that is not a path boundary must not match.
  assert.equal(matches('Xenova/ms-marco/**', 'Xenova/ms-marco-MiniLM-L-6-v2/config.json'), false);
  assert.equal(matches('Xenova/**', 'Xenova/multilingual-e5-small/onnx/model_quantized.onnx'), true);
  // Prefix trap: the selected model's glob must not also match its sibling.
  assert.equal(matches('Xenova/multilingual-e5-small/**', 'Xenova/multilingual-e5-small/onnx/model_quantized.onnx'), true);
  assert.equal(matches('Xenova/multilingual-e5-small/**', 'Xenova/multilingual-e5-base/onnx/model_quantized.onnx'), false);
});
