// What every meeting says about its sound (2026-12-17, electron/audio/meetingAudioCore.mjs,
// meetingAudio.ts and their wiring in main.ts): how much arrived on each channel, how much of
// it was sound, what captured it, who transcribed it, and the events of a capture or a speech
// connection that fails, falls back or comes back.
//
// Both platforms are passed as an argument, so each branch runs on either machine. Senders are
// bundled from source with esbuild and send through the real TelemetryService and its catalogue,
// so no build is needed; nothing here opens a device.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { build } from 'esbuild'
import ts from 'typescript'
import { captureBackend, captureErrorFields, createMeetingAudioMeter, sttReconnectReason } from '../meetingAudioCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const PLATFORMS = ['darwin', 'win32']

async function bundle(contents) {
  const result = await build({
    stdin: { contents, resolveDir: path.join(ROOT, 'electron/audio'), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', external: ['electron'], write: false, logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
  })
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-audio-')), 'bundle.mjs')
  fs.writeFileSync(out, result.outputFiles[0].text)
  return import(pathToFileURL(out).href)
}
const app = await bundle(`
  export { createMeetingAudio } from './meetingAudio';
  export { telemetryService } from '../services/telemetry/TelemetryService';
  export { SttFailover } from './sttFailover';
  export { rendererCaptureFallbackReason, useRendererCaptureFallback } from './fallback/fallbackPolicy';
`)

// ── Sound made here ──────────────────────────────────────────────────────────

/** 16-bit mono PCM: a sine at `dbfs` (its RMS), or silence. */
function pcm(seconds, { rate = 16000, hz = 1000, dbfs = null, from = 0 } = {}) {
  const n = Math.round(seconds * rate)
  const b = Buffer.alloc(n * 2)
  if (dbfs === null) return b
  const amp = 32767 * 10 ** (dbfs / 20) * Math.SQRT2
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, (amp / 32767) * Math.sin((2 * Math.PI * hz * (i + from)) / rate))) * 32767), i * 2)
  return b
}
const TONE = { dbfs: -20 }
/** The same sound in pieces of `ms`, each a buffer of its own. */
const pieces = (b, ms, rate = 16000) => {
  const size = Math.round((rate * ms) / 1000) * 2
  return Array.from({ length: Math.ceil(b.length / size) }, (_, i) => Buffer.from(b.subarray(i * size, (i + 1) * size)))
}
const of = (meter, channel) => meter.summary().find((c) => c.channel === channel)

describe('the meter', () => {
  test('silence is captured and is not sound; a 1 kHz tone at -20 dBFS is', () => {
    const m = createMeetingAudioMeter()
    m.addPcm16('mic', pcm(2), 16000)
    m.addPcm16('system', pcm(2, TONE), 16000)
    assert.deepEqual(m.summary(), [
      { channel: 'mic', seconds_captured: 2, seconds_with_sound: 0, final_lines: 0 },
      { channel: 'system', seconds_captured: 2, seconds_with_sound: 2, loudest_dbfs: -20, final_lines: 0 },
    ])
  })

  test('the line between them is an RMS of 0.006 of full scale, about -44 dBFS', () => {
    const m = createMeetingAudioMeter()
    m.addPcm16('mic', pcm(1, { dbfs: -46 }), 16000)
    m.addPcm16('system', pcm(1, { dbfs: -43 }), 16000)
    assert.equal(of(m, 'mic').seconds_with_sound, 0)
    assert.equal(of(m, 'system').seconds_with_sound, 1)
  })

  test('final lines are counted per channel', () => {
    const m = createMeetingAudioMeter()
    for (const c of ['mic', 'system', 'system', 'nobody']) m.addFinalLine(c)
    assert.deepEqual(m.summary().map((c) => c.final_lines), [1, 2])
  })

  test('16 and 48 kHz (and the odd rates of a headset), chunks of 10, 20, 60 and 333 ms: the same seconds', () => {
    for (const rate of [8000, 16000, 24000, 44100, 48000]) {
      for (const ms of [10, 20, 60, 333]) {
        const m = createMeetingAudioMeter()
        const sound = Buffer.concat([pcm(3, { ...TONE, rate }), pcm(2, { rate })])
        for (const p of pieces(sound, ms, rate)) m.addPcm16('mic', p, rate)
        assert.deepEqual(of(m, 'mic'), { channel: 'mic', seconds_captured: 5, seconds_with_sound: 3, loudest_dbfs: -20, final_lines: 0 }, `${rate} Hz, ${ms} ms`)
      }
    }
  })

  test('an odd byte at the end of a chunk is left out, also from the chunks after it', () => {
    const m = createMeetingAudioMeter()
    // Quiet samples whose bytes read one off would be loud ones.
    const quiet = Buffer.alloc(3200)
    for (let i = 0; i < 1600; i++) quiet.writeInt16LE(100, i * 2)
    for (let i = 0; i < 10; i++) m.addPcm16('mic', Buffer.concat([quiet, Buffer.from([0x64])]), 16000)
    m.addPcm16('mic', Buffer.from([1]), 16000)
    assert.deepEqual(of(m, 'mic'), { channel: 'mic', seconds_captured: 1, seconds_with_sound: 0, loudest_dbfs: -50, final_lines: 0 })
  })

  test('a chunk that starts at an odd address reads the same', () => {
    const m = createMeetingAudioMeter()
    const tone = pcm(1, TONE)
    const odd = Buffer.alloc(tone.length + 1).subarray(1)
    tone.copy(odd)
    assert.equal(odd.byteOffset % 2, 1)
    m.addPcm16('mic', odd, 16000)
    assert.equal(of(m, 'mic').seconds_with_sound, 1)
  })

  test('a rate that changes inside a frame: each part counts at its own rate', () => {
    const m = createMeetingAudioMeter()
    m.addPcm16('system', pcm(1.05, { ...TONE, rate: 48000 }), 48000)
    m.addPcm16('system', pcm(1.05, TONE), 16000)
    assert.deepEqual(of(m, 'system'), { channel: 'system', seconds_captured: 2.1, seconds_with_sound: 2.1, loudest_dbfs: -20, final_lines: 0 })
  })

  test('the loudest tenth of a second: a tone, a quiet talker without a second of sound, and nothing for zeros', () => {
    for (const rate of [16000, 48000]) {
      const m = createMeetingAudioMeter()
      // As the capture sends a quiet talker: some speech, and zeros in between.
      const quiet = Buffer.concat([pcm(1, { rate }), pcm(2, { rate, dbfs: -47 }), pcm(1, { rate })])
      for (const p of pieces(quiet, 60, rate)) m.addPcm16('mic', p, rate)
      for (const p of pieces(pcm(30, { rate }), 20, rate)) m.addPcm16('system', p, rate)
      assert.deepEqual(m.summary(), [
        { channel: 'mic', seconds_captured: 4, seconds_with_sound: 0, loudest_dbfs: -47, final_lines: 0 },
        { channel: 'system', seconds_captured: 30, seconds_with_sound: 0, final_lines: 0 },
      ])
      m.addPcm16('mic', pcm(0.1, { ...TONE, rate }), rate)
      m.addPcm16('mic', pcm(5, { rate, dbfs: -47 }), rate)
      assert.equal(of(m, 'mic').loudest_dbfs, -20, 'the loudest, not the last')
    }
  })

  test('the loudest is the same at an odd address, with odd bytes and across a change of rate; a click is not it, and full scale is 0', () => {
    const level = (...chunks) => { const m = createMeetingAudioMeter(); for (const [b, rate] of chunks) m.addPcm16('mic', b, rate); return of(m, 'mic').loudest_dbfs }
    const tone = pcm(1, TONE)
    const odd = Buffer.alloc(tone.length + 1).subarray(1)
    tone.copy(odd)
    assert.equal(level([odd, 16000]), -20)
    assert.equal(level(...pieces(tone, 60).map((p) => [Buffer.concat([p, Buffer.from([0x7f])]), 16000])), -20)
    assert.equal(level([pcm(1.05, { ...TONE, rate: 48000 }), 48000], [pcm(1.05, { dbfs: -40 }), 16000]), -20)
    // 16 samples at full scale, then the audio ends or changes its rate: a hundredth of a frame, so -20 and not 0.
    const click = Buffer.alloc(32)
    for (let i = 0; i < 16; i++) click.writeInt16LE(32767, i * 2)
    assert.equal(level([click, 16000]), -20)
    assert.equal(level([click, 16000], [pcm(1), 48000]), -20)
    const full = Buffer.alloc(3200)
    for (let i = 0; i < 1600; i++) full.writeInt16LE(-32768, i * 2)
    assert.ok(Object.is(level([full, 16000]), 0))
    // The quietest there is: one sample of 1 in a tenth of a second.
    const least = Buffer.alloc(3200)
    least.writeInt16LE(1, 0)
    assert.equal(level([least, 16000]), -122)
  })

  test('it returns the sound a chunk completed, leaves the chunk alone, and reading the summary changes nothing', () => {
    const m = createMeetingAudioMeter()
    const chunk = pcm(0.25, TONE)
    const before = Buffer.from(chunk)
    assert.ok(Math.abs(m.addPcm16('mic', chunk, 16000) - 0.2) < 1e-9)
    assert.deepEqual(chunk, before)
    assert.deepEqual(m.summary(), m.summary())
    assert.ok(Math.abs(m.addPcm16('mic', chunk, 16000) - 0.3) < 1e-9)
    assert.equal(of(m, 'mic').seconds_with_sound, 0.5)
  })

  test('nothing it is given makes it throw', () => {
    const m = createMeetingAudioMeter()
    for (const buffer of [null, undefined, 'x', 5, {}, [], Buffer.alloc(0), { length: 10 }]) {
      for (const rate of [16000, 0, -1, NaN, Infinity, '16000', null, undefined]) assert.doesNotThrow(() => m.addPcm16('mic', buffer, rate))
    }
    assert.equal(m.addPcm16('nobody', pcm(1, TONE), 16000), 0)
    assert.deepEqual(m.summary().map((c) => [c.seconds_captured, 'loudest_dbfs' in c]), [[0, false], [0, false]])
    // A capture that has not said its rate yet: the one the app asks every capture for.
    m.addPcm16('mic', pcm(1, TONE), 0)
    assert.equal(of(m, 'mic').seconds_captured, 1)
  })
})

