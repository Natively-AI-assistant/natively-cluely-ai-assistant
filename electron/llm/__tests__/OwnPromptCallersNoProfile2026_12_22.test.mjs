// 2026-12-22: three more callers of LLMHelper.chat() lost their own prompt when
// Profile Intelligence was on in a mode that allows the profile, as the custom
// button rewrite did (CustomButtonRewriteNoProfile2026_12_22.test.mjs). Seen live:
//   - note recipes: the persona went out in place of the recipe prompt;
//   - a mode made from a brief: "missing name" after three attempts;
//   - dictation clean-up: the model answered the dictated question from the resume.
//
// The real LLMHelper talks to a stand-in Ollama server on this computer, and each
// call is read out of the source of its caller. Per caller: the request carries the
// caller's prompt and nothing from the profile, and a control (the same call with
// the opt-out taken off) sends the persona. No platform input.
//
//   npm run build:electron && ELECTRON_RUN_AS_NODE=1 npx electron --test electron/llm/__tests__/OwnPromptCallersNoProfile2026_12_22.test.mjs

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

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-own-prompt-'));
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

const requests = [];
let reply = () => 'ok';
let server;
let helper;
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/chat') {
        requests.push(body);
        // chatWithGemini asks for one reply, chat() for a stream.
        if (JSON.parse(body).stream === false) { res.end(JSON.stringify({ message: { role: 'assistant', content: reply(body) }, done: true })); return; }
        res.end(`${JSON.stringify({ message: { role: 'assistant', content: reply(body) }, done: false })}\n${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true })}\n`);
      } else if (req.url === '/api/tags') {
        res.end(JSON.stringify({ models: [{ name: 'stand-in:latest', model: 'stand-in:latest' }] }));
      } else {
        res.end('{}');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { LLMHelper } = require(dist('LLMHelper.js'));
  helper = new LLMHelper(undefined, true, 'stand-in:latest', `http://127.0.0.1:${server.address().port}`);
  helper.setKnowledgeOrchestrator({
    isKnowledgeMode: () => true,
    feedForDepthScoring() {},
    processQuestion: async () => ({ systemPromptInjection: PERSONA, contextBlock: RESUME, isIntroQuestion: false, factualRecall: true }),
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

/**
 * The model call as its caller makes it: `(system, user) => reply`. `anchor` is the
 * text before it in `file`. With `optOut: false` the last argument is taken off.
 */
function callerCall(file, anchor, [helperName, systemName, userName], { optOut = true } = {}) {
  const src = fs.readFileSync(path.join(repoRoot, file), 'utf8');
  const start = src.indexOf(anchor);
  assert.ok(start >= 0, `${file}: ${anchor}`);
  let call = /\b(?:llmHelper|llm)\.chat\([^()]*\)/.exec(src.slice(start))?.[0];
  assert.ok(call, `${file}: a chat() call after ${anchor}`);
  if (!optOut) {
    const shorter = call.replace(/, true \/\* ignoreKnowledgeMode[^*]*\*\/\)$/, ')');
    assert.notEqual(shorter, call, `${file}: the call opts out of the profile`);
    call = shorter;
  }
  return new Function(helperName, `return (${systemName}, ${userName}) => ${call};`)(helper);
}

const CALLERS = {
  recipe: ['electron/ipcHandlers.ts', "safeHandle('note-recipe:run'", ['llmHelper', 's', 'u']],
  brief: ['electron/ipcHandlers.ts', "'modes:generate-from-brief'", ['llmHelper', 'system', 'user']],
  dictation: ['electron/services/dictation/wireDictation.ts', 'format: async (raw)', ['llm', 'system', 'user']],
};
const systemOf = (request) => JSON.parse(request).messages.find((m) => m.role === 'system')?.content ?? '';
function assertNoProfile() {
  assert.ok(requests.length > 0, 'the model was called');
  for (const r of requests) assert.doesNotMatch(r, /SENTINEL_/);
}

for (const [name, caller] of Object.entries(CALLERS)) {
  test(`control, ${name}: without the opt-out the persona takes the place of the caller's prompt`, async () => {
    requests.length = 0;
    reply = () => 'ok';
    await callerCall(...caller, { optOut: false })('OWN_PROMPT', 'some text');
    assert.equal(requests.length, 1);
    assert.match(requests[0], /SENTINEL_PERSONA/);
    assert.match(requests[0], /SENTINEL_RESUME/);
    assert.doesNotMatch(requests[0], /OWN_PROMPT/);
  });
}

const MEETING = 'NOTES:\n### Pilot\n- Send the quote\n\nTRANSCRIPT:\nTHEM: Can you send the quote by Friday?\nME: Yes, I\'ll send the quote by Friday.';

test('a one-prompt recipe sends the recipe prompt, the name to sign with included, and nothing from the profile', async () => {
  const { recipeSystemPrompt, recipeUserPrompt, noteRecipeById } = require(dist('llm/noteRecipes.js'));
  requests.length = 0;
  reply = () => '### Send the quote';
  const system = recipeSystemPrompt({ userName: 'Robin Example', today: 'Tuesday, December 22, 2026' });
  await callerCall(...CALLERS.recipe)(system, recipeUserPrompt({ recipe: noteRecipeById('tickets'), context: MEETING }));
  assertNoProfile();
  assert.ok(systemOf(requests[0]).includes('Use only what the meeting said'));
  assert.ok(systemOf(requests[0]).includes('as Robin'), 'the signature name reaches the model: it is part of the recipe prompt');
});

test('a stepped recipe: every step sends its own prompt and nothing from the profile', async () => {
  const { runSteppedRecipe } = require(dist('llm/recipePipeline.js'));
  requests.length = 0;
  reply = () => JSON.stringify({ kind: 'meeting', user_names: [], people: [], commitments: [], followups: [], open: [], subject: 'The quote', to: 'Sam', paragraphs: ['I will send the quote.'] });
  const chat = callerCall(...CALLERS.recipe);
  const systems = [];
  await runSteppedRecipe({
    recipeId: 'follow-up-email', context: MEETING, meetingDate: new Date(2026, 11, 22), userName: 'Robin Example', shape: true,
    chat: (s, u) => { systems.push(s); return chat(s, u); },
  });
  assertNoProfile();
  assert.equal(requests.length, systems.length);
  assert.ok(systems.length >= 2, 'the commitments step and the email step both ran');
  systems.forEach((s, i) => assert.ok(systemOf(requests[i]).includes(s.slice(0, 200)), `step ${i + 1} sent its own prompt`));
});

test('a mode made from a brief sends the generator prompt and nothing from the profile', async () => {
  const { generateMode, buildMetaPromptSystem } = require(dist('services/ModeGenerator.js'));
  requests.length = 0;
  reply = () => 'not json';
  await assert.rejects(generateMode({ key: 'k', brief: 'Keep a list of who brings which plants.', requiresGrounding: false }, callerCall(...CALLERS.brief)));
  assertNoProfile();
  for (const r of requests) assert.ok(systemOf(r).includes(buildMetaPromptSystem().slice(0, 200)));
});

test('dictation clean-up sends the tidy prompt and nothing from the profile, and its reply is used', async () => {
  const { formatDictation, DICTATION_FORMATTER_SYSTEM } = require(dist('services/dictation/dictationFormatter.js'));
  requests.length = 0;
  reply = () => 'Tell me about a project you are proud of.';
  const out = await formatDictation('um tell me about a project you are proud of', callerCall(...CALLERS.dictation));
  assertNoProfile();
  assert.ok(systemOf(requests[0]).includes(DICTATION_FORMATTER_SYSTEM.slice(0, 200)));
  assert.deepEqual(out, { text: 'Tell me about a project you are proud of.', formatted: true });
});

// The email of generate-followup-email goes through chatWithGemini, which has a profile
// step of its own: the resume went out with it (found in the review of PR 868).
function emailCall({ optOut = true } = {}) {
  const src = fs.readFileSync(path.join(repoRoot, 'electron/ipcHandlers.ts'), 'utf8');
  const start = src.indexOf("safeHandle('generate-followup-email'");
  assert.ok(start >= 0, 'the handler is there');
  let call = /llmHelper\.chatWithGemini\([^()]*\)/.exec(src.slice(start))?.[0];
  assert.ok(call, 'the handler calls chatWithGemini');
  if (!optOut) {
    const shorter = call.replace(/true, \/\/ ignoreKnowledgeMode[^\n]*\n/, '');
    assert.notEqual(shorter, call, 'the call opts out of the profile');
    call = shorter;
  }
  return new Function('llmHelper', `return (geminiPrompt, groqPrompt) => ${call};`)(helper);
}

test('control, follow-up email: without the opt-out the resume goes out with it', async () => {
  requests.length = 0;
  reply = () => 'Thank you for your time.';
  await emailCall({ optOut: false })('OWN_PROMPT', 'OWN_PROMPT');
  assert.equal(requests.length, 1);
  assert.match(requests[0], /SENTINEL_RESUME/);
});

test('the follow-up email sends its own prompt and nothing from the profile', async () => {
  requests.length = 0;
  reply = () => 'Thank you for your time.';
  assert.match(await emailCall()('OWN_PROMPT', 'OWN_PROMPT'), /Thank you for your time/);
  assertNoProfile();
  assert.match(requests[0], /OWN_PROMPT/);
});
