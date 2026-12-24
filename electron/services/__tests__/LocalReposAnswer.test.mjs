// Local Git folders: what becomes of an answer that was written from the code.
//
// The real engine, session, prompt, provider and window handlers from the compiled bundles, with stand-ins for the
// provider SDKs only. OpenAI may have the code and answers first; then the user switches to Groq, which may not, and
// goes on. Whatever Groq is sent and whatever the session keeps must not have a word of that code in it.
import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { resumedChatMessages, resumedDirectHistory } from '../../../src/lib/resumedChat.mjs';

const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'local-repos-answer-'));
process.env.NATIVELY_TEST_USERDATA = dir;
process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = '1';
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
const require = createRequire(import.meta.url);
const dist = (name) => require(path.join(process.cwd(), 'dist-electron/electron', `${name}.js`));
const noop = () => {};
const handlers = new Map();
const overlay = { isDestroyed: () => false, webContents: { id: 901, send: noop, isDestroyed: () => false, once: noop, on: noop, off: noop, removeListener: noop } };
const electron = {
  app: { getPath: () => dir, getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '0.0.0-test', getName: () => 'natively', on: noop, once: noop, off: noop, removeAllListeners: noop, whenReady: async () => {}, isReady: () => true },
  BrowserWindow: Object.assign(function BrowserWindow() {}, { getAllWindows: () => [overlay], getFocusedWindow: () => overlay, fromWebContents: () => overlay }),
  ipcMain: { handle: (name, handler) => handlers.set(name, handler), handleOnce: noop, on: noop, once: noop, off: noop, removeHandler: noop, removeListener: noop, removeAllListeners: noop, listenerCount: () => 0, emit: noop },
  dialog: {}, desktopCapturer: {}, shell: {}, systemPreferences: {}, safeStorage: { isEncryptionAvailable: () => false }, nativeTheme: { on: noop }, screen: { on: noop, getAllDisplays: () => [] },
  session: {}, globalShortcut: {}, Menu: {}, Tray: {}, clipboard: {},
};
const native = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : function nativeStub() {}) });
const load = Module._load;
Module._load = function patched(request, ...rest) {
  if (request === 'electron') return electron;
  return /[\\/]native-module[\\/]index\.[^\\/]+\.node$/.test(request) ? native : load.call(this, request, ...rest);
};
globalThis.fetch = async () => { throw new Error('nothing here may reach a real service'); };

const { LLMHelper } = dist('LLMHelper');
const { IntelligenceManager } = dist('IntelligenceManager');
const { findGit } = dist('services/localRepos/git');
const { getConversationState } = dist('context-intelligence/question/conversation-state-store');
const text = dist('context-intelligence/question/local-repo-text');

/** In the code, and in the answer in every shape that a check of the text could miss. */
const CANARIES = ['chargeCustomerTwice', 'zebraLimit', 'OkapiStore', 'LemurGate'];
const DRAWING = 'flowchart LR\n  A[LemurGate] --> B[OkapiStore]\n  B --> C[Operator]';
const ANSWER = [
  'We retry a failed payment 3 times, then OkapiStore parks it.', '', '```mermaid', DRAWING, '```',
  'zebraLimit = 3', '`if (a < b && chargeCustomerTwice(\'x\')) return "y";`', '`billing/pay.ts:1` (abc1234)',
].join('\n');
const QUESTION = 'How many times does zebraLimit let us retry a payment?';
const GENERAL = 'A mutex is a lock that one thread holds at a time.';
const DOWN = Object.assign(new Error('503 overloaded'), { status: 503 });
const GROQ = 'llama-3.3-70b-versatile';

