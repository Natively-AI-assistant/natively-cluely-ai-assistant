// Which new connections of a speech-to-text class are drops (2026-12-17, ruling AR17):
// `stt_reconnect` is for a connection that was lost. One the app or the provider opened
// again on purpose (another language, "Answer Now" with NVIDIA NIM, a limit of the
// provider's) or after the provider closed a silent one is not, and only the class knows
// which it is (electron/audio/sttReopen.ts).
//
// The real classes run here, bundled from source, on a fake `ws`, a fake Deepgram SDK and
// a fake gRPC stream: no network, no key, no audio device. What they say goes to the real
// recorder through the lines main.ts has for it. No class here has a platform branch, so
// one run is the same code on macOS and Windows.
import './_noNetwork.mjs';   // nothing here leaves the computer
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { build } from 'esbuild'
import ts from 'typescript'
import { createMeetingAudioRecorder } from '../meetingAudioCore.mjs'
import { classifySttError } from '../sttErrorClassifier.mjs'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

// ── The classes, on a network made here ──────────────────────────────────────

const FAKES = {
  ws: `
    const { EventEmitter } = require('node:events');
    class WebSocket extends EventEmitter {
      constructor(url) { super(); this.url = url; this.readyState = 0; this.sent = []; globalThis.__sttSockets.push(this); }
      send(x) { this.sent.push(x); }
      ping() {}
      // As a real one: the close comes back a moment later, when the class may already have the next one.
      close(code) { this.readyState = 2; setTimeout(() => { this.readyState = 3; this.emit('close', code ?? 1005, Buffer.alloc(0)); }, 5); }
      terminate() { this.readyState = 3; this.emit('close', 1006, Buffer.alloc(0)); }
    }
    Object.assign(WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    module.exports = WebSocket; module.exports.default = WebSocket; module.exports.WebSocket = WebSocket;`,
  '@deepgram/sdk': `
    const { EventEmitter } = require('node:events');
    const live = () => { const l = new EventEmitter(); return Object.assign(l, { send() {}, keepAlive() {}, finalize() {}, requestClose() { setTimeout(() => l.emit('close', { code: 1000 }), 5); } }); };
    exports.LiveTranscriptionEvents = { Open: 'open', Close: 'close', Error: 'error', Transcript: 'Results', UtteranceEnd: 'UtteranceEnd' };
    exports.createClient = () => ({ listen: { live: () => { if (globalThis.__deepgramRefuses) throw new Error('no socket'); const l = live(); globalThis.__sttSockets.push(l); return l; } } });`,
  electron: "exports.app = { isPackaged: false, getPath: () => '.', getAppPath: () => '.', getVersion: () => '0', isReady: () => false, on() {} };",
}
const classes = await (async () => {
  const names = ['NvidiaNimStreamingSTT', 'ElevenLabsStreamingSTT', 'SonioxStreamingSTT', 'NativelyProSTT', 'DeepgramStreamingSTT', 'OpenAIStreamingSTT', 'QwenRealtimeSTT']
  const out = await build({
    stdin: { contents: names.map((n) => `export { ${n} } from './${n}';`).join('\n'), resolveDir: path.join(ROOT, 'electron/audio'), loader: 'ts' },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', packages: 'external',
    plugins: [{ name: 'fakes', setup(b) {
      b.onResolve({ filter: /^(ws|@deepgram\/sdk|electron)$/ }, (a) => ({ path: a.path, namespace: 'fake' }))
      b.onLoad({ filter: /.*/, namespace: 'fake' }, (a) => ({ contents: FAKES[a.path], loader: 'js' }))
    } }],
  })
  const dir = path.join(ROOT, 'node_modules/.cache/natively-tests')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(fs.mkdtempSync(path.join(dir, 'reopen-')), 'bundle.cjs')
  fs.writeFileSync(file, out.outputFiles[0].text)
  try { return require(file) } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }) }
})()

const json = (s, message) => s.emit('message', Buffer.from(JSON.stringify(message)))
const opens = (s) => { s.readyState = 1; s.emit('open') }
/** The socket is closed from the other side. */
const closes = (s, code, reason = '') => { s.readyState = 3; s.emit('close', code, Buffer.from(reason)) }

