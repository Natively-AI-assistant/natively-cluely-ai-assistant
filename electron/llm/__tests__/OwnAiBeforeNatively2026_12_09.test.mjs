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
//   - the Antigravity catalogue is warmed when nothing else asked for it.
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

  test('Natively switched off and no own spare: Natively is never opened', async () => {
    const { opened } = await runTurn({ isProviderDisabled: off('natively') }).catch(() => ({ opened: ['custom'] }));
    assert.ok(!opened.includes('natively'), String(opened));
  });
});

describe('meeting summaries', () => {
  function summaryHelper(state) {
    const calls = [];
    const h = helper({
      generateWithNatively: async () => { calls.push('natively'); return 'Natively summary.'; },
      streamWithAntigravity: async function* () { calls.push('antigravity'); yield 'Antigravity summary.'; },
      selectedModelTextCall: () => null,
      keyTextCalls: () => [],
      ...state,
    });
    return { h, calls };
  }

  test('Natively first for summaries (unchanged in this commit)', async () => {
    const { h, calls } = summaryHelper({ antigravityFallbackModel: () => 'gemini-3-flash' });
    assert.equal(await h.generateMeetingSummary('sys', 'transcript'), 'Natively summary.');
    assert.deepEqual(calls, ['natively']);
  });

  test('Natively switched off: never called, even when everything else fails', async () => {
    const { h, calls } = summaryHelper({ isProviderDisabled: off('natively') });
    await assert.rejects(h.generateMeetingSummary('sys', 'transcript'), /all fallback attempts/);
    assert.deepEqual(calls, []);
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
