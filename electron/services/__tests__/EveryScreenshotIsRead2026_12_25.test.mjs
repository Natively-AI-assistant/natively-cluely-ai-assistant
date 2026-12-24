// A question with several screenshots, 2026-12-25: only the last one was read,
// and its text was kept as the text of all of them. A follow-up about the first
// one was answered as if it had been read, and its picture was not sent again.
// Every screenshot has its own read and its own row now; where only one is read
// (before an answer) the text says which.
//
// No network: the vision call every reader ends in is replaced, and the Ollama
// here is the stand-in server. A screenshot is recognised by its width.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { helper, isolateSingletons, userData, dist, require, CRED_SLOT, setScopes, setMode, fakeOllama } from './fakeOllamaHarness.mjs';

const sharp = require('sharp');
const { transcribeScreenForMemory, getBackupScreenRead, getTranscriptionByNames } = require(dist('services/screen/screenTranscription.js'));
const { getDescriptionForImageSet } = require(dist('services/screen/ScreenshotDescriptionStore.js'));
const { getScreenUnderstandingService } = require(dist('services/screen/ScreenUnderstandingService.js'));
const { composeScreenDescription, SCREEN_BEING_READ, SCREEN_NOT_TRANSCRIBED } = require(dist('services/screen/screenDescription.js'));
const { STRUCTURED_EXTRACTION_SYSTEM_PROMPT } = require(dist('services/screen/visionPrompts.js'));
const { appendTurn, MAX_TURN_SCREEN_CHARS, SCREEN_TRUNCATION_MARKER } = require(dist('context-intelligence/question/conversation-state.js'));
const { getConversationState, clearConversationState } = require(dist('context-intelligence/question/conversation-state-store.js'));
const { ON_DEVICE_SCREEN_MARK } = require(dist('context-intelligence/question/on-device-screen.js'));
const { prepareDirectAssistPrompt } = require(dist('direct-assist/requestBuilder.js'));
const { DatabaseManager } = require(dist('db/DatabaseManager.js'));
isolateSingletons();
// The store is SQLite; under plain Node its native module may not load, and then nothing is stored.
const needsStore = { skip: !DatabaseManager.getInstance().isAvailable() && 'no SQLite in this Node' };

/** width → { name, text, short }: `text` is what the full read returns, `short` the short one; neither = the read fails. */
const screens = new Map();
let made = 0;
/** A new screenshot, never seen before: the store outlives a run and keys on the bytes. */
async function shot(name, text, short) {
  const width = 200 + 8 * (made += 1);
  const file = path.join(userData, `several-${process.pid}-${made}.png`);
  const [r, g, b] = crypto.randomBytes(3);
  await sharp({ create: { width, height: 90, channels: 3, background: { r, g, b } } }).png().toFile(file);
  screens.set(width, { name, text, short });
  return file;
}
const widthOf = async (image) => (await sharp(image).metadata()).width;

/** One cloud vision key (Gemini), so the chain has rungs. */
const geminiKey = () => {
  const none = () => undefined;
  globalThis[CRED_SLOT] = {
    getDisabledProviders: () => [], anyVisionProviderConfigured: () => true, anyLocalVisionProviderConfigured: () => false,
    getNativelyApiKey: none, getOpenaiApiKey: none, getGeminiApiKey: () => 'key-gemini', getClaudeApiKey: none,
    getGroqApiKey: none, getDeepseekApiKey: none, getOpenrouterApiKey: none, getNvidiaNimApiKey: none,
    getFluxionApiKey: none, getAgentRouterApiKey: none, getLitellmBaseURL: none, getNinerouterBaseURL: none,
    getNinerouterVisionModels: () => [], getAllCredentials: () => ({}),
  };
};

let asked = []; let atOnce = 0; let mostAtOnce = 0; let onRead = null;
/** The screenshots read, in order, a rung's retry on the next rung folded in. */
const reads = () => asked.filter((name, i) => name !== asked[i - 1]);
const h = helper('http://127.0.0.1:1', 'unused');
Object.assign(h, { useOllama: false, currentModelId: 'gemini-3.8-flash' });
h.isCodexAvailable = () => false;
h.runVisionRequest = async (_id, _userPrompt, systemPrompt, imagePath) => {
  mostAtOnce = Math.max(mostAtOnce, atOnce += 1);
  try {
    const { name, text, short } = screens.get(await widthOf(imagePath));
    asked.push(name);
    onRead?.();
    const reply = systemPrompt === STRUCTURED_EXTRACTION_SYSTEM_PROMPT ? text : short;
    // A failure that opens no breaker, so it does not make the next read's rung skip.
    if (!reply) throw new Error('413 payload too large');
    return reply;
  } finally { atOnce -= 1; }
};
const useHelper = () => { globalThis.__nativelyGetLLMHelper = () => h; };
beforeEach(() => { geminiKey(); useHelper(); asked = []; mostAtOnce = 0; onRead = null; });
afterEach(() => { delete globalThis.__nativelyGetLLMHelper; setMode('vision_first'); setScopes({}); });