/** Each class, and what its provider sends until it is ready for audio. */
const PROVIDERS = {
  elevenlabs: { make: () => new classes.ElevenLabsStreamingSTT('k'), ready: (s) => { opens(s); json(s, { message_type: 'session_started', config: {} }) } },
  soniox: { make: () => new classes.SonioxStreamingSTT('k'), ready: opens },
  natively: { make: () => new classes.NativelyProSTT('k', 'mic', { flags: { isRelayEnabled: () => false } }), ready: (s) => { opens(s); json(s, { status: 'connected', provider: 'soniox' }) } },
  deepgram: { make: () => new classes.DeepgramStreamingSTT('k'), ready: (s) => s.emit('open') },
  openai: { make: () => new classes.OpenAIStreamingSTT('k', undefined, 'gpt-live-transcribe'), ready: (s) => { opens(s); json(s, { type: 'session.created' }) } },
  qwen: { make: () => new classes.QwenRealtimeSTT('k'), ready: (s) => { opens(s); json(s, { type: 'session.created' }); json(s, { type: 'session.updated' }) } },
  nvidia_nim: {
    make: () => new classes.NvidiaNimStreamingSTT('k', 'nemotron-asr-streaming', () => {
      const s = Object.assign(new EventEmitter(), { write() {}, end() { setTimeout(() => s.emit('end'), 5) } })
      globalThis.__sttSockets.push(s)
      return s
    }),
    ready: (s) => s.emit('data', { results: [{ isFinal: false, alternatives: [{ transcript: 'and' }] }] }),
  },
}

// ── main.ts's own lines between a class and the recorder ─────────────────────

const MAIN = ts.createSourceFile('main.ts', fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
function statement(test) {
  const found = []
  const walk = (n) => { if (ts.isStatement(n) && test(n)) found.push(n); ts.forEachChild(n, walk) }
  walk(MAIN)
  return ts.transpileModule(found.at(-1).getText(), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
}
const onConnected = new Function('stt', 'gapSource', statement((n) => ts.isExpressionStatement(n) && n.getText().startsWith("stt.on('connected'") && n.getText().includes('meetingAudio.sttConnected')))
const onRetry = new Function('verdict', 'err', 'gapSource', statement((n) => ts.isIfStatement(n) && n.thenStatement.getText().startsWith('this.meetingAudio.sttRetry')))

/** A meeting whose microphone channel is transcribed by the real class. Time stands still unless `wait` moves it. */
function meeting(t, provider) {
  const quiet = () => {}
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, quiet)
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-12-17T09:00:00Z') })
  const sockets = globalThis.__sttSockets = []
  const events = []
  const recorder = createMeetingAudioRecorder({
    platform: 'darwin', emit: (name, properties) => events.push({ name, ...properties }), fallback: { mic: null, system: null },
    ownSpeechServer: () => false, countDevices: async () => ({ inputs: 1, outputs: 1 }), now: Date.now, defer: (fn) => fn(), setTimer: setTimeout, clearTimer: clearTimeout,
  })
  const { make, ready } = PROVIDERS[provider]
  const stt = make()
  // As main.ts wraps them: the class's own stop() and start() go through these too.
  const [stop, start] = [stt.stop.bind(stt), stt.start.bind(stt)]
  stt.stop = () => { recorder.sttStopped('mic'); return stop() }
  stt.start = () => { recorder.sttStarted('mic'); return start() }
  onConnected.call({ meetingAudio: recorder }, stt, 'mic')
  stt.on('error', (err) => onRetry.call({ meetingAudio: recorder }, classifySttError(err), err, 'mic'))
  recorder.sttBuilt('mic', provider, { streaming: true })
  recorder.begin({})
  const h = {
    stt, sockets, recorder,
    get socket() { return sockets.at(-1) },
    // In steps: one long tick sets the clock to its end first and skips what a timer starts.
    wait: (ms) => { for (let left = ms; left > 0; left -= 250) t.mock.timers.tick(Math.min(250, left)) },
    speak: () => stt.write(Buffer.alloc(1920, 7)),
    ready: () => ready(sockets.at(-1)),
    /** The next connection, which must be a new one, gets ready. */
    again: () => { assert.equal(sockets.length, h.seen + 1, 'one new connection'); h.seen++; h.wait(10); h.ready() },
    seen: 1,
    drops: () => events.filter((e) => e.name === 'stt_reconnect').map((e) => e.reason),
    connected: () => events.filter((e) => e.name === 'stt_connected').length,
    events,
  }
  stt.start()
  return h
}
/** The class opens a connection, then `what` happens to it: the drops that were told. */
function after(t, provider, what) {
  const h = meeting(t, provider)
  h.ready()
  assert.deepEqual([h.drops(), h.connected()], [[], 1], 'the first connection')
  h.wait(15_000)
  what(h)
  h.stt.stop()
  return h
}
/** One that is not a drop says nothing at all: the channel was connected all along. */
const notADrop = (t, provider, what) => { const h = after(t, provider, what); assert.deepEqual([h.drops(), h.connected()], [[], 1]); return h }
/** One drop, with its reason, and one return. */
const aDrop = (t, provider, reason, what) => { const h = after(t, provider, what); assert.deepEqual([h.drops(), h.connected()], [[reason], 2]); return h }
const reset = () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })

