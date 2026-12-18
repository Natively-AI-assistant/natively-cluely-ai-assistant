// A window's error, as main turns it into renderer_error (2026-12-17, plan C3).
//
// The renderer is not trusted. A window sends { source, name, message, stack,
// componentStack } over IPC (src/lib/rendererErrorReport.mjs); main reads only
// those fields, only as text, capped (readRendererPayload), and takes the window's
// name from the sender's own page, never from the payload (windowFromUrl).
//
// Ruling AR23: no content in renderer error text. A window's error often quotes
// what it was working on: a JSON parse error quotes the text it could not read
// (an answer, a transcript), a React error can quote a prop's value. Before the
// scrubber (scrubCore.mjs, unchanged) every quoted span becomes "…" and anything
// after a JSON position marker is cut (stripQuotedText). The component is the
// nearest one in React's component stack, and only a name that reads as an
// identifier (componentFrom).
//
// At most RENDERER_ERROR_MAX a launch across all windows, and an error seen
// before (same type, message and place) counts once (createRendererErrorReporter).
//
// Pure: no electron, no fs, no platform branch. The path shapes of macOS and
// Windows are read by the same code (scrubCore's error_where).

import { errorFields, scrubErrorMessage } from './scrubCore.mjs'

export const RENDERER_ERROR_MAX = 10
export const RENDERER_SOURCES = ['boundary', 'onerror', 'unhandledrejection']
/** Every window's ?window= name (WindowHelper, SettingsWindowHelper, …), and 'other' for one this list does not know. */
export const RENDERER_WINDOWS = ['launcher', 'overlay', 'overlay-pill', 'overlay-toggle', 'settings', 'model-selector', 'cropper', 'notes', 'other']
/** The most main reads of each text. The stack is kept from its end, where its frames are. */
export const PAYLOAD_LIMITS = { name: 60, message: 2000, stack: 16_384, componentStack: 4096 }

