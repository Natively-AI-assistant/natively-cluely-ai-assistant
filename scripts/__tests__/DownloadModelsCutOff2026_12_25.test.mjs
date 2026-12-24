// `npm install` ended with exit code 0 and without the default embedding model when the
// connection was cut in the middle of the download: pipe() never ends the file then, the promise
// stayed open, and node left because nothing was pending any more.
//
// The real scripts/download-models.js runs here in a throwaway package, against a server on
// 127.0.0.1 that can cut the connection. transformers.js, which fetches the reranker by itself,
// is a stand-in.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'download-models.js');
const MODEL = crypto.randomBytes(400_000);
const SHA256 = crypto.createHash('sha256').update(MODEL).digest('hex');
const REQUIRED = path.join('Xenova', 'multilingual-e5-small', 'onnx', 'model_quantized.onnx');
const OPTIONAL = path.join('pipecat-ai', 'smart-turn-v3', 'turn.onnx');

/** Runs the installer step; the server drops the connection for every URL that contains `cut`, or goes `silent` there. */
async function install(t, cut, { silent = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'natively-download-models-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (rel, text) => {
    const file = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  put('scripts/download-models.js', fs.readFileSync(SCRIPT));
  put('node_modules/@huggingface/transformers/package.json', '{"type":"module","main":"index.js"}');
  put('node_modules/@huggingface/transformers/index.js', 'export const env = {}; export const pipeline = async () => {};');
  put('resources/models/pipecat-ai/smart-turn-v3/manifest.json', JSON.stringify({
    model: 'smart-turn', file: 'turn.onnx', url: 'https://models.invalid/turn.onnx', sha256: SHA256, bytes: MODEL.length,
  }));
  put('resources/models/Xenova/multilingual-e5-small/manifest.json', JSON.stringify({
    model: 'e5', revision: 'r', files: [{ path: 'onnx/model_quantized.onnx', sha256: SHA256, bytes: MODEL.length }],
  }));
  // Every https request goes to the local server instead.
  put('local.cjs', `const http = require('http');
require('https').get = (url, options, cb) => http.get(process.env.LOCAL + new URL(url).pathname, options, cb);`);

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': MODEL.length });
    if (!cut || !req.url.includes(cut)) return res.end(MODEL);
    res.write(MODEL.subarray(0, 100_000), () => { if (!silent) setTimeout(() => res.socket.destroy(), 50); });
  }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');

  const child = spawn(process.execPath, ['-r', './local.cjs', path.join('scripts', 'download-models.js')], {
    cwd: root,
    env: { ...process.env, LOCAL: `http://127.0.0.1:${server.address().port}`, NATIVELY_DOWNLOAD_IDLE_MS: '500' },
  });
  let output = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { output += d; });
  const [code] = await once(child, 'close');
  const models = path.join(root, 'resources', 'models');
  const files = fs.readdirSync(models, { recursive: true }).filter((f) => /\.(onnx|part)$/.test(f)).sort();
  return { code, output, files };
}

test('a cut download of the required model fails the install and leaves no half file', async (t) => {
  const { code, output, files } = await install(t, 'model_quantized');
  assert.equal(code, 1, output);
  assert.match(output, /model_quantized\.onnx stopped after \d+ of 400000 bytes/);
  assert.deepEqual(files, [OPTIONAL]);
});

test('a cut download of the optional model is a warning, and the required model still arrives', async (t) => {
  const { code, output, files } = await install(t, 'turn.onnx');
  assert.equal(code, 0, output);
  assert.match(output, /smart-turn-v3\.1 download failed \(optional/);
  assert.deepEqual(files, [REQUIRED]);
});

test('a download that stays open and sends nothing more ends the same way', { timeout: 20_000 }, async (t) => {
  const { code, output, files } = await install(t, 'model_quantized', { silent: true });
  assert.equal(code, 1, output);
  assert.match(output, /model_quantized\.onnx stopped after 100000 of 400000 bytes: nothing received for 0\.5 s/);
  assert.deepEqual(files, [OPTIONAL]);
});

test('a complete download is put in place', async (t) => {
  const { code, output, files } = await install(t, null);
  assert.equal(code, 0, output);
  assert.deepEqual(files, [REQUIRED, OPTIONAL].sort());
});