describe('NVIDIA NIM', () => {
  test('12 times "Answer Now": 12 new streams and not one drop', (t) => {
    const h = notADrop(t, 'nvidia_nim', (h) => { for (let i = 0; i < 12; i++) { h.stt.finalize(); h.again(); h.wait(20_000) } })
    assert.equal(h.sockets.length, 13)
  })
  test('presses faster than the stream answers', (t) => {
    notADrop(t, 'nvidia_nim', (h) => { h.stt.finalize(); h.stt.finalize(); h.ready() })
  })
  test('a stream that breaks', (t) => {
    aDrop(t, 'nvidia_nim', 'network', (h) => { h.socket.emit('error', Object.assign(new Error('14 UNAVAILABLE: read ECONNRESET'), { code: 14 })); h.wait(1000); h.again() })
  })
  test('a write that fails', (t) => {
    aDrop(t, 'nvidia_nim', 'closed', (h) => { h.socket.write = () => { throw new Error('write after end') }; h.speak(); h.wait(1000); h.again() })
  })
  test('a stream that ends without a word: the class cannot tell an idle end from another', (t) => {
    aDrop(t, 'nvidia_nim', 'unknown', (h) => { h.socket.emit('end'); h.wait(1000); h.again() })
  })
  test('a real drop after "Answer Now", before the new stream answered, is still one', (t) => {
    aDrop(t, 'nvidia_nim', 'unknown', (h) => { h.stt.finalize(); h.socket.emit('end'); h.wait(1000); h.seen++; h.again() })
  })
})

describe('ElevenLabs', () => {
  test('an idle close, its own time limit and another language are not drops', (t) => {
    notADrop(t, 'elevenlabs', (h) => {
      json(h.socket, { message_type: 'insufficient_audio_activity', error: 'no audio' })
      closes(h.socket, 1000)
      h.wait(60_000)
      h.speak()
      h.again()
      h.wait(15_000)
      json(h.socket, { message_type: 'session_time_limit_exceeded', error: 'too long' })
      closes(h.socket, 1000)
      h.speak()
      h.again()
      h.stt.setRecognitionLanguage('french')
      h.again()
    })
  })
  test('cut off', (t) => {
    aDrop(t, 'elevenlabs', 'closed', (h) => { closes(h.socket, 1006); h.wait(1000); h.again() })
  })
  test('an error and the close that follows it are one drop', (t) => {
    aDrop(t, 'elevenlabs', 'network', (h) => { h.socket.emit('error', reset()); closes(h.socket, 1006); h.wait(1000); h.again() })
  })
  test('a normal close without a word', (t) => {
    aDrop(t, 'elevenlabs', 'unknown', (h) => { closes(h.socket, 1000); h.speak(); h.again() })
  })
})

