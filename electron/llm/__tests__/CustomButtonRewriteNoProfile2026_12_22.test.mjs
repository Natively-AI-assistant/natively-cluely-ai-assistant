// 2026-12-22: with Profile Intelligence on, saving a custom button stored an
// interview answer ("I'm a data analyst, I've worked...") instead of a rewrite of
// the description. chat() always let the profile step run; it read the
// description as an interview question and put the candidate persona in place of
// the rewrite prompt. The compile call now opts out.
//
// The real LLMHelper talks to a stand-in Ollama server on this computer, so what
// is checked is the request that goes to the model. The profile is a stand-in
// with a sentinel in it. The call itself is read out of the custom-button:compile
// handler, so dropping the opt-out there fails this test. No platform input.
//
//   npm run build:electron && ELECTRON_RUN_AS_NODE=1 npx electron --test electron/llm/__tests__/CustomButtonRewriteNoProfile2026_12_22.test.mjs

import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(repoRoot, 'dist-electron/electron', p);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-button-rewrite-'));
process.env.NATIVELY_TEST_USERDATA = userData;
{
  const electronPath = require.resolve('electron');
  require.cache[electronPath] = {
    id: electronPath, filename: electronPath, loaded: true,
    exports: {
      app: { getPath: () => userData, getName: () => 'natively-test', getVersion: () => '0.0.0-test', isPackaged: false, isReady: () => true, on() {}, once() {}, whenReady: () => Promise.resolve(), getAppPath: () => repoRoot },
      safeStorage: { isEncryptionAvailable: () => false, encryptString: (x) => Buffer.from(String(x)), decryptString: (b) => b.toString() },
      ipcMain: { handle() {}, on() {}, removeHandler() {} }, BrowserWindow: { getAllWindows: () => [] },
      shell: {}, dialog: {}, screen: {}, nativeTheme: { on() {} }, powerMonitor: { on() {} }, systemPreferences: {},
    },
  };
}

const PERSONA = 'SENTINEL_PERSONA you are the candidate, answer in the first person';
const RESUME = 'SENTINEL_RESUME data analyst, five years at Example Corp';
const REWRITE = 'Say in two sentences how the product runs the task the other person just described.';
const DESCRIPTION = 'Explain how Natively runs whatever they just asked about, in two short sentences.';

const requests = [];
let server;
let helper;
let cb;
let profileReads = 0;
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/chat') {
        requests.push(body);
        res.end(`${JSON.stringify({ message: { role: 'assistant', content: REWRITE }, done: false })}\n${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true })}\n`);
      } else if (req.url === '/api/tags') {
        res.end(JSON.stringify({ models: [{ name: 'stand-in:latest', model: 'stand-in:latest' }] }));
      } else {
        res.end('{}');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { LLMHelper } = require(dist('LLMHelper.js'));
  cb = require(dist('llm/customButtons.js'));
  helper = new LLMHelper(undefined, true, 'stand-in:latest', `http://127.0.0.1:${server.address().port}`);
  helper.setKnowledgeOrchestrator({
    isKnowledgeMode: () => true,
    feedForDepthScoring() {},
    processQuestion: async () => { profileReads++; return { systemPromptInjection: PERSONA, contextBlock: RESUME, isIntroQuestion: false, factualRecall: true }; },
  });
  // The active mode is one that allows the profile (Looking for work).
  helper.isProfileIntelligenceAllowedForTurn = () => true;
  helper.isPremiumKnowledgeInterceptAllowed = () => true;
});
after(async () => {
  server?.closeAllConnections?.();
  await new Promise((r) => (server ? server.close(r) : r()));
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* best effort */ }
});

/** The model call exactly as the custom-button:compile handler makes it. */
function handlerCall() {
  const ipc = fs.readFileSync(path.join(repoRoot, 'electron/ipcHandlers.ts'), 'utf8');
  const start = ipc.indexOf("safeHandle('custom-button:compile'");
  const handler = ipc.slice(start, ipc.indexOf("safeHandle('generate-custom-button'", start));
  const call = /llmHelper\.chat\((?:[^()]|\([^()]*\))*\)/.exec(handler)?.[0];
  assert.ok(call, 'the compile handler calls llmHelper.chat');
  return new Function('llmHelper', `return (system, user) => ${call};`)(helper);
}

test('control: a chat() call that leaves the profile on sends the candidate persona', async () => {
  requests.length = 0;
  await helper.chat('question', undefined, undefined, 'REWRITE_PROMPT', true);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /SENTINEL_PERSONA/);
  assert.match(requests[0], /SENTINEL_RESUME/);
  assert.doesNotMatch(requests[0], /REWRITE_PROMPT/, 'the persona took the place of the caller\'s prompt');
});

test('saving a button sends the rewrite prompt and nothing from the profile', async () => {
  requests.length = 0;
  profileReads = 0;
  const saved = await cb.compileCustomButtonInstruction('Natively', DESCRIPTION, handlerCall());
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0], /SENTINEL_/);
  assert.equal(profileReads, 0, 'the profile is not consulted at all');
  const sent = JSON.parse(requests[0]).messages;
  assert.ok(sent.find((m) => m.role === 'system').content.includes(cb.customButtonCompileSystemPrompt().slice(0, 200)), 'the rewrite prompt is the system prompt');
  assert.ok(sent.at(-1).content.includes(DESCRIPTION));
  assert.deepEqual(saved, { instruction: REWRITE, source: 'model' });
});
