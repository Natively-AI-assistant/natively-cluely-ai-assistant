// What a meeting says about its sound (2026-12-17): per channel, how many
// seconds arrived, how many of them were sound, how many finished lines came
// back, what captured it and who transcribed it; and the events of a capture or
// a speech connection that starts, fails, falls back or comes back.
//
// "It did not hear anything" could not be answered from the diagnostics: a
// microphone that opened and gave silence, one that never opened and a speech
// provider that returned nothing all looked the same.
//
// This sits beside the live audio path. The rules it keeps:
//  - it reads a chunk, once, and keeps numbers only: never the samples, a copy
//    of them, a device name or a word that was said;
//  - no method throws, and none returns anything the audio path uses;
//  - an event is never written while a chunk is being handled: the local log is
//    a synchronous file write, so it waits for the next turn of the event loop
//    (`defer`).
//
// Pure: no electron, no native module, no clock of its own. The platform is an
// argument. main.ts reaches it through meetingAudio.ts, which sends the events.

import { errorFields } from '../services/telemetry/scrubCore.mjs'
import { UNKNOWN_AI, speechProviderToSend } from '../services/telemetry/userRunAi.mjs'
import { speechRoute } from '../../src/lib/funnel/speechFailure.mjs'
import { deviceKind } from './deviceKindCore.mjs'

/** 'mic': the user. 'system': the other side, from the computer's sound. */
const CHANNELS = ['mic', 'system']
const tenths = (seconds) => Math.round(seconds * 10) / 10

// ── The meter ────────────────────────────────────────────────────────────────

/** What the app asks every capture for, and what a capture that has not said its rate yet will give. */
const USUAL_RATE = 16000

/** The sum of the squares of samples [from, to) of 16-bit mono PCM. Reads in place: a view where the address allows one. */
function energyOf(buffer, from, to) {
  let energy = 0
  if (buffer.byteOffset % 2 === 0) {
    const pcm = new Int16Array(buffer.buffer, buffer.byteOffset, to)
    for (let i = from; i < to; i++) energy += pcm[i] * pcm[i]
  } else {
    for (let i = from; i < to; i++) { const s = buffer.readInt16LE(i * 2); energy += s * s }
  }
  return energy
}

/**
 * Seconds of audio, seconds of sound and finished lines, per channel. Audio is
 * 16-bit little-endian mono PCM, which is what both platforms' captures and the
 * Chromium fallback hand over, at any rate and in chunks of any length. A frame
 * of `frameMs` is sound when its RMS is at least `soundRms` of full scale
 * (0.006 is about -44 dBFS). The loudest frame's RMS is kept, for a channel whose
 * sound never got that loud.
 */
export function createMeetingAudioMeter({ frameMs = 100, soundRms = 0.006 } = {}) {
  const loud = (soundRms * 32768) ** 2
  /** `filled` and `energy`: the frame that is not full yet, carried from chunk to chunk. */
  const channels = Object.fromEntries(CHANNELS.map((c) => [c, { rate: 0, size: 0, filled: 0, energy: 0, captured: 0, sound: 0, loudest: 0, lines: 0 }]))
  const soundOf = (c) => (c.filled > 0 && c.energy >= loud * c.filled ? c.filled / c.rate : 0)
  /** Mean square of the loudest frame. One that did not fill up counts as a whole one that ended in silence: a few samples are never the loudest. */
  const loudestOf = (c) => (c.size > 0 ? Math.max(c.loudest, c.energy / c.size) : 0)
  const close = (c) => { c.sound += soundOf(c); c.loudest = loudestOf(c); c.filled = 0; c.energy = 0 }

  return {
    /** Counts one chunk. Returns the seconds of sound in the frames it completed. */
    addPcm16(channel, buffer, sampleRate) {
      try {
        const c = Object.hasOwn(channels, channel) ? channels[channel] : null
        // An odd last byte is half a sample: every chunk starts with a whole one, so it belongs to nothing.
        const samples = buffer instanceof Uint8Array ? buffer.length >> 1 : 0
        if (!c || !samples) return 0
        const before = c.sound
        const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : c.rate || USUAL_RATE
        if (rate !== c.rate) {
          close(c)
          c.rate = rate
          c.size = Math.max(1, Math.round((rate * frameMs) / 1000))
        }
        for (let at = 0; at < samples;) {
          const end = Math.min(samples, at + c.size - c.filled)
          c.energy += energyOf(buffer, at, end)
          c.filled += end - at
          at = end
          if (c.filled === c.size) close(c)
        }
        c.captured += samples / rate
        return c.sound - before
      } catch {
        return 0
      }
    },
    addFinalLine(channel) {
      if (Object.hasOwn(channels, channel)) channels[channel].lines++
    },
    /** Every channel, also one that got nothing. The frame that is not full yet counts for its own length. */
    summary() {
      return CHANNELS.map((channel) => {
        const c = channels[channel]
        const loudest = loudestOf(c)
        return {
          channel, seconds_captured: tenths(c.captured), seconds_with_sound: tenths(c.sound + soundOf(c)),
          // Left out when every sample was zero: there is no level to give.
          ...(loudest > 0 ? { loudest_dbfs: Math.round(10 * Math.log10(loudest / 32768 ** 2)) + 0 } : {}),
          final_lines: c.lines,
        }
      })
    },
  }
}

