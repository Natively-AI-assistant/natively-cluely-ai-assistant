// Every speech-to-text key save must rebuild the live speech providers.
//
// A provider keeps the key it was built with (createSTTProvider in main.ts
// reads it once). set-groq-stt-api-key and set-openai-stt-api-key saved the key
// and only told the windows, so a user who picked Groq or OpenAI speech first
// and pasted the key afterwards kept the "no key" placeholder provider: no
// transcript until a restart. Every other speech key handler rebuilds. This
// pins the whole family, so a new provider cannot repeat the gap. No platform
// branch: the handlers are the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ipc = fs.readFileSync(path.join(ROOT, 'electron/ipcHandlers.ts'), 'utf8');
const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');

// Credential getters createSTTProvider reads, and the handler that saves each.
const KEY_HANDLERS = {
  getDeepgramApiKey: 'set-deepgram-api-key',
  getSonioxApiKey: 'set-soniox-api-key',
  getQwenAsrApiKey: 'set-qwen-asr-api-key',
  getElevenLabsApiKey: 'set-elevenlabs-api-key',
  getOpenAiSttApiKey: 'set-openai-stt-api-key',
  getGroqSttApiKey: 'set-groq-stt-api-key',
  getAzureApiKey: 'set-azure-api-key',
  getIbmWatsonApiKey: 'set-ibmwatson-api-key',
  getNvidiaNimApiKey: 'set-nvidia-nim-api-key',
};

function handlerBody(channel) {
  const start = ipc.indexOf(`safeHandle('${channel}'`);
  assert.ok(start >= 0, `${channel} handler exists`);
  const next = ipc.indexOf('safeHandle(', start + 10);
  return ipc.slice(start, next < 0 ? undefined : next);
}

test('every speech key createSTTProvider reads has a save handler listed here', () => {
  const start = main.indexOf('private createSTTProvider');
  const body = main.slice(start, main.indexOf('\n  }\n', start));
  const read = new Set([...body.matchAll(/getInstance\(\)\.(get[A-Za-z]+ApiKey)\(\)/g)].map((m) => m[1]));
  for (const getter of read) {
    if (getter === 'getNativelyApiKey') continue; // covered by SttRebuildOnKeyChange2026_12_15
    assert.ok(KEY_HANDLERS[getter], `${getter} is read when building speech; add its save handler to this test`);
  }
});

for (const [getter, channel] of Object.entries(KEY_HANDLERS)) {
  test(`${channel} rebuilds the live speech providers`, () => {
    const body = handlerBody(channel);
    assert.match(body, /await appState\.reconfigureSttProvider\(\)/, `${channel} (${getter}) must rebuild speech`);
  });
}
