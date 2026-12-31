// A key the credential store refuses is not reported as saved, and is not handed
// to the live AI client; a question that only looks like a skill is answered.
//
// Both came from the review of 2026-12-24. With an unreadable store (a locked
// macOS keychain, a denied prompt, a Windows profile that did not sync) eleven
// save handlers answered { success: true }: the card said "Saved", chat worked
// until the restart, and then the key was gone.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, compiled, stub } from './ipcHandlersHarness.mjs';

const given = [];
const gives = (name) => (value) => { given.push([name, value]); };
const asked = [];
const answer = async function* () { yield 'An answer that is long enough to be kept as the answer.'; };
const llm = stub({
  setApiKey: gives('gemini'), setGroqApiKey: gives('groq'), setOpenaiApiKey: gives('openai'), setClaudeApiKey: gives('claude'),
  setDeepseekApiKey: gives('deepseek'), setNvidiaNimApiKey: gives('nvidia'), setLitellmConfig: gives('litellm'),
  setNinerouterConfig: gives('ninerouter'), setNativelyKey: gives('natively'),
  streamChat: (text) => { asked.push(text); return answer(); },
  streamChatWithOutcome: (text) => { asked.push(text); return { stream: answer(), outcome: { truncated: false } }; },
  answeredBy: () => ({ route: 'natively', provider: 'natively', model: 'natively' }),
  isUsingOllama: () => false, isUsingCodexCli: () => false, getCodexSelectionAuthError: () => null, selectionStaysOnDevice: () => false,
});
const im = stub({ getContextEpoch: () => 0, getFormattedContext: () => '', getLastAssistantMessage: () => null });
const h = loadHandlers({ appState: {
  getIntelligenceManager: () => im, processingHelper: { getLLMHelper: () => llm }, getRAGManager: () => null,
  reconfigureSttProvider: async () => {}, withFormulaScreenshot: async (_d, paths) => paths, formulaTextFor: (d) => d,
} });
h.start();
const { CredentialsManager } = h.require(compiled('services/CredentialsManager.js'));
const cm = CredentialsManager.getInstance();
const win = h.windowOf(21);
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

const KEY = 'made-up-key-for-this-test-0000000000';
const curl = { id: 'x1', name: 'My API', curlCommand: 'curl https://example.invalid -d "{{TEXT}}"', responsePath: 'a' };
/** channel, arguments, what is stored afterwards, the name the live client is told under */
const SAVES = [
  ['set-gemini-api-key', [KEY], () => cm.getGeminiApiKey(), 'gemini'],
  ['set-groq-api-key', [KEY], () => cm.getGroqApiKey(), 'groq'],
  ['set-openai-api-key', [KEY], () => cm.getOpenaiApiKey(), 'openai'],
  ['set-claude-api-key', [KEY], () => cm.getClaudeApiKey(), 'claude'],
  ['set-deepseek-api-key', [KEY], () => cm.getDeepseekApiKey(), 'deepseek'],
  ['set-nvidia-nim-api-key', [KEY], () => cm.getNvidiaNimApiKey(), 'nvidia'],
  ['set-litellm-config', [{ apiKey: KEY, baseURL: 'http://127.0.0.1:4000' }], () => cm.getLitellmBaseURL(), 'litellm'],
  ['set-ninerouter-config', [{ apiKey: KEY, baseURL: 'http://127.0.0.1:20128' }], () => cm.getNinerouterBaseURL(), 'ninerouter'],
  ['set-tavily-api-key', ['tvly-made-up-000000000000'], () => cm.getTavilyApiKey(), null],
  ['save-custom-provider', [curl], () => cm.getCurlProviders()[0], null],
];
const locked = async (run) => {
  cm.keyringUnreadable = true; // what a load that could not read the file leaves
  try { return await run(); } finally { cm.keyringUnreadable = false; }
};