// ── What captured it ─────────────────────────────────────────────────────────

/** What the native module calls its system-audio captures (getActiveBackend, native-module/src/lib.rs), by the platform that has them. */
const SYSTEM_BACKENDS = {
  darwin: { coreaudio: 'core_audio_tap', sck: 'screencapturekit' },
  // The Windows module has this one only (speaker/windows.rs), so a capture that has not said yet is this one too.
  win32: { wasapi: 'wasapi_loopback', '': 'wasapi_loopback' },
}

/**
 * @param {string} platform process.platform
 * @param {{ channel?: string, backend?: string, chromium?: boolean }} [state] `backend`: the native module's own word. `chromium`: the fallback runs instead of the native module.
 */
export function captureBackend(platform, state) {
  const backends = Object.hasOwn(SYSTEM_BACKENDS, platform) ? SYSTEM_BACKENDS[platform] : null
  const channel = state?.channel
  if (!backends || !CHANNELS.includes(channel)) return 'unknown'
  const backend = String(state.backend ?? '')
  if (state.chromium || backend.startsWith('chromium')) return 'chromium_fallback'
  if (channel === 'mic') return 'microphone'
  return Object.hasOwn(backends, backend) ? backends[backend] : 'unknown'
}

// ── Why it failed ────────────────────────────────────────────────────────────

const NATIVE_MODULE_MISSING = 'Native audio engine unavailable — the audio capture module failed to load. Reinstall the app (dev: npm run build:native).'
const exactly = (...texts) => new RegExp(`^(?:${texts.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`)

/** What the native module and the wrappers put before an error's own sentence. */
const LEAD = /^(?:(?:Failed|\[SystemAudioCapture\] FATAL: (?:stream\(\) failed|All init attempts failed)|\[SystemAudioCapture\] Capture stream stopped by the system|\[SystemAudioCapture\] FATAL|WASAPI init failed|\[AudioFallback\] (?:Microphone|System audio) capture failed(?:: Error)?): )+/

