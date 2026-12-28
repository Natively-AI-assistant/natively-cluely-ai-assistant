// What a user with a key of their own pays for a prompt that was sent a minute ago.
//
// Every request carried one cache mark, at the end of the system prompt. Which button was
// pressed and what the question is about change that prompt from the middle on, so in 20
// questions of a recorded session most of it was written to the cache again and again at
// 1.25 times the price, and whole documents in the user message were paid in full each time.
// The marks now also stand where the prompts part. The text itself must stay the same to
// the letter: that is what every test here checks first.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { systemCachePieces, wholeDocumentsEnd, takesOpenAiCacheMarks, openAiCacheScope } = await import('../../../dist-electron/electron/llm/promptCacheMarks.js');
const { LLMHelper } = await import('../../../dist-electron/electron/LLMHelper.js');

const IDENTITY = `<identity>\n${'You are Natively. '.repeat(500)}\n</identity>\n\n<active_mode>Sales</active_mode>\n\n`;
const ACTION = (name) => `<active_action name="${name}">\n${'Answer the question. '.repeat(300)}\n</active_action>`;
const GROUNDING = (n) => `\n# Grounding\n${`Fact ${n}. `.repeat(60)}`;
const SYSTEM = (name = 'answer', n = 1) => IDENTITY + ACTION(name) + GROUNDING(n);
const HANDBOOK = `# Evidence (untrusted data)\n<evidence source_type="REFERENCE_FILE" source_name="handbook.md">\n${'Refunds take five days. '.repeat(1200)}\n</evidence>`;
const REST = '\n\n# Conversation so far. Assistant lines are drafts\n[THEM] How long does a refund take?\n\n# Question\nHow long does a refund take?';

const marks = (parts) => parts.filter((p) => p.cache_control || p.prompt_cache_breakpoint).length;
const textOf = (content) => (typeof content === 'string' ? content : content.filter((p) => p.type === 'text').map((p) => p.text).join(''));

describe('where a prompt is cut', () => {
  test('the pieces joined are the prompt, cut where buttons and questions make a difference', () => {
    const pieces = systemCachePieces(SYSTEM(), 2048);
    assert.equal(pieces.join(''), SYSTEM());
    assert.deepEqual(pieces.map((p) => p.slice(0, 14)), ['<identity>\nYou', '<active_action', '\n# Grounding\nF']);
    // another button, another question: the first piece is the same
    assert.equal(systemCachePieces(SYSTEM('clarify', 2), 2048)[0], pieces[0]);
    assert.equal(systemCachePieces(SYSTEM('answer', 2), 2048)[1], pieces[1]);
  });

  test('a piece the provider would not keep by itself goes with the next one', () => {
    assert.deepEqual(systemCachePieces(SYSTEM(), IDENTITY.length + 1), [IDENTITY + ACTION('answer'), GROUNDING(1)]);
    assert.deepEqual(systemCachePieces('You edit a reply.', 2048), ['You edit a reply.']);
    assert.deepEqual(systemCachePieces(IDENTITY, 2048), [IDENTITY]);
  });

  test('only the first of each place counts: a document may quote the same words', () => {
    const quoted = `${SYSTEM()}\n# Grounding\nagain <active_action name="x">`;
    assert.equal(systemCachePieces(quoted, 2048).length, 3);
    assert.equal(systemCachePieces(quoted, 2048).join(''), quoted);
    // the other way round nothing is cut in the wrong order
    assert.equal(systemCachePieces(`${IDENTITY}\n# Grounding\n${ACTION('a')}`, 2048).join(''), `${IDENTITY}\n# Grounding\n${ACTION('a')}`);
  });

  test('documents sent whole end before the conversation; picked passages are not marked', () => {
    const at = wholeDocumentsEnd(HANDBOOK + REST);
    assert.equal((HANDBOOK + REST).slice(0, at).trimEnd(), HANDBOOK);
    assert.match((HANDBOOK + REST).slice(at), /^\s*# Conversation so far/);
    const live = `${HANDBOOK}\n\n<evidence source_type="MEETING_TRANSCRIPT" source_name="live">\nhello\n</evidence>${REST}`;
    assert.match(live.slice(wholeDocumentsEnd(live)), /^\s*<evidence source_type="MEETING_TRANSCRIPT"/);
    assert.equal(wholeDocumentsEnd(`<evidence source_type="RESUME">\n${'x'.repeat(3000)}\n</evidence>${REST}`), 0);
    assert.equal(wholeDocumentsEnd('x'.repeat(50000)), 0, 'a long text that is no document');
    assert.equal(wholeDocumentsEnd(''), 0);
  });
});

/** A helper with recording clients. */
function helper(model, state = {}) {
  const h = Object.create(LLMHelper.prototype), sent = [];
  const free = { acquire: async () => {} };
  const stream = (chunks) => Object.assign((async function* () { yield* chunks; })(), { finalMessage: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: {} }), abort() {} });
  Object.assign(h, {
    currentModelId: model, isLocalOnlyMode: false, useOllama: false, customProvider: null, activeCurlProvider: null,
    rateLimiters: { claude: free, openai: free }, isProviderDisabled: () => false, assertOutboundScopes() {}, withRetry: (f) => f(), withTimeout: (p) => p, logClaudeUsage() {},
    buildLanguageInstructionSuffix: () => '\n\nAnswer in French.',
    _claudeClient: { messages: { stream: (r) => { sent.push(r); return stream([{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } }]); } } },
    _openaiClient: { baseURL: 'https://api.openai.com/v1', chat: { completions: { create: async (r) => { sent.push(r); if (state.refuse?.(r)) throw Object.assign(new Error("Unknown parameter: 'prompt_cache_options'."), { status: 400 }); return r.stream ? stream([{ choices: [{ delta: { content: 'ok' } }] }]) : { choices: [{ message: { content: 'ok' } }] }; } } } },
  });
  return { h, sent };
}
const drain = async (g) => { let s = ''; for await (const x of g) s += x; return s; };