test('captureBackend: what is known for certain on each platform, and unknown for the rest', () => {
  const cases = [
    ['darwin', { channel: 'system', backend: 'coreaudio' }, 'core_audio_tap'],
    ['darwin', { channel: 'system', backend: 'sck' }, 'screencapturekit'],
    ['darwin', { channel: 'system', backend: '' }, 'unknown'],
    ['darwin', { channel: 'system', backend: 'wasapi' }, 'unknown'],
    ['darwin', { channel: 'system', backend: 'chromium-loopback' }, 'chromium_fallback'],
    ['darwin', { channel: 'mic' }, 'microphone'],
    ['darwin', { channel: 'mic', chromium: true }, 'chromium_fallback'],
    ['win32', { channel: 'system', backend: 'wasapi' }, 'wasapi_loopback'],
    // WASAPI is the only system-audio capture the Windows native module has (speaker/windows.rs).
    ['win32', { channel: 'system', backend: '' }, 'wasapi_loopback'],
    ['win32', { channel: 'system', backend: 'sck' }, 'unknown'],
    ['win32', { channel: 'system', chromium: true }, 'chromium_fallback'],
    ['win32', { channel: 'mic' }, 'microphone'],
    ['win32', { channel: 'mic', chromium: true }, 'chromium_fallback'],
    ['linux', { channel: 'mic' }, 'unknown'],
    ['linux', { channel: 'system', backend: 'coreaudio' }, 'unknown'],
    ['linux', { channel: 'system', chromium: true }, 'unknown'],
    ['darwin', {}, 'unknown'],
    ['win32', undefined, 'unknown'],
  ]
  for (const [platform, state, want] of cases) assert.equal(captureBackend(platform, state), want, `${platform} ${JSON.stringify(state)}`)
})

// ── No device name in an error (ruling AR15) ─────────────────────────────────