const git = await findGit();
const repo = path.join(dir, 'billing');
fs.mkdirSync(repo);
fs.writeFileSync(path.join(repo, 'pay.ts'), 'const zebraLimit = 3; // LemurGate asks OkapiStore\nfunction chargeCustomerTwice() {}\n// The customer signs the contract before the payment.\n');
for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'pay']]) {
  execFileSync(git, ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
}
const allow = (...providers) => fs.writeFileSync(path.join(dir, 'local-repos.json'), JSON.stringify({ folders: { general: [repo] }, providers }));

const stream = (reply) => (async function* () { for (const content of reply.match(/[\s\S]{1,40}/g)) yield { choices: [{ delta: { content } }] }; })();
/** `replies`: what each provider answers, an Error it fails with, or a list to take one from for each request. */
function setUp(replies = {}, state = {}) {
  const sent = [];
  const client = (who) => ({ chat: { completions: { create: async (request) => {
    sent.push({ who, prompt: request.messages.map((m) => m.content).join('\n\n') });
    const reply = (Array.isArray(replies[who]) ? replies[who].shift() : replies[who]) ?? GENERAL;
    if (reply instanceof Error) throw reply;
    return request.stream ? stream(reply) : { choices: [{ message: { content: reply } }] };
  } } } });
  const helper = Object.assign(new LLMHelper(), {
    openaiClient: client('openai'), groqClient: client('groq'), currentModelId: 'gpt-5.5', isCodexAvailable: () => false, hasNatively: () => false,
    antigravityFallbackModel: () => null, resolveFastPick: () => null, generateQueryRewrite: async () => '', ...state,
  });
  const manager = new IntelligenceManager(helper);
  const { session, engine } = manager;
  const shown = [];
  for (const event of ['suggested_answer', 'refined_answer']) manager.on(event, (answer) => shown.push(answer));
  manager.on('error', noop);
  const ask = async (question) => {
    session.addTranscript({ speaker: 'interviewer', text: question, timestamp: Date.now(), final: true, origin: 'stt' });
    await engine.runWhatShouldISay(question, 0.9, undefined, { skipCooldown: true });
    return shown.at(-1);
  };
  return { helper, manager, session, engine, sent, shown, ask };
}
/** Names from the code in a text. The question has one of them in it, and that one is the interviewer's. */
const leaks = (value) => CANARIES.filter((word) => word !== 'zebraLimit' && (typeof value === 'string' ? value : JSON.stringify(value) ?? '').includes(word));
const to = (sent, who) => sent.filter((s) => s.who === who).map((s) => s.prompt);
const records = ({ session, engine }) => ({
  transcript: session.getPersistableTranscript(), usage: session.getPersistableUsage().map(({ fromCode, ...entry }) => entry), window: session.getFormattedContext(120), whole: session.getFullSessionContext(),
  last: session.getLastAssistantMessage(), earlier: session.getAssistantResponseHistory(), conversation: getConversationState(engine.conversationSessionId())?.turns.map(({ q, a }) => ({ q, a })),
});

beforeEach(() => { allow('openai'); globalThis.__nativelyV3ConversationStateV1__?.clear(); });

describe('a question said in two sentences', () => {
  const prompts = async (role, lines) => {
    // Not GENERAL: an answer that had the code in its prompt is known by its text from then on.
    const app = setUp({ openai: 'It is parked until somebody looks at it.' });
    lines.forEach((text, i) => app.session.addTranscript({ speaker: role, text, timestamp: Date.now() - (lines.length - i) * 1000, final: true, origin: 'stt' }));
    await app.engine.runWhatShouldISay(undefined, 0.9, undefined, { skipCooldown: true });
    return to(app.sent, 'openai').join('\n');
  };
  test('is answered with the code that its first sentence is about, whoever says it', async () => {
    for (const role of ['interviewer', 'user']) {
      const asked = 'What does the client see then?';
      assert.match(await prompts(role, ['The payment has reached zebraLimit and is not tried again.', asked]), /<local_code source="billing\/pay\.ts"/, role);
      assert.doesNotMatch(await prompts(role, [asked]), /<local_code/, role);
    }
  });
});

describe('an answer that quotes the code', () => {
  test('is shown whole and kept nowhere: no record of the session, and so no meeting notes and no next start, has it', async () => {
    const app = setUp({ openai: ANSWER });
    assert.deepEqual(leaks(await app.ask(QUESTION)), leaks(ANSWER), 'the user reads all of it');
    assert.ok(to(app.sent, 'openai')[0].includes('<local_code source='), 'control: the code was in the prompt');
    for (const [name, record] of Object.entries(records(app))) {
      assert.deepEqual(leaks(record), [], name);
      assert.ok(JSON.stringify(record).includes(text.LOCAL_REPO_ANSWER_NOTE), `${name}: never a silent gap`);
    }
  });

  test('is on the page of the saved meeting, and whatever else reads that meeting gets the note', async () => {
    const app = setUp({ openai: ANSWER });
    await app.ask(QUESTION);
    const { encodeUsageMetadata, decodeUsageMetadata } = dist('db/usageMetadata');
    const usage = app.session.getPersistableUsage().map((entry) => ({ ...entry, ...decodeUsageMetadata(encodeUsageMetadata(entry)) }));
    assert.deepEqual(usage.map((entry) => [entry.answer, leaks(entry.fromCode)]), [[text.LOCAL_REPO_ANSWER_NOTE, leaks(ANSWER)]]);
    const saved = { id: 'm', title: 'Billing', date: new Date().toISOString(), duration: '10:00', summary: '', detailedSummary: { overview: 'Payments.', keyPoints: ['Retries'], actionItems: [] }, transcript: app.session.getPersistableTranscript(), usage };
    const resumed = dist('services/meeting/meetingResume').resumedChatFrom(usage);
    assert.deepEqual(leaks(resumedChatMessages(resumed)), leaks(ANSWER), 'a resumed meeting shows it again');
    const readers = { exports: dist('services/outputs/notesDocument').buildNotesDocument(saved), 'Direct Assist after a resume': resumedDirectHistory(resumed.map((entry) => ({ ...entry, type: 'chat', source: 'manual_chat' }))) };
    for (const [name, read] of Object.entries(readers)) assert.deepEqual(leaks(read), [], name);
    assert.ok(JSON.stringify(readers['Direct Assist after a resume']).includes(text.LOCAL_REPO_ANSWER_NOTE));
    // Nothing but the page and the resumed chat asks for the field.
    const files = ['src', 'electron/services/outputs', 'electron/services/meeting', 'electron/rag'].flatMap((at) => fs.readdirSync(at, { recursive: true }).map((file) => path.join(at, file)));
    const asking = files.filter((file) => /\.(?:tsx?|mjs)$/.test(file) && !file.includes('__tests__') && /\bfromCode\b/.test(fs.readFileSync(file, 'utf8')));
    assert.deepEqual(asking.map((file) => file.replaceAll(path.sep, '/')).sort(), ['electron/services/meeting/meetingResume.ts', 'src/components/MeetingDetails.tsx', 'src/lib/resumedChat.mjs', 'src/types/electron.d.ts']);
  });

  test('nor in the memory of typed chat, which outlives a mode switch', () => {
    text.followLocalRepoAnswer([text.markLocalRepoText('function chargeCustomerTwice() {}')])(ANSWER);
    const memory = new (dist('intelligence/ConversationMemoryService').ConversationMemoryService)();
    for (const assistantAnswer of [ANSWER, GENERAL]) memory.record({ sessionId: 's', userMessage: QUESTION, assistantAnswer, timestamp: 1 });
    assert.deepEqual(memory.getRecentTurns('s').map((turn) => turn.assistantAnswer), [text.LOCAL_REPO_ANSWER_NOTE, GENERAL]);
    assert.deepEqual(leaks(memory.getSessionSummary('s')), []);
  });

  test('nor when the model first says there is nothing to answer and is asked again', async () => {
    const app = setUp({ openai: ['[[NO_ACTION]]', ANSWER] });
    assert.deepEqual(leaks(await app.ask(QUESTION)), leaks(ANSWER));
    for (const [name, record] of Object.entries(records(app))) assert.deepEqual(leaks(record), [], name);
  });

  test('stays away from a provider that may not have it, whatever is asked next', async () => {
    const { helper, session, engine, sent, ask, shown } = setUp({ openai: ANSWER });
    await ask(QUESTION);
    helper.currentModelId = GROQ;
    for (const next of ['What is a mutex?', 'Why?', 'And who calls it?', 'What was the limit again?', 'Can you repeat the number?', 'Add a cache between the gate and the store.', 'Tell me more about that.', 'Make it shorter.']) await ask(next);
    await engine.runClarify();
    await engine.runRecap();
    await engine.runFollowUpQuestions();
    const prompts = to(sent, 'groq');
    assert.ok(prompts.length >= 8, `${prompts.length} prompts reached it`);
    for (const prompt of prompts) assert.deepEqual(leaks(prompt), [], prompt.slice(-600));
    assert.ok(session.getLastAssistantMessage().includes('mutex'), 'its own answers are kept as usual');
    assert.ok(shown.length >= 9);
  });

  test('nor does Brainstorm on a drawing of the code, nor Shorten after the meeting was reset or a folder taken away', async () => {
    const { session, engine, manager, helper, sent, ask, shown } = setUp({ openai: ANSWER });
    await ask(QUESTION);
    helper.currentModelId = GROQ;
    await engine.runBrainstorm();
    assert.ok(to(sent, 'groq').length > 0);
    for (const prompt of to(sent, 'groq')) assert.deepEqual(leaks(prompt), []);
    helper.currentModelId = 'gpt-5.5';
    for (const forget of [() => manager.forgetAnswersFromCode(), () => session.reset()]) {
      await ask(QUESTION);
      assert.ok(session.getLastAnswerFromCode() && session.getActiveDesign());
      forget();
      assert.deepEqual([session.getLastAnswerFromCode(), session.getActiveDesign()], [null, null]);
      const before = sent.length;
      await engine.runFollowUp('shorten');
      assert.deepEqual(leaks(sent.slice(before)), [], shown.at(-1));
    }
  });

  test('Shorten works on it with an allowed provider, and with another says why it cannot', async () => {
    const replies = { openai: ANSWER };
    const { helper, session, engine, sent, ask, shown } = setUp(replies);
    await ask(QUESTION);
    await engine.runFollowUp('shorten', 'Make it shorter');
    assert.ok(to(sent, 'openai').at(-1).includes('chargeCustomerTwice'));
    assert.equal(session.getLastAssistantMessage(), text.LOCAL_REPO_ANSWER_NOTE, 'the shorter one quotes the code as well');
    assert.deepEqual(session.getPersistableUsage().map((entry) => leaks(entry.answer)), [[], []]);
    replies.openai = DOWN;
    await engine.runFollowUp('shorten', 'Make it shorter');
    helper.currentModelId = GROQ;
    await engine.runFollowUp('shorten', 'Make it shorter');
    assert.equal(shown.at(-1), text.LOCAL_REPO_REFUSED_MESSAGE);
    assert.deepEqual(to(sent, 'groq'), [], 'neither as a spare nor as the selected one');
  });

  test('goes along with the next question, inside the marks, and so does its drawing; later ones are as ever', async () => {
    const replies = { openai: ANSWER };
    const { sent, ask, session } = setUp(replies);
    await ask(QUESTION);
    await ask('And who calls that?');
    const prompt = to(sent, 'openai').at(-1);
    assert.ok(prompt.includes('We retry a failed payment 3 times') && prompt.includes('<local_code source="billing/pay.ts"'), 'the answer, and the code again');
    assert.deepEqual(leaks(text.withoutLocalRepoText(prompt)), []);
    assert.equal(session.getLastAssistantMessage(), text.LOCAL_REPO_ANSWER_NOTE);
    await ask('Add a cache between the gate and the store.');
    const drawn = to(sent, 'openai').at(-1);
    assert.match(drawn, /<active_design[^>]*>[\s\S]*A\[LemurGate\] --> B\[OkapiStore\][\s\S]*<\/active_design>/, 'the drawing on the table can be changed');
    assert.deepEqual(leaks(text.withoutLocalRepoText(drawn)), []);
    replies.openai = 'Two threads that wait for each other.';
    for (const next of ['What is a deadlock?', 'What is a race condition?', 'What is a semaphore?']) await ask(next);
    assert.ok(!to(sent, 'openai').at(-1).includes(text.LOCAL_REPO_MARK));
    assert.equal(session.getLastAssistantMessage(), replies.openai);
  });
});

describe('an answer that does not quote the code', () => {
  test('is kept as usual, although the question found some', async () => {
    const plain = 'The customer signs first, and the payment follows within thirty days.';
    const app = setUp({ openai: plain });
    await app.ask('Does the customer sign the contract before the payment?');
    assert.ok(to(app.sent, 'openai')[0].includes('<local_code source='), 'control: the words met in a comment');
    for (const [name, record] of Object.entries(records(app))) assert.ok(JSON.stringify(record).includes(plain), name);
  });

  test('also when it comes from a spare that never had it: asked the same question without the code, and good for Shorten', async () => {
    const general = 'I cannot see your code, but three attempts are common.';
    const spare = setUp({ openai: DOWN, groq: general });
    // Here the one that may have it is the Fast Response pick, and the selected model may not.
    const selected = setUp({ groq: DOWN, openai: general }, {
      groqFastTextMode: true, fastFamilyReady: () => true, fastModelAllowed: () => true, resolveFastPick: () => ({ modelId: GROQ, family: 'groq', auto: false }),
    });
    for (const [app, who, allowed] of [[spare, 'groq', 'openai'], [selected, 'openai', 'groq']]) {
      allow(allowed);
      assert.equal(await app.ask(QUESTION), general, who);
      assert.ok(to(app.sent, allowed)[0].includes('LemurGate') && to(app.sent, who).length, `${allowed} was asked first, with the code`);
      for (const prompt of to(app.sent, who)) assert.ok(leaks(prompt).length === 0 && /say in a few words that the answer does not come from it/.test(prompt));
      assert.equal(app.session.getLastAssistantMessage(), general);
    }
    allow('openai');
    await spare.engine.runFollowUp('shorten', 'Make it shorter');
    assert.equal(spare.shown.at(-1), general, 'the spare that is up shortens it');
  });

  test('a failure is told as the selected provider\'s own, not as what the second try ran into', async () => {
    const tell = async (selected, ...failures) => {
      const { helper } = setUp({}, { currentModelId: selected });
      helper._streamChatTracked = async function* () { throw new Error(failures.shift()); };
      try { for await (const _ of helper.streamChat(text.markLocalRepoText('const a = 1;'), undefined, undefined, 'sys')); } catch (error) { return error.message; }
    };
    assert.equal(await tell('gpt-5.5', '401 wrong key', '503 left alone after that'), '401 wrong key');
    assert.equal(await tell(GROQ, text.LOCAL_REPO_REFUSED_MESSAGE, '401 wrong key'), '401 wrong key', 'it had not been asked the first time');
    assert.equal(await tell('gpt-5.5', text.LOCAL_REPO_REFUSED_MESSAGE, '503 down'), '503 down', 'that the others may not have the code is no reason');
  });
  test('the only provider is not asked again, and with another one the question without the code is', async () => {
    const asked = async (state) => {
      const { helper } = setUp({}, { currentModelId: 'gpt-5.5', ...state });
      const prompts = [];
      helper._streamChatTracked = async function* (_outcome, _profile, prompt) { prompts.push(prompt); if (prompts.length < 2) throw new Error('401 wrong key'); yield GENERAL; };
      try { for await (const _ of helper.streamChat(`${text.markLocalRepoText('const a = 1;')} Why?`, undefined, undefined, 'sys')); } catch { /* told above */ }
      return prompts.map((prompt) => text.hasLocalRepoText(prompt));
    };
    assert.deepEqual(await asked({ groqClient: null }), [true]);
    assert.deepEqual(await asked({}), [true, false]);
  });

  test('a custom endpoint that may not have the code is asked without it, and its refusal is not given as an answer', async () => {
    const { helper } = setUp({}, { customProvider: { id: 'mine', name: 'Mine', curlCommand: 'curl https://llm.example.com/v1' } });
    const prompts = [];
    helper.streamWithCustom = async function* (prompt) { prompts.push(prompt); yield GENERAL; };
    let out = '';
    for await (const piece of helper.streamChat(`${text.markLocalRepoText('const a = 1;')} Why?`, undefined, undefined, 'sys')) out += piece;
    assert.equal(out, GENERAL);
    assert.deepEqual(prompts.map((prompt) => text.hasLocalRepoText(prompt)), [false]);
  });

  test('a picture goes to who can read pictures, without the drawing of the code when they may not have it', async () => {
    for (const state of [{}, { groqClient: null }]) {
      const { helper } = setUp({}, { currentModelId: 'gpt-5.5', ...state });
      const prompts = [];
      helper.streamVisionWithFallback = async function* ({ userContent }) { prompts.push(userContent); if (text.hasLocalRepoText(userContent)) throw new Error(text.LOCAL_REPO_REFUSED_MESSAGE); yield GENERAL; };
      let out = '';
      for await (const piece of helper.streamChat(`${text.markLocalRepoText('A[LemurGate]', true)} Add this to the diagram.`, ['shot.png'], undefined, 'sys')) out += piece;
      assert.equal(out, GENERAL);
      assert.deepEqual(prompts.map((prompt) => text.hasLocalRepoText(prompt)), [true, false]);
    }
  });

  test('nothing from the folders goes in the rules beside a message', async () => {
    const { helper, sent } = setUp({}, { currentModelId: GROQ });
    for await (const _ of helper.streamChat('Why?', undefined, undefined, `Be short. ${text.markLocalRepoText('class LemurGate {}')}`, true, true));
    assert.ok(to(sent, 'groq').length > 0);
    for (const prompt of to(sent, 'groq')) assert.deepEqual(leaks(prompt), []);
  });

  test('the logs people attach to a bug report leave the code out', () => {
    const source = (file) => fs.readFileSync(file, 'utf8');
    assert.match(source('electron/context-intelligence/orchestration/engine-bridge.ts'), /userPrompt: withoutLocalRepoText\(composed\.user\)/);
    assert.match(source('electron/IntelligenceEngine.ts'), /answer: answerForRecord\(finalWtaAnswer\)/);
    assert.match(source('electron/ipcHandlers.ts'), /recordAnswer\(answerForRecord\(finalText\), committed, reason\)/);
  });

  test('a stream that breaks after its first words, or that the user stopped, is not asked again', async () => {
    const { helper } = setUp({}, { currentModelId: 'gpt-5.5' });
    let times = 0;
    const read = async (...args) => { let out = ''; try { for await (const piece of helper.streamChat(text.markLocalRepoText('const a = 1;'), undefined, undefined, 'sys', ...args)) out += piece; } catch (error) { return `${out}|${error.message}`; } };
    helper._streamChatTracked = async function* () { times++; yield 'Half of it'; throw new Error('503'); };
    assert.equal(await read(), 'Half of it|503');
    helper._streamChatTracked = async function* () { times++; throw new Error('stopped'); };
    assert.equal(await read(true, true, undefined, AbortSignal.abort()), '|stopped');
    assert.equal(times, 2);
  });


  test('an ordinary question later in the conversation has the same spares as ever', async () => {
    const replies = { openai: ANSWER, groq: 'Optimistic locking checks a version when it writes.' };
    const { sent, ask } = setUp(replies);
    await ask(QUESTION);
    replies.openai = DOWN;
    assert.match(await ask('What are the trade-offs of optimistic locking?'), /checks a version/);
    assert.ok(to(sent, 'groq').length);
  });
});

// The overlay and the notes window keep the answers they show, whole, and send the last ones along with a question.
describe('what a window sends back', () => {
  let app;
  const asked = [];
  const any = (known) => new Proxy(known, { get: (t, key) => (key in t ? t[key] : key === 'then' ? undefined : () => undefined) });
  const windows = { getOverlayWindow: () => overlay, getLauncherWindow: () => null };
  try {
    dist('ipcHandlers').initializeIpcHandlers(any({
      getIntelligenceManager: () => app?.manager, processingHelper: { getLLMHelper: () => app?.helper }, getMainWindow: () => overlay, getWindowHelper: () => windows,
      withFormulaScreenshot: async (_dom, paths) => paths, formulaTextFor: (dom) => dom, getIsMeetingActive: () => true,
      getRAGManager: () => ({ canReadWholeMeeting: () => true, queryMeeting: async function* (_id, query) { asked.push(query); yield 'Friday.'; } }),
    }));
  } catch { /* the rest of the app is not here */ }
  const chat = async (message, context, options = {}, id = 77) => {
    const got = [];
    await handlers.get('gemini-chat-stream')({ sender: { ...overlay.webContents, id, send: (...args) => got.push(args) } }, message, undefined, context, options);
    return got.findLast(([name]) => name === 'gemini-stream-done')?.[1]?.finalText ?? got.filter(([name]) => name === 'gemini-stream-token').map(([, token]) => token).join('');
  };
  /** The user asked about the code, then something else, and switched to a provider that may not have the code. */
  const setUpWindow = async (replies = {}) => {
    app = setUp({ openai: [ANSWER], ...replies });
    const answer = await chat(QUESTION);
    assert.deepEqual(leaks(answer), leaks(ANSWER), 'typed chat shows it whole');
    app.helper.currentModelId = GROQ;
    return `User: ${QUESTION}\nAssistant: ${answer}\n\nUser: What is a mutex?\nAssistant: ${GENERAL}`;
  };

  test('reaches no provider that may not have the code, also on the older way a failed request goes', async () => {
    const context = await setUpWindow({ groq: [DOWN, DOWN, DOWN] });
    for (const next of ['What is a semaphore?', 'Why?']) await chat(next, context);
    const prompts = to(app.sent, 'groq');
    assert.ok(prompts.length >= 4, `${prompts.length} requests`);
    for (const prompt of prompts) assert.deepEqual(leaks(prompt), []);
    for (const [name, record] of Object.entries(records(app))) assert.deepEqual(leaks(record), [], name);
  });

  test('the Answer button keeps its own rules and the other answers, with a note in the place of that one', async () => {
    const prior = await setUpWindow();
    const prompt = `You are a real-time interview assistant.\nKeep the answer conversational but informative (2-4 sentences ideal)\n\nPrior conversation context:\n${prior}\n\nProvide only the answer, nothing else.`;
    await chat('So what is a mutex good for?', prompt, { skipSystemPrompt: true, liveQuestion: true }, 901);
    const sent = to(app.sent, 'groq').at(-1);
    assert.deepEqual(leaks(sent), []);
    assert.ok(['2-4 sentences ideal', text.LOCAL_REPO_ANSWER_NOTE, GENERAL, 'Provide only the answer'].every((part) => sent.includes(part)));
  });

  test('nor the search of a finished meeting, which asks whichever provider and embeds the words', async () => {
    const history = await setUpWindow();
    await handlers.get('rag:query-meeting')({ sender: overlay.webContents }, { meetingId: 'm', query: `What did we agree on?\n\n(Earlier in this chat:\n${history})` });
    assert.deepEqual(leaks(asked.at(-1)), []);
    assert.ok(asked.at(-1).startsWith('What did we agree on?') && asked.at(-1).includes(GENERAL));
  });

  test('a drawing that will not render goes for repair to a provider that may have it, and an ordinary one to any', async () => {
    await setUpWindow();
    const repair = (source) => handlers.get('diagram:repair')({ sender: overlay.webContents }, { requestId: source.slice(0, 40), source, diagnostic: 'Parse error on line 2' });
    const before = to(app.sent, 'groq').length;
    assert.equal((await repair(DRAWING)).ok, false);
    assert.equal(to(app.sent, 'groq').length, before, 'not sent');
    await repair('flowchart LR\n  Client --> API\n  API --> Database');
    assert.equal(to(app.sent, 'groq').length, before + 1);
  });

  test('nor when it comes back from the saved meeting after the next start of the app', async () => {
    await setUpWindow();
    const rows = app.session.getPersistableUsage().map((entry) => ({ ...entry, user_query: entry.question, ai_response: entry.answer, metadata_json: dist('db/usageMetadata').encodeUsageMetadata(entry) }));
    delete globalThis.__nativelyLocalRepoAnswersV1__;
    const db = { prepare: (sql) => ({ get: () => ({ id: 'm', title: 'Billing', summary_json: '{}', duration_ms: 1 }), all: () => (sql.includes('ai_interactions') ? rows : []) }) };
    const page = dist('db/DatabaseManager').DatabaseManager.prototype.getMeetingDetails.call({ db }, 'm');
    assert.deepEqual(leaks(page.usage), leaks(ANSWER), 'the page shows it');
    // Groq is chosen, and then only the spare of the allowed provider.
    for (const state of [{ currentModelId: GROQ }, {}]) {
      app = setUp({ openai: DOWN }, state);
      const repaired = await handlers.get('diagram:repair')({ sender: overlay.webContents }, { requestId: `saved-${state.currentModelId}`, source: DRAWING, diagnostic: 'Parse error on line 2', manual: true });
      assert.equal(repaired.ok, false);
      const shown = resumedChatMessages(dist('services/meeting/meetingResume').resumedChatFrom(page.usage));
      await chat('Why?', shown.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`).join('\n'));
      assert.ok(to(app.sent, 'groq').length > 0);
      for (const prompt of to(app.sent, 'groq')) assert.deepEqual(leaks(prompt), []);
    }
  });
});