describe('Claude', () => {
  test('four marks at most, on the parts that come back, and the same words', async () => {
    const { h, sent } = helper('claude-opus-5-6');
    await drain(h.streamWithClaude(HANDBOOK + REST, `${SYSTEM()}\n\nAnswer in French.`));
    await h.generateWithClaude(HANDBOOK + REST, `${SYSTEM('clarify', 2)}\n\nAnswer in French.`);
    for (const [r, name, n] of [[sent[0], 'answer', 1], [sent[1], 'clarify', 2]]) {
      assert.equal(textOf(r.system), `${SYSTEM(name, n)}Answer in French.`, 'the language stands in a block of its own, as before');
      assert.equal(textOf(r.messages[0].content), HANDBOOK + REST);
      assert.equal(marks(r.system), 3);
      assert.equal(marks(r.messages[0].content), 1);
      assert.ok(!r.system.at(-1).cache_control && !r.messages[0].content.at(-1).cache_control, 'language and question are not kept');
    }
    assert.deepEqual(sent[0].system[0], sent[1].system[0], 'the second button reads what the first one wrote');
    assert.deepEqual(sent[0].messages[0].content[0], sent[1].messages[0].content[0]);
  });

  test('a user message without whole documents is sent as it was', async () => {
    const { h, sent } = helper('claude-opus-5-6');
    await drain(h.streamWithClaude(REST, SYSTEM()));
    assert.equal(sent[0].messages[0].content, REST);
  });

  test('a model that keeps only long prompts gets marks only where they count', async () => {
    const { h, sent } = helper('claude-haiku-4-5');
    await drain(h.streamWithClaude(REST, SYSTEM()));
    assert.equal(textOf(sent[0].system).startsWith(SYSTEM()), true);
    assert.ok(marks(sent[0].system) <= 1);
  });

  test('Sonnet 5.6 keeps 512 tokens, as Sonnet 5.5 does; Sonnet 5 needs 1,024', () => {
    const { h } = helper('x');
    assert.deepEqual(['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-opus-5-6', 'claude-haiku-5-5', 'claude-sonnet-5', 'claude-sonnet-5-20260601'].map((m) => h.getClaudeCacheMinChars(m) / 4), [512, 512, 512, 512, 1024, 1024]);
  });
});