const NAME = "Ann Lee's AirPods"
const ENDPOINT = '{0.0.0.00000000}.{6f1c2b7a-1111-4222-8333-444455556666}'
describe('capture errors', () => {
  test('an error that names a device, or may: a fixed sentence and a code', () => {
    const cases = [
      [`Failed: Input device '${NAME}' not found. Available devices: ${NAME}, MacBook Pro Microphone`, 'input_device_not_found'],
      [`Failed: Failed to get default input config: ${NAME} is gone`, 'mic_config_failed'],
      [`Failed: supported_input_configs failed: ${NAME}`, 'mic_config_failed'],
      [`Failed to start stream: ${NAME}`, 'mic_start_failed'],
      [`[MicrophoneCapture] CPAL error: ${NAME} 0x88890004`, 'mic_stream_error', '0x88890004'],
      [`[SystemAudioCapture] FATAL: stream() failed: WASAPI init failed: no render device could be captured: Console device '${ENDPOINT}' not found; Communications device '${ENDPOINT}': The device is in use 0x8889000A`, 'output_device_failed'],
      [`[SystemAudioCapture] FATAL: stream() failed: WASAPI init failed: ${NAME} (0x80070005)`, 'wasapi_init_failed', '0x80070005'],
      [`[SystemAudioCapture] Capture stream stopped by the system: WASAPI loopback read failed 20 times in a row (device invalidated or endpoint changed): ${NAME}`, 'wasapi_read_failed'],
      [`[SystemAudioCapture] Capture stream stopped by the system: ScreenCaptureKit stopped the system-audio stream (com.apple.ScreenCaptureKit.SCStreamErrorDomain code -3815): ${NAME} went away`, 'sck_stopped', '-3815'],
      // macOS 13 can report the stop without an error (sck.rs, stop_reason).
      ['[SystemAudioCapture] Capture stream stopped by the system: ScreenCaptureKit stopped the system-audio stream (macOS gave no error)', 'sck_stopped'],
      [`[SystemAudioCapture] FATAL: All init attempts failed: ScreenCaptureKit access denied: Error { ${NAME} }`, 'sck_access_denied'],
      [`[SystemAudioCapture] FATAL: stream() failed: SCK start failed: Error { ${NAME} }`, 'sck_start_failed'],
      [`[SystemAudioCapture] FATAL: stream() failed: ScreenCaptureKit add_stream_output failed: ${NAME}`, 'sck_output_failed'],
      [`[AudioFallback] Microphone capture failed: NotReadableError: Could not start ${NAME}`, 'chromium_mic_failed', 'NotReadableError'],
      [`[AudioFallback] System audio capture failed: ${NAME}`, 'chromium_loopback_failed'],
      // 2026-12-28: a microphone that Windows or macOS did not open (4 installs of 3.3.3 said only "capture_error").
      [`Failed: A backend-specific error has occurred: ${NAME} is in use (0x8889000A)`, 'mic_open_failed', '0x8889000A'],
      [`Failed: A backend-specific error has occurred: ${NAME}`, 'mic_open_failed'],
      ['Failed: Failed to get default input config: The requested device is no longer available. For example, it has been unplugged.', 'mic_config_failed', 'device_gone'],
      [`something new about ${NAME}`, 'capture_error'],
      // A sentence of ours with more in it than we wrote.
      [`Native audio engine unavailable — the audio capture module failed to load. Reinstall the app (dev: npm run build:native). ${NAME}`, 'capture_error'],
      [`No input device found: ${NAME}`, 'capture_error'],
    ]
    for (const [message, code, detail] of cases) {
      const err = Object.assign(new Error(message), { code: 'GenericFailure' })
      const f = captureErrorFields(err)
      assert.equal(f.error_code, code, message)
      assert.equal(f.error_type, 'Error')
      assert.ok(f.error_message.endsWith(detail ? `(${code}, ${detail})` : `(${code})`), f.error_message)
      assert.ok(f.error_message.length <= 300)
      const json = JSON.stringify(f)
      for (const part of [NAME, 'Ann', 'Lee', 'AirPods', ENDPOINT, '6f1c2b7a', 'MacBook']) assert.ok(!json.includes(part), `${part} in ${json}`)
    }
  })

  test('a sentence that is wholly ours keeps its words, with a code', () => {
    for (const [message, code] of [
      ['Native audio engine unavailable — the audio capture module failed to load. Reinstall the app (dev: npm run build:native).', 'native_module_missing'],
      ['Failed: No input device found', 'no_input_device'],
      // 2026-12-29: 4 of the first 47 installs of 3.3.4 said only "capture_error" for this one.
      ['The microphone stopped delivering audio', 'mic_stopped_delivering'],
      ['Failed: The requested device is no longer available. For example, it has been unplugged.', 'mic_device_gone'],
      ['Failed: The requested stream configuration is not supported by the device.', 'mic_config_unsupported'],
      ['Failed: the audio backend failed while opening the microphone (device removed?)', 'mic_backend_failed'],
      ['Failed: Microphone exposes no supported format (need F32/I16/I32). Default was U8.', 'unsupported_format'],
      ['Capture already running', 'already_running'],
      ['[SystemAudioCapture] FATAL: stream() failed: WASAPI init failed: default render device unavailable (no console or communications default)', 'no_output_device'],
      ['[SystemAudioCapture] FATAL: stream() failed: WASAPI init timed out after 5s (no default render device, or device busy in exclusive mode)', 'wasapi_timeout'],
      ['[SystemAudioCapture] Capture stream stopped by the system: WASAPI audio session disconnected (DeviceRemoval)', 'wasapi_disconnected'],
      ['[SystemAudioCapture] Capture stream stopped by the system: ScreenCaptureKit system-audio stream was stopped from the macOS screen-sharing menu', 'sck_stopped_by_user'],
      ['[SystemAudioCapture] FATAL: All init attempts failed: ScreenCaptureKit content callback never fired (10s) — likely Screen Recording permission denied', 'sck_no_answer'],
      ['[AudioFallback] System audio capture failed: Error: no system audio track was granted', 'chromium_no_track'],
      ['[AudioFallback] Microphone capture failed: mic capture did not start within 15 s', 'chromium_timeout'],
      ['The microphone did not open within 15 s', 'mic_open_timeout'],
    ]) {
      const f = captureErrorFields(new Error(message))
      assert.equal(f.error_code, code, message)
      assert.ok(f.error_message.length > 10 && !/^Audio capture failed/.test(f.error_message), f.error_message)
    }
    assert.match(captureErrorFields(new Error('Failed: No input device found')).error_message, /No input device found/)
  })

  test('the texts are the ones the code has: a reworded one falls to the fixed sentence, and this says so', () => {
    const rust = ['lib.rs', 'microphone.rs', 'speaker/sck.rs', 'speaker/windows.rs'].map((f) => read(`native-module/src/${f}`)).join('\n')
    for (const text of ["Input device '{}' not found. Available devices: {}", 'No input device found', 'Failed to get default input config: ', 'supported_input_configs failed: ', 'Failed to start stream: ', 'Microphone exposes no supported format (need F32/I16/I32). Default was {:?}.',
      '[MicrophoneCapture] CPAL error: ', 'no render device could be captured: ', 'WASAPI init failed: ', 'WASAPI init timed out after 5s (no default render device, or device busy in exclusive mode)', 'WASAPI loopback read failed ', 'WASAPI audio session disconnected ({:?})',
      'default render device unavailable (no console or communications default)', 'ScreenCaptureKit stopped the system-audio stream ({} code {}): {}', 'ScreenCaptureKit access denied: ', 'SCK start failed: ', 'ScreenCaptureKit add_stream_output failed: ', 'ScreenCaptureKit system-audio stream was stopped from the macOS screen-sharing menu',
      'ScreenCaptureKit content callback never fired (10s) — likely Screen Recording permission denied', '[SystemAudioCapture] Capture stream stopped by the system: ', '[SystemAudioCapture] FATAL: stream() failed: ', '[SystemAudioCapture] FATAL: All init attempts failed: ', 'Capture already running']) assert.ok(rust.includes(text), text)
    const cpal = read('native-module/vendor/cpal/src/error.rs')
    for (const text of ['A backend-specific error has occurred: {}', 'The requested device is no longer available. For example, it has been unplugged.', 'The requested stream type is not supported by the device.', 'The requested stream configuration is not supported by the device.']) assert.ok(cpal.includes(text), text)
    assert.ok(rust.includes('the audio backend failed while opening the microphone (device removed?)'))
    assert.ok(read('electron/audio/MicrophoneCapture.ts').includes('`The microphone did not open within ${OPEN_LIMIT_MS / 1000} s`'))
    for (const f of ['SystemAudioCapture.ts', 'MicrophoneCapture.ts']) assert.ok(read(`electron/audio/${f}`).includes('Native audio engine unavailable — the audio capture module failed to load. Reinstall the app (dev: npm run build:native).'))
    assert.ok(read('electron/audio/fallback/rendererCaptureMonitor.ts').includes("[AudioFallback] ${this.kind === 'mic' ? 'Microphone' : 'System audio'} capture failed: ${reason}"))
    assert.ok(read('electron/audio/fallback/capture.html').includes('no system audio track was granted'))
  })

  test('whatever is thrown, it answers', () => {
    for (const err of [null, undefined, 5, 'x', {}, { get message() { throw new Error('no') } }]) {
      const f = captureErrorFields(err)
      assert.equal(f.error_code, 'capture_error')
      assert.match(f.error_message, /\(capture_error\)$/)
    }
  })
})

test('sttReconnectReason: a fixed word, whatever the provider wrote', () => {
  for (const [err, status, want] of [
    [{ message: 'x', code: 'ECONNRESET' }, 0, 'network'],
    [new Error('getaddrinfo ENOTFOUND stt.acme.example'), 0, 'network'],
    [new Error('Opening handshake has timed out'), 0, 'timeout'],
    [{ code: 'ETIMEDOUT' }, 0, 'timeout'],
    [new Error('slow down'), 429, 'rate_limit'],
    [new Error('bad gateway'), 502, 'server_error'],
    [new Error('WebSocket closed (1006)'), 0, 'closed'],
    [new Error('acme.example said no'), 400, 'other'],
    [null, 0, 'other'],
  ]) assert.equal(sttReconnectReason(err, status), want, JSON.stringify(err))
})

// ── A meeting, through the real sender, catalogue and TelemetryService ───────

const MEETING = '0f0e8d1c-2b3a-4c5d-8e6f-7a8b9c0d1e2f'

function meeting({ platform = 'darwin', fallback, begin = {}, enabled = true, ...deps } = {}) {
  const records = []
  const svc = app.telemetryService
  svc.configure({ enabled, localEnabled: false, sinks: [{ name: 'natively', enabled: true }] })
  svc.setRelay((r) => records.push(r))
  svc.setMeetingId(MEETING)
  const clock = { now: 1000 }
  const timers = []
  const soon = []
  const audio = app.createMeetingAudio({
    platform,
    fallback: fallback ?? { mic: null, system: null },
    ownSpeechServer: () => false,
    countDevices: async () => ({ inputs: 2, outputs: 3 }),
    now: () => clock.now,
    defer: (fn) => soon.push(fn),
    setTimer: (fn, ms) => { const t = { fn, at: clock.now + ms }; timers.push(t); return t },
    clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1) },
    ...deps,
  })
  const run = () => { while (soon.length) soon.shift()() }
  const advance = (ms) => { clock.now += ms; for (const t of timers.filter((x) => x.at <= clock.now)) { timers.splice(timers.indexOf(t), 1); t.fn() } run() }
  audio.begin(begin)
  const play = (channel, seconds, { dbfs = -20, heard = true, capture, rate = 16000 } = {}) => {
    for (const p of pieces(pcm(seconds, { dbfs, rate }), 60, rate)) audio.audio(channel, p, rate, heard, capture)
    run()
  }
  const named = (name) => records.filter((r) => r.name === name).map((r) => r.properties)
  return { audio, records, named, names: () => records.map((r) => r.name), run, advance, play, clock, soon }
}
/** A native capture, as main.ts describes one to the recorder. */
const capture = (backend = '') => ({ backend: () => backend })

