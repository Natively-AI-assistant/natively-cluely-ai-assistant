// Custom endpoints (AI Providers → Custom) and pictures, 2026-12-25:
//   - of several screenshots only the first was sent, and nothing said so.
//   - a template that places the picture itself with {{IMAGE_BASE64}}, as the page suggests, failed on
//     every typed question (it sent an empty picture) and, in the Anthropic and Ollama formats, on every
//     screenshot too: a second one was added in OpenAI's format.
//   - answers in Ollama's /api/chat format and Anthropic's event stream were shown as raw JSON.
//   - a connection that broke after "data: [DONE]" marked a whole answer as cut off, and one the server
//     left open kept it "being written".
//
// The endpoint here is a local server as strict about pictures as those APIs, written after their
// reference pages. The real request functions run against it; no other request leaves the machine.
// The same code runs on macOS and Windows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const { LLMHelper } = require(path.join(root, 'dist-electron/electron/LLMHelper.js'));
const { applyCurlVariables } = require(path.join(root, 'dist-electron/electron/utils/curlUtils.js'));

const typeOf = (base64) => { const b = Buffer.from(base64, 'base64'); return b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : 'no picture'; };
const refuse = (why) => { throw new Error(why); };
/** Each reads one request, throws where the real API answers 400, and returns the pictures it saw. */
const READ = {
  openai: (body) => body.messages.flatMap((m) => (typeof m.content === 'string' ? [] : m.content)).filter((part) => part.type !== 'text').map((part) => {
    const [, type, data] = /^data:([^;]*);base64,(.+)$/s.exec(part.image_url?.url ?? refuse(`unknown part ${part.type}`)) ?? refuse('Invalid base64 image_url.');
    return type === typeOf(data) ? data : refuse(`declared ${type}, is ${typeOf(data)}`);
  }),
  anthropic: (body) => body.messages.flatMap((m) => (typeof m.content === 'string' ? [] : m.content)).filter((part) => part.type !== 'text').map((part) => {
    if (part.type !== 'image') refuse(`Input tag '${part.type}' does not match any of the expected tags: 'image', 'text'`);
    return part.source.media_type === typeOf(part.source.data) ? part.source.data : refuse(`specified as ${part.source.media_type}, but the image appears to be ${typeOf(part.source.data)}`);
  }),
  ollama: (body) => body.messages.flatMap((m) => {
    if (typeof m.content !== 'string') refuse('json: cannot unmarshal array into Go struct field ChatRequest.messages.content of type string');
    return m.images ?? [];
  }).map((data) => (typeOf(data) === 'no picture' ? refuse('invalid image input') : data)),
};
const ANSWER = {
  openai: (text) => JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }] }),
  anthropic: (text) => JSON.stringify({ type: 'message', content: [{ type: 'text', text }] }),
  ollama: (text) => JSON.stringify({ model: 'm', message: { role: 'assistant', content: text }, done: true }),
};

