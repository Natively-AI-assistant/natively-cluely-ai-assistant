// A user who picked their own AI must not have Natively answer for them first,
// and Natively AI can be switched off (support case 2026-12-09).
//
// A customer set a local Qwen (WSL) as the Active Model, with Antigravity and
// Codex signed in. His Windows PC still billed ~1.25M Natively AI tokens in one
// day: a slow first token from the local model failed over to the first spare
// rung, which was always Natively, and only the first spare ever fits the
// budget. Now:
//   - spare rungs run own providers first (Gemini, Groq, Antigravity, Codex),
//     Natively last, and not at all when it is switched off;
//   - with Natively switched off, a Natively key alone seats no Natively rung
//     (meeting summary, structured ladder, Auto Answer judge, screenshot
//     reading);
//   - the Antigravity catalogue is warmed when nothing else asked for it;
//   - meeting notes: the user's own models with >= 64k input AND output go
//     first, then Natively, then smaller or unknown own models as a last
//     resort (Natively first when it is the Active Model).
// The trade-off is pinned too: when the first own spare fails, Natively does
// not get a turn (no budget is left for a second spare).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { LLMHelper } = await import('../../../dist-electron/electron/LLMHelper.js');

const off = (...families) => (family) => families.includes(family);

// Object.create skips the constructor, so the provider-client getters read
// these private fields. defineProperty, not assignment: the getters have no
// setter.
function helper(state = {}) {
  const h = Object.create(LLMHelper.prototype);
  const fields = {
    _client: null, _groqClient: null, _openaiClient: null, _claudeClient: null, _deepseekClient: null,
    isLocalOnlyMode: false, nativelyKey: 'natively_sk_test', currentModelId: 'custom-qwen',
    customProvider: null, activeCurlProvider: null, useOllama: false,
    isProviderDisabled: () => false,
    antigravityFallbackModel: () => null,
    isCodexAvailable: () => false,
    getProviderScopePolicy: () => ({}), scopesForPayload: () => [],
    ...state,
  };
  for (const [k, v] of Object.entries(fields)) {
    Object.defineProperty(h, k, { value: v, writable: true, configurable: true, enumerable: true });
  }
  return h;
}

const ids = (h, exclude = []) => h.buildTextSpareRungs('q', 'sys', 0, exclude).map((r) => r.id);

describe('spare rungs for a turn on the user\'s own provider', () => {
  test('own providers first, fastest first token first, Natively last', () => {
    const h = helper({ _client: {}, _groqClient: {}, antigravityFallbackModel: () => 'gemini-3-flash', isCodexAvailable: () => true });
    assert.deepEqual(ids(h), ['gemini_flash', 'groq', 'antigravity', 'codex', 'natively']);
  });

  test('the customer\'s setup (Antigravity + Codex + a Natively key): Antigravity is the backup, Natively is not first', () => {
    const h = helper({ antigravityFallbackModel: () => 'gemini-3-flash', isCodexAvailable: () => true });
    assert.deepEqual(ids(h), ['antigravity', 'codex', 'natively']);
  });

  test('the Codex spare asks for low reasoning effort, whatever the user set', async () => {
    let tuning;
    const h = helper({ isCodexAvailable: () => true, codexCliConfig: { modelReasoningEffort: 'high' },
      streamWithCodexCli: async function* (...args) { tuning = args[6]; yield 'x'; } });
    const rung = h.buildTextSpareRungs('q', 'sys', 0).find((r) => r.id === 'codex');
    for await (const _ of rung.open(new AbortController().signal)) { /* drain */ }
    assert.deepEqual(tuning, { modelReasoningEffort: 'low' });
  });

  test('the Antigravity backup is the first model the provider card allows', () => {
    const cached = [{ id: 'gemini-3-pro' }, { id: 'gemini-3-flash' }];
    const pick = (allowed) => LLMHelper.resolveAntigravityFallbackModel(true, 'custom-qwen', cached, allowed);
    assert.equal(pick([]), 'gemini-3-pro', 'empty list = every model');
    assert.equal(pick(['antigravity:gemini-3-flash']), 'gemini-3-flash');
    assert.equal(pick(['gemini-3-flash']), 'gemini-3-flash', 'a bare id is accepted too');
    assert.equal(pick(['antigravity:claude-sonnet-4-6']), null, 'nothing ticked is in the catalogue: no backup');
    assert.equal(LLMHelper.resolveAntigravityFallbackModel(true, 'antigravity:gemini-3-pro', cached, ['antigravity:gemini-3-flash']), 'gemini-3-pro',
      'the selected Antigravity model is still used');
  });

  test('the Antigravity rung names the model it will use', () => {
    const h = helper({ antigravityFallbackModel: () => 'gemini-3-flash' });
    const rung = h.buildTextSpareRungs('q', 'sys', 0)[0];
    assert.equal(rung.id, 'antigravity');
    assert.match(rung.name, /gemini-3-flash/);
  });

  test('Natively switched off: no Natively rung, own rungs unchanged', () => {
    const h = helper({ antigravityFallbackModel: () => 'gemini-3-flash', isCodexAvailable: () => true, isProviderDisabled: off('natively') });
    assert.deepEqual(ids(h), ['antigravity', 'codex']);
  });

  test('a Natively key with no own spare: Natively is still the backup (unchanged)', () => {
    assert.deepEqual(ids(helper()), ['natively']);
  });

  test('the selected provider is never its own spare', () => {
    const h = helper({ antigravityFallbackModel: () => 'gemini-3-flash', isCodexAvailable: () => true });
    assert.deepEqual(ids(h, ['antigravity']), ['codex', 'natively']);
  });

  test('local-only mode still offers no cloud spare', () => {
    const h = helper({ isLocalOnlyMode: true, antigravityFallbackModel: () => 'gemini-3-flash', isCodexAvailable: () => true });
    assert.deepEqual(ids(h), []);
  });
});