describe('every meeting says what it heard', () => {
  test('one meeting_audio per channel, with the meeting id, also for a channel that got nothing', () => {
    for (const [platform, backend, want] of [['darwin', 'coreaudio', 'core_audio_tap'], ['win32', 'wasapi', 'wasapi_loopback']]) {
      const h = meeting({ platform })
      const [mic, sys] = [capture(), capture(backend)]
      h.audio.sttBuilt('mic', 'natively', { streaming: true })
      h.audio.sttBuilt('system', 'deepgram', { streaming: true })
      h.audio.device('mic', platform === 'darwin' ? "Ann's AirPods Pro" : 'Headset (WH-1000XM4 Hands-Free AG Audio)')
      h.audio.captureOpened('mic', mic)
      h.audio.captureOpened('system', sys)
      h.play('system', 12, { capture: sys })
      h.play('system', 3, { capture: sys, dbfs: null })
      h.audio.finalLine('system')
      h.audio.end()
      h.audio.end()
      const sent = h.records.filter((r) => r.name === 'meeting_audio')
      assert.ok(sent.every((r) => r.properties.ram_gb > 0), 'and on which computer')
      const own = ({ system, cpu_name, cpu_threads, ram_gb, ...rest }) => rest
      assert.deepEqual(sent.map((r) => own(r.properties)), [
        { channel: 'mic', seconds_captured: 0, seconds_with_sound: 0, final_lines: 0, stt_route: 'natively', capture_backend: 'microphone', device_kind: 'bluetooth' },
        { channel: 'system', seconds_captured: 15, seconds_with_sound: 12, loudest_dbfs: -20, final_lines: 1, stt_route: 'own', capture_backend: want, device_kind: 'unknown' },
      ])
      assert.deepEqual(sent.map((r) => r.meeting_id), [MEETING, MEETING])
      // The mic opened and never gave a sample: it says so by never having started.
      assert.deepEqual(h.named('capture_started'), [{ channel: 'system', capture_backend: want }])
      assert.ok(!JSON.stringify(h.records).includes('Ann'))
    }
  })

  test('a channel that never opened, was switched off, has no speech provider or no key: each says which', () => {
    const last = (h) => { h.audio.end(); return h.named('meeting_audio').map((p) => [p.stt_route, p.capture_backend]) }
    assert.deepEqual(last(meeting()), [['unknown', 'none'], ['unknown', 'none']])
    assert.deepEqual(last(meeting({ begin: { audioOff: true } })), [['off', 'off'], ['off', 'off']])
    const h = meeting()
    h.audio.sttBuilt('mic', 'none', {})
    h.audio.sttBuilt('system', 'none', { noKey: true })
    assert.deepEqual(last(h), [['none', 'none'], ['no_key', 'none']])
    // Audio switched on in the middle of a meeting begun without it.
    const on = meeting({ begin: { audioOff: true } })
    const mic = capture()
    on.audio.sttBuilt('mic', 'local-whisper', {})
    on.audio.captureOpened('mic', mic)
    on.play('mic', 2, { capture: mic })
    on.audio.end()
    assert.deepEqual(on.named('meeting_audio').map((p) => [p.stt_route, p.capture_backend, p.seconds_captured]), [['local', 'microphone', 2], ['off', 'off', 0]])
  })

  test('a speech provider built before the meeting began still names its route in each meeting', () => {
    const h = meeting()
    h.audio.sttBuilt('mic', 'soniox', { streaming: true })
    h.audio.end()
    h.audio.begin({})
    h.audio.end()
    assert.deepEqual(h.named('meeting_audio').filter((p) => p.channel === 'mic').map((p) => p.stt_route), ['own', 'own'])
  })

  test('nothing carries over into the next meeting, and nothing is counted between meetings', () => {
    const h = meeting()
    const mic = capture()
    h.play('mic', 5, { capture: mic })
    h.audio.finalLine('mic')
    h.audio.end()
    h.play('mic', 5, { capture: mic })
    h.audio.captureFailed('mic', new Error('x'))
    h.audio.sttConnected('mic')
    h.advance(60000)
    const before = h.records.length
    h.audio.begin({})
    h.play('mic', 1, { capture: mic })
    h.audio.end()
    assert.equal(h.records.slice(0, before).filter((r) => r.name === 'meeting_audio').length, 2)
    const second = h.named('meeting_audio')[2]
    assert.deepEqual([second.seconds_captured, second.final_lines], [1, 0])
  })

  test('with the Usage statistics switch off nothing is sent', () => {
    const h = meeting({ enabled: false, platform: 'win32', fallback: { mic: 'native_module_missing', system: 'native_module_missing' } })
    const mic = capture()
    h.audio.sttBuilt('mic', 'deepgram', { streaming: true })
    h.audio.captureOpened('mic', mic)
    h.play('mic', 40, { capture: mic })
    h.audio.captureFailed('mic', new Error('x'))
    h.audio.deviceChanged('input')
    h.advance(10000)
    h.audio.end()
    assert.deepEqual(h.records, [])
  })
})