describe('Soniox', () => {
  test('its idle timeout (408), a session it finished and another language are not drops', (t) => {
    notADrop(t, 'soniox', (h) => {
      json(h.socket, { error_code: 408, error_message: 'Request timeout' })
      closes(h.socket, 1000)
      h.wait(60_000)
      h.speak()
      h.again()
      json(h.socket, { tokens: [{ text: 'and', is_final: true }], finished: true })
      h.speak()
      h.again()
      h.stt.setRecognitionLanguage('french')
      h.wait(250)
      h.again()
    })
  })
  test('cut off', (t) => {
    aDrop(t, 'soniox', 'closed', (h) => { closes(h.socket, 1006); h.wait(1000); h.again() })
  })
  test('too many requests', (t) => {
    aDrop(t, 'soniox', 'rate_limit', (h) => { json(h.socket, { error_code: 429, error_message: 'slow down' }); closes(h.socket, 1000); h.wait(1000); h.again() })
  })
  test('a language change while it was cut off does not hide the drop', (t) => {
    aDrop(t, 'soniox', 'closed', (h) => { closes(h.socket, 1006); h.stt.setRecognitionLanguage('french'); h.wait(250); h.again() })
  })
})

describe('Natively', () => {
  test('another language, another rate and voice labels are not drops', (t) => {
    notADrop(t, 'natively', (h) => {
      for (const change of [() => h.stt.setRecognitionLanguage('french'), () => h.stt.setSampleRate(48000), () => h.stt.setDiarization(true)]) {
        change()
        h.wait(250)
        h.again()
        h.wait(15_000)
      }
    })
  })
  test('our server restarts, the relay ends a long session, ten minutes without audio: said in the close frame', (t) => {
    notADrop(t, 'natively', (h) => {
      for (const [code, reason] of [[1001, 'server_restart'], [1008, 'max_session_duration'], [1000, 'no_audio_input_abandoned']]) {
        closes(h.socket, code, reason)
        h.wait(3000)
        h.again()
        h.wait(15_000)
      }
    })
  })
  test('cut off', (t) => {
    aDrop(t, 'natively', 'closed', (h) => { closes(h.socket, 1006); h.wait(3000); h.again() })
  })
  // For the recovery of what was being said: the server ending a connection by itself, for
  // whatever reason, leaves a sentence behind, and so does the class when it replaces it (2026-12-25).
  test('a connection that ended by itself, and one replaced for another language: both say that something was cut', (t) => {
    const heard = []
    const h = after(t, 'natively', (h) => {
      h.stt.on('connected', (about) => heard.push([about.reopen, about.cut]))
      for (const end of [() => closes(h.socket, 1001, 'server_restart'), () => closes(h.socket, 1008, 'max_session_duration'), () => closes(h.socket, 1006), () => h.stt.setRecognitionLanguage('french')]) {
        end()
        h.wait(3000)
        h.again()
        h.wait(15_000)
      }
    })
    assert.deepEqual(heard, [['planned', true], ['planned', true], ['closed', true], ['planned', true]])
    assert.equal(h.sockets.length, 5)
  })
  test('main.ts hands both to the recovery', () => {
    const line = statement((n) => ts.isExpressionStatement(n) && n.getText().startsWith("stt.on('connected'") && n.getText().includes('sttGap.onConnected'))
    const stt = new EventEmitter(), asked = []
    new Function('stt', 'gapSource', 'failover', line).call({ sttGap: { onConnected: (...a) => asked.push(a) } }, stt, 'system', { active: false })
    stt.emit('connected', { reopen: 'planned', cut: true })
    stt.emit('connected', {})
    assert.deepEqual(asked, [['system', 'planned', true], ['system', undefined, undefined]])
  })
  // The server says 'connected' on the same socket each time it opens its own provider again:
  // ElevenLabs after two quiet minutes, or another provider when one gives up.
  const ready = (h, provider) => json(h.socket, { status: 'connected', provider, finish: true })
  test('12 times "connected" on one socket: one connection and no drop, and everybody else still gets every one', (t) => {
    const heard = []
    const h = notADrop(t, 'natively', (h) => {
      h.stt.on('connected', (about) => heard.push(about))
      for (let i = 0; i < 12; i++) { ready(h, 'elevenlabs'); h.wait(120_000 / 12) }
    })
    assert.equal(h.sockets.length, 1)
    assert.equal(heard.length, 12)
    for (const about of heard) assert.deepEqual([about.provider, about.channel], ['elevenlabs', 'mic'])
  })
  test('after them a real drop is one drop, and the new socket may say it again too', (t) => {
    aDrop(t, 'natively', 'closed', (h) => {
      for (let i = 0; i < 12; i++) ready(h, 'elevenlabs')
      closes(h.socket, 1006)
      h.wait(3000)
      h.again()
      for (let i = 0; i < 12; i++) ready(h, 'elevenlabs')
    })
  })
  test('the server goes over to another provider: no drop', (t) => {
    const h = notADrop(t, 'natively', (h) => {
      json(h.socket, { status: 'provider_switched', from: 'soniox', to: 'deepgram', reason: 'x', has_replay: true })
      ready(h, 'deepgram')
      h.wait(15_000)
      ready(h, 'elevenlabs')
    })
    assert.equal(h.sockets.length, 1)
  })
  test('repeated ones use up none of the ten: 11 real drops are ten events', (t) => {
    const h = after(t, 'natively', (h) => {
      for (let i = 0; i < 11; i++) {
        for (let n = 0; n < 12; n++) ready(h, 'elevenlabs')
        h.wait(15_000)
        closes(h.socket, 1006)
        h.wait(3000)
        h.again()
      }
    })
    assert.equal(h.sockets.length, 12)
    assert.deepEqual([h.drops(), h.connected()], [Array(10).fill('closed'), 11])
  })
  test('a server restart after repeated ones is still no drop', (t) => {
    notADrop(t, 'natively', (h) => { ready(h, 'elevenlabs'); closes(h.socket, 1001, 'server_restart'); h.wait(3000); h.again(); ready(h, 'elevenlabs') })
  })
  test('a link that went dead is cut by the class itself', (t) => {
    aDrop(t, 'natively', 'closed', (h) => { h.wait(90_000); h.again() })
  })
  test('an error of the server and the close after it are one drop', (t) => {
    aDrop(t, 'natively', 'other', (h) => { json(h.socket, { error: 'all_stt_providers_down' }); closes(h.socket, 1005); h.wait(3000); h.again() })
  })
})