test('a store that cannot be read refuses every key, and each handler says so', async (t) => {
  for (const [channel, args, stored, client] of SAVES) {
    await t.test(channel, async () => {
      given.length = 0;
      const r = await locked(() => win.invoke(channel, ...args));
      assert.equal(r.success, false, 'not reported as saved');
      assert.match(`${r.error} ${r.message ?? ''}`, /credential store is unavailable this session/, 'with a reason a person can read');
      assert.ok(!stored(), 'nothing was stored');
      if (client) assert.deepEqual(given.filter(([name]) => name === client), [], 'the live client was not given a key that is gone after the restart');
    });
  }
});

test('the Natively key is refused before Pro or the free trial is touched', async () => {
  given.length = 0;
  const r = await locked(() => win.invoke('set-natively-api-key', `natively_sk_${'0'.repeat(48)}`));
  assert.equal(r.success, false);
  assert.match(r.error, /^Could not save the key: your credential store is unavailable this session/, 'the Settings screen prints this as it is');
  assert.ok(!cm.getNativelyApiKey());
  assert.deepEqual(given, [], 'nothing reached the live client');
});

test('switching a provider off while the store is locked is not reported as done', async () => {
  h.sends.length = 0;
  const r = await locked(() => win.invoke('set-disabled-providers', ['groq']));
  assert.equal(r.success, false);
  assert.deepEqual(cm.getDisabledProviders(), []);
  assert.ok(h.sends.some((s) => s.channel === 'credentials-changed'), 'the panel reads the real state again');
});

test('with a store that works, the same calls save and reach the live client', async (t) => {
  for (const [channel, args, stored, client] of SAVES) {
    await t.test(channel, async () => {
      given.length = 0;
      const r = await win.invoke(channel, ...args);
      assert.equal(r.success, true, JSON.stringify(r));
      assert.ok(stored(), 'stored');
      if (client) assert.ok(given.some(([name]) => name === client), 'the live client has it at once');
    });
  }
  await t.test('and a key can be removed', async () => {
    assert.equal((await win.invoke('set-groq-api-key', '')).success, true);
    assert.ok(!cm.getGroqApiKey());
  });
});

test('a disk that cannot be written: the key works until the app is closed, and that is what is said', async () => {
  const write = cm.writeCredentials;
  cm.writeCredentials = () => false;
  given.length = 0;
  try {
    const r = await win.invoke('set-claude-api-key', `${KEY}-second`);
    assert.equal(r.success, false);
    assert.match(r.error, /will work this session but will not survive a restart/);
    assert.equal(cm.getClaudeApiKey(), `${KEY}-second`);
    assert.ok(given.some(([name]) => name === 'claude'), 'it is in use for this session');
  } finally { cm.writeCredentials = write; }
});

test('a question that starts with "$" or "/" is answered; only a mistyped skill is refused', async (t) => {
  let id = 40;
  const ask = async (text) => {
    const w = h.windowOf(++id);
    const before = asked.length;
    await w.invoke('gemini-chat-stream', text, undefined, undefined, { surface: 'live' });
    return { reachedTheAi: asked.length > before, error: w.sent.find((s) => s.channel === 'gemini-stream-error')?.data ?? null };
  };
  for (const text of [
    '$120k base, how do I negotiate?', '$5 per seat or $50 flat, which is better?', '$user in PHP: how do I sanitise it?',
    '/users/{id} endpoint, what should it return?', '/etc/hosts: what does this file do?',
  ]) {
    await t.test(text, async () => {
      const r = await ask(text);
      assert.equal(r.error, null);
      assert.ok(r.reachedTheAi);
    });
  }
  for (const text of ['/humanise-text make this better', '/unknown']) {
    await t.test(`${text} (a skill that is not there)`, async () => {
      const r = await ask(text);
      assert.match(String(r.error), /^Skill "\/.+" not found\. Available:/);
      assert.equal(r.reachedTheAi, false);
    });
  }
});
