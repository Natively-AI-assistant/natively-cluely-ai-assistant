// electron/services/__tests__/ClaudeStopReason2026_12_11.test.mjs
// A Claude decline is an HTTP 200 with stop_reason "refusal" and often no text.
// The native adapters must throw on it (so the provider rotation answers),
// not return "" or end the stream as if it had succeeded. Real Anthropic SDK
// against a local server; NOT executed against Anthropic.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = (p) => path.join(__dirname, '../../../dist-electron/electron', p);
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { isReady: () => true, getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test' }, safeStorage: { isEncryptionAvailable: () => false } },
};
const { LLMHelper } = require(dist('LLMHelper.js'));
const Anthropic = require('@anthropic-ai/sdk').default ?? require('@anthropic-ai/sdk');

describe('native Claude adapters on stop_reason', () => {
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

  function helper(model) {
    const h = Object.create(LLMHelper.prototype);
    Object.assign(h, { isLocalOnlyMode: false, isProviderDisabled: () => false, currentModelId: model, assertOutboundScopes: () => {}, rateLimiters: { claude: { acquire: async () => {} } } });
    h._claudeClient = new Anthropic({ apiKey: 'sk-ant-test', baseURL: origin, maxRetries: 0 });
    return h;
  }
  const drain = async (gen) => { let t = ''; for await (const p of gen) t += p; return t; };

  test('a refusal with no text throws on all three adapters', async () => {
    stopReason = 'refusal'; text = '';
    await assert.rejects(drain(helper('claude-opus-5-5').streamWithClaude('q', 'SYS', 'claude-opus-5-5')), /refusal/);
    await assert.rejects(drain(helper('claude-opus-5-5').streamWithClaudeMultimodal('q', [], 'SYS', 'claude-opus-5-5')), /refusal/);
    await assert.rejects(helper('claude-opus-5-5').generateWithClaude('q', 'SYS', undefined, 'claude-opus-5-5'), /refusal/);
  });

  test('max_tokens before any text throws; after text it does not', async () => {
    stopReason = 'max_tokens'; text = '';
    await assert.rejects(drain(helper('claude-opus-5-5').streamWithClaude('q', 'SYS', 'claude-opus-5-5')), /max_tokens/);
    text = 'partial';
    assert.equal(await drain(helper('claude-opus-5-5').streamWithClaude('q', 'SYS', 'claude-opus-5-5')), 'partial');
  });

  test('end_turn still returns the text', async () => {
    stopReason = 'end_turn'; text = 'ok';
    assert.equal(await helper('claude-opus-5-5').generateWithClaude('q', 'SYS', undefined, 'claude-opus-5-5'), 'ok');
  });
});
