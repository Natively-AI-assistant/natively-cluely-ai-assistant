// Code review 2026-12-13, findings 5-6: a Claude reply that ended with no answer (stop_reason "refusal", or
// max_tokens with no text) on the relays that speak the Anthropic protocol (AgentRouter, Sidrune) must throw with
// claudeStopReason, as the native adapters do; the non-streaming chat route must fall through to its fallback chain
// instead of showing the internal message. Real Anthropic SDK against a local server; NOT executed against a provider.
//
// Run: npm run build:electron && ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron --test electron/services/__tests__/ClaudeStopReasonRelays2026_12_13.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);
const dist = (p) => path.join(ROOT, 'dist-electron/electron', p);
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ── 5-6: Claude replies with no answer on the relays and the direct chat route ──
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { isReady: () => true, getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test' }, safeStorage: { isEncryptionAvailable: () => false } },
};
const llm = require(dist('LLMHelper.js'));
const Anthropic = require('@anthropic-ai/sdk').default ?? require('@anthropic-ai/sdk');

describe('5. relay Claude streams on stop_reason', () => {
  let server; let origin; let stopReason = 'refusal'; let text = '';
  const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  before(async () => {
    server = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const parts = [sse('message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } })];
        if (text) {
          parts.push(sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
          parts.push(sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }));
          parts.push(sse('content_block_stop', { type: 'content_block_stop', index: 0 }));
        }
        parts.push(sse('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } }));
        parts.push(sse('message_stop', { type: 'message_stop' }));
        res.end(parts.join(''));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));

  const base = (model) => {
    const h = Object.create(llm.LLMHelper.prototype);
    Object.assign(h, { isLocalOnlyMode: false, isProviderDisabled: () => false, currentModelId: model, assertOutboundScopes: () => {},
      rateLimiters: { agentrouter: { acquire: async () => {} }, fluxion: { acquire: async () => {} } } });
    return h;
  };
  const agentRouter = () => { const h = base('agentrouter/claude-opus-5-5'); h._agentrouterAnthropicClient = new Anthropic({ apiKey: 'k', baseURL: origin, maxRetries: 0 }); return h; };
  const sidrune = () => {
    const h = base('claude-opus-5-5');
    h._fluxionAnthropicClient = new Anthropic({ apiKey: 'k', baseURL: origin, maxRetries: 0 });
    h.fluxionProtocol = 'anthropic';
    h.fluxionWireModel = (m) => String(m).replace(/^[a-z]+\//, '');
    return h;
  };
  const drain = async (gen) => { let t = ''; for await (const p of gen) t += p; return t; };

  for (const [name, make, call] of [
    ['AgentRouter stream', agentRouter, (h) => drain(h.streamWithAgentRouter('q', 'SYS', undefined, undefined, 'agentrouter/claude-opus-5-5', { maxTokens: 256 }))],
    ['AgentRouter generate (the fast-call and chat path)', agentRouter, (h) => h.generateWithAgentRouter('q', 'SYS', undefined, 'agentrouter/claude-opus-5-5')],
    ['Sidrune stream', sidrune, (h) => drain(h.streamWithFluxion('q', 'SYS', undefined, undefined, 'claude-opus-5-5'))],
  ]) {
    test(`${name}: a refusal with no text throws with claudeStopReason`, async () => {
      stopReason = 'refusal'; text = '';
      await assert.rejects(call(make()), (e) => e.claudeStopReason === 'refusal' && /refusal/.test(e.message));
    });
    test(`${name}: thinking that used every token (max_tokens, no text) throws`, async () => {
      stopReason = 'max_tokens'; text = '';
      await assert.rejects(call(make()), (e) => e.claudeStopReason === 'max_tokens');
    });
    test(`${name}: an answer that hit max_tokens after writing text is kept`, async () => {
      stopReason = 'max_tokens'; text = 'A partial answer';
      assert.match(await call(make()), /A partial answer/);
    });
    test(`${name}: a normal end_turn answer is unchanged`, async () => {
      stopReason = 'end_turn'; text = 'The answer.';
      assert.match(await call(make()), /The answer\./);
    });
  }
  test('claudeStopReasonError covers exactly refusal and an empty max_tokens', () => {
    assert.ok(llm.claudeStopReasonError('X', 'm', 'refusal', true));
    assert.ok(llm.claudeStopReasonError('X', 'm', 'max_tokens', false));
    assert.equal(llm.claudeStopReasonError('X', 'm', 'max_tokens', true), null);
    assert.equal(llm.claudeStopReasonError('X', 'm', 'end_turn', false), null);
    assert.equal(llm.claudeStopReasonError('X', 'm', undefined, false), null);
  });
});

describe('6. a Claude refusal on the non-streaming chat route', () => {
  const LH = src('electron/LLMHelper.ts');
  test('the direct Claude, Sidrune and AgentRouter routes fall through to the fallback chain', () => {
    assert.match(LH, /const answered = await unlessClaudeStopped\(\(\) => this\.generateWithClaude\(cloudUserContent, claudeSystemPrompt, cloudImagePaths\)\);/);
    assert.match(LH, /const answered = await unlessClaudeStopped\(\(\) => this\.generateWithFluxion\(/);
    assert.match(LH, /const answered = await unlessClaudeStopped\(\(\) => this\.generateWithAgentRouter\(cloudUserContent, arSystem/);
    assert.doesNotMatch(LH, /return await this\.generateWithClaude\(cloudUserContent, claudeSystemPrompt, cloudImagePaths\);/);
    assert.match(LH, /if \(!e\?\.claudeStopReason\) throw e;/);
  });
  test('the catch never shows the internal stop_reason message', () => {
    const c = LH.slice(LH.indexOf('console.error("[LLMHelper] Critical Error in chatWithGemini:", error);'));
    const refusal = c.indexOf("error?.claudeStopReason === 'refusal'");
    const generic = c.indexOf('return `I encountered an error:');
    assert.ok(refusal !== -1 && refusal < generic);
  });
});