describe('captures', () => {
  for (const [platform, fromSystem] of [['win32', 'wasapi_loopback'], ['darwin', 'core_audio_tap']]) {
    test(`${platform}: no native module, Chromium takes over: the failure, the fallback, and the same counters`, () => {
      const reason = app.rendererCaptureFallbackReason({ platform, nativeAvailable: false, isPackaged: platform === 'win32', forceEnv: platform === 'darwin' ? '1' : undefined })
      assert.equal(reason, 'native_module_missing')
      const h = meeting({ platform, fallback: { mic: reason, system: reason } })
      const [mic, sys] = [capture('chromium'), capture('chromium-loopback')]
      h.audio.captureOpened('mic', mic)
      h.audio.captureOpened('system', sys)
      h.run()
      assert.deepEqual(h.records.map((r) => [r.name, r.properties.channel ?? r.properties.from, r.properties.error_code ?? r.properties.to]), [
        ['capture_failed', 'mic', 'native_module_missing'],
        ['capture_fallback', 'microphone', 'chromium_fallback'],
        ['capture_failed', 'system', 'native_module_missing'],
        ['capture_fallback', fromSystem, 'chromium_fallback'],
      ])
      assert.deepEqual(h.named('capture_fallback')[1], { from: fromSystem, to: 'chromium_fallback', reason: 'native_module_missing' })
      assert.equal(h.named('capture_failed')[1].capture_backend, fromSystem)
      h.play('mic', 4, { capture: mic })
      h.play('system', 6, { capture: sys })
      // A capture rebuilt on the fallback is not a second fallback.
      const again = capture('chromium-loopback')
      h.audio.captureOpened('system', again)
      h.play('system', 2, { capture: again })
      h.audio.end()
      assert.equal(h.named('capture_fallback').length, 2)
      assert.deepEqual(h.named('meeting_audio').map((p) => [p.capture_backend, p.seconds_captured, p.seconds_with_sound]), [['chromium_fallback', 4, 4], ['chromium_fallback', 8, 8]])
    })
  }

  test('the fallback policy says why, and still decides as before', () => {
    const { rendererCaptureFallbackReason: why, useRendererCaptureFallback: use } = app
    for (const [input, want] of [
      [{ platform: 'win32', nativeAvailable: false, isPackaged: true }, 'native_module_missing'],
      [{ platform: 'win32', nativeAvailable: true, isPackaged: true, forceEnv: '1' }, null],
      [{ platform: 'darwin', nativeAvailable: false, isPackaged: true, forceEnv: '1' }, null],
      [{ platform: 'darwin', nativeAvailable: false, isPackaged: false }, null],
      [{ platform: 'darwin', nativeAvailable: false, isPackaged: false, forceEnv: '1' }, 'native_module_missing'],
      [{ platform: 'darwin', nativeAvailable: true, isPackaged: false, forceEnv: '1' }, 'forced'],
      [{ platform: 'linux', nativeAvailable: false, isPackaged: false, forceEnv: '1' }, null],
    ]) {
      assert.equal(why(input), want, JSON.stringify(input))
      assert.equal(use(input), want !== null)
    }
    // Forced on by a developer: the native module did not fail.
    const h = meeting({ fallback: { mic: 'forced', system: null } })
    h.audio.captureOpened('mic', capture('chromium'))
    h.run()
    assert.deepEqual(h.records.map((r) => [r.name, r.properties.reason]), [['capture_fallback', 'forced']])
  })

  test('a packaged Mac app without its native module: a failure, no fallback, and a channel with no capture', () => {
    const h = meeting()
    h.audio.captureFailed('system', new Error('Native audio engine unavailable — the audio capture module failed to load. Reinstall the app (dev: npm run build:native).'))
    h.run()
    h.audio.end()
    assert.equal(h.named('capture_failed')[0].error_code, 'native_module_missing')
    assert.deepEqual(h.named('capture_fallback'), [])
    assert.equal(h.named('meeting_audio')[1].capture_backend, 'none')
  })

  test('a rebuilt capture: stopped, started, the counts carry on and the last backend is the one reported', () => {
    const h = meeting()
    const [tap, sck] = [capture('coreaudio'), capture('sck')]
    h.audio.captureOpened('system', tap)
    h.play('system', 5, { capture: tap })
    h.audio.captureOpened('system', sck)
    h.play('system', 1, { capture: sck })
    // The old one lets go late: it is its own stop, not the new one's.
    h.audio.captureStopped('system', tap)
    h.play('system', 4, { capture: sck })
    h.audio.captureStopped('system', sck)
    h.audio.captureStopped('system', sck)
    h.run()
    h.audio.end()
    assert.deepEqual(h.records.slice(0, -2).map((r) => [r.name, r.properties.capture_backend]), [
      ['capture_started', 'core_audio_tap'], ['capture_started', 'screencapturekit'], ['capture_stopped', 'core_audio_tap'], ['capture_stopped', 'screencapturekit'],
    ])
    const p = h.named('meeting_audio')[1]
    assert.deepEqual([p.seconds_captured, p.capture_backend], [10, 'screencapturekit'])
  })

  test('a capture that opened and gave nothing names its backend: it is read before the capture is closed, and only then', () => {
    for (const [platform, word, want] of [['darwin', 'coreaudio', 'core_audio_tap'], ['darwin', 'sck', 'screencapturekit'], ['win32', 'wasapi', 'wasapi_loopback']]) {
      const h = meeting({ platform })
      let says = word // a closed capture answers '' (SystemAudioCapture.ts)
      h.audio.captureOpened('system', { backend: () => says })
      h.audio.capturesClosing()
      says = ''
      h.run()
      h.audio.end()
      const p = h.named('meeting_audio')[1]
      assert.deepEqual([p.seconds_captured, p.capture_backend], [0, want], platform)
    }
    // It opens nothing: a channel without a capture still says so.
    const none = meeting()
    none.audio.capturesClosing()
    none.audio.end()
    assert.deepEqual(none.named('meeting_audio').map((p) => p.capture_backend), ['none', 'none'])
    // A capture that did give audio keeps the backend it gave it with.
    const gave = meeting()
    let now = 'coreaudio'
    const sys = { backend: () => now }
    gave.audio.captureOpened('system', sys)
    gave.play('system', 1, { capture: sys })
    now = ''
    gave.audio.capturesClosing()
    gave.audio.end()
    assert.equal(gave.named('meeting_audio')[1].capture_backend, 'core_audio_tap')
  })

  test('an error is told once, with the backend that was running, and never with a device name', () => {
    for (const platform of PLATFORMS) {
      const h = meeting({ platform })
      const mic = capture()
      h.audio.captureOpened('mic', mic)
      const err = new Error(`Failed: Input device '${NAME}' not found. Available devices: ${NAME}`)
      h.audio.captureFailed('mic', err, mic) // the 'error' event
      h.audio.captureFailed('mic', err) // the same error, thrown by start()
      // Our own signal that the default microphone moved is not a failure.
      h.audio.captureFailed('mic', new Error(`Default microphone changed to "${NAME}"`), mic)
      h.run()
      h.audio.device('mic', NAME)
      h.audio.end()
      assert.equal(h.named('capture_failed').length, 1)
      assert.equal(h.named('capture_failed')[0].capture_backend, 'microphone')
      assert.equal(h.records[0].status, 'error')
      const json = JSON.stringify(h.records)
      for (const part of ['Ann', 'Lee', 'AirPods']) assert.ok(!json.includes(part), json)
    }
  })

  test('a channel that keeps failing sends ten of each event, and a refused permission one, marked expected', () => {
    const h = meeting()
    for (let i = 0; i < 15; i++) h.audio.captureFailed('system', new Error(`e${i}`))
    h.audio.permissionDenied()
    h.audio.permissionDenied()
    h.run()
    const denied = h.named('capture_failed').filter((p) => p.error_code === 'permission_denied')
    assert.equal(h.named('capture_failed').length, 11)
    assert.equal(denied.length, 1)
    assert.equal(denied[0].expected, true)
    // Found just before the meeting had an id (the check at its start).
    const early = meeting()
    early.audio.end()
    early.audio.permissionDenied()
    early.clock.now += 3000
    early.audio.begin({})
    early.run()
    assert.equal(early.named('capture_failed').length, 1)
  })
})

