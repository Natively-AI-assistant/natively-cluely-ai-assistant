// A request that asks for JSON gets the JSON an own AI wrote. With a response path set, an answer with exactly one
// list was turned into bullet points for reading, and the part of the app that had asked could not read it any more.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const load = Module._load;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-own-json-'));
Module._load = function (name, ...rest) {
  return name === 'electron' ? { app: { getPath: () => home, getVersion: () => '0', isPackaged: false, on() {}, whenReady: () => new Promise(() => {}) }, ipcMain: { handle() {}, on() {} }, BrowserWindow: { getAllWindows: () => [] }, safeStorage: { isEncryptionAvailable: () => false }, net: {}, shell: {} } : load.call(this, name, ...rest);
};
const { LLMHelper } = require(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/LLMHelper.js'));

let says = '';
const server = http.createServer((q, r) => { q.resume(); q.on('end', () => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ choices: [{ message: { content: says } }] })); }); });
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(home, { recursive: true, force: true }); });
const own = { id: 'own', name: 'Own', responsePath: 'choices[0].message.content', curlCommand: `curl http://127.0.0.1:${server.address().port}/v1 -H "Content-Type: application/json" -d '{"messages":[{"role":"user","content":"{{TEXT}}"}]}'` };
const helper = (field) => Object.assign(new LLMHelper(), { [field]: own });

for (const field of ['customProvider', 'activeCurlProvider']) {
  test(`${field}: a list asked for as JSON arrives as JSON`, async () => {
    for (const answer of [{ facts: [{ person: 'Dana' }, { person: 'Lee' }] }, { opening_line: 'Hello', sources: [] }, [{ gap: 'Go' }, { gap: 'Kafka' }]]) {
      says = JSON.stringify(answer);
      assert.deepEqual(JSON.parse(await helper(field).generateContentStructured('Return JSON only.')), answer);
    }
  });
}

test('an answer a person reads is still shown as text', async () => {
  says = JSON.stringify({ bullet_points: ['a', 'b'] });
  const h = helper('customProvider');
  assert.equal(await h.executeCustomProvider(own.curlCommand, 'q', '', 'q', '', [], own.responsePath), '- a\n- b');
  assert.equal(await helper('activeCurlProvider').chatWithCurl('q'), '- a\n- b');
});

for (const field of ['customProvider', 'activeCurlProvider']) {
  test(`${field}: an AI that puts every answer into one field`, async () => {
    const inner = { identity: { name: 'Dana' }, experience: [{ role: 'Engineer' }] };
    says = JSON.stringify({ answer: JSON.stringify(inner) });
    assert.deepEqual(JSON.parse(await helper(field).generateContentStructured('Return JSON only.')), inner);
    says = JSON.stringify({ answer: "I'm Dana, an engineer." });
    assert.equal(await helper(field).generateContentStructured('Introduce yourself.', { plainText: true }), "I'm Dana, an engineer.");
  });
}

test('the introduction and the line above a passage are asked for as text', () => {
  const src = (f) => fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..', f), 'utf8');
  assert.match(src('premium/electron/knowledge/ContextAssembler.ts'), /generateContentFn\(\[\{ text: prompt, plainText: true \}\]\);\s*return response\.trim\(\)/);
  assert.match(src('premium/electron/knowledge/KnowledgeOrchestrator.ts'), /const header = await this\.generateContentFn\(\[\{ text: prompt, plainText: true \}\]\)/);
  assert.match(src('electron/main.ts'), /setGenerateContentFn\([\s\S]{0,200}c\?\.plainText === true\)\) return await llmHelper\.generateContentStructured\(joinContents\(contents\), \{ plainText: true, dataScopes: \['profile_history'\] \}\)/);
});

test('every other shape reaches the reader as in 3.3.3', async () => {
  const letter = '{"greeting":"Dear team","closing":"Thanks"}';
  for (const [answer, read] of [
    [{ answer: '```json\n' + letter + '\n```' }, '```json\n' + letter + '\n```'], [{ answer: `Here it is: ${letter}` }, `Here it is: ${letter}`], [{ query: 'launch date' }, 'launch date'],
    [[JSON.parse(letter)], `- ${letter}`], [{ result: [JSON.parse(letter)] }, `- ${letter}`], [{ bullet_points: [letter] }, `- ${letter}`], [{ bullet_points: ['one', 'two'] }, '- one\n- two'], [['one', 'two'], '- one\n- two'],
  ]) { says = JSON.stringify(answer); for (const field of ['customProvider', 'activeCurlProvider']) assert.equal((await helper(field).generateContentStructured('Return JSON only.')).trim(), read); }
});
