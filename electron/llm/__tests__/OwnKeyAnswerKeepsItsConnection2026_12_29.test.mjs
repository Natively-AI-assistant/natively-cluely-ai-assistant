// The connection to an own-key provider is only kept (services/keptApiConnection.ts) when the
// answer's stream is read to its end: one that is cut after its last word closes it. The real
// LLMHelper with the real libraries, against a server on this computer that ends the response a
// moment after the last word, as the real ones do. No platform differences.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(repoRoot, 'dist-electron/electron', p);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-own-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const originalLoad = Module._load;
const realFetch = globalThis.fetch;

let connections = 0;
const server = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const say = (o, event) => res.write(`${event ? `event: ${event}\n` : ''}data: ${typeof o === 'string' ? o : JSON.stringify(o)}\n\n`);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (/\/messages$/.test(req.url)) {
      say({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', content: [], model: 'x', usage: { input_tokens: 1, output_tokens: 1 } } }, 'message_start');
      say({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 'content_block_start');
      say({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } }, 'content_block_delta');
      say({ type: 'content_block_stop', index: 0 }, 'content_block_stop');
      say({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }, 'message_delta');
      say({ type: 'message_stop' }, 'message_stop');
    } else if (/GenerateContent/.test(req.url)) {
      say({ candidates: [{ content: { role: 'model', parts: [{ text: 'Hello' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } });
    } else {
      say({ id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }] });
      say({ id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      say('[DONE]');
    }
    setTimeout(() => res.end(), 30);
  });
});
server.keepAliveTimeout = 0;
server.on('connection', (socket) => { connections += 1; socket.on('error', () => {}); });

let helper;
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  Module._load = function (request, ...rest) {
    if (request === 'electron') {
      return {
        app: { isReady: () => true, isPackaged: false, getPath: () => userData, getAppPath: () => repoRoot, getName: () => 'natively-test', getVersion: () => '0.0.0-test', on() {}, whenReady: () => Promise.resolve() },
        BrowserWindow: { getAllWindows: () => [] },
        safeStorage: { isEncryptionAvailable: () => false },
      };
    }
    return originalLoad.call(this, request, ...rest);
  };
  const { LLMHelper } = require(dist('LLMHelper.js'));
  const { keepApiConnection } = require(dist('services/keptApiConnection.js'));
  globalThis.fetch = keepApiConnection(realFetch, { apiOrigin: 'http://127.0.0.1:9', ownKeyOrigins: [url] });
  const { OpenAI } = require('openai'); const { Anthropic } = require('@anthropic-ai/sdk'); const { GoogleGenAI } = require('@google/genai'); const { Groq } = require('groq-sdk');
  helper = new LLMHelper(undefined, false);
  helper.openaiClient = new OpenAI({ apiKey: 'k', baseURL: `${url}/v1` });
  helper.deepseekClient = new OpenAI({ apiKey: 'k', baseURL: url });
  helper.claudeClient = new Anthropic({ apiKey: 'k', baseURL: url });
  helper.client = new GoogleGenAI({ apiKey: 'k', httpOptions: { baseUrl: url } });
  helper.groqClient = new Groq({ apiKey: 'k', baseURL: url, fetch: (input, init) => globalThis.fetch(input, init) });
});
after(() => {
  Module._load = originalLoad;
  globalThis.fetch = realFetch;
  server.closeAllConnections(); server.close();
  fs.rmSync(userData, { recursive: true, force: true });
});

const WAYS = {
  OpenAI: () => helper.streamWithOpenai('Hi', 'Be brief.'),
  Claude: () => helper.streamWithClaude('Hi', 'Be brief.'),
  Gemini: () => helper.streamWithGeminiModel('Hi', 'gemini-3-flash-preview'),
  Groq: () => helper.streamWithGroq('Hi'),
  DeepSeek: () => helper.streamWithDeepseek('Hi', 'Be brief.'),
};
for (const [name, ask] of Object.entries(WAYS)) {
  test(`${name}: four answers on one connection`, async () => {
    const answer = async () => { let said = ''; for await (const word of ask()) said += word; return said; };
    assert.equal(await answer(), 'Hello');
    await sleep(120);
    connections = 0;
    for (let i = 0; i < 3; i++) { assert.equal(await answer(), 'Hello'); await sleep(120); }
    assert.equal(connections, 0, 'no new connection after the first question');
  });
}