describe('which spare actually runs (the failover engine, not just the list)', () => {
  // Only the first spare fits the budget left after the primary's failover
  // point, so the order above decides the backup. Drive the real
  // streamSelectedProviderWithFailover with a primary that fails at once.
  async function runTurn(state) {
    const opened = [];
    const h = helper({
      textHealth: new Map(),
      activeModelIsUserEndpoint: () => false,
      observedLatencyFor: () => undefined,
      activeAnswerLatencyKey: () => 'test',
      streamWithAntigravity: async function* () { opened.push('antigravity'); yield 'from antigravity'; },
      streamWithCodexCli: async function* () { opened.push('codex'); yield 'from codex'; },
      streamWithNatively: async function* () { opened.push('natively'); yield 'from natively'; },
      ...state,
    });
    let out = '';
    for await (const chunk of h.streamSelectedProviderWithFailover({
      id: 'custom', name: 'Custom (Local Qwen)',
      open: async function* () { opened.push('custom'); throw new Error('local model refused'); },
      userContent: 'q', finalSystemPrompt: 's', thinkingBudget: 0,
    })) out += chunk;
    return { out, opened };
  }

  test('own Antigravity answers; Natively is never opened', async () => {
    const { out, opened } = await runTurn({ antigravityFallbackModel: () => 'gemini-3-flash', isCodexAvailable: () => true });
    assert.equal(out, 'from antigravity');
    assert.deepEqual(opened, ['custom', 'antigravity']);
  });

  test('no own spare: Natively answers, as before', async () => {
    const { out, opened } = await runTurn({});
    assert.equal(out, 'from natively');
    assert.deepEqual(opened, ['custom', 'natively']);
  });

  test('the first own spare fails too: Natively gets no turn (the budget fits one spare)', async () => {
    // Pins the trade-off, so a change to it is deliberate. Natively is recorded
    // here whether the turn ends in an answer or an error.
    const seen = [];
    let threw = null;
    try {
      await runTurn({
        antigravityFallbackModel: () => 'gemini-3-flash',
        streamWithAntigravity: async function* () { seen.push('antigravity'); throw new Error('quota'); },
        streamWithNatively: async function* () { seen.push('natively'); yield 'from natively'; },
      });
    } catch (e) { threw = e; }
    assert.deepEqual(seen, ['antigravity'], `opened ${seen}`);
    assert.ok(threw, 'with no spare left the turn ends in an error');
  });

  test('an own spare that failed recently goes behind Natively, so the next turn is not lost', async () => {
    const { ProviderCircuitBreaker } = await import('../../../dist-electron/electron/llm/providerCallBudget.js');
    const breaker = new ProviderCircuitBreaker();
    breaker.recordFailure('antigravity');
    const { out, opened } = await runTurn({ antigravityFallbackModel: () => 'gemini-3-flash', _providerBreaker: breaker });
    assert.equal(out, 'from natively');
    assert.deepEqual(opened, ['custom', 'natively']);
  });

  test('Natively switched off and no own spare: Natively is never opened', async () => {
    const { opened } = await runTurn({ isProviderDisabled: off('natively') }).catch(() => ({ opened: ['custom'] }));
    assert.ok(!opened.includes('natively'), String(opened));
  });
});