/** Sentences that are wholly ours, matched from end to end: nothing from the system can be in them, so they are sent as they are. */
const OURS = [
  [exactly(NATIVE_MODULE_MISSING), 'native_module_missing'],
  [exactly('Capture already running'), 'already_running'],
  [exactly('Input missing', 'Failed to get consumer', 'SCK callback fired with neither content nor error', 'SCK content lock poisoned', 'SCK lock poisoned', 'SCK wait poisoned'), 'native_internal'],
  [exactly('No input device found'), 'no_input_device'],
  // MicrophoneCapture's own watch: nothing came for a few seconds, the microphone is opened again.
  [exactly('The microphone stopped delivering audio'), 'mic_stopped_delivering'],
  [/^The microphone did not open within \d{1,3} s$/, 'mic_open_timeout'],
  // What cpal says when a microphone cannot be opened (native-module/vendor/cpal/src/error.rs), and what we say when it panics.
  [exactly('The requested device is no longer available. For example, it has been unplugged.'), 'mic_device_gone'],
  [exactly('The requested stream configuration is not supported by the device.', 'The requested stream type is not supported by the device.'), 'mic_config_unsupported'],
  [exactly('the audio backend failed while opening the microphone (device removed?)'), 'mic_backend_failed'],
  [/^Microphone exposes no supported format \(need F32\/I16\/I32\)\. Default was [A-Z]\w{1,5}\.$|^Unsupported sample format: [A-Z]\w{1,5}$/, 'unsupported_format'],
  [exactly('default render device unavailable (no console or communications default)'), 'no_output_device'],
  [exactly('WASAPI init timed out after 5s (no default render device, or device busy in exclusive mode)'), 'wasapi_timeout'],
  [/^WASAPI audio session disconnected \([A-Z][A-Za-z]{2,30}\)$/, 'wasapi_disconnected'],
  [exactly('ScreenCaptureKit audio capture requires macOS 13.0+ (current OS lacks SCStreamConfiguration.capturesAudio)'), 'sck_needs_newer_macos'],
  [exactly('ScreenCaptureKit content callback never fired (10s) — likely Screen Recording permission denied', 'SCK start callback never fired (3s) — likely Screen Recording permission denied or revoked'), 'sck_no_answer'],
  [exactly('No displays found'), 'sck_no_display'],
  [exactly('ScreenCaptureKit system-audio stream was stopped from the macOS screen-sharing menu'), 'sck_stopped_by_user'],
  [exactly('no system audio track was granted', 'the system audio track ended before it started (permission?)', 'the capture track ended'), 'chromium_no_track'],
  [/^(?:mic|system) capture did not start within \d{1,3} s$|^the capture page did not load$/, 'chromium_timeout'],
]

/**
 * Sentences with words of the system, the driver or the browser in them. Those
 * can hold a device's name, which is often the user's, or its id, in any form
 * (ruling AR15), so none of them is sent: the event gets our own sentence, our
 * code and, where one stands in a fixed place, the system's number.
 */
const THEIRS = [
  [/^Input device '[\s\S]*' not found/, 'input_device_not_found', 'the chosen microphone was not found'],
  [/^no render device could be captured: /, 'output_device_failed', 'no output device could be captured'],
  [/^WASAPI loopback read failed /, 'wasapi_read_failed', 'Windows stopped giving the sound of the output device'],
  [/^\[MicrophoneCapture\] CPAL error: /, 'mic_stream_error', 'the microphone stream broke'],
  [/^(?:Failed to get default input config|supported_input_configs failed): /, 'mic_config_failed', "the microphone's formats could not be read"],
  [/^A backend-specific error has occurred: /, 'mic_open_failed', 'the system did not open the microphone'],
  [/^Failed to (?:start|pause) stream: /, 'mic_start_failed', 'the microphone did not start'],
  [/^ScreenCaptureKit stopped the system-audio stream /, 'sck_stopped', 'macOS stopped the system-audio stream'],
  [/^ScreenCaptureKit access denied: /, 'sck_access_denied', 'macOS refused access to the system audio'],
  [/^SCK start failed: /, 'sck_start_failed', 'the system-audio stream did not start'],
  [/^ScreenCaptureKit add_stream_output failed: /, 'sck_output_failed', 'the system-audio stream took no output'],
]
/** A Windows error number; ScreenCaptureKit's own number, where our sentence puts it. Never looked for in a sentence that lists devices. */
const HRESULT = /\b0x8[0-9A-Fa-f]{7}\b/
const SCK_NUMBER = /^ScreenCaptureKit stopped the system-audio stream \([\w.]{1,80} code (-?\d{1,6})\)/
const DOM_ERROR = /^\[AudioFallback\] (?:Microphone|System audio) capture failed: (NotAllowedError|NotFoundError|NotReadableError|OverconstrainedError|AbortError|SecurityError|InvalidStateError|NotSupportedError|TypeError): /
/** cpal's fixed sentence at the end of one of ours: the microphone went away while it was being opened. */
const DEVICE_GONE = /: The requested device is no longer available\. For example, it has been unplugged\.$/
const LISTS_DEVICES = new Set(['input_device_not_found', 'output_device_failed'])