describe('speech to text', () => {
  test('30 s of sound without a line: said once per channel, and not when a line came', () => {
    const h = meeting()
    for (const c of ['mic', 'system']) h.audio.sttBuilt(c, 'natively', { streaming: true })
    const [mic, sys] = [capture(), capture('coreaudio')]
    h.play('system', 10, { capture: sys })
    h.audio.finalLine('system')
    h.play('system', 60, { capture: sys })
    h.play('mic', 29.8, { capture: mic })
    h.play('mic', 60, { capture: mic, dbfs: null })
    assert.deepEqual(h.named('stt_no_text'), [])
    h.play('mic', 0.4, { capture: mic })
    h.play('mic', 60, { capture: mic })
    assert.deepEqual(h.named('stt_no_text'), [{ channel: 'mic', seconds_with_sound: 30 }])
    h.audio.end()
    assert.equal(h.named('stt_no_text').length, 1)
  })

  test('sound that was not sent to a speech provider does not count for it (muted, paused, none chosen, no key)', () => {
    const h = meeting()
    h.audio.sttBuilt('mic', 'deepgram', { streaming: true })
    h.audio.sttBuilt('system', 'none', { noKey: true })
    h.play('mic', 60, { capture: capture(), heard: false })
    h.play('system', 60, { capture: capture('coreaudio') })
    h.audio.end()
    assert.deepEqual(h.named('stt_no_text'), [])
    assert.deepEqual(h.named('meeting_audio').map((p) => p.seconds_with_sound), [60, 60])
  })

  test('connected, with the time it took; a drop and its return; 11 drops give 10 events', () => {
    const h = meeting()
    h.audio.sttBuilt('mic', 'deepgram', { streaming: true })
    h.audio.sttStarted('mic')
    h.clock.now += 420
    h.audio.sttConnected('mic')
    h.run()
    assert.deepEqual(h.named('stt_connected'), [{ channel: 'mic', provider: 'deepgram', stt_route: 'own', ms: 420 }])
    for (let i = 0; i < 11; i++) {
      h.audio.sttRetry('mic', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), 0)
      h.clock.now += 1000
      h.audio.sttConnected('mic')
    }
    h.run()
    assert.equal(h.named('stt_reconnect').length, 10)
    assert.deepEqual(h.named('stt_reconnect')[0], { channel: 'mic', provider: 'deepgram', reason: 'network' })
    assert.equal(h.named('stt_connected').length, 11)
    assert.equal(h.named('stt_connected')[1].ms, 1000)
    // Opened again without an error and without a word from the class: lost, nobody knows why or for how long.
    const quiet = meeting()
    quiet.audio.sttBuilt('system', 'soniox', { streaming: true })
    quiet.audio.sttStarted('system')
    quiet.audio.sttConnected('system')
    quiet.clock.now += 90000
    quiet.audio.sttConnected('system')
    quiet.run()
    assert.deepEqual(quiet.records.map((r) => [r.name, r.properties.reason ?? r.properties.ms]), [['stt_connected', 0], ['stt_reconnect', 'unknown'], ['stt_connected', undefined]])
    // Stopped and started again (a rebuild, a sleeping computer): a new connection, not a drop.
    quiet.audio.sttStopped('system')
    quiet.audio.sttStarted('system')
    quiet.clock.now += 50
    quiet.audio.sttConnected('system')
    quiet.run()
    assert.deepEqual(quiet.names().slice(3), ['stt_connected'])
    assert.equal(quiet.named('stt_connected')[2].ms, 50)
  })

  test('what the class says about a new connection decides: on purpose and idle are no drops and use up none of the ten (AR17)', () => {
    const open = () => {
      const h = meeting()
      h.audio.sttBuilt('mic', 'soniox', { streaming: true })
      h.audio.sttStarted('mic')
      h.audio.sttConnected('mic')
      return h
    }
    const told = (h) => { h.run(); return h.records.slice(1).map((r) => [r.name, r.properties.reason ?? r.properties.ms]) }
    const error = (reopen) => Object.assign(new Error('408 Soniox: Request timeout'), { reopen })
    const h = open()
    for (let i = 0; i < 15; i++) {
      for (const why of ['planned', 'idle']) {
        h.audio.sttConnected('mic', why)
        // A class that applies a setting with its own stop() and start().
        h.audio.sttStopped('mic'); h.audio.sttStarted('mic'); h.audio.sttConnected('mic', why)
        h.audio.sttRetry('mic', error(why), 408)
      }
      h.audio.sttRetry('mic', error('none'), 0)
      h.audio.sttConnected('mic', 'none')
    }
    assert.deepEqual(told(h), [])
    // Ten real ones after all that are still told, with the reason the class gives.
    h.audio.sttConnected('mic', 'closed')
    h.audio.sttConnected('mic', 'unknown')
    assert.deepEqual(told(h), [['stt_reconnect', 'closed'], ['stt_connected', undefined], ['stt_reconnect', 'unknown'], ['stt_connected', undefined]])
    // Lost, and a setting was applied before it was back: the loss was a loss.
    const both = open()
    both.audio.sttStopped('mic'); both.audio.sttStarted('mic'); both.audio.sttConnected('mic', 'closed')
    assert.deepEqual(told(both), [['stt_reconnect', 'closed'], ['stt_connected', undefined]])
    // The error told the drop: the return is told too, whatever the class says about it, and no second drop.
    for (const why of ['planned', 'closed', 'none', undefined]) {
      const after = open()
      after.audio.sttRetry('mic', new Error('socket hang up'), 0)
      after.clock.now += 700
      after.audio.sttConnected('mic', why)
      assert.deepEqual(told(after), [['stt_reconnect', 'network'], ['stt_connected', 700]])
    }
    // The first connection of a meeting is one, also when a setting replaced it before it was open.
    const first = meeting()
    first.audio.sttBuilt('mic', 'deepgram', { streaming: true })
    first.audio.sttStarted('mic')
    first.audio.sttConnected('mic', 'planned')
    first.run()
    assert.deepEqual(first.names(), ['stt_connected'])
  })

  test('a provider with no connection to lose sends no stt_reconnect', () => {
    const h = meeting()
    h.audio.sttBuilt('mic', 'groq', { streaming: false })
    h.audio.sttRetry('mic', new Error('500'), 500)
    h.run()
    assert.deepEqual(h.records, [])
  })

  test('a speech server the user runs: no host, no model they typed, none of its words', () => {
    const h = meeting({ ownSpeechServer: () => true })
    h.audio.sttBuilt('mic', 'openai', { streaming: true })
    h.audio.sttStarted('mic')
    h.audio.sttConnected('mic')
    h.audio.sttRetry('mic', Object.assign(new Error('acme-whisper-v2 is not on stt.globex.example'), { code: 'ACME_GONE' }), 503)
    h.audio.sttSwitched('mic', { from: 'openai', to: 'acme-whisper-v2', reason: 'errors' })
    h.run()
    h.audio.end()
    assert.deepEqual(h.named('stt_connected')[0], { channel: 'mic', provider: 'custom', stt_route: 'own', ms: 0 })
    assert.deepEqual(h.named('stt_reconnect')[0], { channel: 'mic', provider: 'custom', reason: 'server_error' })
    assert.deepEqual(h.named('stt_failover')[0], { channel: 'mic', from: 'custom', to: 'unknown', reason: 'errors', expected: true })
    assert.doesNotMatch(JSON.stringify(h.records), /acme|globex/i)
  })

  test('a failover: who took over and why, the route that served last, and no events of the one that is down', () => {
    const h = meeting()
    h.audio.sttBuilt('system', 'deepgram', { streaming: true })
    h.audio.sttStarted('system')
    h.audio.sttConnected('system')
    h.audio.sttSwitched('system', { from: 'deepgram', to: 'local-whisper', reason: 'quota' })
    // Its probe opens a connection every minute.
    h.audio.sttStopped('system'); h.audio.sttStarted('system'); h.audio.sttConnected('system')
    h.run()
    assert.deepEqual(h.names(), ['stt_connected', 'stt_failover'])
    h.audio.end()
    assert.equal(h.named('meeting_audio')[1].stt_route, 'local')
    const back = meeting()
    back.audio.sttBuilt('system', 'deepgram', { streaming: true })
    back.audio.sttSwitched('system', { from: 'deepgram', to: 'natively', reason: 'errors' })
    back.audio.sttSwitched('system', { from: 'natively', to: 'deepgram', reason: 'recovered' })
    back.audio.end()
    assert.equal(back.named('meeting_audio')[1].stt_route, 'own')
  })

  test('SttFailover says every switch once, and nothing at a teardown', () => {
    const run = (ids, options = {}) => {
      const switches = []
      const made = []
      let now = 0
      const f = new app.SttFailover({
        source: 'system', primary: 'deepgram', candidates: () => ids,
        create: (id) => { const on = {}; const stt = { id, on: (e, fn) => { (on[e] ??= []).push(fn) }, removeAllListeners: (e) => { on[e] = [] }, setSampleRate() {}, start() {}, write() {}, stop() {}, fire: (e, x) => { for (const fn of [...(on[e] ?? [])]) fn(x) } }; made.push(stt); return stt },
        onTranscript() {}, onStatus() {}, restartPrimary() {}, onSwitch: (s) => switches.push([s.from, s.to, s.reason]),
        now: () => (now += 1), setInterval: () => 1, clearInterval() {}, ...options,
      })
      return { f, switches, made }
    }
    const a = run(['natively', 'local-whisper'])
    assert.equal(a.f.engage('quota'), true)
    a.made[0].fire('error', Object.assign(new Error('x'), { response: { status: 401 } }))
    a.f.acceptPrimary({ text: 'hello there', isFinal: true })
    a.f.stop()
    assert.deepEqual(a.switches, [['deepgram', 'natively', 'quota'], ['natively', 'local-whisper', 'refused'], ['local-whisper', 'deepgram', 'recovered']])
    const b = run(['natively'])
    b.f.engage()
    for (let i = 0; i < 3; i++) b.made[0].fire('error', new Error('x'))
    assert.deepEqual(b.switches, [['deepgram', 'natively', 'errors'], ['natively', 'none', 'exhausted']])
    const c = run(['natively'])
    c.f.engage()
    c.f.stop()
    assert.equal(c.switches.length, 1, 'a meeting that ends is not a switch')
    assert.equal(run([]).f.engage(), false)
    // A listener that breaks changes nothing for the transcript.
    const d = run(['natively'], { onSwitch: () => { throw new Error('no') } })
    assert.equal(d.f.engage(), true)
    assert.equal(d.f.active, true)
  })
})

