// A screenshot refused by "Keep screenshots on this device" (2026-12-25).
//
// A user with that setting on and a cloud model selected was told "Antigravity
// failed: Screenshot blocked for provider antigravity by the
// screen-understanding policy". Nothing had failed: the app held the
// screenshot back, on the user's own setting, and named neither the setting
// nor a way out. These tests drive the REAL refusal (LLMHelper's boundary,
// the live setting) through the real service to the words the overlay shows.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const require = createRequire(import.meta.url);
const dist = (p) => path.join(root, 'dist-electron/electron', p);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-privacy-refusal-'));
process.on('exit', () => fs.rmSync(userData, { recursive: true, force: true }));
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    app: { isReady: () => true, getPath: () => userData, getVersion: () => '0.0.0-test' },
    safeStorage: { isEncryptionAvailable: () => false },
  },
};

const { LLMHelper } = require(dist('LLMHelper.js'));
const { SettingsManager } = require(dist('services/SettingsManager.js'));
const { VisionPolicyError } = require(dist('llm/visionPolicy.js'));
const { ON_DEVICE_SCREEN_REFUSED_MESSAGE } = require(dist('context-intelligence/question/on-device-screen.js'));
const { DirectAssistService, normalizeDirectAssistError, describeDirectAssistFailure } = require(dist('direct-assist/index.js'));
const lib = (p) => import(pathToFileURL(path.join(root, 'src/lib', p)).href);
const { directAssistNoticeView, directAssistFailureText } = await lib('directAssistFailure.mjs');
const { answerFailureCause } = await lib('funnel/answerFailure.mjs');

const HEADLINE = 'Your screenshot was not sent';
const DETAIL = '"Keep screenshots on this device" is on, and the selected model runs in the cloud. '
  + 'Turn it off in Settings > AI Providers > Privacy, or select a local model that can read images.';

const shot = path.join(userData, 'shot.png');
fs.writeFileSync(shot, 'png');

const SLOTS = ['__nativelySettingsManagerV1__', '__nativelyCredentialsManagerV1__'];
let before;
beforeEach(() => {
  before = SLOTS.map((slot) => globalThis[slot]);
  globalThis[SLOTS[1]] = { getDisabledProviders: () => [], getProviderDataScopes: () => ({}) };
});
afterEach(() => SLOTS.forEach((slot, i) => {
  if (before[i] === undefined) delete globalThis[slot]; else globalThis[slot] = before[i];
}));

/** Ask with a screenshot. `sent` lists the providers whose adapter was reached. */
async function ask(mode, selection) {
  SettingsManager.getInstance().setScreenUnderstandingMode(mode);
  const sent = [];
  const helper = Object.create(LLMHelper.prototype);
  const adapter = (name) => async function* () { sent.push(name); yield 'An answer.'; };
  Object.assign(helper, {
    isLocalOnlyMode: false,
    ollamaUrl: 'http://127.0.0.1:11434',
    directSelectionSupportsImages: () => true,
    directFallbackCandidates: () => [],
    streamWithAntigravity: adapter('antigravity'),
    streamWithOpenRouter: adapter('openrouter'),
    streamWithNatively: adapter('natively'),
    streamWithOllama: adapter('ollama'),
  });
  const events = [];
  for await (const event of new DirectAssistService(helper, { sleep: async () => {} }).stream({
    requestId: 'privacy-1', source: 'screenshot', selection,
    currentRequest: 'What should I say about this?', imagePaths: [shot],
  })) events.push(event);
  return { sent, last: events.at(-1) };
}

const CLOUD = [
  { provider: 'antigravity', model: 'antigravity:gemini-3-flash' },
  { provider: 'openrouter', model: 'openrouter/openai/gpt-5.6-terra' },
  { provider: 'natively', model: 'natively' },
];

for (const selection of CLOUD) {
  test(`${selection.provider}: the refusal names the setting, not the provider`, async () => {
    const { sent, last } = await ask('private_vision', selection);
    assert.deepEqual(sent, [], 'the screenshot must not reach the provider');
    assert.equal(last.type, 'error');
    assert.equal(last.error.code, 'SCREENSHOT_BLOCKED_BY_PRIVACY');
    assert.equal(last.error.retryable, false, 'asking again cannot help until the setting or the model changes');

    const failure = { ...last.error, provider: 'Some Provider' };
    const view = directAssistNoticeView({ failure, ended: true });
    assert.equal(view.tone, 'failed');
    assert.equal(view.headline, HEADLINE);
    assert.equal(view.detail, DETAIL);
    assert.deepEqual(view.rows, []);
    assert.equal(directAssistFailureText(failure), `${HEADLINE}.`);
    assert.equal(answerFailureCause(failure), 'not_sent', 'not counted as a provider failure');
  });

  test(`${selection.provider}: with the setting off the same question is answered`, async () => {
    const { sent, last } = await ask('vision_first', selection);
    assert.deepEqual(sent, [selection.provider]);
    assert.equal(last.type, 'done');
  });
}

test('a local model still gets the screenshot with the setting on', async () => {
  const { sent, last } = await ask('private_vision', { provider: 'ollama', model: 'qwen3-vl' });
  assert.deepEqual(sent, ['ollama']);
  assert.equal(last.type, 'done');
});

test('the other refusal of the same type keeps its own sentence', () => {
  // Text read off an earlier screenshot, not a screenshot: a different cause
  // with a different way out.
  const error = new VisionPolicyError('gemini', ON_DEVICE_SCREEN_REFUSED_MESSAGE);
  const normalized = normalizeDirectAssistError(error);
  assert.equal(normalized.code, 'SCREENSHOT_BLOCKED_BY_PRIVACY');
  assert.equal(normalized.retryable, false);
  assert.equal(normalized.message, ON_DEVICE_SCREEN_REFUSED_MESSAGE);
  assert.deepEqual({ ...describeDirectAssistFailure(error) }, {});
});

test('the refusal is recognised by name and inside a ladder aggregate', () => {
  // Each bundle has its own copy of the class, so instanceof cannot be used.
  const refusal = Object.assign(new Error('internal wording'), { name: 'VisionPolicyError' });
  const aggregate = Object.assign(new Error('All vision providers failed'), { firstProviderError: refusal });
  assert.equal(normalizeDirectAssistError(aggregate).message, HEADLINE);
  assert.equal(describeDirectAssistFailure(aggregate).detail, DETAIL);
});