describe('meeting notes: own models with >= 64k in and out first, Natively next, smaller ones last', () => {
  function summaryHelper(state) {
    const calls = [];
    const h = helper({
      currentModelId: 'qwen-local',
      generateWithNatively: async () => { calls.push('natively'); return 'Natively summary.'; },
      streamWithAntigravity: async function* () { calls.push('antigravity'); yield 'Antigravity summary.'; },
      streamChatLongForm: () => ({
        stream: (async function* () { calls.push('custom'); yield 'Custom summary.'; })(),
        outcome: { truncated: false },
      }),
      callOllama: async () => { calls.push('ollama'); return 'Ollama summary.'; },
      resolveLocalSystemPrompt: (p) => p,
      createGroqCompletion: async () => { calls.push('groq'); return { choices: [{ message: { content: 'Groq summary.' } }] }; },
      selectedModelTextCall: () => null,
      keyTextCalls: () => [],
      ...state,
    });
    return { h, calls };
  }
  const nativelyFails = { generateWithNatively: async () => { throw new Error('quota'); } };

  test('a qualifying own model (Antigravity Gemini, 1M/65k) writes the notes; Natively is not called', async () => {
    const { h, calls } = summaryHelper({ antigravityFallbackModel: () => 'gemini-3-flash' });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Antigravity summary.');
    assert.deepEqual(calls, ['antigravity']);
  });

  test('Natively is the Active Model: Natively still goes first', async () => {
    const { h, calls } = summaryHelper({ currentModelId: 'natively', antigravityFallbackModel: () => 'gemini-3-flash' });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.deepEqual(calls, ['natively']);
  });

  test('a stale "natively" id behind a custom or Ollama pick does not put Natively first', async () => {
    // setModel leaves currentModelId alone when the user switches to a custom
    // endpoint or Ollama, so someone who moved off Natively still has it there.
    for (const pick of [{ customProvider: {} }, { useOllama: true }, { activeCurlProvider: {} }]) {
      const { h, calls } = summaryHelper({ currentModelId: 'natively', antigravityFallbackModel: () => 'gemini-3-flash',
        streamWithAntigravity: async function* () { calls.push('antigravity'); yield 'Antigravity summary.'; }, ...pick });
      assert.equal(h.nativelyIsActiveModel(), false, JSON.stringify(pick));
      assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Antigravity summary.', JSON.stringify(pick));
      assert.deepEqual(calls, ['antigravity']);
    }
  });

  test('a local custom endpoint (limits unknown) runs after Natively, and still writes them when Natively fails', async () => {
    const ok = summaryHelper({ customProvider: {} });
    assert.equal(await ok.h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.deepEqual(ok.calls, ['natively']);
    const fallback = summaryHelper({ customProvider: {}, ...nativelyFails });
    assert.equal(await fallback.h.generateMeetingSummary('sys', 'transcript'), 'Custom summary.');
    assert.deepEqual(fallback.calls, ['custom']);
  });

  // A failed custom endpoint is turned into a chat sentence by the stream
  // ("Error: Custom Provider returned HTTP 503"). Read as notes, it became the
  // meeting's summary or title (seen live 2026-12-15).
  const customSays = (text) => ({
    customProvider: {}, ...nativelyFails,
    streamChatLongForm: () => ({ stream: (async function* () { yield text; })(), outcome: { truncated: false } }),
  });

  test('a custom endpoint that answers with its own failure sentence is a failed attempt, not the notes', async () => {
    for (const sentence of ['Error: Custom Provider returned HTTP 503', 'Error streaming from custom provider.']) {
      const { h } = summaryHelper(customSays(sentence));
      await assert.rejects(h.generateMeetingSummary('sys', 'transcript'), /Failed to generate summary after all fallback attempts/, sentence);
    }
  });

  test('the next attempt writes the notes after a custom endpoint failure sentence', async () => {
    const { h, calls } = summaryHelper({ ...customSays('Error: Custom Provider returned HTTP 500'), groqClient: {} });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Groq summary.');
    assert.ok(calls.includes('groq'), JSON.stringify(calls));
  });

  test('real notes that start with the word "Error" are still kept', async () => {
    const { h } = summaryHelper(customSays('Error handling in the payments service was the main topic.'));
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Error handling in the payments service was the main topic.');
  });

  test('Natively switched off and only Ollama: Ollama still writes the notes', async () => {
    const { h, calls } = summaryHelper({ useOllama: true, isProviderDisabled: off('natively') });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Ollama summary.');
    assert.deepEqual(calls, ['ollama']);
  });

  test('Groq (16,384 output) is a last resort, after Natively', async () => {
    const { h, calls } = summaryHelper({ groqClient: {} });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.deepEqual(calls, ['natively']);
  });

  test('the selected DeepSeek key (deepseek-flash, 1M/384k) runs before Natively', async () => {
    const { h, calls } = summaryHelper({
      currentModelId: 'deepseek-flash',
      selectedModelTextCall: () => ({ name: 'DeepSeek', run: async () => { calls.push('deepseek'); return 'DeepSeek summary.'; } }),
    });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'DeepSeek summary.');
    assert.deepEqual(calls, ['deepseek']);
  });

  test('a selected OpenRouter model with no known limits runs after Natively', async () => {
    const { h, calls } = summaryHelper({
      currentModelId: 'openrouter/acme/unknown-model',
      selectedModelTextCall: () => ({ name: 'OpenRouter', run: async () => { calls.push('openrouter'); return 'OpenRouter summary.'; } }),
    });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.deepEqual(calls, ['natively']);
  });

  test('LiteLLM: the limits the proxy reported decide, both ways', async () => {
    const selected = (calls) => () => ({ name: 'LiteLLM', run: async () => { calls.push('litellm'); return 'LiteLLM summary.'; } });
    const big = summaryHelper({ currentModelId: 'litellm/house-model' });
    big.h.selectedModelTextCall = selected(big.calls);
    big.h.litellmModelInputCaps = new Map([['house-model', 200_000]]);
    big.h.litellmModelBudgets = new Map([['house-model', 100_000]]);
    assert.equal(await big.h.generateMeetingSummary('sys', 'transcript'), 'LiteLLM summary.');
    assert.deepEqual(big.calls, ['litellm']);
    // A known-big model the proxy serves with a 32k window does not qualify.
    const small = summaryHelper({ currentModelId: 'litellm/gemini-3.8-flash' });
    small.h.selectedModelTextCall = selected(small.calls);
    small.h.litellmModelInputCaps = new Map([['gemini-3.8-flash', 32_000]]);
    small.h.litellmModelBudgets = new Map([['gemini-3.8-flash', 8_000]]);
    assert.equal(await small.h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.deepEqual(small.calls, ['natively']);
  });

  test('Natively switched off: never called, even when everything else fails', async () => {
    const { h, calls } = summaryHelper({ isProviderDisabled: off('natively') });
    await assert.rejects(h.generateMeetingSummary('sys', 'transcript'), /all fallback attempts/);
    assert.deepEqual(calls, []);
  });

  test('OpenCode (had no notes rung): a big model writes it before Natively, an unknown one after', async () => {
    const run = (id) => {
      const x = summaryHelper({ currentModelId: id, hasOpencodeCredential: () => true });
      x.h.generateWithOpencode = async () => { x.calls.push('opencode'); return 'OpenCode summary.'; };
      return x;
    };
    const big = run('opencode/claude-sonnet-5-5');
    assert.equal(await big.h.generateMeetingSummary('sys', 'transcript'), 'OpenCode summary.');
    assert.deepEqual(big.calls, ['opencode']);
    const unknown = run('opencode/some-free-model');
    assert.equal(await unknown.h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.deepEqual(unknown.calls, ['natively']);
    const alone = run('opencode/some-free-model');
    alone.h.isProviderDisabled = off('natively');
    assert.equal(await alone.h.generateMeetingSummary('sys', 'transcript'), 'OpenCode summary.', 'still writes them when it is all there is');
  });

  test('a stale OpenCode id behind a custom / cURL / Ollama pick seats no OpenCode rung', async () => {
    // setModel leaves currentModelId alone for these picks, so a user who
    // moved off a big OpenCode model still has it there. It must not write
    // the notes ahead of the endpoint they chose.
    for (const pick of [{ customProvider: {} }, { activeCurlProvider: {} }, { useOllama: true }]) {
      const x = summaryHelper({ currentModelId: 'opencode/claude-sonnet-5-5', hasOpencodeCredential: () => true, ...pick });
      x.h.generateWithOpencode = async () => { x.calls.push('opencode'); return 'OpenCode summary.'; };
      assert.equal(await x.h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.', JSON.stringify(pick));
      assert.deepEqual(x.calls, ['natively'], JSON.stringify(pick));
      // notesChunkTargetTokens mirrors these rungs: no larger chunk for a rung
      // that is not seated.
      assert.equal(x.h.notesChunkTargetTokens(), undefined, `chunk ${JSON.stringify(pick)}`);
    }
    const real = summaryHelper({ currentModelId: 'opencode/claude-sonnet-5-5', hasOpencodeCredential: () => true });
    assert.notEqual(real.h.notesChunkTargetTokens(), undefined, 'the real OpenCode selection still gets the larger chunk');
  });

  test('Sidrune: judged by the model behind it (fluxion/claude-opus-5 qualifies)', async () => {
    const { h, calls } = summaryHelper({
      currentModelId: 'fluxion/claude-opus-5',
      selectedModelTextCall: () => ({ name: 'Sidrune', run: async () => { calls.push('sidrune'); return 'Sidrune summary.'; } }),
    });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Sidrune summary.');
    assert.deepEqual(calls, ['sidrune']);
  });

  test('9Router: its /v1/models limits decide; without them, the model behind it', async () => {
    const selected = (calls) => () => ({ name: '9Router', run: async () => { calls.push('9router'); return '9Router summary.'; } });
    const reportedSmall = summaryHelper({ currentModelId: 'ninerouter/glm-4-9b' });
    reportedSmall.h.selectedModelTextCall = selected(reportedSmall.calls);
    reportedSmall.h.ninerouterModelInputCaps = new Map([['glm-4-9b', 128_000]]);
    reportedSmall.h.ninerouterModelBudgets = new Map([['glm-4-9b', 8_192]]);
    assert.equal(await reportedSmall.h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    const unreportedBig = summaryHelper({ currentModelId: 'ninerouter/gemini-3.8-flash' });
    unreportedBig.h.selectedModelTextCall = selected(unreportedBig.calls);
    unreportedBig.h.ninerouterModelInputCaps = new Map();
    unreportedBig.h.ninerouterModelBudgets = new Map();
    assert.equal(await unreportedBig.h.generateMeetingSummary('sys', 'transcript'), '9Router summary.');
  });

  test('Ollama with Natively on: Natively writes it, Ollama is the last resort', async () => {
    const { h, calls } = summaryHelper({ useOllama: true });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.deepEqual(calls, ['natively']);
  });

  test('the first qualifying rung fails: Natively writes it, and that rung waits behind Natively for the next chunks', async () => {
    const { h, calls } = summaryHelper({
      antigravityFallbackModel: () => 'gemini-3-flash',
      streamWithAntigravity: async function* () { calls.push('antigravity'); throw new Error('503'); },
      notesRungFailedAt: new Map(),
    });
    assert.equal(await h.generateMeetingSummary('sys', 'chunk 1'), 'Natively summary.');
    assert.deepEqual(calls, ['antigravity', 'natively']);
    calls.length = 0;
    assert.equal(await h.generateMeetingSummary('sys', 'chunk 2'), 'Natively summary.');
    assert.deepEqual(calls, ['natively'], 'a rung that just failed is not retried ahead of Natively');
    // After 10 minutes it is tried first again.
    for (const k of h.notesRungFailedAt.keys()) h.notesRungFailedAt.set(k, Date.now() - 10 * 60_000 - 1);
    calls.length = 0;
    await h.generateMeetingSummary('sys', 'chunk 3');
    assert.deepEqual(calls, ['antigravity', 'natively']);
  });

  test('a timeout (often a short caller budget) does not mark a model failed', async () => {
    const { h, calls } = summaryHelper({
      antigravityFallbackModel: () => 'gemini-3-flash',
      streamWithAntigravity: async function* () { calls.push('antigravity'); throw new Error('Antigravity Summary timed out after 17000ms'); },
      notesRungFailedAt: new Map(),
    });
    await h.generateMeetingSummary('sys', 'line', 'sys', { timeoutMs: 12_000 });
    calls.length = 0;
    await h.generateMeetingSummary('sys', 'chunk');
    assert.deepEqual(calls, ['antigravity', 'natively'], 'still tried first');
  });

  test('the caller\'s budget is spent: the next own rung is skipped and Natively answers', async () => {
    const { h, calls } = summaryHelper({
      antigravityFallbackModel: () => 'gemini-3-flash',
      streamWithAntigravity: async function* () { calls.push('antigravity'); await new Promise((r) => setTimeout(r, 40)); throw new Error('500'); },
      currentModelId: 'deepseek-flash',
      selectedModelTextCall: () => ({ name: 'DeepSeek', run: async () => { calls.push('deepseek'); return 'DeepSeek summary.'; } }),
    });
    assert.equal(await h.generateMeetingSummary('sys', 'line', 'sys', { timeoutMs: 20 }), 'Natively summary.');
    assert.deepEqual(calls, ['antigravity', 'natively']);
  });

  test('Gemini behind Natively keeps its retries (Natively fails, Gemini\'s second try works)', async () => {
    let n = 0;
    const { h, calls } = summaryHelper({
      currentModelId: 'natively', ...nativelyFails,
      client: { models: { generateContent: async () => { throw new Error('unused'); } } },
      generateContent: async () => { n++; if (n === 1) throw new Error('503 overloaded'); return 'Gemini summary.'; },
      rateLimiters: { gemini: { acquire: async () => {} } },
    });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Gemini summary.');
    assert.equal(n, 2);
    assert.deepEqual(calls, []);
  });

  test('Antigravity notes calls ask for the model\'s own output budget, not the general 4,000', async () => {
    let budget;
    const { h } = summaryHelper({
      antigravityFallbackModel: () => 'gemini-3-flash',
      streamWithAntigravity: async function* (...args) { budget = args[6]; yield 'Antigravity summary.'; },
    });
    await h.generateMeetingSummary('sys', 'transcript');
    assert.equal(budget, 65_536);
  });

  test('a failing Gemini key ahead of Natively: one try per model (3 calls), then Natively', async () => {
    let geminiCalls = 0;
    const fail = async () => { geminiCalls++; throw new Error('503 overloaded'); };
    const { h, calls } = summaryHelper({
      client: { models: { generateContent: fail } },
      generateContent: fail, generateWithFlash: fail,
      rateLimiters: { gemini: { acquire: async () => {} } },
    });
    const t0 = Date.now();
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.equal(geminiCalls, 3);
    assert.deepEqual(calls, ['natively']);
    assert.ok(Date.now() - t0 < 1500, `no backoff waits (${Date.now() - t0} ms)`);
  });
});

describe('notes model limits (notesModelLimits.ts)', () => {
  test('documented models resolve; unknown ones do not', async () => {
    const m = await import('../../../dist-electron/electron/llm/notesModelLimits.js');
    const cases = [
      ['gemini-3.8-flash', true], ['gemini-3.1-flash-lite', true], ['gemini-3.1-pro-preview', true],
      ['gemini-3-flash', true], ['gemini-3.6-flash-low', true], ['openrouter/google/gemini-3.8-flash', true],
      ['gpt-5.4', true], ['gpt-5.6-luna', true], ['claude-sonnet-4-6', true], ['deepseek-flash', true],
      ['agentrouter/claude-sonnet-4-6', true], ['deepseek-v4-pro', true],
      ['claude-opus-5', true], ['agentrouter/claude-opus-4-8', true], ['claude-haiku-4-5', true],
      ['gpt-6-astra', true], ['agentrouter/gpt-6-astra', true], ['gpt-5.4-mini', true],
      ['claude-opus-4-1', false], ['claude-3-7-sonnet-latest', false], ['gpt-4o', false],
      ['gpt-5-chat-latest', false], ['gpt-5.1-chat-latest', false], ['gemini-3-pro-image-preview', false], ['gemini-3.8-flash-tts', false],
      ['qwen/qwen3.8-27b', false], ['ninerouter/qwen/qwen3.8-27b', false],
      ['qwen3:8b', false], ['llama3.1:8b', false], ['mistral-large', false], ['', false],
    ];
    for (const [id, ok] of cases) assert.equal(m.qualifiesForNotes(m.resolveModelLimits(id)), ok, id);
  });
  test('the bar is 64,000 in AND out (Gemini\'s 65,536 output passes, Groq\'s 16,384 does not)', async () => {
    const m = await import('../../../dist-electron/electron/llm/notesModelLimits.js');
    assert.equal(m.qualifiesForNotes({ input: 64_000, output: 64_000 }), true);
    assert.equal(m.qualifiesForNotes({ input: 63_999, output: 1_000_000 }), false);
    assert.equal(m.qualifiesForNotes({ input: 1_000_000, output: 63_999 }), false);
    assert.equal(m.qualifiesForNotes(null), false);
  });
  test('a gateway\'s report beats the table only when it gives both numbers', async () => {
    const m = await import('../../../dist-electron/electron/llm/notesModelLimits.js');
    assert.deepEqual(m.resolveModelLimits('gemini-3.8-flash', { input: 32_000, output: 8_000 }), { input: 32_000, output: 8_000 });
    assert.deepEqual(m.resolveModelLimits('gemini-3.8-flash', { input: 32_000 }), { input: 1_048_576, output: 65_536 });
  });
  test('order: Natively first only when it is the Active Model; small models always last', async () => {
    const m = await import('../../../dist-electron/electron/llm/notesModelLimits.js');
    const big = { name: 'big', limits: { input: 1e6, output: 1e5 } };
    const small = { name: 'small', limits: null };
    const big2 = { name: 'big2', limits: { input: 1e6, output: 1e5 } };
    const nat = { name: 'natively', limits: null };
    const names = (xs) => xs.map((x) => x.name);
    assert.deepEqual(names(m.orderNotesRungs([small, big, big2], nat, false)), ['big', 'big2', 'natively', 'small']);
    assert.deepEqual(names(m.orderNotesRungs([small, big, big2], nat, true)), ['natively', 'big', 'big2', 'small']);
    assert.deepEqual(names(m.orderNotesRungs([small, big], null, false)), ['big', 'small']);
    const failed = { name: 'failed', limits: { input: 1e6, output: 1e5 }, demoted: true };
    assert.deepEqual(names(m.orderNotesRungs([failed, small, big], nat, false)), ['big', 'natively', 'failed', 'small'],
      'a failed big model waits behind Natively, still ahead of the small ones');
    assert.deepEqual(names(m.orderNotesRungs([failed, small, big], null, false)), ['big', 'failed', 'small'],
      'with no Natively, it only moves to the end of the big group');
  });
});

describe('structured ladder: selected-model rung', () => {
  test('a stale OpenCode or Groq id behind a custom / cURL / Ollama pick seats no rung', () => {
    for (const id of ['opencode/claude-sonnet-5-5', 'qwen/qwen3.8-27b']) {
      const base = { currentModelId: id, hasOpencodeCredential: () => true, _groqClient: {} };
      const control = helper(base);
      assert.notEqual(control.structuredSelectedModelRung('m', []), null, `${id}: seated when it is the selection`);
      for (const pick of [{ customProvider: {} }, { activeCurlProvider: {} }, { useOllama: true }]) {
        const h = helper({ ...base, ...pick });
        assert.equal(h.structuredSelectedModelRung('m', []), null, `${id} ${JSON.stringify(pick)}`);
      }
    }
  });
});

describe('structured ladder', () => {
  function structuredHelper(state) {
    const calls = [];
    const h = helper({
      generateWithNatively: async () => { calls.push('natively'); return '{"from":"natively"}'; },
      _deepseekClient: {}, deepseekPermanentlyDead: false,
      generateWithDeepseek: async () => { calls.push('deepseek'); return '{"from":"deepseek"}'; },
      hasAgentRouterCredential: () => false,
      structuredSelectedModelRung: () => null,
      delay: async () => {},
      ...state,
    });
    return { h, calls };
  }

  test('Natively ahead of the DeepSeek key (unchanged in this commit)', async () => {
    const { h, calls } = structuredHelper({});
    assert.equal(await h.generateContentStructured('extract'), '{"from":"natively"}');
    assert.deepEqual(calls, ['natively']);
  });

  test('Natively switched off: no Natively rung even with a key', async () => {
    const { h, calls } = structuredHelper({
      isProviderDisabled: off('natively'),
      generateWithDeepseek: async () => { calls.push('deepseek'); throw new Error('down'); },
    });
    await assert.rejects(h.generateContentStructured('extract'));
    assert.ok(!calls.includes('natively'), String(calls));
  });
});

describe('Auto Answer judge', () => {
  async function judge(state) {
    let natively = 0;
    const h = helper({
      callFastModel: async () => null, ownKeyRefusals: 0, judgeGatewayModel: () => null,
      generateWithNatively: async () => { natively++; return '{"answer":true}'; },
      generateContentStructured: async () => '{"answer":false}',
      ...state,
    });
    try { await h.generateJudgeVerdict('is this a question?'); } catch { /* the ladder below Natively is stubbed out */ }
    return natively;
  }
  test('a Natively key is consulted when Natively is on (control)', async () => {
    assert.equal(await judge({}), 1);
  });
  test('Natively switched off: the key alone does not seat the rung', async () => {
    assert.equal(await judge({ isProviderDisabled: off('natively') }), 0);
  });
});

describe('Auto Answer settings text', () => {
  test('judgeRunsOnNatively is false once Natively AI is switched off', () => {
    const on = helper({ nativelyKey: 'k', isLocalOnlyMode: false, fastModelId: null });
    const off_ = helper({ nativelyKey: 'k', isLocalOnlyMode: false, fastModelId: null, isProviderDisabled: off('natively') });
    assert.equal(off_.judgeRunsOnNatively(), false);
    assert.equal(typeof on.judgeRunsOnNatively(), 'boolean');
  });
});

describe('screenshot reading', () => {
  test('the Natively vision rung is not configured when Natively is switched off', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/services/screen/VisionProviderRegistry.ts'), 'utf8');
    const body = src.slice(src.indexOf('function natively('), src.indexOf('\n}\n', src.indexOf('function natively(')));
    assert.match(body, /isProviderFamilyDisabled\('natively', creds\.getDisabledProviders/);
    assert.match(body, /isConfigured: !!apiKey/);
  });
});

describe('Antigravity catalogue warm-up', () => {
  test('starts discovery once, then waits a minute before trying again', async () => {
    const h = helper();
    let asked = 0;
    const service = { getModels: async () => { asked++; throw new Error('offline'); } };
    h.warmAntigravityCatalog(service);
    h.warmAntigravityCatalog(service);
    await new Promise((r) => setImmediate(r));
    assert.equal(asked, 1);
    h._antigravityWarmAt = Date.now() - 61_000;
    h.warmAntigravityCatalog(service);
    assert.equal(asked, 2);
  });
});

// The same stale id on the two other paths that read it directly (2026-12-14).
describe('a stale gateway id behind a custom / cURL / Ollama pick: screenshots and the non-streaming chat path', () => {
  const VISION_TIERS = ['openai', 'claude', 'gemini_flash', 'gemini_pro', 'groq'].map((family) => ({ family, tier1: 'x', tier2: 'x', tier3: 'x' }));
  function visionHelper(state) {
    const h = Object.create(LLMHelper.prototype);
    Object.assign(h, {
      useOllama: false, customProvider: null, activeCurlProvider: null, currentModelId: '', ollamaModel: '', ollamaVisionModel: null,
      ollamaVisionCache: new Map(), ninerouterVisionModels: new Set(), configuredCustomProviders: [],
      isLocalOnlyMode: false, isProviderDisabled: () => false, deepseekPermanentlyDead: false,
      client: null, openaiClient: null, claudeClient: null, groqClient: null, deepseekClient: null,
      openrouterClient: {}, litellmClient: {}, nvidiaNimClient: {}, ninerouterClient: {},
      litellmBaseURL: 'http://localhost:4000/v1', ninerouterBaseURL: 'http://localhost:20128/v1',
      visionHealth: new Map(), modelVersionManager: { getAllVisionTiers: () => VISION_TIERS },
      codexCliConfig: { enabled: false, model: 'gpt-5.5' }, isCodexAvailable: () => false, antigravityFallbackModel: () => null,
      hasNatively: () => false, hasFluxionCredential: () => true, hasAgentRouterCredential: () => true,
      hasOpencodeCredential: () => true, opencodeModelSupportsVision: () => true, opencodeWireModel: (m) => String(m).replace('opencode/', ''), opencodeModelMeta: {},
      maybeProbeSelectedVision: () => {}, refreshOpenRouterVisionData: async () => {},
      ...state,
    });
    return h;
  }
  const REQ = { userContent: 'u', message: 'm', imagePaths: ['/tmp/x.png'], systemPrompt: 's' };
  const GATEWAYS = {
    'opencode/claude-sonnet-5': 'opencode', 'litellm/internal-model': 'litellm',
    'nvidia_nim/meta/llama-3.2-90b-vision-instruct': 'nvidia_nim', 'openrouter/openai/gpt-4o': 'openrouter',
    'fluxion/claude-opus-5': 'fluxion', 'agentrouter/gpt-6-astra': 'agentrouter', 'ninerouter/openai/gpt-5': 'ninerouter',
  };
  const localCustom = { customProvider: { id: 'c1', name: 'Mine', curlCommand: 'curl http://localhost:1234/v1 -d \'{"image":"{{IMAGE_BASE64}}"}\'' } };

  test('screenshots: a gateway seats only when it is the selection, never behind a custom pick', async () => {
    for (const [id, rung] of Object.entries(GATEWAYS)) {
      const selected = (await visionHelper({ currentModelId: id }).buildVisionChain(REQ)).map((p) => p.id);
      assert.ok(selected.includes(rung), `${id}: seated when selected (${selected.join(' > ')})`);
      const stale = (await visionHelper({ currentModelId: id, ...localCustom }).buildVisionChain(REQ)).map((p) => p.id);
      assert.ok(!stale.includes(rung), `${id}: the screenshot must not go to a gateway the user moved off (${stale.join(' > ')})`);
    }
  });

  function chatHelper(state) {
    const calls = [];
    const h = Object.create(LLMHelper.prototype);
    Object.assign(h, {
      useOllama: false, customProvider: null, activeCurlProvider: null, isLocalOnlyMode: false, isProviderDisabled: () => false,
      currentModelId: 'opencode/claude-sonnet-5-5', hasOpencodeCredential: () => true, hasNatively: () => true,
      ensureOllamaModelSelected: async () => false, checkOllamaAvailable: async () => false,
      getActiveModeGroundingInfo: () => null, assertOutboundScopes: () => {}, pickConfiguredCustomProviderForFallback: () => null,
      textHealth: new Map(), answerLatency: new Map(), rateLimiters: new Proxy({}, { get: () => ({ acquire: async () => {} }) }),
      openFastModelStream: () => null, codexCliConfig: { enabled: false, model: 'm' }, isCodexAvailable: () => false,
      modelVersionManager: { getTextTieredModels: () => ({ tier1: 'x', tier2: 'x', tier3: 'x' }) },
      _client: null, _groqClient: null, _openaiClient: null, _claudeClient: null, _deepseekClient: null,
      ...state,
    });
    for (const k of Object.getOwnPropertyNames(LLMHelper.prototype)) {
      if (/^generateWith/.test(k)) h[k] = async () => { calls.push(k); return `answer from ${k}`; };
    }
    return { h, calls };
  }

  test('chatWithGemini: the stale id gets no direct route when the own pick cannot answer', async () => {
    const real = chatHelper({});
    await real.h.chatWithGemini('hello', undefined, undefined, true);
    assert.deepEqual(real.calls, ['generateWithOpencode'], 'the real OpenCode selection still answers directly');
    for (const pick of [
      { useOllama: true }, // Ollama picked but not running
      { customProvider: { id: 'c', name: 'Mine', curlCommand: 'curl x' }, isProviderDisabled: (f) => f === 'custom' },
      { activeCurlProvider: { id: 'k', name: 'Mine', curlCommand: 'curl x' }, isProviderDisabled: (f) => f === 'custom' },
    ]) {
      const x = chatHelper(pick);
      await x.h.chatWithGemini('hello', undefined, undefined, true);
      assert.ok(!x.calls.includes('generateWithOpencode'), `${JSON.stringify(Object.keys(pick))}: ${x.calls.join(', ')}`);
      assert.deepEqual(x.calls, ['generateWithNatively'], 'the fallback list answers');
    }
  });
});

// The remaining readers of the stale id (2026-12-14), and the timer a failed
// notes rung left armed for 120 s.
describe('the rest of the stale-id readers behind a custom / cURL / Ollama pick', () => {
  const OWN = [{ useOllama: true }, { customProvider: { id: 'c' } }, { activeCurlProvider: { id: 'k' } }];
  const mk = (state) => {
    const h = Object.create(LLMHelper.prototype);
    Object.assign(h, { useOllama: false, customProvider: null, activeCurlProvider: null, isLocalOnlyMode: false, ...state });
    return h;
  };

  test('a fallback rung uses its vendor default, not the old selection (keyTextCallModel mirrors generateWith*)', () => {
    assert.equal(mk({ currentModelId: 'gpt-5.5' }).keyTextCallModel('OpenAI'), 'gpt-5.5', 'the real selection');
    for (const pick of OWN) {
      assert.notEqual(mk({ currentModelId: 'gpt-5.5', ...pick }).keyTextCallModel('OpenAI'), 'gpt-5.5', JSON.stringify(pick));
      assert.notEqual(mk({ currentModelId: 'claude-opus-5', ...pick }).keyTextCallModel('Claude'), 'claude-opus-5', JSON.stringify(pick));
    }
  });

  test('getCurrentProvider does not report an old Codex pick', () => {
    assert.equal(mk({ currentModelId: 'codex-cli:gpt-5.5' }).getCurrentProvider(), 'codex-cli');
    assert.deepEqual(OWN.map((pick) => mk({ currentModelId: 'codex-cli:gpt-5.5', ...pick }).getCurrentProvider()), ['ollama', 'custom', 'gemini']);
  });

  test('an Ollama pick is not timed as the old gateway', () => {
    assert.equal(mk({ currentModelId: 'litellm/x' }).activeModelIsUserEndpoint(), true);
    assert.equal(mk({ currentModelId: 'litellm/x' }).activeAnswerLatencyKey(), 'model:litellm/x');
    assert.equal(mk({ currentModelId: 'litellm/x', useOllama: true }).activeModelIsUserEndpoint(), false);
    assert.equal(mk({ currentModelId: 'litellm/x', useOllama: true }).activeAnswerLatencyKey(), null);
  });

  test('prompt-cache warm-up sends nothing to the old cloud model', async () => {
    for (const pick of [{}, ...OWN]) {
      const calls = [];
      const h = mk({
        currentModelId: 'claude-sonnet-4-6',
        _claudeClient: { messages: { create: async () => { calls.push('claude'); return {}; } } },
        rateLimiters: { claude: { acquire: async () => {} } },
        _prewarmedKeys: new Set(), getPromptTier: () => 'standard', resolveLocalSystemPrompt: (p) => p, injectLanguageInstruction: (p) => p,
        ollamaKeepAlive: -1, ollamaModel: 'llama3', ensureOllamaModelSelected: async () => false,
        streamWithClaude: async function* () { calls.push('claude'); yield 'x'; },
        callOllama: async () => { calls.push('ollama'); return ''; },
        ...pick,
      });
      await h.prewarmPromptCache();
      assert.deepEqual(calls.filter((c) => c === 'claude'), Object.keys(pick).length ? [] : ['claude'], JSON.stringify(pick));
    }
  });

  test('withTimeout clears its timer when the call fails, not only when it succeeds', async () => {
    const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    const before = timers();
    await assert.rejects(mk({}).withTimeout(Promise.reject(new Error('rung failed')), 60_000, 'op'), /rung failed/);
    assert.equal(timers(), before, 'no 60 s timer left behind');
    assert.equal(await mk({}).withTimeout(Promise.resolve('ok'), 60_000, 'op'), 'ok');
    assert.equal(timers(), before);
  });
});

describe('withTimeout outcomes (19 callers, 2026-12-15)', () => {
  const h = Object.create(LLMHelper.prototype);
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  test('a call slower than the budget rejects with the timeout error, and the timer is gone', async () => {
    const before = timers();
    await assert.rejects(h.withTimeout(new Promise(() => {}), 20, 'Slow op'), /Slow op timed out after 20ms/);
    assert.equal(timers(), before);
  });
  test('the call\'s own error and value pass through unchanged', async () => {
    const err = new Error('HTTP 429');
    await assert.rejects(h.withTimeout(Promise.reject(err), 60_000, 'op'), (e) => e === err);
    const value = { text: 'notes' };
    assert.equal(await h.withTimeout(Promise.resolve(value), 60_000, 'op'), value);
  });
});