describe('Deepgram', () => {
  test('a rate that arrives with the first audio, before the first connection: connected once, with the time it took', (t) => {
    const h = meeting(t, 'deepgram')
    h.stt.setSampleRate(48000)
    h.wait(400)
    assert.equal(h.sockets.length, 2)
    h.ready()
    assert.deepEqual(h.events.map((e) => [e.name, e.ms]), [['stt_connected', 400]])
    h.stt.stop()
  })
  test('another language is not a drop', (t) => {
    notADrop(t, 'deepgram', (h) => { h.stt.setRecognitionLanguage('french'); h.again() })
  })
  test('cut off', (t) => {
    aDrop(t, 'deepgram', 'closed', (h) => { h.socket.emit('close', { code: 1011, reason: 'NET-0001' }); h.wait(1000); h.again() })
  })
  test('a new connection for another language that could not be made at first', (t) => {
    aDrop(t, 'deepgram', 'closed', (h) => {
      globalThis.__deepgramRefuses = true
      try { h.stt.setRecognitionLanguage('french') } finally { globalThis.__deepgramRefuses = false }
      h.wait(1000)
      h.again()
    })
  })
  test('a normal close without a word', (t) => {
    aDrop(t, 'deepgram', 'unknown', (h) => { h.socket.emit('close', { code: 1000 }); h.speak(); h.again() })
  })
})