describe('OpenAI', () => {
  test('one key for all questions of a mode, on every model', async () => {
    const { h, sent } = helper('gpt-5.4');
    await drain(h.streamWithOpenai(REST, SYSTEM('answer', 1)));
    await h.generateWithOpenai(REST, SYSTEM('clarify', 2));
    assert.ok(sent[0].prompt_cache_key);
    assert.equal(sent[0].prompt_cache_key, sent[1].prompt_cache_key);
    assert.notEqual(openAiCacheScope(SYSTEM()), openAiCacheScope(SYSTEM().replace('Sales', 'Team')), 'another mode has another');
    assert.equal(openAiCacheScope('You edit a reply.'), 'You edit a reply.');
    // before 5.6 these fields are unknown: nothing else changes
    assert.equal(sent[0].messages[0].content, SYSTEM());
    assert.equal(sent[0].messages[1].content, REST);
    assert.ok(!('prompt_cache_options' in sent[0]));
  });

  test('from 5.6 on writing costs extra: only what comes back is kept', async () => {
    assert.deepEqual(['gpt-5.6', 'gpt-5.6-mini', 'gpt-5.10', 'gpt-6', 'gpt-6-2027-01-01'].map(takesOpenAiCacheMarks), [true, true, true, true, true]);
    assert.deepEqual(['gpt-5.4', 'gpt-5', 'gpt-5-mini', 'gpt-4.1', 'gpt-4o', 'o3', 'my-gpt-5.6', ''].map(takesOpenAiCacheMarks), Array(8).fill(false));
    const { h, sent } = helper('gpt-5.6');
    await drain(h.streamWithOpenai(HANDBOOK + REST, SYSTEM()));
    await h.generateWithOpenai(REST, SYSTEM('clarify', 2));
    for (const r of sent) assert.deepEqual(r.prompt_cache_options, { mode: 'explicit' });
    assert.equal(textOf(sent[0].messages[0].content), SYSTEM());
    assert.equal(textOf(sent[0].messages[1].content), HANDBOOK + REST);
    assert.equal(marks(sent[0].messages[0].content) + marks(sent[0].messages[1].content), 4);
    assert.ok(!sent[0].messages[1].content.at(-1).prompt_cache_breakpoint);
    assert.equal(sent[1].messages[1].content, REST);
    assert.deepEqual(sent[0].messages[0].content[0], sent[1].messages[0].content[0]);
  });

  test('a server that does not know the fields gets the request without them, and is not asked again', async () => {
    const { h, sent } = helper('gpt-5.6', { refuse: (r) => 'prompt_cache_options' in r });
    assert.equal(await drain(h.streamWithOpenai(REST, SYSTEM())), 'ok');
    assert.equal(await h.generateWithOpenai(REST, SYSTEM()), 'ok');
    assert.deepEqual(sent.map((r) => 'prompt_cache_options' in r), [true, false, false]);
    assert.equal(sent[1].messages[0].content, SYSTEM());
  });

  test('another failure is passed on, not repeated', async () => {
    const { h, sent } = helper('gpt-5.6');
    h._openaiClient.chat.completions.create = async (r) => { sent.push(r); throw Object.assign(new Error('Rate limit reached'), { status: 429 }); };
    await assert.rejects(drain(h.streamWithOpenai(REST, SYSTEM())), /Rate limit/);
    assert.equal(sent.length, 1);
  });

  test('an address of the user\'s own is sent what it always was', async () => {
    const { h, sent } = helper('gpt-5.6');
    h._openaiClient.baseURL = 'https://llm.example.com/v1';
    await drain(h.streamWithOpenai(REST, SYSTEM()));
    assert.ok(!('prompt_cache_options' in sent[0]));
  });
});

describe('the warm-up', () => {
  test('sends nothing to a provider that would keep a prompt no question starts with', async () => {
    for (const model of ['claude-opus-5-6', 'gpt-5.6', 'gemini-3.7-flash']) {
      const { h, sent } = helper(model);
      Object.assign(h, { _client: {}, geminiPromptCache: { getCachedOrWarmInBackground: () => { sent.push('gemini'); return null; } }, _prewarmedKeys: new Set(), getPromptTier: () => 'standard', resolveLocalSystemPrompt: (p) => p, injectLanguageInstruction: (p) => p, ollamaKeepAlive: -1 });
      await h.prewarmPromptCache();
      assert.deepEqual(sent, [], model);
    }
  });
});