function messageOf(err) {
  try { const m = typeof err === 'string' ? err : err?.message; return typeof m === 'string' ? m : '' } catch { return '' }
}

/** The error fields of a capture that failed: our own sentences in their own words, everything else as a fixed sentence with a code. */
export function captureErrorFields(err) {
  const whole = messageOf(err)
  const said = whole.replace(LEAD, '')
  const fields = errorFields(err)
  const ours = OURS.find(([pattern]) => pattern.test(said))
  if (ours) return { ...fields, error_code: ours[1] }

  let [, code, sentence] = THEIRS.find(([pattern]) => pattern.test(said)) ?? []
  if (!code) {
    [code, sentence] = /^\[AudioFallback\] Microphone /.test(whole) ? ['chromium_mic_failed', 'Chromium could not capture the microphone']
      : /^\[AudioFallback\] System audio /.test(whole) ? ['chromium_loopback_failed', 'Chromium could not capture the system audio']
      : /\bWASAPI init failed: /.test(whole) ? ['wasapi_init_failed', 'Windows could not open the output device']
      : ['capture_error', 'an error this version has no sentence for']
  }
  const number = LISTS_DEVICES.has(code) || code === 'capture_error' ? undefined : DOM_ERROR.exec(whole)?.[1] ?? SCK_NUMBER.exec(said)?.[1] ?? HRESULT.exec(said)?.[0] ?? (DEVICE_GONE.test(said) ? 'device_gone' : undefined)
  return {
    error_type: fields.error_type,
    error_code: code,
    error_message: `Audio capture failed: ${sentence} (${code}${number ? `, ${number}` : ''})`,
    ...(fields.error_where ? { error_where: fields.error_where } : {}),
  }
}

/** Why a speech connection was lost, as one word of ours: the provider's own text is only looked at here. */
export function sttReconnectReason(err, httpStatus) {
  let code = ''
  try { code = String(err?.code ?? '') } catch { /* none */ }
  const text = `${code} ${messageOf(err)}`
  if (httpStatus === 429) return 'rate_limit'
  if (httpStatus >= 500 && httpStatus < 600) return 'server_error'
  if (/time(?:d )?[ -]?out|ETIMEDOUT/i.test(text)) return 'timeout'
  if (/\b(?:ECONN\w*|ENOTFOUND|EAI_AGAIN|ENET\w*|EHOST\w*|EPIPE)\b|socket hang up|\bnetwork\b/i.test(text)) return 'network'
  if (/\bclosed?\b|disconnect/i.test(text)) return 'closed'
  return 'other'
}

// ── One meeting ──────────────────────────────────────────────────────────────

/** Sound the speech provider was sent without one finished line coming back. */
const NO_TEXT_AFTER_S = 30
/** Per channel and meeting. A first connection and its ten returns. */
const MAX = { stt_reconnect: 10, stt_connected: 11, capture_started: 10, capture_stopped: 10, capture_failed: 10, stt_failover: 10 }
/** Devices that change together (a headset is a microphone and an output) are one event. The watchers look every 4 s. */
const DEVICE_BURST_MS = 5000
/** The permission is checked just before the meeting has an id. */
const DENIED_JUST_BEFORE_MS = 15000
/** main.ts's own signal that the default microphone moved, sent down the capture's error path to rebuild it. Not a failure. */
const DEFAULT_MIC_MOVED = /^Default microphone changed to /
/** What a speech class says about a new connection, or an error, that is not a lost connection (sttReopen.ts, ruling AR17). */
const NOT_A_DROP = new Set(['planned', 'idle', 'none'])

const routeOf = (provider) => (provider === UNKNOWN_AI ? 'unknown' : speechRoute(provider))