describe('OpenAI', () => {
  test('another language, another key, a model this account has not, the 60 minute limit: not drops', (t) => {
    notADrop(t, 'openai', (h) => {
      h.stt.setRecognitionLanguage('french')
      h.again()
      h.stt.setApiKey('k2')
      h.again()
      json(h.socket, { type: 'error', error: { type: 'invalid_request_error', code: 'session_expired', message: 'Your session hit the maximum duration of 60 minutes.' } })
      closes(h.socket, 1001)
      h.wait(5000)
      h.again()
      json(h.socket, { type: 'error', error: { type: 'invalid_request_error', param: 'session.audio.input.transcription.model', message: 'model not found' } })
      h.again()
    })
  })
  test('an error that leaves the session open is not a drop', (t) => {
    const h = notADrop(t, 'openai', (h) => {
      json(h.socket, { type: 'session.updated' })
      json(h.socket, { type: 'error', error: { type: 'invalid_request_error', code: 'input_audio_buffer_commit_empty', message: 'buffer too small' } })
      h.wait(60_000)
    })
    assert.equal(h.sockets.length, 1)
  })
  test('an error and then a close is one drop', (t) => {
    aDrop(t, 'openai', 'closed', (h) => { json(h.socket, { type: 'session.updated' }); json(h.socket, { type: 'error', error: { type: 'server_error', message: 'sorry' } }); closes(h.socket, 1011); h.wait(5000); h.again() })
  })
  test('cut off', (t) => {
    aDrop(t, 'openai', 'closed', (h) => { closes(h.socket, 1006); h.wait(5000); h.again() })
  })
})

describe('Qwen', () => {
  test('an error that leaves the session open is not a drop', (t) => {
    const h = notADrop(t, 'qwen', (h) => { json(h.socket, { type: 'error', error: { code: 'invalid_value', message: 'no' } }); h.wait(60_000) })
    assert.equal(h.sockets.length, 1)
  })
  test('cut off', (t) => {
    aDrop(t, 'qwen', 'closed', (h) => { closes(h.socket, 1006); h.wait(1000); h.again() })
  })
  test('a normal close without a word', (t) => {
    aDrop(t, 'qwen', 'unknown', (h) => { closes(h.socket, 1000); h.wait(1000); h.again() })
  })
})

// The old connection is closed in the middle of a sentence and its last words never come: 58 to 79
// of 1,051 simulated words were lost with ten changes. NVIDIA and Qwen let the old one finish.
for (const [provider, cut] of [['natively', true], ['deepgram', true], ['elevenlabs', true], ['soniox', true], ['openai', true], ['nvidia_nim', undefined], ['qwen', undefined]]) {
  test(`${provider}, another language in the middle of a sentence: ${cut ? 'the recovery is told that something was cut' : 'the old connection still finishes it'}`, (t) => {
    const heard = []
    after(t, provider, (h) => {
      h.stt.on('connected', (about) => heard.push(about))
      h.speak()
      h.stt.setRecognitionLanguage('french')
      h.wait(3000)
      if (h.sockets.length > h.seen) h.again()
    })
    if (cut) assert.deepEqual(heard.map((about) => [about.reopen, about.cut]), [['planned', true]])
    else assert.ok(heard.every((about) => !about.cut), JSON.stringify(heard))
  })
}

test('every streaming class says why with "connected", and no class without a connection says it', () => {
  const dir = path.join(ROOT, 'electron/audio')
  const speech = fs.readdirSync(dir).filter((f) => /^\w+STT\.ts$/.test(f)).sort()
  const says = speech.filter((f) => /this\.emit\('connected', .*this\.reopen\.opened\(\)/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
  const silent = speech.filter((f) => !fs.readFileSync(path.join(dir, f), 'utf8').includes("this.emit('connected'"))
  assert.deepEqual(says, ['DeepgramStreamingSTT.ts', 'ElevenLabsStreamingSTT.ts', 'NativelyProSTT.ts', 'NvidiaNimStreamingSTT.ts', 'OpenAIStreamingSTT.ts', 'QwenRealtimeSTT.ts', 'SonioxStreamingSTT.ts'])
  assert.deepEqual(silent, ['AppleSpeechSTT.ts', 'GoogleSTT.ts', 'LocalWhisperSTT.ts', 'MissingKeySTT.ts', 'RestSTT.ts'])
})