let server; let base; let dir; let shots = []; let requests = [];
let reply; // a fixed answer in place of the reader above
before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const [, dialect, atMost] = req.url.split('/');
      const body = JSON.parse(raw);
      const entry = { body, status: 200 }; requests.push(entry);
      if (typeof reply === 'function') { res.writeHead(200, { 'content-type': 'text/event-stream' }); reply(res); return; }
      if (reply) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(reply); return; }
      let text;
      try {
        entry.pictures = READ[dialect](body);
        if (entry.pictures.length > Number(atMost ?? 99)) refuse(`At most ${atMost} image(s) may be provided in one request.`);
        text = `I see ${entry.pictures.length}`;
      } catch (e) { entry.status = 400; entry.why = e.message; }
      res.writeHead(entry.status, { 'content-type': 'application/json' });
      res.end(entry.status === 200 ? ANSWER[dialect](text) : JSON.stringify({ error: { message: entry.why } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-endpoint pictures-'));
  for (const r of [10, 90, 170]) {
    shots.push(path.join(dir, `shot ${r}.png`));
    await sharp({ create: { width: 1500, height: 900, channels: 3, background: { r, g: 120, b: 60 } } }).png().toFile(shots.at(-1));
  }
});
after(async () => { await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

const curl = (where, body) => `curl ${base}/${where} -H 'Content-Type: application/json' -d '${JSON.stringify(body)}'`;
const user = (content, more = {}) => ({ model: 'm', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content, ...more }] });
const TEMPLATES = {
  'OpenAI, the text alone': () => curl('openai', user('{{TEXT}}')),
  'OpenAI, with its own picture part': () => curl('openai', user([{ type: 'text', text: '{{TEXT}}' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,{{IMAGE_BASE64}}' } }])),
  'Anthropic, with its own picture part': () => curl('anthropic', { model: 'm', max_tokens: 900, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: '{{ IMAGE_BASE64 }}' } }, { type: 'text', text: '{{TEXT}}' }] }] }),
  'Ollama /api/chat, with its images list': () => curl('ollama', user('{{TEXT}}', { images: ['{{IMAGE_BASE64}}'] })),
};
const helper = (curlCommand) => Object.assign(Object.create(LLMHelper.prototype), {
  assertOutboundScopes() {}, isProviderDisabled: () => false, isLocalOnlyMode: false, customProvider: { id: 'c', name: 'Mine', curlCommand },
});
/** Both ways a question goes to a custom endpoint: word by word, and whole. */
const WAYS = {
  async streamed(curlCommand, question, pictures) { let text = ''; for await (const piece of helper(curlCommand).streamWithCustom(question, 'the notes', pictures, 'sys')) text += piece; return text; },
  whole: (curlCommand, question, pictures) => helper(curlCommand).executeCustomProvider(curlCommand, question, 'sys', question, 'the notes', pictures),
};
const collect = async (pieces) => { let text = ''; for await (const piece of pieces) text += piece; return text; };
/** Direct Assist on a custom endpoint, and the raw cURL provider's two ways: all three asked with every picture and gave up (2026-12-26). */
const DIRECT = {
  'Direct Assist': (curlCommand, question, pictures) => collect(helper(curlCommand).streamWithCustom(question, undefined, pictures, 'sys', undefined, { id: 'c', name: 'Mine', curlCommand }, true, false)),
  'Direct Assist, cURL': (curlCommand, question, pictures) => collect(helper(curlCommand).streamWithDirectCurl({ id: 'c', name: 'Mine', curlCommand, responsePath: 'choices[0].message.content' }, question, 'sys', pictures)),
  cURL: (curlCommand, question, pictures) => Object.assign(helper(curlCommand), { activeCurlProvider: { id: 'c', name: 'Mine', curlCommand, responsePath: 'choices[0].message.content' } }).chatWithCurl(question, 'sys', pictures),
};
for (const [way, ask] of Object.entries(DIRECT)) {
  test(`${way}: an endpoint that takes one picture still answers`, async () => {
    requests = [];
    assert.equal(await ask(curl('openai/1', user('{{TEXT}}')), 'What is on it?', shots), 'I see 1');
    assert.deepEqual(requests.map((r) => r.status), [400, 200]);
    assert.equal(requests[1].pictures[0], requests[0].pictures[0], 'the first screenshot, as before');
    for (const n of [1, 2]) {
      requests = [];
      const outcome = await Promise.resolve(ask(curl('openai/0', user('{{TEXT}}')), 'What is on it?', shots.slice(0, n))).catch((e) => `Error: ${e.message}`);
      assert.match(outcome, /Error: .*400/, 'refused for good: said, not hidden');
      assert.equal(requests.length, n, 'asked again once at most');
    }
  });
}

