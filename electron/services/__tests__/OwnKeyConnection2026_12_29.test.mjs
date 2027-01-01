// The connection to the provider of the user's own key stays open between two questions.
//
// Until now only the one to the Natively server did (2026-12-25): with an own key nearly every
// question paid for a new connection first, because fetch closes it after 4 idle seconds. From
// India to the Natively server that was 190 ms. Counted here with the libraries the app uses and
// a server on this computer: 3 questions, 6 s apart, opened 3 connections with each of the four.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import Groq from 'groq-sdk';
import { keepApiConnection, OWN_KEY_ORIGINS, OWN_KEY_KEEP_MS, KEEP_MS } from '../keptApiConnection.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = globalThis.fetch;
const servers = [];
after(() => { globalThis.fetch = plain; for (const s of servers) { s.closeAllConnections(); s.close(); } });

/** A provider on this computer: says Hi the way each of them streams it, and counts its connections. */
async function provider() {
  const s = { connections: 0, seen: [], closeIdle: false };
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      s.seen.push(req.url);
      const say = (o, event) => res.write(`${event ? `event: ${event}\n` : ''}data: ${typeof o === 'string' ? o : JSON.stringify(o)}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (/\/messages$/.test(req.url)) {
        const usage = { input_tokens: 1, output_tokens: 1 };
        say({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', content: [], model: 'x', usage } }, 'message_start');
        say({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 'content_block_start');
        say({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } }, 'content_block_delta');
        say({ type: 'content_block_stop', index: 0 }, 'content_block_stop');
        say({ type: 'message_stop' }, 'message_stop');
      } else if (/GenerateContent/.test(req.url)) say({ candidates: [{ content: { role: 'model', parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }] });
      else { say({ id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'Hi' } }] }); say('[DONE]'); }
      res.end();
      // As a server that lets go of idle connections by itself does.
      if (s.closeIdle) setTimeout(() => req.socket.end(), 200);
    });
  });
  server.keepAliveTimeout = 0;
  server.on('connection', (socket) => { s.connections += 1; socket.on('error', () => {}); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  s.url = `http://127.0.0.1:${server.address().port}`;
  return s;
}

const chat = { model: 'x', stream: true, messages: [{ role: 'user', content: 'q' }] };
const read4 = async (stream, word) => { let said = ''; for await (const part of await stream) said += word(part) ?? ''; return said; };
const openaiLike = (c) => read4(c.chat.completions.create(chat), (p) => p.choices[0]?.delta?.content);
const LIBRARIES = {
  OpenAI: [(url) => new OpenAI({ apiKey: 'k', baseURL: `${url}/v1` }), openaiLike],
  Claude: [(url) => new Anthropic({ apiKey: 'k', baseURL: url }), (c) => read4(c.messages.create({ ...chat, max_tokens: 9 }), (p) => p.delta?.text)],
  Gemini: [(url) => new GoogleGenAI({ apiKey: 'k', httpOptions: { baseUrl: url } }), (c) => read4(c.models.generateContentStream({ model: 'x', contents: 'q' }), (p) => p.text)],
  // As LLMHelper makes it: this library brings a fetch of its own, which closes after 4 s too.
  Groq: [(url) => new Groq({ apiKey: 'k', baseURL: url, fetch: (u, init) => globalThis.fetch(u, init) }), openaiLike],
};

describe('questions six seconds apart', () => {
  test('each library asks all three on one connection', async () => {
    const all = await Promise.all(Object.values(LIBRARIES).map(provider));
    globalThis.fetch = keepApiConnection(plain, { apiOrigin: 'http://127.0.0.1:9', ownKeyOrigins: all.map((p) => p.url) });
    const counted = await Promise.all(Object.entries(LIBRARIES).map(async ([name, [make, ask]], i) => {
      const client = make(all[i].url);
      for (let k = 0; k < 3; k++) { if (k) await sleep(6_000); assert.equal(await ask(client), 'Hi', name); }
      return [name, all[i].connections];
    }));
    assert.deepEqual(counted, Object.keys(LIBRARIES).map((name) => [name, 1]));
  });

  test('a provider that closes idle connections itself costs one new connection, never an answer', async () => {
    const p = await provider();
    p.closeIdle = true;
    globalThis.fetch = keepApiConnection(plain, { apiOrigin: 'http://127.0.0.1:9', ownKeyOrigins: [p.url] });
    const client = LIBRARIES.OpenAI[0](p.url);
    for (let k = 0; k < 3; k++) { assert.equal(await openaiLike(client), 'Hi'); await sleep(500); }
    assert.equal(p.seen.length, 3, 'closed a while ago: nothing was asked twice');
    assert.equal(p.connections, 3);
    // Asked in the very moment it closes: the server may have read the question before it hung up. Then it is asked once more, and the answer comes.
    for (let k = 0; k < 5; k++) { assert.equal(await openaiLike(client), 'Hi'); await sleep(199); }
    assert.ok(p.seen.length <= 3 + 2 * 5, `asked once more at most: ${p.seen.length}`);
  });
});

test('one provider\'s connections are let go without touching another\'s', async () => {
  const [a, b] = [await provider(), await provider()];
  const state = { skipped: 0 };
  const kept = keepApiConnection(plain, { apiOrigin: a.url, keepMs: 1_000, ownKeyOrigins: [b.url], ownKeyKeepMs: 60_000, now: () => Date.now() + state.skipped, addresses: () => 'home' });
  const ask = async (p, where) => { await (await kept(`${p.url}${where}`, { method: 'POST', body: '{}' })).text(); await sleep(20); };
  await ask(a, '/v1/chat'); await ask(b, '/v1/chat/completions');
  state.skipped = 5_000;
  await ask(a, '/v1/chat'); await ask(b, '/v1/chat/completions');
  assert.equal(a.connections, 2, 'the Natively server\'s was too old');
  assert.equal(b.connections, 1);
});

test('only what an answer waits for is kept: a key check, a model list or a file upload stays as it was', async () => {
  const p = await provider();
  const used = [];
  const kept = keepApiConnection((input, init) => { used.push([new URL(input).pathname, Boolean(init?.dispatcher)]); return plain(input, init); }, { apiOrigin: 'http://127.0.0.1:9', ownKeyOrigins: [p.url] });
  const post = (where, body = '{}') => kept(`${p.url}${where}`, { method: 'POST', body }).then((r) => r.text());
  for (const where of ['/v1/chat/completions', '/v1/responses', '/v1/messages', '/v1/embeddings', '/v1beta/models/gemini-3-flash:streamGenerateContent', '/v1beta/models/gemini-3-flash:generateContent', '/v1beta/models/e:batchEmbedContents']) await post(where);
  await kept(`${p.url}/v1/models`).then((r) => r.text());
  await post('/v1/files', new Uint8Array(3)); await post('/v1/audio/transcriptions', new FormData());
  assert.deepEqual(used.map(([, kept]) => kept), [true, true, true, true, true, true, true, false, false, false]);
});

test('kept for four minutes, longer than people wait between two questions, and looked after by the system', () => {
  assert.equal(OWN_KEY_KEEP_MS, 240_000);
  assert.ok(KEEP_MS < 60_000, 'the Natively server\'s own limit stays');
});

test('every provider the app has an address for is on the list, and nobody else', () => {
  const helper = read('electron/LLMHelper.ts');
  const from = (text, name) => new URL(new RegExp(`const ${name} = ["'\`](https://[^"'\`]+)`).exec(text)[1]).origin;
  const expected = [
    'https://api.openai.com', 'https://api.anthropic.com', 'https://generativelanguage.googleapis.com', 'https://api.groq.com', // the libraries' own
    ...['DEEPSEEK_BASE_URL', 'OPENROUTER_BASE_URL', 'FLUXION_OPENAI_BASE_URL', 'NVIDIA_NIM_BASE_URL'].map((name) => from(helper, name)),
    from(read('electron/llm/agentRouter.ts'), 'AGENTROUTER_ORIGIN'), from(read('electron/llm/opencode/constants.ts'), 'OPENCODE_INFERENCE_BASE'),
  ];
  assert.deepEqual([...OWN_KEY_ORIGINS].sort(), expected.sort());
  assert.equal(new OpenAI({ apiKey: 'k' }).baseURL.startsWith('https://api.openai.com/'), true);
  assert.equal(new Anthropic({ apiKey: 'k' }).baseURL, 'https://api.anthropic.com');
  assert.equal(new Groq({ apiKey: 'k' }).baseURL.startsWith('https://api.groq.com'), true);
});

test('the app: the list is handed over, and the Groq library uses the same fetch', () => {
  assert.match(read('electron/services/connectivityWiring.ts'), /keepApiConnection\(globalThis\.fetch, \{ apiOrigin, ownKeyOrigins: OWN_KEY_ORIGINS \}\)/);
  const made = read('electron/LLMHelper.ts').match(/new Groq\(\{[^\n]*/g);
  assert.equal(made.length, 2);
  for (const line of made) assert.match(line, /fetch: sharedFetch/);
});