const KNOWN_WINDOWS = new Set(RENDERER_WINDOWS.filter((w) => w !== 'other'))
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The window a page is, from its URL: the ?window= name of one of our pages, or
 * null for a page that is not ours (a data: page, devtools, the capture host).
 * Our pages: dist/index.html from the app (file://, macOS or Windows) or the dev
 * server on this machine. No ?window= is the launcher (main.ts's default).
 */
export function windowFromUrl(url) {
  try {
    if (typeof url !== 'string' || !url || url.length > 8192) return null
    const u = new URL(url)
    const ours = (u.protocol === 'file:' && /\/dist\/index\.html$/i.test(u.pathname))
      || ((u.protocol === 'http:' || u.protocol === 'https:') && LOCAL_HOSTS.has(u.hostname))
    if (!ours) return null
    const tag = u.searchParams.get('window')
    if (!tag) return 'launcher'
    return KNOWN_WINDOWS.has(tag) ? tag : 'other'
  } catch {
    return null
  }
}

// V8's JSON.parse excerpt: from its first quote to " is not valid JSON". It
// quotes the text it could not read, with that text's own quotes unescaped
// ('..."answer": I led the "...'), so it is one span however it pairs.
const JSON_VERDICT = ' is not valid JSON'
const FIRST_QUOTE = /(?:\.\.\.)?["“]/
// "... in JSON at position 42 (line 1 column 43)": nothing after the position.
const JSON_POSITION = /(\bat position \d+)[\s\S]*$/
// Quoted spans, left to right, the outermost first. A quote may hold escaped
// quotes (\"), and a single-quoted one apostrophes inside words (Ann's). A
// single quote opens only where a word does not go on (not the t in can't). A
// span that never closes runs to the end of the text.
const QUOTED = new RegExp([
  String.raw`"(?:[^"\\]|\\[\s\S])*(?:"|$)`,
  String.raw`\x60(?:[^\x60\\]|\\[\s\S])*(?:\x60|$)`,
  String.raw`“[^”]*(?:”|$)`,
  String.raw`‘[^’]*(?:’|$)`,
  String.raw`(?<![\p{L}\p{N}_])'(?:[^'\\]|\\[\s\S]|'(?=[\p{L}\p{N}]))*(?:'|$)`,
].join('|'), 'gu')
// V8's "(reading 'x')" / "(setting 'x')": a property name, which is code.
const PROPERTY_NAME = /^'(?:[A-Za-z_$][\w$]{0,63}|\d{1,9})'$/
const PROPERTY_BEFORE = /\((?:reading|setting) $/
// A closing double quote with nothing that opened it: what follows it is cut too.
const STRAY_QUOTE = /[”][\s\S]*$/
// Ruling AR24: an error thrown in main reaches a window's invoke as
// "Error invoking remote method '<channel>': <Class>: <main's message>". The
// channel is ours and the class is code; main's message can hold a file name
// or a server's reply, so nothing else of it is kept.
const REMOTE_INVOKE = /^Error invoking remote method '([^'\r\n]*)': ?([\s\S]*)$/
const CHANNEL = /^[A-Za-z0-9][\w:.\/-]{0,79}$/
const CLASS_NAME = /^([A-Za-z_$][\w$]{0,59})(?::|$)/

/** "Error invoking remote method <channel>: <Class>", or null when `text` is not that shape. */
function remoteInvokeText(text) {
  const m = REMOTE_INVOKE.exec(text)
  if (!m) return null
  const channel = CHANNEL.test(m[1]) ? m[1] : '"…"'
  const cls = CLASS_NAME.exec(m[2])?.[1]
  return `Error invoking remote method ${channel}${cls ? `: ${cls}` : ''}`
}

// The V8 and Chromium messages that print a value without quotes, each with
// its value replaced (the probes in the test file are the real messages).
const BARE_VALUES = [
  // 'x' in text: "Cannot use 'in' operator to search for 'x' in <the string>"
  [/(\bto search for [\s\S]*? in )[\s\S]*$/, '$1"…"'],
  // new RegExp(text): "Invalid regular expression: /<pattern>/<flags>: <reason>"
  [/(\bInvalid regular expression: )\/[\s\S]*\/[a-z]*(: )/, '$1"…"$2'],
  // BigInt(text): "Cannot convert <value> to a BigInt"
  [/(\bCannot convert )[\s\S]*?( to a BigInt)/, '$1"…"$2'],
  // Intl: "Invalid language tag: <tag>", "Invalid currency code : <code>",
  // "Invalid time zone specified: <zone>" (and any other "Invalid …: <value>")
  [/(\bInvalid (?!regular expression)[A-Za-z ]{1,40}? ?: )[\s\S]*$/, '$1"…"'],
  // Intl: "Value <value> out of range for … options property …"
  [/(\bValue )[\s\S]*?( out of range for )/, '$1"…"$2'],
  // structuredClone, postMessage: "<value> could not be cloned."
  [/(\bon '[^'\n]*': )[\s\S]*?( could not be cloned)/, '$1"…"$2'],
  [/^(?!Failed to execute)[\s\S]*?( could not be cloned)/, '"…"$1'],
]

/**
 * A renderer error's text with what it quoted removed: every quoted span is "…",
 * nothing after a JSON position marker, only the first line (a parser's message
 * quotes its input on the lines below), and the value V8 prints bare in a few
 * messages (BARE_VALUES) is "…" too. An error from main through invoke keeps
 * only its channel and class (AR24, remoteInvokeText). Not the scrubber (paths, keys, emails):
 * that runs after this. Never throws.
 */
export function stripQuotedText(text) {
  try {
    if (typeof text !== 'string') return ''
    const remote = remoteInvokeText(text.slice(0, PAYLOAD_LIMITS.message))
    if (remote !== null) return remote
    // Bounded: main reads at most this much of a message (an open quote at the cut runs to the end).
    let s = text.slice(0, PAYLOAD_LIMITS.message).replace(JSON_POSITION, '$1')
    const verdict = s.lastIndexOf(JSON_VERDICT)
    if (verdict > 0) {
      const first = FIRST_QUOTE.exec(s.slice(0, verdict))
      if (first) s = `${s.slice(0, first.index)}"…"${s.slice(verdict)}`
    }
    s = s.split(/\r?\n|\r/, 1)[0]
    for (const [re, to] of BARE_VALUES) s = s.replace(re, to)
    s = s.replace(QUOTED, (span, at, whole) => {
      if (span === '"…"') return span
      const property = PROPERTY_NAME.test(span) && PROPERTY_BEFORE.test(whole.slice(Math.max(0, at - 9), at)) && whole[at + span.length] === ')'
      return property ? span : '"…"'
    })
    return s.replace(STRAY_QUOTE, '').trimEnd()
  } catch {
    return ''
  }
}

const IDENTIFIER = /^[A-Za-z_$][\w$]{0,59}$/
// A host element in a component stack ("at div", "in span"): a tag with no location.
const HOST_ELEMENT = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const STACK_ENTRY = /^\s*(?:at|in)\s+(.*)$/

/**
 * The nearest component in React's component stack, when its name reads as an
 * identifier; host elements (div, span) are skipped. Never a prop or a text: a
 * component stack holds names and locations only, and anything that is not one
 * name gives undefined.
 */
export function componentFrom(componentStack) {
  try {
    if (typeof componentStack !== 'string') return undefined
    for (const line of componentStack.slice(0, PAYLOAD_LIMITS.componentStack).split('\n')) {
      const m = STACK_ENTRY.exec(line)
      if (!m) continue
      const rest = m[1].trim()
      const open = rest.indexOf(' (')
      const name = open >= 0 ? rest.slice(0, open) : rest
      if (open < 0 && HOST_ELEMENT.test(name)) continue
      return IDENTIFIER.test(name) ? name : undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

/** A field as text: a string capped, a finite number made text, anything else ''. */
function textOf(v, max, fromEnd = false) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max)
  if (typeof v !== 'string') return ''
  if (v.length <= max) return v
  return fromEnd ? v.slice(-max) : v.slice(0, max)
}

/**
 * What main reads of a window's payload: a plain object whose source is one of
 * RENDERER_SOURCES, its four texts capped. Every other field (a window name
 * included) is not read. null for anything else. Never throws.
 */
export function readRendererPayload(raw) {
  try {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const proto = Object.getPrototypeOf(raw)
    if (proto !== Object.prototype && proto !== null) return null
    const own = (k) => (Object.prototype.hasOwnProperty.call(raw, k) ? raw[k] : undefined)
    const source = own('source')
    if (typeof source !== 'string' || !RENDERER_SOURCES.includes(source)) return null
    return {
      source,
      name: textOf(own('name'), PAYLOAD_LIMITS.name),
      message: textOf(own('message'), PAYLOAD_LIMITS.message),
      stack: textOf(own('stack'), PAYLOAD_LIMITS.stack, true),
      componentStack: textOf(own('componentStack'), PAYLOAD_LIMITS.componentStack),
    }
  } catch {
    return null
  }
}

/**
 * renderer_error's properties for a payload readRendererPayload accepted.
 * error_where is read from the stack with the message as it came (so the frames
 * are found behind it); error_message is the message with its quotes removed,
 * then scrubbed, at most 300 characters.
 */
export function rendererErrorProps(windowName, payload) {
  const fields = errorFields({ name: payload.name, message: payload.message, stack: payload.stack })
  const props = { source: payload.source, window: windowName }
  const component = componentFrom(payload.componentStack)
  if (component) props.component = component
  props.error_type = payload.name ? fields.error_type : 'Error'
  props.error_message = scrubErrorMessage(stripQuotedText(payload.message))
  if (fields.error_where) props.error_where = fields.error_where
  return props
}

/**
 * The reporter of one launch. report(window, raw) sends one renderer_error
 * through emit, unless the window is not one of ours, the payload is not one
 * readRendererPayload accepts, the same error (type, message, place) was sent
 * before, or `max` were sent already. Never throws.
 *
 * @param {{ emit: (name: 'renderer_error', props: Record<string, unknown>) => void, max?: number }} deps
 */
export function createRendererErrorReporter({ emit, max = RENDERER_ERROR_MAX }) {
  const seen = new Set()
  return {
    report(windowName, raw) {
      try {
        if (seen.size >= max) return
        if (typeof windowName !== 'string' || !RENDERER_WINDOWS.includes(windowName)) return
        const payload = readRendererPayload(raw)
        if (!payload) return
        const props = rendererErrorProps(windowName, payload)
        const key = `${props.error_type}\u0000${props.error_message}\u0000${props.error_where ?? ''}`
        if (seen.has(key)) return
        seen.add(key)
        emit('renderer_error', props)
      } catch { /* diagnostics never break the app */ }
    },
  }
}