describe('devices that change', () => {
  const counted = () => new Promise((r) => setImmediate(r))

  test('a burst is one event, with the counts read once; it says which default moved', async () => {
    let reads = 0
    const h = meeting({ countDevices: async () => { reads++; return { inputs: 2, outputs: 3 } } })
    h.audio.deviceChanged('input')
    h.advance(500)
    h.audio.deviceChanged('output')
    h.audio.deviceChanged('output')
    assert.equal(reads, 0)
    h.advance(5000)
    await counted()
    assert.equal(reads, 1)
    assert.deepEqual(h.named('audio_devices_changed'), [{ inputs: 2, outputs: 3, default_input_changed: true, default_output_changed: true }])
    h.audio.deviceChanged('output')
    h.advance(5000)
    await counted()
    assert.deepEqual(h.named('audio_devices_changed')[1], { inputs: 2, outputs: 3, default_input_changed: false, default_output_changed: true })
  })

  test('a system that takes long to count: one event, also for what changes meanwhile; a meeting that ends first sends it without the counts', async () => {
    for (const ends of [false, true]) {
      let answer
      const h = meeting({ countDevices: () => new Promise((r) => { answer = r }) })
      h.audio.deviceChanged('input')
      h.advance(5000)
      h.audio.deviceChanged('output')
      h.advance(5000)
      assert.equal(h.named('audio_devices_changed').length, 0, 'nothing waits for the answer but the event')
      if (ends) h.audio.end()
      answer({ inputs: 2, outputs: 3 })
      await counted()
      assert.deepEqual(h.named('audio_devices_changed'), [{ ...(ends ? {} : { inputs: 2, outputs: 3 }), default_input_changed: true, default_output_changed: true }])
    }
  })

  test('the meeting ends before the burst is over: sent without reading the devices', async () => {
    const h = meeting({ countDevices: () => { throw new Error('not now') } })
    h.audio.deviceChanged('input')
    h.audio.end()
    assert.deepEqual(h.named('audio_devices_changed'), [{ default_input_changed: true, default_output_changed: false }])
    h.advance(60000)
    assert.equal(h.named('audio_devices_changed').length, 1)
    for (const countDevices of [() => { throw new Error('no devices') }, async () => { throw new Error('no devices') }]) {
      const broken = meeting({ countDevices })
      broken.audio.deviceChanged('input')
      broken.advance(5000)
      await counted()
      assert.deepEqual(broken.named('audio_devices_changed'), [{ default_input_changed: true, default_output_changed: false }])
    }
  })
})

test('whatever breaks in here stays in here: no method throws into the audio path', () => {
  const bad = () => { throw new Error('broken') }
  const h = meeting({ now: bad, countDevices: bad, ownSpeechServer: bad, setTimer: bad, defer: bad })
  const cap = { backend: bad }
  const calls = {
    audio: [['mic', null, NaN, true, cap], ['mic', pcm(1, TONE), 16000, true, cap], ['nobody', pcm(1, TONE), 16000, true, undefined]],
    captureOpened: [['mic', cap], ['nobody', cap], ['mic', null]], captureStopped: [['mic', cap], ['nobody']], capturesClosing: [[]], captureFailed: [['mic', null], ['nobody', new Error('x')]],
    permissionDenied: [[], ['nobody']], device: [['mic', {}], ['nobody', 'x']], deviceChanged: [['input'], ['nobody']], finalLine: [['mic'], ['nobody']],
    sttBuilt: [['mic', {}, null], ['nobody', 'x', {}]], sttStarted: [['mic'], ['nobody']], sttStopped: [['mic'], ['nobody']], sttConnected: [['mic'], ['nobody'], ['mic', {}]],
    sttRetry: [['mic', null], ['nobody', null, 0], ['mic', { get reopen() { throw new Error('no') } }]], sttSwitched: [['mic', null], ['nobody', {}]], begin: [[null], [undefined]], end: [[]],
  }
  for (const [name, argLists] of Object.entries(calls)) for (const args of argLists) assert.doesNotThrow(() => h.audio[name](...args), name)
  assert.deepEqual(Object.keys(h.audio).sort(), Object.keys(calls).sort(), 'every method is tried here')
})

test('the chunk reaches nothing but the counters, and the events of a chunk wait until after it', () => {
  const h = meeting()
  h.audio.sttBuilt('mic', 'natively', { streaming: true })
  const mic = { backend: () => { throw new Error('read on the audio path') } }
  const chunk = pcm(31, TONE)
  const copy = Buffer.from(chunk)
  assert.equal(h.audio.audio('mic', chunk, 16000, true, mic), undefined)
  assert.deepEqual(chunk, copy)
  assert.deepEqual(h.records, [], 'nothing is written while a chunk is handled')
  h.run()
  assert.deepEqual(h.names(), ['capture_started', 'stt_no_text'])
})

// ── The wiring in main.ts ────────────────────────────────────────────────────
//
// The small methods are taken out of main.ts and run as they are written there; the
// long ones (the data handlers, the meeting's end, the quit) are read as a syntax tree.

const MAIN = ts.createSourceFile('main.ts', read('electron/main.ts'), ts.ScriptTarget.Latest, true)
const walk = (node, visit) => { visit(node); ts.forEachChild(node, (n) => walk(n, visit)) }
const APP_STATE = MAIN.statements.find((n) => ts.isClassDeclaration(n) && n.name?.text === 'AppState')
const member = (name) => {
  const found = APP_STATE.members.filter((m) => m.name?.getText() === name && (m.body || ts.isPropertyDeclaration(m)))
  assert.equal(found.length, 1, `AppState.${name}`)
  return found[0]
}
/** Every call in `node` whose callee reads `callee`. */
const calls = (node, callee) => { const out = []; walk(node, (n) => { if (ts.isCallExpression(n) && n.expression.getText() === callee) out.push(n) }); return out }
const once = (node, callee) => { const c = calls(node, callee); assert.equal(c.length, 1, `${callee} in ${node.name?.getText?.() ?? 'the code'}`); return c[0] }
const before = (a, b, what) => assert.ok(a.getEnd() <= b.getStart(), what)