/**
 * @param {object} deps
 * @param {string} deps.platform process.platform
 * @param {(name: string, properties: Record<string, unknown>) => void} deps.emit sends one event
 * @param {{ mic: string | null, system: string | null }} deps.fallback why Chromium captures a channel instead of the native module (fallbackPolicy.ts), or null
 * @param {() => boolean} deps.ownSpeechServer the user typed an address for OpenAI's speech
 * @param {() => Promise<{ inputs: number, outputs: number }>} deps.countDevices asks the system, which can take seconds, so only for a group of changes
 */
export function createMeetingAudioRecorder({ platform, emit, fallback, ownSpeechServer, countDevices, now, defer, setTimer, clearTimer }) {
  let meeting = null
  let deniedAt = null
  /** Who transcribes each channel: a provider is built once and used in many meetings. */
  const speech = { mic: null, system: null }

  // ── Events wait for the next turn of the event loop ──
  const waiting = []
  let due = false
  function flush() {
    due = false
    while (waiting.length) { try { waiting.shift()() } catch { /* one event less */ } }
  }
  function later(fn) {
    waiting.push(fn)
    if (due) return
    due = true
    try { defer(flush) } catch { due = false /* the meeting's end sends it */ }
  }
  /** Sends `name` for a channel unless it has had its share of them. `properties` may be a function, called when it is sent. */
  function tell(name, c, properties) {
    const sent = c.sent[name] ?? 0
    if (sent >= (MAX[name] ?? Infinity)) return
    c.sent[name] = sent + 1
    later(() => emit(name, { channel: c.channel, ...(typeof properties === 'function' ? properties() : properties) }))
  }

  const chromium = (channel) => !!fallback?.[channel]
  const backendOf = (channel, capture) => {
    let backend = ''
    if (channel === 'system') { try { backend = capture?.backend?.() ?? '' } catch { /* not said */ } }
    return captureBackend(platform, { channel, backend, chromium: chromium(channel) })
  }

  function newMeeting(audioOff) {
    const channel = (name) => ({
      channel: name,
      opened: null, // the capture that was started last
      run: null, // the one whose audio arrives
      runs: new Map(), // every capture that gave audio and has not stopped: its backend
      backend: null, // of the last one that gave audio
      device: 'unknown',
      unheard: 0, // seconds of sound sent to the speech provider
      lines: 0,
      noText: false,
      fellBack: false,
      denied: false,
      connected: false,
      toldOpen: false, // connected, and no drop was told since
      waitingSince: null,
      standIn: null,
      sent: {},
    })
    return { audioOff, meter: createMeetingAudioMeter(), channels: { mic: channel('mic'), system: channel('system') }, errors: new WeakSet(), devices: null }
  }
  const channelOf = (name) => (meeting && Object.hasOwn(meeting.channels, name) ? meeting.channels[name] : null)

  function sendDevices(m, counts) {
    const d = m.devices
    if (!d) return
    m.devices = null
    emit('audio_devices_changed', { ...counts, default_input_changed: d.input, default_output_changed: d.output })
  }

  function denied(c) {
    if (c.denied) return
    c.denied = true
    later(() => emit('capture_failed', {
      channel: c.channel, capture_backend: backendOf(c.channel, c.opened), error_code: 'permission_denied',
      error_message: 'Audio capture failed: the system does not allow it (permission_denied)', expected: true,
    }))
  }

  const methods = {
    /** A meeting has begun and has its id. `audioOff`: the user has meetings without audio on (Ambient AI Chat). */
    begin(options) {
      waiting.length = 0
      if (meeting?.devices) clearTimer(meeting.devices.timer)
      meeting = newMeeting(options?.audioOff === true)
      if (deniedAt !== null && now() - deniedAt < DENIED_JUST_BEFORE_MS) denied(meeting.channels.system)
      deniedAt = null
    },

    /** The meeting is over and its last lines are in: sends the two meeting_audio. Once; its id must still be set. */
    end() {
      const m = meeting
      if (!m) return
      flush()
      if (m.devices) { try { clearTimer(m.devices.timer) } catch { /* it finds no meeting */ } }
      try { sendDevices(m) } catch { /* the summary matters more */ }
      meeting = null
      for (const counts of m.meter.summary()) {
        const c = m.channels[counts.channel]
        const off = m.audioOff && !c.opened
        const route = c.standIn ? routeOf(c.standIn) : speech[c.channel]?.route ?? 'unknown'
        emit('meeting_audio', {
          ...counts,
          stt_route: off ? 'off' : route,
          capture_backend: off ? 'off' : c.backend ?? (c.opened ? backendOf(c.channel, c.opened) : 'none'),
          device_kind: c.device,
        })
      }
    },

    /** A finished line of transcript. */
    finalLine(channel) {
      const c = channelOf(channel)
      if (!c) return
      c.lines++
      meeting.meter.addFinalLine(channel)
    },

    /** The device a channel uses. The name is turned into its kind here and not kept. */
    device(channel, name) {
      const c = channelOf(channel)
      if (c && name) c.device = deviceKind(platform, name)
    },

    /** A capture was started. `capture`: the same object for this capture every time; its `backend()` asks the native module. */
    captureOpened(channel, capture) {
      const c = channelOf(channel)
      if (!c) return
      c.opened = capture
      const reason = fallback?.[channel]
      if (!reason || c.fellBack) return
      c.fellBack = true
      // What the native module would have used: on macOS the tap, which it tries first (speaker/macos.rs).
      const from = channel === 'mic' ? captureBackend(platform, { channel }) : captureBackend(platform, { channel, backend: platform === 'darwin' ? 'coreaudio' : '' })
      if (reason === 'native_module_missing') tell('capture_failed', c, { capture_backend: from, error_code: reason, error_message: NATIVE_MODULE_MISSING })
      later(() => emit('capture_fallback', { from, to: 'chromium_fallback', reason }))
    },

    captureStopped(channel, capture) {
      const c = channelOf(channel)
      const run = c?.runs.get(capture)
      if (!run) return
      c.runs.delete(capture)
      if (c.run === run) c.run = null
      tell('capture_stopped', c, () => ({ capture_backend: run.backend }))
    },

    /** The meeting's captures are about to be closed. One that opened and gave nothing can still say what it is; closed, it cannot. */
    capturesClosing() {
      for (const c of Object.values(meeting?.channels ?? {})) if (c.opened && !c.backend) c.backend = backendOf(c.channel, c.opened)
    },

    /** A capture's error, from its event or thrown by its start: the same one twice is one. */
    captureFailed(channel, err, capture) {
      const c = channelOf(channel)
      if (!c || DEFAULT_MIC_MOVED.test(messageOf(err))) return
      if (err !== null && typeof err === 'object') {
        if (meeting.errors.has(err)) return
        meeting.errors.add(err)
      }
      const run = c.runs.get(capture)
      if (run) {
        c.runs.delete(capture)
        if (c.run === run) c.run = null
      }
      tell('capture_failed', c, () => ({ capture_backend: run?.backend ?? backendOf(channel, capture), ...captureErrorFields(err) }))
    },

    /** The system refuses the computer's sound. Normal, and once per meeting. */
    permissionDenied() {
      if (meeting) denied(meeting.channels.system)
      else deniedAt = now()
    },

    /** The system's default microphone ('input') or speaker ('output') is another one. */
    deviceChanged(which) {
      if (!meeting || (which !== 'input' && which !== 'output')) return
      const m = meeting
      if (!m.devices) {
        m.devices = { input: false, output: false, timer: null }
        m.devices[which] = true
        m.devices.timer = setTimer(async () => {
          if (meeting !== m) return
          let counts
          try { counts = await countDevices() } catch { /* sent without */ }
          // Ended while it was counted: end() has sent it.
          if (meeting === m) { try { sendDevices(m, counts) } catch { /* one event less */ } }
        }, DEVICE_BURST_MS)
      }
      m.devices[which] = true
    },

    /** Who transcribes a channel from now on. `id`: the provider's own; 'none' when there is none, with `noKey` when one is chosen that has no key. */
    sttBuilt(channel, id, about) {
      if (!Object.hasOwn(speech, channel)) return
      let ownServer = true
      try { ownServer = ownSpeechServer() === true } catch { /* then it may be theirs */ }
      const provider = speechProviderToSend(id, { ownServer })
      speech[channel] = { provider, route: about?.noKey ? 'no_key' : routeOf(provider), streaming: about?.streaming === true }
      const c = channelOf(channel)
      if (c) Object.assign(c, { standIn: null, connected: false, toldOpen: false, waitingSince: null })
    },
    sttStarted(channel) {
      const c = channelOf(channel)
      if (c && !c.connected) c.waitingSince = now()
    },
    sttStopped(channel) {
      const c = channelOf(channel)
      if (c) Object.assign(c, { connected: false, waitingSince: null })
    },
    /**
     * The provider's connection is open. `reopen`: why the class opened a new
     * one, in its own words ('none': it is the same one, said again); without
     * them it is the first one, or the app stopped and started the class.
     * While a stand-in leads, the one that is down opens one every minute:
     * not told.
     */
    sttConnected(channel, reopen) {
      const c = channelOf(channel)
      const s = speech[channel]
      if (!c || !s) return
      const onPurpose = NOT_A_DROP.has(reopen)
      const unchanged = c.toldOpen && onPurpose
      const dropped = c.toldOpen && !onPurpose && (c.connected || !!reopen)
      const ms = !dropped && !c.connected && c.waitingSince !== null ? Math.max(0, Math.round(now() - c.waitingSince)) : undefined
      c.connected = c.toldOpen = true
      c.waitingSince = null
      if (c.standIn || unchanged) return
      if (dropped) tell('stt_reconnect', c, { provider: s.provider, reason: reopen === 'closed' ? 'closed' : 'unknown' })
      tell('stt_connected', c, { provider: s.provider, stt_route: s.route, ms })
    },
    /** The provider lost its connection and is getting it back, unless its error says that it lost none. */
    sttRetry(channel, err, httpStatus) {
      const c = channelOf(channel)
      const s = speech[channel]
      if (!c || !s?.streaming || NOT_A_DROP.has(err?.reopen)) return
      if (c.connected || c.waitingSince === null) c.waitingSince = now()
      c.connected = c.toldOpen = false
      tell('stt_reconnect', c, { provider: s.provider, reason: sttReconnectReason(err, httpStatus) })
    },
    /** Another provider took the channel over (sttFailover.ts), or it went back to its own. */
    sttSwitched(channel, change) {
      const c = channelOf(channel)
      if (!c || !change) return
      let ownServer = true
      try { ownServer = ownSpeechServer() === true } catch { /* then it may be theirs */ }
      const [from, to] = [change.from, change.to].map((id) => speechProviderToSend(id, { ownServer }))
      c.standIn = change.reason === 'recovered' || change.reason === 'exhausted' ? null : to
      tell('stt_failover', c, { from, to, reason: change.reason })
    },
  }

  const recorder = {}
  for (const [name, fn] of Object.entries(methods)) recorder[name] = (...args) => { try { fn(...args) } catch { /* never into the caller */ } }

  /**
   * One chunk, as it came from the capture. `heard`: it went to the speech
   * provider as it is (not muted, not paused). Runs for every chunk of every
   * meeting: counters only, and nothing is sent from here.
   */
  recorder.audio = (channel, chunk, sampleRate, heard, capture) => {
    if (!meeting) return
    try {
      const c = meeting.channels[channel]
      const sound = meeting.meter.addPcm16(channel, chunk, sampleRate)
      if (!c.run || c.run.capture !== capture) {
        const run = { capture, backend: 'unknown' }
        c.run = run
        c.runs.set(capture, run)
        later(() => { c.backend = run.backend = backendOf(channel, capture) })
        tell('capture_started', c, () => ({ capture_backend: run.backend }))
      }
      if (sound === 0 || !heard) return
      c.unheard += sound
      if (c.noText || c.lines > 0 || c.unheard < NO_TEXT_AFTER_S - 1e-6) return
      const route = speech[channel]?.route
      if (!route || route === 'none' || route === 'no_key') return
      c.noText = true
      tell('stt_no_text', c, { seconds_with_sound: tenths(c.unheard) })
    } catch { /* never into the audio path */ }
  }
  return recorder
}
