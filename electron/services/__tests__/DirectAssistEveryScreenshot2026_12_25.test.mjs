// Direct Assist, 2026-12-25: after a question with two screenshots only the
// last one had been read, and the follow-up was told both had been. Through the
// real handler: both texts go along, or, when one could not be read, the two
// pictures again; and nothing of a pair that was kept on this device goes to a
// cloud model. No network: the model and the reader are stand-ins; the reader
// knows a screenshot by its width.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadHandlers, compiled, sleep, stub } from './ipcHandlersHarness.mjs';

const CLOUD = { provider: 'claude', model: 'claude-opus-5-5' };
const LOCAL = { provider: 'custom', model: 'my-endpoint' };
let selection = CLOUD;
const requests = [];
const screens = new Map(); // width → { text, short }: the full read and the short one; none = that read fails
let reading = 0;
const llm = stub({
  getDirectAssistSelection: () => selection,
  selectionStaysOnDevice: () => selection === LOCAL,
  getActiveCustomProvider: () => (selection === LOCAL
    ? { id: 'c1', name: 'LM Studio', multimodal: true, curlCommand: 'curl http://127.0.0.1:1234/v1/chat/completions -d \'{"text":"{{TEXT}}","image":"{{IMAGE_BASE64}}"}\'' }
    : null),
  streamDirectAssist: async function* answer(request) { requests.push(request); yield `ANSWER-${requests.length}`; },
  runVisionRequest: async (_id, _userPrompt, systemPrompt, imagePath) => {
    const { width } = await sharp(imagePath).metadata();
    const { text, short } = screens.get(width) ?? {};
    const reply = systemPrompt === STRUCTURED_EXTRACTION_SYSTEM_PROMPT ? text : short;
    if (!reply) throw new Error('413 payload too large');
    return reply;
  },
});
const h = loadHandlers({ appState: { processingHelper: { getLLMHelper: () => llm }, getIntelligenceManager: () => null } });
const sharp = h.require('sharp');
const { STRUCTURED_EXTRACTION_SYSTEM_PROMPT } = h.require(compiled('services/screen/visionPrompts.js'));
const { SettingsManager } = h.require(compiled('services/SettingsManager.js'));
const { ON_DEVICE_SCREEN_WITHHELD, markOnDeviceScreenText } = h.require(compiled('context-intelligence/question/on-device-screen.js'));
const { putScreenshotDescription, hashImageFile } = h.require(compiled('services/screen/ScreenshotDescriptionStore.js'));
const { DatabaseManager } = h.require(compiled('db/DatabaseManager.js'));
const { SCREEN_NOT_TRANSCRIBED } = h.require(compiled('services/screen/screenDescription.js'));
// The texts are kept in SQLite; under plain Node its native module may not load.
const needsStore = { skip: !DatabaseManager.getInstance().isAvailable() && 'no SQLite in this Node' };
const none = () => undefined;
globalThis.__nativelyCredentialsManagerV1__ = stub({
  getDisabledProviders: () => [], getAllCredentials: () => ({}), getNinerouterVisionModels: () => [], getGeminiApiKey: () => 'key-gemini',
  anyVisionProviderConfigured: () => true, anyLocalVisionProviderConfigured: () => selection === LOCAL,
  ...Object.fromEntries(['Natively', 'Openai', 'Claude', 'Groq', 'Deepseek', 'Openrouter', 'NvidiaNim', 'Fluxion', 'AgentRouter'].map((name) => [`get${name}ApiKey`, none])),
});
globalThis.__nativelyGetLLMHelper = () => llm;
// The record says in one line how each read ended; the test waits for those lines.
const realLog = console.log;
console.log = (...args) => { if (String(args[0]).startsWith('[ScreenUnderstanding] vision chain')) reading += 1; realLog(...args); };
h.start();
const overlay = h.windowOf(92);
const setMode = (mode) => SettingsManager.getInstance().setScreenUnderstandingMode(mode);
beforeEach(() => { selection = CLOUD; setMode('vision_first'); requests.length = 0; });
after(() => { console.log = realLog; delete globalThis.__nativelyGetLLMHelper; h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

let made = 0;
async function shot(text, short) {
  const width = 200 + 8 * (made += 1);
  const folder = path.join(h.userData, 'screenshots');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `pair-${process.pid}-${made}.png`);
  const [r, g, b] = crypto.randomBytes(3);
  await sharp({ create: { width, height: 90, channels: 3, background: { r, g, b } } }).png().toFile(file);
  screens.set(width, { text, short });
  return file;
}

let asked = 0;
/** One question as the overlay asks it; resolves with what the model was sent, once the answer has ended. */
async function ask(currentRequest, { imagePaths, history = [] } = {}) {
  const requestId = `pair-${asked += 1}`;
  assert.equal((await overlay.invoke('set-direct-assist-enabled', true)).success, true);
  const reply = await overlay.invoke('direct-assist-stream', { requestId, source: 'typed', currentRequest, history, ...(imagePaths ? { imagePaths } : {}) });
  assert.equal(reply.accepted, true, reply.error?.message);
  const ended = () => overlay.sent.some(({ data }) => data?.requestId === requestId && (data.type === 'done' || data.type === 'error'));
  for (let i = 0; !ended() && i < 400; i += 1) await sleep(5);
  return requests.at(-1);
}
/** A question with these screenshots, its answer, and the record after it (`reads`: how many reads that takes). */
async function shown(imagePaths, reads) {
  const from = reading;
  await ask('solve this', { imagePaths });
  for (let i = 0; reading < from + reads && i < 1000; i += 1) await sleep(5);
  assert.equal(reading, from + reads, 'the record made its reads');
  await sleep(30);
  return [{ role: 'user', content: 'solve this', imagePaths }, { role: 'assistant', content: 'Use a heap.' }];
}

test('both were read: both texts go with the follow-up, and no picture', needsStore, async () => {
  const history = await shown([await shot('FIRST: 1 <= k <= 50'), await shot('SECOND: class Solution')], 2);
  const sent = await ask('What was the limit on k?', { history });
  assert.match(sent.userPrompt, /attached 2 screenshots: transcribed below[^]*Screenshot 1 of 2:\n[^]*FIRST: 1 &lt;= k &lt;= 50[^]*Screenshot 2 of 2:\n[^]*SECOND: class Solution/);
  assert.deepEqual([...(sent.historyImagePaths ?? [])], []);
});

test('one could not be read: both pictures go again; once they are deleted, the record says which one is missing', needsStore, async () => {
  const pair = [await shot(), await shot('SECOND: class Solution')];
  const history = await shown(pair, 3); // the second, the first, and the first again as a short read
  const sent = await ask('What was the limit on k?', { history });
  assert.equal(sent.historyImagePaths.length, 2);
  assert.match(sent.userPrompt, /attached 2 screenshots: re-sent here as earlier screenshot 1, 2/);
  for (const file of pair) fs.unlinkSync(file);
  const later = await ask('And now?', { history });
  assert.deepEqual([...(later.historyImagePaths ?? [])], []);
  assert.ok(later.userPrompt.includes(`Screenshot 1 of 2:\n${SCREEN_NOT_TRANSCRIBED}`));
  assert.match(later.userPrompt, /Screenshot 2 of 2:\n[^]*SECOND: class Solution/);
});

for (const [what, first, reads] of [
  ['one was read there and the other one not', ['SECRET-1 of the first'], 3],
  ['of one there is only the short read', [undefined, 'SECRET-1 in short'], 4],
]) {
  test(`kept on this device, ${what}: a cloud model gets neither text nor picture, a local one the latest picture`, needsStore, async () => {
    selection = LOCAL; setMode('private_vision');
    const history = await shown([await shot(...first), await shot()], reads);
    const local = await ask('What was the limit on k?', { history });
    // A custom endpoint is sent one picture: the latest, and the prompt announces that one.
    assert.deepEqual([...local.historyImagePaths], history[0].imagePaths.slice(1).map((p) => fs.realpathSync.native(p))); // the disk's name for it
    assert.match(local.userPrompt, /1 screenshot from earlier turns follows[^]*attached 2 screenshots: re-sent here as earlier screenshot 1; 1 not included in this request/);
    selection = CLOUD; setMode('vision_first');
    for (const when of ['both files are there', 'the first one was deleted']) {
      const cloud = await ask('What was the limit on k?', { history });
      assert.deepEqual([...(cloud.historyImagePaths ?? [])], [], when);
      assert.ok(!cloud.userPrompt.includes('SECRET-1'), when);
      assert.ok(cloud.userPrompt.includes(ON_DEVICE_SCREEN_WITHHELD), `${when}: and it is told why`);
      fs.rmSync(history[0].imagePaths[0], { force: true });
    }
  });
}

test('kept on this device, many screenshots ago: its name is forgotten, the file itself still tells', needsStore, async () => {
  const pair = [await shot(), await shot()];
  putScreenshotDescription(hashImageFile(pair[0]), markOnDeviceScreenText('SECRET-2 of the first'), 'custom', 'my-endpoint');
  const cloud = await ask('What was the limit on k?', { history: [{ role: 'user', content: 'solve this', imagePaths: pair }, { role: 'assistant', content: 'Use a heap.' }] });
  assert.deepEqual([...(cloud.historyImagePaths ?? [])], []);
  assert.ok(cloud.userPrompt.includes(ON_DEVICE_SCREEN_WITHHELD));
});