/** An object with the named AppState methods, as written, and `fields`. */
function host(names, fields) {
  const js = ts.transpileModule(`class Host { ${names.map((n) => member(n).getText()).join('\n')} }\nreturn Host`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  return Object.assign(new (new Function(js)())(), fields)
}

describe('the wiring in main.ts', () => {
  for (const platform of PLATFORMS) {
    test(`${platform}: a capture's events and chunks reach the recorder; its rate is asked once per start`, () => {
      const h = meeting({ platform })
      const app = host(['listenForMeetingAudio', 'noteMicDevice'], { meetingAudio: h.audio, _lastRequestedInputDeviceId: undefined, _lastObservedDefaultInputId: 'AirPods Pro' })
      let asked = 0
      const mic = Object.assign(new EventEmitter(), { getSampleRate: () => { asked++; return 48000 } })
      const count = app.listenForMeetingAudio('mic', mic, () => '')
      mic.emit('start')
      for (const p of pieces(pcm(2, { ...TONE, rate: 48000 }), 60, 48000)) assert.equal(count(p, true), undefined)
      assert.equal(asked, 1)
      mic.emit('sample_rate_changed', 16000)
      for (const p of pieces(pcm(3, TONE), 60)) count(p, true)
      assert.equal(asked, 1)
      mic.emit('stop')
      h.run()
      h.audio.end()
      assert.deepEqual(h.names(), ['capture_started', 'capture_stopped', 'meeting_audio', 'meeting_audio'])
      const p = h.named('meeting_audio')[0]
      assert.deepEqual([p.seconds_captured, p.seconds_with_sound, p.capture_backend, p.device_kind], [5, 5, 'microphone', 'bluetooth'])
    })
  }

  test('a capture that cannot say its rate, or breaks: nothing is thrown at it', () => {
    const h = meeting()
    const app = host(['listenForMeetingAudio', 'noteMicDevice'], { meetingAudio: h.audio })
    const sys = Object.assign(new EventEmitter(), { getSampleRate: () => { throw new Error('gone') } })
    const count = app.listenForMeetingAudio('system', sys, () => { throw new Error('gone') })
    sys.emit('start')
    assert.doesNotThrow(() => count(pcm(1, TONE), true))
    assert.doesNotThrow(() => sys.emit('error', new Error('[SystemAudioCapture] FATAL: No displays found')))
    h.run()
    assert.equal(h.named('capture_failed')[0].error_code, 'sck_no_display')
  })

  test('startCaptureChannels: a capture that will not start is a capture_failed, a speech provider that will not is not, and the other channel starts either way', () => {
    const run = (broken) => {
      const h = meeting()
      const started = []
      const part = (name) => ({ start: () => { if (broken === name) throw new Error(`${name} is down`); started.push(name) }, whenOpen: async () => {} })
      const banners = []
      const app = host(['startCaptureChannels', 'whenMicFailsToOpen'], {
        meetingAudio: h.audio, microphoneCapture: part('mic'), googleSTT_User: part('mic stt'), systemAudioCapture: part('system'), googleSTT: part('system stt'),
        sendAudioCaptureFailed: (b) => banners.push(b.channel),
      })
      const error = console.error
      console.error = () => {}
      let result
      try { result = app.startCaptureChannels('test') } finally { console.error = error }
      h.run()
      return { started, banners, result, failed: h.named('capture_failed').map((p) => p.channel) }
    }
    assert.deepEqual(run('mic'), { started: ['system', 'system stt'], banners: ['mic'], result: { mic: false, system: true }, failed: ['mic'] })
    assert.deepEqual(run('mic stt'), { started: ['mic', 'system', 'system stt'], banners: ['mic'], result: { mic: false, system: true }, failed: [] })
    assert.deepEqual(run('system'), { started: ['mic', 'mic stt'], banners: ['system'], result: { mic: true, system: false }, failed: ['system'] })
    assert.deepEqual(run('system stt'), { started: ['mic', 'mic stt', 'system'], banners: ['system'], result: { mic: true, system: false }, failed: [] })
    assert.deepEqual(run(null), { started: ['mic', 'mic stt', 'system', 'system stt'], banners: [], result: { mic: true, system: true }, failed: [] })
  })

  test('the speaker: the one the capture is bound to, its kind only, and a system that does not answer changes nothing', () => {
    const h = meeting()
    const asked = []
    const app = host(['noteSpeakerDevice'], { meetingAudio: h.audio, getEffectiveOutputDeviceName: (id, outputs) => { asked.push([id, outputs]); return NAME } })
    const outputs = [{ id: 'uid-1', name: NAME }]
    const bound = (id) => ({ getRequestedDeviceId: () => id })
    app.noteSpeakerDevice(bound('uid-1'), outputs)
    app.noteSpeakerDevice(bound(null), outputs)
    app.noteSpeakerDevice(null, outputs)
    assert.deepEqual(asked, [['uid-1', outputs], [undefined, outputs]])
    app.getEffectiveOutputDeviceName = () => { throw new Error('the system is busy') }
    assert.doesNotThrow(() => app.noteSpeakerDevice(bound('uid-1'), outputs))
    h.audio.end()
    assert.equal(h.named('meeting_audio')[1].device_kind, 'bluetooth')
    assert.ok(!JSON.stringify(h.records).includes('AirPods'))
  })

  for (const [wire, channel, field, stt, recovery] of [
    ['wireSystemCapture', 'system', 'systemAudioCapture', 'this.googleSTT?.write', 'this.setupAudioRecoveryHandler'],
    ['wireMicCapture', 'mic', 'microphoneCapture', 'this.googleSTT_User?.write', 'this.setupMicRecoveryHandler'],
  ]) {
    test(`${wire}: the recorder hears an error before the recovery does, and counts a chunk after it was sent, once, from the capture in use`, () => {
      const fn = member(wire)
      before(once(fn, 'this.listenForMeetingAudio'), once(fn, recovery), 'told of an error first')
      const count = once(fn, 'countHeard')
      const sent = once(fn, stt)
      const standIn = once(fn, `this._sttFailover.${channel}?.write`)
      before(sent, count, 'after the speech provider has the chunk')
      before(standIn, count, 'after a stand-in has it')
      // The same block: nothing but the capture that owns the channel is counted.
      assert.equal(count.parent.parent, sent.parent.parent)
      assert.equal(sent.parent.parent.parent.expression.getText(), `this.${field} === capture`)
      // The last thing done with the chunk, and nothing waits for it.
      assert.equal(count.parent.parent.statements.at(-1), count.parent)
      // The sound as it was captured; sent to the provider only when it is that same chunk.
      const [chunk, heard] = count.arguments.map((a) => a.getText())
      assert.ok(heard.includes(`=== ${chunk}`) || heard.startsWith(`${chunk} ===`) || heard.includes(`chunk === ${chunk}`), heard)
      assert.match(heard, channel === 'mic' ? /!!this\.googleSTT_User$/ : /!!this\.googleSTT$/)
    })
  }

  test('the meeting: begun with its id and before a capture starts, ended after the last lines and before its id is let go', () => {
    const start = member('startMeetingTransition')
    const begin = once(start, 'this.meetingAudio.begin')
    before(once(start, 'this.intelligenceManager.beginLiveMeeting'), begin, 'the id is set first')
    for (const name of ['this.startCaptureChannels', 'this.setupSystemAudioPipeline', 'this.reconfigureAudio']) for (const c of calls(start, name)) before(begin, c, name)

    const end = member('endMeetingTransition')
    const [send, safety] = calls(end, 'this.meetingAudio.end')
    assert.ok(safety, 'sent in the teardown, and in its finally')
    before(once(end, 'this.meetingAudio.capturesClosing'), once(end, 'dyingSystemCapture?.destroy'), 'asked while the capture is open')
    for (const stop of ['this.googleSTT?.stop', 'this.googleSTT_User?.stop']) before(once(end, stop), send, stop)
    before(send, once(end, 'this.intelligenceManager.stopMeeting'), 'stopMeeting clears the id')
    walk(end, (n) => { if (ts.isCallExpression(n) && n.expression.getText().endsWith('telemetryService.setMeetingId')) before(safety, n, 'the id is cleared last') })
  })

  test('a quit during a meeting: sent before the events are saved, and not for a quit that was put off', () => {
    let quit = null
    walk(MAIN, (n) => { if (ts.isCallExpression(n) && n.expression.getText() === 'app.on' && n.arguments[0]?.getText() === '"before-quit"' && calls(n, 'appState.endMeetingAudioForQuit').length) quit = n })
    assert.ok(quit, 'the before-quit handler ends the meeting_audio')
    const send = once(quit, 'appState.endMeetingAudioForQuit')
    before(once(quit, 'deferQuitForLocalEmbeddingDrain'), send, 'a quit that waits is not one yet')
    let save = null
    walk(quit, (n) => { if (ts.isCallExpression(n) && n.expression.getText().endsWith('.stopAndSaveDesktopRelaySync')) save = n })
    before(send, save, 'saved with the rest')
    assert.match(member('endMeetingAudioForQuit').getText(), /this\.meetingAudio\.end\(\)/)
  })

  test('speech to text: the provider and the code of an error are the ones an event may say', () => {
    const make = member('createSTTProvider')
    assert.equal(calls(make, 'this.meetingAudio.sttBuilt').length, 2, 'with a provider and without')
    for (const name of ['sttStarted', 'sttStopped', 'sttConnected', 'sttRetry', 'sttSwitched', 'finalLine']) once(make, `this.meetingAudio.${name}`)
    let error = null
    walk(make, (n) => { if (ts.isObjectLiteralExpression(n) && n.properties.some((p) => p.getText() === "name: 'stt_error'")) error = n })
    const text = error.getText()
    assert.ok(!text.includes('effectiveSttId') && !/\bmessage\b/.test(text), text)
    assert.match(text, /code: speechCodeToSend\(provider, /)
    before(once(make, 'speechProviderToSend'), error, 'the name it may say')
    // The provider's own start and stop still run, with what they return.
    for (const raw of ['rawStart', 'rawStop']) assert.ok(calls(make, raw).some((c) => ts.isReturnStatement(c.parent)), raw)
  })

  test('nothing in main.ts waits for the recorder or uses what it returns', () => {
    let seen = 0
    walk(MAIN, (n) => {
      if (!ts.isCallExpression(n) || !n.expression.getText().startsWith('this.meetingAudio.')) return
      seen++
      assert.ok(ts.isExpressionStatement(n.parent) || ts.isArrowFunction(n.parent), n.parent.getText())
    })
    assert.ok(seen >= 25, `${seen} calls`)
  })
})