for (const [way, ask] of Object.entries(WAYS)) {
  for (const [name, template] of Object.entries(TEMPLATES)) {
    test(`${way}, ${name}: no picture, one, three`, async () => {
      for (const n of [0, 1, 3]) {
        requests = [];
        assert.equal(await ask(template(), 'What is on it?', shots.slice(0, n)), `I see ${n}`, requests.at(-1)?.why);
        assert.equal(requests.length, 1);
        assert.equal(new Set(requests[0].pictures).size, n, 'each screenshot once');
        assert.ok(JSON.stringify(requests[0].body).includes('What is on it?'));
      }
    });
  }

  test(`${way}: an endpoint that takes one picture still answers`, async () => {
    requests = [];
    assert.equal(await ask(curl('openai/1', user('{{TEXT}}')), 'What is on it?', shots), 'I see 1');
    assert.deepEqual(requests.map((r) => r.status), [400, 200]);
    assert.equal(requests[1].pictures[0], requests[0].pictures[0], 'the first screenshot, as before');
    requests = [];
    await assert.rejects(async () => ask(curl('openai/0', user('{{TEXT}}')), 'What is on it?', shots), /HTTP 400/);
    assert.equal(requests.length, 2, 'asked again once, not for ever');
  });

  test(`${way}: Ollama's lines and Anthropic's events are read, not shown`, async () => {
    const lines = (...objects) => objects.map((o) => JSON.stringify(o)).join('\n') + '\n';
    const events = (...objects) => objects.map((o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`).join('');
    try {
      if (way === 'streamed') {
        reply = lines({ model: 'm', message: { role: 'assistant', content: 'Use a ' }, done: false }, { model: 'm', message: { role: 'assistant', content: 'heap.' }, done: false }, { model: 'm', message: { role: 'assistant', content: '' }, done: true, eval_count: 3 });
        assert.equal(await ask(TEMPLATES['OpenAI, the text alone'](), 'q', []), 'Use a heap.');
        reply = events({ type: 'message_start', message: { id: 'x', content: [] } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'ping' },
          { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Hm.' } }, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Use a ' } },
          { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'heap.' } }, { type: 'content_block_stop', index: 1 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }, { type: 'message_stop' });
        assert.equal(await ask(TEMPLATES['OpenAI, the text alone'](), 'q', []), 'Use a heap.');
      }
      reply = JSON.stringify({ type: 'message', content: [{ type: 'thinking', thinking: 'Hm.' }, { type: 'text', text: 'Use a ' }, { type: 'text', text: 'heap.' }] });
      assert.equal(await ask(TEMPLATES['OpenAI, the text alone'](), 'q', []), 'Use a heap.');
    } finally { reply = undefined; }
  });
}

test('an answer that says it is finished is whole, whatever the connection does then', async () => {
  const frames = ['Use a ', 'heap.'].map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('');
  const ask = async () => { let text = ''; for await (const piece of helper(TEMPLATES['OpenAI, the text alone']()).streamWithCustom('q', '', [], 'sys')) text += piece; return text; };
  try {
    for (const done of ['data: [DONE]\n\n', 'data:[DONE]']) {
      reply = (res) => { res.write(frames + done); setTimeout(() => res.destroy(), 60); };
      assert.equal(await ask(), 'Use a heap.', 'the connection breaks');
      const start = performance.now();
      reply = (res) => { res.write(frames + done); };
      assert.equal(await ask(), 'Use a heap.', 'the connection stays open');
      assert.ok(performance.now() - start < 5000);
    }
    reply = (res) => { res.write(frames); setTimeout(() => res.destroy(), 60); };
    await assert.rejects(ask, 'without that word a broken connection still is one');
  } finally { reply = undefined; }
});

test('a question that mentions a placeholder is sent as it was typed', () => {
  const { data } = applyCurlVariables({ data: { q: '{{TEXT}} | {{CONTEXT}}', image: '{{IMAGE_BASE64}}' } }, { TEXT: 'What do {{CONTEXT}} and {{IMAGE_BASE64}} do?', CONTEXT: 'the notes' }, [{ base64: 'QUJD', mimeType: 'image/jpeg' }]);
  assert.deepEqual(data, { q: 'What do {{CONTEXT}} and {{IMAGE_BASE64}} do? | the notes', image: 'QUJD' });
});

test('a picture field that is not in a list stays, empty without a picture', () => {
  const data = (pictures) => applyCurlVariables({ data: { prompt: '{{TEXT}}', image: '{{IMAGE_BASE64}}', messages: [{ role: 'user', content: '{{TEXT}}', image: '{{IMAGE_BASE64}}' }] } }, { TEXT: 'q' }, pictures).data;
  assert.deepEqual(data([]), { prompt: 'q', image: '', messages: [{ role: 'user', content: 'q', image: '' }] });
  assert.deepEqual(data([{ base64: 'A', mimeType: 'image/jpeg' }, { base64: 'B', mimeType: 'image/jpeg' }]), { prompt: 'q', image: 'A', messages: [{ role: 'user', content: 'q', image: 'A' }] });
});
