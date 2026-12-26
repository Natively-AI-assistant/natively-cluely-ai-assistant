// Meeting notes from an own AI (2026-12-27, found on a real Windows PC with a server of its own).
//
// Settings asks for a cURL command with {{TEXT}} and nothing more. The streamed path fills {{TEXT}} with the question
// and its context only, so for the notes it sent a bare transcript: not one word of what to write. The model answered
// with prose, the notes could not be read, and the meeting ended as "failed" with an empty page.
//
// A real LLMHelper and a real HTTP server on this computer; nothing here branches on the platform.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'own-ai-notes-'));
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { getAppPath: () => userData, getPath: () => userData, getVersion: () => '0.0.0-test', isPackaged: false, isReady: () => false, on() {} }, ipcMain: { handle() {}, on() {} } };
  return load.call(this, request, ...rest);
};
const { LLMHelper } = await import('../../../dist-electron/electron/LLMHelper.js');

const asked = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    asked.push(JSON.parse(body));
    res.setHeader('content-type', 'text/event-stream');
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"overview":"ok"}' } }] })}\n\ndata: [DONE]\n\n`);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
after(() => { server.close(); fs.rmSync(userData, { recursive: true, force: true }); });

const INSTRUCTIONS = 'Write the notes as JSON with "overview" and "keyPoints".';
const TRANSCRIPT = '[0s] Speaker 1: The launch moves to the 18th of "March".';

async function notesWith(messages) {
  asked.length = 0;
  const helper = new LLMHelper();
  helper.customProvider = {
    id: 'own1', name: 'Own server', responsePath: 'choices[0].message.content',
    curlCommand: `curl http://127.0.0.1:${server.address().port}/v1/chat/completions -H "Content-Type: application/json" -d '${JSON.stringify({ model: 'm', stream: true, messages })}'`,
  };
  const text = await helper.generateMeetingSummary(INSTRUCTIONS, TRANSCRIPT);
  assert.match(text, /overview/);
  assert.equal(asked.length, 1);
  return asked[0].messages;
}
const times = (messages, text) => JSON.stringify(messages).split(JSON.stringify(text).slice(1, -1)).length - 1;

test('a command with only {{TEXT}} gets the instructions for the notes, before the transcript', async () => {
  const messages = await notesWith([{ role: 'user', content: '{{TEXT}}' }]);
  assert.equal(times(messages, INSTRUCTIONS), 1);
  assert.equal(times(messages, TRANSCRIPT), 1);
  assert.ok(messages[0].content.indexOf(INSTRUCTIONS) < messages[0].content.indexOf(TRANSCRIPT));
});

test('a command with its own place for the instructions gets them there, and only once', async () => {
  const messages = await notesWith([{ role: 'system', content: '{{ SYSTEM_PROMPT }}' }, { role: 'user', content: '{{TEXT}}' }]);
  assert.equal(times(messages, INSTRUCTIONS), 1);
  assert.ok(messages[0].content.includes(INSTRUCTIONS));
  assert.ok(!messages[1].content.includes(INSTRUCTIONS));
});
