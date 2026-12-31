// electron/services/__tests__/SetupDescribeAi2026_12_26.test.mjs
//
// LLMHelper.describeSetup: the AI and fast model the setup report names. Run on
// the built class with a stand-in for `this`, and a local server for Ollama's two lists.
//
// Run: node scripts/build-electron.js first (dist-electron).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { aiProps } from '../telemetry/setupCore.mjs'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const { LLMHelper } = require(path.join(ROOT, 'dist-electron/electron/LLMHelper.js'))
const describe = (over) => LLMHelper.prototype.describeSetup.call({
  getDirectAssistSelection() { throw new Error('none') }, classifyCloudModel: () => null, fastModelId: null, ollamaUrl: 'http://127.0.0.1:1', ...over,
})

test('no AI picked: nothing is named, and the report says none', async () => {
  const d = await describe({})
  assert.deepEqual(d, {})
  assert.equal(aiProps(d).provider, 'none')
})

test('a cloud AI and its fast model; a fast model of an AI the user runs is custom', async () => {
  const d = await describe({ getDirectAssistSelection: () => ({ provider: 'gemini', model: 'gemini-3.8-flash' }), fastModelId: 'openai/gpt-oss-120b', classifyCloudModel: () => ({ provider: 'groq', model: 'openai/gpt-oss-120b' }) })
  assert.deepEqual(d, { provider: 'gemini', model: 'gemini-3.8-flash', fastProvider: 'groq', fastModel: 'openai/gpt-oss-120b' })
  const own = aiProps(await describe({ fastModelId: 'johns-endpoint' }))
  assert.deepEqual([own.fast_provider, own.fast_model], ['custom', 'custom'])
})

test('Ollama: only the row of the model in use, and no other model is named; a server that is off changes nothing', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [{ name: 'johns-secret:latest', size: 9, size_vram: 9 }, { name: 'llama3.1:latest', size: 6_654_289_920, size_vram: 2_329_001_472, context_length: 8192 }] }))
    assert.equal(req.url, '/api/tags')
    res.end(JSON.stringify({ models: [{ name: 'johns-secret:latest', size: 1 }, { name: 'llama3.1:latest', size: 4_920_753_328, details: { parameter_size: '8.0B', quantization_level: 'Q4_K_M' } }] }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const over = { getDirectAssistSelection: () => ({ provider: 'ollama', model: 'llama3.1' }) }
  try {
    const p = aiProps(await describe({ ...over, ollamaUrl: `http://127.0.0.1:${server.address().port}` }))
    assert.deepEqual([p.model, p.ollama_size_mb, p.ollama_params, p.ollama_precision], ['llama3.1', 4693, '8.0B', 'Q4_K_M'])
    assert.deepEqual([p.ollama_loaded_mb, p.ollama_gpu_pct, p.ollama_context_tokens, p.ollama_elsewhere], [6346, 35, 8192, undefined])
    assert.ok(!JSON.stringify(p).includes('johns'))
  } finally { server.close() }
  assert.deepEqual(aiProps(await describe(over)), { provider: 'ollama', model: 'llama3.1', keys_saved: [] })
})