describe('the record of a question with several screenshots', () => {
  test('every one is read, the latest first and one at a time, and each text stands under its number', async () => {
    const set = [await shot('A', 'FIRST: 1 <= k <= 50'), await shot('B', 'SECOND: class Solution'), await shot('C', 'THIRD: Example 1')];
    const text = await transcribeScreenForMemory(set, 'solve this');
    assert.deepEqual(reads(), ['C', 'B', 'A']);
    assert.equal(mostAtOnce, 1, 'a second read at the same time would cancel the first one on Ollama');
    assert.match(text, /^Screenshot 1 of 3:\n[^]*FIRST: 1 <= k <= 50[^]*\n\nScreenshot 2 of 3:\n[^]*SECOND: class Solution[^]*\n\nScreenshot 3 of 3:\n[^]*THIRD: Example 1/);
  });

  test('one screenshot is recorded as before: its text, with no number', async () => {
    const text = await transcribeScreenForMemory([await shot('A', 'npm ERR! code ERESOLVE')], 'why?');
    assert.match(text, /npm ERR! code ERESOLVE/);
    assert.doesNotMatch(text, /Screenshot \d/);
    assert.deepEqual(reads(), ['A']);
  });

  test('a question that adds a screenshot costs one read, not all of them again', needsStore, async () => {
    const a = await shot('A', 'text of A'); const b = await shot('B', 'text of B'); const c = await shot('C', 'text of C');
    await transcribeScreenForMemory([a, b], 'q');
    asked = [];
    const text = await transcribeScreenForMemory([a, b, c], 'and now?');
    assert.deepEqual(reads(), ['C']);
    assert.match(text, /1 of 3:\n[^]*text of A[^]*2 of 3:\n[^]*text of B[^]*3 of 3:\n[^]*text of C/);
    assert.equal(getDescriptionForImageSet([a, b, c]), text, 'what a later question finds is what was recorded');
    assert.match(getDescriptionForImageSet([c, a]), /1 of 2:\n[^]*text of C[^]*2 of 2:\n[^]*text of A/, 'numbered as that question has them');
    assert.doesNotMatch(getDescriptionForImageSet([a]), /Screenshot \d|text of B/, 'the row of one screenshot is its own text only');
  });

  test('one that cannot be read says so in its place, and the set does not count as read', async () => {
    const a = await shot('A', 'text of A'); const b = await shot('B');
    const text = await transcribeScreenForMemory([a, b], 'q');
    assert.match(text, /^Screenshot 1 of 2:\n[^]*text of A/);
    assert.ok(text.endsWith(`Screenshot 2 of 2:\n${SCREEN_NOT_TRANSCRIBED}`), text);
    // Direct Assist sends the pictures again whenever these two have no text.
    assert.equal(getDescriptionForImageSet([a, b]), null);
    assert.equal(getTranscriptionByNames([a, b]), '');
    screens.get(await widthOf(b)).text = 'text of B';
    asked = [];
    assert.match(await transcribeScreenForMemory([a, b], 'q'), /text of A[^]*Screenshot 2 of 2:\n[^]*text of B/);
    if (!needsStore.skip) assert.deepEqual(reads(), ['B'], 'only the missing one is read again');
  });

  test('none could be read: empty, so the caller records "could not be read"', async () => {
    assert.equal(await transcribeScreenForMemory([await shot('A'), await shot('B')], 'q'), '');
  });

  test('the short read stands in for the one that failed, beside the other one\'s full text', async () => {
    const a = await shot('A', 'text of A'); const b = await shot('B', undefined, 'a terminal with a failed install');
    const text = await transcribeScreenForMemory([a, b], 'q', { backupDescribe: 'what_to_say' });
    assert.match(text, /1 of 2:\n[^]*text of A[^]*2 of 2:\n[^]*a terminal with a failed install/);
    if (!needsStore.skip) assert.equal(getBackupScreenRead([a, b]), text, 'Direct Assist, which keeps its own history, finds the same');
    assert.equal(getDescriptionForImageSet([a, b]), null, 'a short read is no transcription');
  });

  test('the texts are still found once the screenshot queue has deleted the files', needsStore, async () => {
    const set = [await shot('A', 'text of A'), await shot('B', 'text of B')];
    const text = await transcribeScreenForMemory(set, 'q');
    for (const file of set) fs.unlinkSync(file);
    assert.equal(getDescriptionForImageSet(set), null);
    assert.equal(getTranscriptionByNames(set), text);
  });

  test('a button pressed on two screenshots: both are in the conversation', async () => {
    const { IntelligenceEngine } = require(dist('IntelligenceEngine.js'));
    const { SessionTracker } = require(dist('SessionTracker.js'));
    clearConversationState();
    const session = new SessionTracker();
    session.addTranscript({ speaker: 'user', text: 'I led the migration.', timestamp: Date.now() - 20_000, final: true });
    const engine = new IntelligenceEngine({ setNegotiationCoachingHandler() {} }, session);
    engine.customButtonLLM = { async *generateStream() { yield 'Done.'; } };
    engine.on('error', () => {});
    useHelper(); // the engine makes an LLMHelper, which takes the global accessor
    const screenOf = () => getConversationState(engine.conversationSessionId())?.turns?.find((t) => t.q === 'Rephrase')?.screen ?? '';
    const known = []; // what a follow-up would get as each read starts
    onRead = () => { known[reads().length - 1] ??= screenOf(); };
    await engine.runCustomButton({ id: 'b1', name: 'Rephrase', instruction: 'Rewrite it.' }, [await shot('A', 'Ticket ENG-4471'), await shot('B', 'Ticket ENG-9902')]);
    for (let i = 0; i < 300 && !/ENG-4471/.test(screenOf()); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(known[0], SCREEN_BEING_READ);
    assert.ok(known[1].startsWith(`Screenshot 1 of 2:\n${SCREEN_BEING_READ}\n\nScreenshot 2 of 2:\n`) && known[1].includes('ENG-9902'), known[1]);
    assert.match(screenOf(), /Screenshot 1 of 2:\n[^]*ENG-4471[^]*Screenshot 2 of 2:\n[^]*ENG-9902/);
    assert.ok(!screenOf().includes(SCREEN_BEING_READ));
  });

  test('what is read so far is passed on, and not before anything could be read', async () => {
    const set = [await shot('A', 'text of A'), await shot('B', 'text of B'), await shot('C')];
    const parts = [];
    const text = await transcribeScreenForMemory(set, 'q', { onPart: (part) => parts.push(part) });
    assert.equal(parts.length, 1, 'C could not be read: nothing to tell yet');
    assert.match(parts[0], /text of B/);
    assert.deepEqual([parts[0].split(SCREEN_BEING_READ).length, parts[0].split(SCREEN_NOT_TRANSCRIBED).length], [2, 2]);
    assert.ok(text.includes('text of A') && !text.includes(SCREEN_BEING_READ));
  });

  test('every text goes with the meeting it was asked in, not the one running when its turn comes', needsStore, async () => {
    const db = DatabaseManager.getInstance().getDb();
    const id = `meeting-${process.pid}`;
    db.prepare('INSERT INTO meetings (id, title, start_time, duration_ms, summary_json, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'M', 1, 1, '{}', new Date().toISOString());
    const set = [await shot('A', 'text of A'), await shot('B', 'text of B')];
    await transcribeScreenForMemory(set, 'q', {}, id); // no meeting is running here: it ended meanwhile
    const rows = db.prepare('SELECT count(*) AS n FROM screenshot_descriptions WHERE meeting_id = ?').get(id);
    assert.equal(rows.n, 2);
  });
});

describe('the privacy switches hold for every screenshot', () => {
  test('screenshots scope off, or kept on this device with only a cloud key: none is read', async () => {
    const set = [await shot('A', 'text of A'), await shot('B', 'text of B')];
    setScopes({ screenshots: false });
    assert.equal(await transcribeScreenForMemory(set, 'q', { backupDescribe: 'what_to_say' }), '');
    setScopes({}); setMode('private_vision');
    assert.equal(await transcribeScreenForMemory(set, 'q', { backupDescribe: 'what_to_say' }), '');
    assert.deepEqual(asked, []);
  });

  for (const [what, flip] of [
    ['"Keep screenshots on this device" is switched on', () => setMode('private_vision')],
    ['the screenshots scope is switched off', () => setScopes({ screenshots: false })],
  ]) {
    test(`${what} after the first read: the others are not read`, async () => {
      const set = [await shot('A', 'text of A'), await shot('B', 'text of B'), await shot('C', 'text of C')];
      onRead = flip;
      const text = await transcribeScreenForMemory(set, 'q');
      assert.deepEqual(reads(), ['C']);
      assert.equal(text.split(SCREEN_NOT_TRANSCRIBED).length - 1, 2, 'and the record says so for both');
    });
  }

  test('kept on this device: the local reader gets each one, none cancels another, and every text carries the mark', async () => {
    const ollama = fakeOllama({ 'llava:7b': true }, { reply: 'A login form.' });
    const local = helper(await ollama.start(), 'llava:7b');
    const cloud = [];
    const real = local.runVisionRequest;
    local.runVisionRequest = function (id, ...rest) { if (id !== 'ollama') { cloud.push(id); return Promise.resolve('CLOUD'); } return real.call(this, id, ...rest); };
    globalThis.__nativelyGetLLMHelper = () => local;
    setMode('private_vision');
    try {
      const a = await shot('A'); const b = await shot('B');
      const text = await transcribeScreenForMemory([a, b], 'q');
      const got = await Promise.all(ollama.chats().map((c) => widthOf(Buffer.from(c.body.messages.at(-1).images[0], 'base64'))));
      assert.deepEqual(got, [await widthOf(b), await widthOf(a)]);
      assert.ok(ollama.chats().every((c) => c.body.messages.at(-1).images.length === 1 && !c.aborted));
      assert.deepEqual(cloud, []);
      assert.equal(text.split(ON_DEVICE_SCREEN_MARK).length - 1, 2);
    } finally { await ollama.stop(); }
  });
});

test('the one read before an answer says which screenshot it is about, also from memory', async () => {
  const a = await shot('A', undefined, 'the constraints'); const b = await shot('B', undefined, 'the starter code');
  const before = async (imagePaths) => composeScreenDescription(await getScreenUnderstandingService().understand({
    modeId: 'before', transcript: 'q', userAction: 'manual_use_screen', qualityMode: 'balanced', imagePaths, screenUnderstandingMode: 'vision_first',
    providerPolicy: { localOnly: false, allowScreenshots: true, visionAvailable: true, localVisionAvailable: false },
  }));
  for (const when of ['read', 'from memory']) {
    assert.match(await before([a, b]), /Screenshot 2 of 2 \(only this one is described here\): the starter code/, when);
  }
  assert.deepEqual(reads(), ['B'], 'still one call, for the latest');
  assert.doesNotMatch(await before([b]), /Screenshot \d/, 'alone it needs no number');
});

describe('several long texts share the room', () => {
  const page = (mark, size) => `${mark} ${'a line of the page\n'.repeat(Math.ceil(size / 19))}`;
  const three = (sizes) => sizes.map((size, i) => `Screenshot ${i + 1} of ${sizes.length}:\n${page(`START-${i + 1}`, size)}END-${i + 1}`).join('\n\n');
  const stored = (screen) => appendTurn([], 'solve this', 'Use a heap.', screen)[0].screen;

  test('in the conversation: each keeps its start, and a short one stays whole', () => {
    const cut = stored(three([20_000, 20_000, 20_000]));
    for (const mark of ['START-1', 'START-2', 'START-3']) assert.ok(cut.includes(mark), mark);
    assert.equal(cut.split(SCREEN_TRUNCATION_MARKER).length - 1, 3, 'each says it was cut');
    assert.ok(cut.length <= MAX_TURN_SCREEN_CHARS + SCREEN_TRUNCATION_MARKER.length);
    const mixed = stored(three([20_000, 900]));
    assert.ok(mixed.includes('START-2') && mixed.endsWith('END-2'), 'the short one is whole');
    assert.ok(mixed.length > MAX_TURN_SCREEN_CHARS * 0.97, 'and leaves its rest to the long one');
  });

  test('one long screenshot is cut as before', () => {
    const long = page('START', 20_000).trim();
    assert.equal(stored(long), long.slice(0, MAX_TURN_SCREEN_CHARS) + SCREEN_TRUNCATION_MARKER);
    const fits = long.slice(0, MAX_TURN_SCREEN_CHARS).trim();
    assert.equal(stored(fits), fits);
  });

  for (const [what, extra] of [['alone', {}], ['with files and speech', {
    referenceFiles: [{ fileName: 'resume.pdf', content: `RESUME-START ${'a fact of the resume. '.repeat(500)}` }],
    meetingTranscript: '[INTERVIEWER]: a sentence that was said.\n'.repeat(220),
  }]]) {
    test(`Direct Assist, a small local model, ${what}: the last question keeps the start of each`, () => {
      const prepared = prepareDirectAssistPrompt({
        requestId: 'small', source: 'typed', selection: { provider: 'ollama', model: 'llama3.2:3b' }, currentRequest: 'What was the limit on k?', ...extra,
        history: [
          { role: 'user', content: 'LAST-QUESTION solve this', imagePaths: [], imageCount: 3, imageDescription: three([9_000, 9_000, 9_000]) },
          { role: 'assistant', content: 'LAST-ANSWER Use a heap.' },
        ],
      });
      for (const mark of ['LAST-QUESTION', 'LAST-ANSWER', 'START-1', 'START-2', 'START-3', ...(extra.referenceFiles ? ['RESUME-START', 'a sentence that was said'] : [])]) {
        assert.ok(prepared.userPrompt.includes(mark), `${mark} is in the prompt`);
      }
      assert.ok(prepared.userPrompt.length <= prepared.request.maxContextChars);
      assert.ok(prepared.shortenedFields.includes('history'), 'and the answer card says the history was shortened');
    });
  }
});
