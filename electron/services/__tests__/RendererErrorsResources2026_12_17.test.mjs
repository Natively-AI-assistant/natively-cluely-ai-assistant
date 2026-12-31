// Renderer errors and resources as diagnostic events (2026-12-17, plan C3, Task 9):
// telemetry/rendererErrorsCore.mjs (what a window's error becomes), src/lib/
// rendererErrorReport.mjs (what a window sends), telemetry/resourceCore.mjs (memory
// and CPU from the heartbeat), telemetry/appHealth.ts (the sender) and their wiring
// in preload.ts, ipcHandlers.ts, main.ts, src/main.tsx and ErrorBoundary.tsx.
//
// Ruling AR23: no content in renderer error text. Every message used below is one
// V8 really produced, made here by running the code that throws it.
//
// Nothing here depends on the machine: the path shapes of macOS and Windows are
// both strings in the tests, and process.platform is never touched. The sender,
// TelemetryService and the desktop relay are bundled from source with esbuild and
// run on a folder of their own; nothing is sent over the network.
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'
import {
  RENDERER_ERROR_MAX, RENDERER_SOURCES, RENDERER_WINDOWS, PAYLOAD_LIMITS,
  windowFromUrl, stripQuotedText, componentFrom, readRendererPayload, rendererErrorProps, createRendererErrorReporter,
} from '../telemetry/rendererErrorsCore.mjs'
import { MEMORY_HIGH_MB, createResourceSummary, totalsFromMetrics, createResourceMonitor } from '../telemetry/resourceCore.mjs'
import { RENDERER_SEND_MAX, createRendererErrorReport } from '../../../src/lib/rendererErrorReport.mjs'
import { catalogueEntries } from '../telemetry/catalogueCore.mjs'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const CATALOGUE = catalogueEntries(JSON.parse(read('electron/services/telemetry/eventCatalogue.json')))
const entry = (name) => CATALOGUE.find((e) => e.name === name)

/** The message V8 gives for what `fn` throws. */
function thrown(fn) {
  try { fn() } catch (e) { return e }
  throw new Error('did not throw')
}

// What an answer, a transcript and a résumé look like when a parse error quotes them.
const ANSWER = `{"answer": "I led the migration at Acmecorp, it's what \\"Zorblat\\" asked for", "q": Tell me about Globexia and 'Initrode'}`
const ANSWER_WORDS = ['Acmecorp', 'Zorblat', 'Globexia', 'Initrode', 'migration', 'Tell me', 'answer']
const noWords = (text, words = ANSWER_WORDS) => { for (const w of words) assert.ok(!text.includes(w), `"${w}" in ${text}`) }

// ── The text removal (AR23) ──────────────────────────────────────────────────

describe('stripQuotedText: no content in renderer error text', () => {
  test('JSON.parse of answer-like text, in every shape V8 quotes it', () => {
    const inputs = [
      ANSWER,
      `Tell me about "Acmecorp" and 'Globexia'`,
      `{"answer": I led the migration at Acmecorp}`,
      `{"answer": "ok", "q": Tell me about Globexia and its "CEO" today}`,
      `"I led the migration at Acmecorp"x`,
      `{"answer": "Zorblat\n said 'Initrode'"}`,
      `“Acmecorp”`,
    ]
    for (const input of inputs) {
      const message = thrown(() => JSON.parse(input)).message
      const out = stripQuotedText(message)
      noWords(out)
      assert.ok(out.length <= message.length + 3, out)
    }
    // The real shapes, so a change in V8 is seen here.
    assert.equal(stripQuotedText(thrown(() => JSON.parse(`Tell me about "Acmecorp"`)).message), 'Unexpected token "…", "…" is not valid JSON')
    assert.equal(stripQuotedText(thrown(() => JSON.parse(`{"answer": I led the migration at Acmecorp}`)).message), 'Unexpected token "…", "…" is not valid JSON')
  })

  test('everything after a JSON position marker is cut', () => {
    const message = thrown(() => JSON.parse(`{"a": 1} I led the migration at Acmecorp`)).message
    assert.match(message, /at position \d+ \(line 1 column \d+\)$/)
    assert.equal(stripQuotedText(message), message.replace(/ \(line.*$/, ''))
    assert.equal(stripQuotedText('Expected property name or \'}\' in JSON at position 1 (line 1 column 2) Acmecorp'), 'Expected property name or "…" in JSON at position 1')
  })

  test('Cannot read properties of undefined (reading \'x\'): the property name stays, it is code', () => {
    const message = thrown(() => { const o = undefined; return o.x }).message
    assert.equal(message, "Cannot read properties of undefined (reading 'x')")
    assert.equal(stripQuotedText(message), message)
    assert.equal(stripQuotedText(thrown(() => null.foo_bar).message), "Cannot read properties of null (reading 'foo_bar')")
    // Not an identifier: removed.
    assert.equal(stripQuotedText("Cannot read properties of undefined (reading 'Ann Lee')"), 'Cannot read properties of undefined (reading "…")')
  })

  test('every quote kind goes, escaped quotes and apostrophes inside it included; an unclosed one runs to the end', () => {
    assert.equal(stripQuotedText('Unknown mode "Tell me about \\"Acmecorp\\" please" here'), 'Unknown mode "…" here')
    assert.equal(stripQuotedText("Unknown mode 'Ann's project at Acmecorp' here"), 'Unknown mode "…" here')
    assert.equal(stripQuotedText('Bad `Acmecorp ${x}` and “Globexia” and ‘Initrode’'), 'Bad "…" and "…" and "…"')
    assert.equal(stripQuotedText('Bad value "Acmecorp is where I led'), 'Bad value "…"')
    assert.equal(stripQuotedText("Bad value 'Acmecorp is where I led"), 'Bad value "…"')
    assert.equal(stripQuotedText('Bad value Acmecorp” is where'), 'Bad value Acmecorp')
    // Apostrophes in words are not quotes.
    assert.equal(stripQuotedText("Can't render: the list doesn't exist"), "Can't render: the list doesn't exist")
  })

  test('the V8 messages that print a value without quotes: the value goes, the reason stays', () => {
    const text = 'Tell me about Acmecorp and Globexia'
    const probes = [
      [() => 'x' in text, "Cannot use \"…\" operator to search for \"…\" in \"…\""],
      [() => new RegExp('Tell me (Acmecorp'), 'Invalid regular expression: "…": Unterminated group'],
      [() => BigInt(text), 'Cannot convert "…" to a BigInt'],
      [() => new Intl.DateTimeFormat(text), 'Invalid language tag: "…"'],
      [() => new Intl.NumberFormat('en', { style: 'currency', currency: text }), 'Invalid currency code : "…"'],
      [() => new Intl.DateTimeFormat('en', { timeZone: text }), 'Invalid time zone specified: "…"'],
      [() => new Intl.DisplayNames('en', { type: text }), 'Value "…" out of range for Intl.DisplayNames options property type'],
      [() => structuredClone(Symbol(text)), '"…" could not be cloned.'],
    ]
    for (const [fn, want] of probes) {
      const message = thrown(fn).message
      assert.ok(message.includes('Acmecorp'), `V8 still prints the value: ${message}`)
      assert.equal(stripQuotedText(message), want, message)
    }
    // Chromium's wording of the clone error keeps its code part.
    assert.equal(stripQuotedText("Failed to execute 'structuredClone' on 'Window': Symbol(Tell me Acmecorp) could not be cloned."), 'Failed to execute "…" on "…": "…" could not be cloned.')
  })

  test('only the first line: a parser quotes its input on the lines below', () => {
    const message = 'Parse error on line 2:\nTell me about Acmecorp and Globexia\n--------^\nExpecting \'SEMI\', got \'NEWLINE\''
    assert.equal(stripQuotedText(message), 'Parse error on line 2:')
    assert.equal(stripQuotedText('Converting circular structure to JSON\r\n    --> starting at object with constructor \'Acmecorp\''), 'Converting circular structure to JSON')
    // A JSON excerpt that holds a newline is still one span.
    assert.equal(stripQuotedText(thrown(() => JSON.parse('Tell\nme about Acmecorp')).message), 'Unexpected token "…", "…" is not valid JSON')
  })

  test('AR24: an error from main through invoke keeps the channel and the class, nothing of the main message', () => {
    const message = "Error invoking remote method 'modes:upload-reference-file': Error: Jane_Doe_resume.pdf is empty"
    assert.equal(stripQuotedText(message), 'Error invoking remote method modes:upload-reference-file: Error')
    assert.equal(stripQuotedText("Error invoking remote method 'gemini-chat': TypeError: Cannot read properties of undefined (reading 'x') at Jane_Doe_resume.pdf"), 'Error invoking remote method gemini-chat: TypeError')
    // No class name in the rest (a non-Error was thrown, or Electron's own text): only the channel.
    assert.equal(stripQuotedText("Error invoking remote method 'codex:login': Jane Doe said no"), 'Error invoking remote method codex:login')
    // A channel that is not channel-shaped is not kept.
    assert.equal(stripQuotedText("Error invoking remote method 'Jane Doe resume': Error: x"), 'Error invoking remote method "…": Error')
    // Multi-line rest: nothing of it.
    assert.equal(stripQuotedText("Error invoking remote method 'a:b': Error: line one\nJane_Doe_resume.pdf"), 'Error invoking remote method a:b: Error')
    for (const source of ['unhandledrejection', 'onerror']) {
      const out = []
      const reporter = createRendererErrorReporter({ emit: (name, props) => out.push({ name, props }) })
      const stack = `Error: ${message}\n    at EventEmitter.<anonymous> (node:electron/js2c/renderer_init:2:3)\n    at upload (http://localhost:5180/src/components/ModesSettings.tsx:88:7)`
      reporter.report('launcher', { source, name: 'Error', message, stack })
      assert.equal(out[0].props.error_message, 'Error invoking remote method modes:upload-reference-file: Error')
      assert.equal(out[0].props.error_where, 'ModesSettings.tsx:88')
      assert.ok(!/Jane|resume/.test(JSON.stringify(out)), JSON.stringify(out))
    }
    // A normal V8 message is untouched by this rule.
    for (const m of ["Cannot read properties of undefined (reading 'x')", 'x.map is not a function', 'Maximum call stack size exceeded']) assert.equal(stripQuotedText(m), m)
  })

  test('a React minified error: its args (prop values) do not survive the scrubber', () => {
    const message = 'Minified React error #31; visit https://react.dev/errors/31?args[]=object%20with%20keys%20%7BAcmecorp%2C%20Globexia%7D for the full message or use the non-minified dev environment for full errors and additional helpful warnings.'
    const props = rendererErrorProps('overlay', readRendererPayload({ source: 'boundary', name: 'Error', message, stack: '' }))
    noWords(JSON.stringify(props))
    assert.match(props.error_message, /^Minified React error #31; visit https:\/\/react\.dev\/errors\/31\?\[query\] for the full message/)
  })

  test('never throws, and is linear on a long text', () => {
    for (const v of [undefined, null, 42, {}, '', '"', "'", '`', '“', '\\', 'x'.repeat(10)]) assert.doesNotThrow(() => stripQuotedText(v))
    const t0 = performance.now()
    stripQuotedText(`"${'a\\"'.repeat(200_000)}`)
    stripQuotedText(`${"a'b ".repeat(200_000)}`)
    assert.ok(performance.now() - t0 < 1000, 'fast on 1 MB')
  })
})

describe('componentFrom: the nearest component name, never a prop or a text', () => {
  test('React 19 component stacks, dev and packaged', () => {
    const dev = '\n    at AnswerCard (http://localhost:5180/src/components/AnswerCard.tsx:12:3)\n    at div\n    at ErrorBoundary (http://localhost:5180/src/components/ErrorBoundary.tsx:20:5)'
    assert.equal(componentFrom(dev), 'AnswerCard')
    const hostFirst = '\n    at span\n    at div\n    at MeetingNotes (file:///C:/Program%20Files/Natively/resources/app.asar/dist/assets/index-abc.js:1:234)\n    at App'
    assert.equal(componentFrom(hostFirst), 'MeetingNotes')
    assert.equal(componentFrom('\n    at Xt (file:///Applications/Natively.app/Contents/Resources/app.asar/dist/assets/index-abc.js:1:2)'), 'Xt')
    assert.equal(componentFrom('\n    in Bomb (at App.js:12)\n    in div'), 'Bomb')
  })

  test('only if the nearest one looks like an identifier', () => {
    assert.equal(componentFrom('\n    at Tell me about Acmecorp (http://x/src/a.tsx:1:1)\n    at AnswerCard (x)'), undefined)
    assert.equal(componentFrom('\n    at "Acmecorp" (x)'), undefined)
    assert.equal(componentFrom(`\n    at ${'A'.repeat(200)} (x)`), undefined)
    for (const v of [undefined, null, 1, {}, '', 'no frames here']) assert.equal(componentFrom(v), undefined)
  })
})

// ── The IPC boundary: what main accepts from a window ────────────────────────

describe('readRendererPayload: the renderer is not trusted', () => {
  test('only plain strings (and numbers made text) in known fields, capped; anything else is ignored', () => {
    const ok = readRendererPayload({ source: 'onerror', name: 'TypeError', message: 'x', stack: 's', componentStack: 'c', window: 'settings', extra: { a: 1 } })
    assert.deepEqual(ok, { source: 'onerror', name: 'TypeError', message: 'x', stack: 's', componentStack: 'c' })
    // An object instead of a string: that field is not read.
    assert.deepEqual(readRendererPayload({ source: 'boundary', name: { toString() { return 'Acmecorp' } }, message: ['Acmecorp'] }), { source: 'boundary', name: '', message: '', stack: '', componentStack: '' })
    assert.equal(readRendererPayload({ source: 'boundary', message: 42 }).message, '42')
    // A source outside the list, or no plain object: the whole payload is ignored.
    for (const bad of [undefined, null, 'x', 42, [], ['onerror'], { source: 'Acmecorp' }, { source: { s: 1 } }, new Map(), Object.create({ source: 'onerror' })]) {
      assert.equal(readRendererPayload(bad), null, String(bad))
    }
    const big = readRendererPayload({ source: 'onerror', name: 'N'.repeat(1e5), message: 'm'.repeat(1 << 20), stack: `${'h'.repeat(1 << 20)}\n    at f (http://localhost:5180/src/App.tsx:4:1)`, componentStack: 'c'.repeat(1 << 20) })
    assert.equal(big.name.length, PAYLOAD_LIMITS.name)
    assert.equal(big.message.length, PAYLOAD_LIMITS.message)
    assert.equal(big.componentStack.length, PAYLOAD_LIMITS.componentStack)
    assert.equal(big.stack.length, PAYLOAD_LIMITS.stack)
    assert.ok(big.stack.endsWith('App.tsx:4:1)'), 'the stack keeps its frames (its tail)')
    // A getter that throws (a Proxy) is ignored, never thrown.
    const hostile = new Proxy({}, { get() { throw new Error('no') }, getPrototypeOf() { throw new Error('no') }, ownKeys() { throw new Error('no') } })
    assert.doesNotThrow(() => readRendererPayload(hostile))
    assert.equal(readRendererPayload(hostile), null)
  })

  test('window comes from the sender\'s own page: the ?window= name from a fixed list', () => {
    const app = [
      'file:///Applications/Natively.app/Contents/Resources/app.asar/dist/index.html',
      'file:///C:/Users/Zo%C3%AB/AppData/Local/Programs/natively/resources/app.asar/dist/index.html',
      'file://C:\\Users\\Zoë\\AppData\\Local\\Programs\\natively\\resources\\app.asar\\dist\\index.html',
      'http://localhost:5180/', 'http://127.0.0.1:5181/',
    ]
    for (const base of app) {
      for (const name of ['launcher', 'overlay', 'overlay-pill', 'overlay-toggle', 'settings', 'model-selector', 'cropper', 'notes']) {
        assert.equal(windowFromUrl(`${base}?window=${name}`), name, `${base} ${name}`)
      }
      assert.equal(windowFromUrl(base), 'launcher', 'no tag: the launcher')
      assert.equal(windowFromUrl(`${base}?window=launcher&isolate=shell`), 'launcher')
      assert.equal(windowFromUrl(`${base}?window=Acmecorp`), 'other')
    }
    // Not one of our pages: nothing is read from it.
    for (const url of ['data:text/html;charset=utf-8,%3Ch1%3E', 'devtools://devtools/bundled/x.html', 'file:///Applications/Natively.app/Contents/Resources/app.asar/dist-electron/electron/audio/fallback/capture.html', 'https://example.com/?window=overlay', 'about:blank', '', undefined, 42, 'not a url']) {
      assert.equal(windowFromUrl(url), null, String(url))
    }
    for (const w of RENDERER_WINDOWS) assert.ok(entry('renderer_error').fields.window.values.includes(w), w)
  })
})

describe('createRendererErrorReporter: at most 10 a launch, identical ones once', () => {
  const sent = () => { const out = []; return { out, reporter: createRendererErrorReporter({ emit: (name, props) => out.push({ name, props }) }) } }
  const err = (i) => ({ source: 'onerror', name: 'TypeError', message: `Cannot read properties of undefined (reading 'f${i}')`, stack: `TypeError: x\n    at f (http://localhost:5180/src/App.tsx:${i + 1}:1)` })

  test('the 11th renderer error of a launch is not sent, across all windows', () => {
    const { out, reporter } = sent()
    const windows = ['launcher', 'overlay', 'settings']
    for (let i = 0; i < 15; i++) reporter.report(windows[i % 3], err(i))
    assert.equal(RENDERER_ERROR_MAX, 10)
    assert.equal(out.length, 10)
    assert.deepEqual(out.map((e) => e.props.window), Array.from({ length: 10 }, (_, i) => windows[i % 3]))
  })

  test('the same error 20 times counts once (same type, message and place), and the others still go', () => {
    const { out, reporter } = sent()
    for (let i = 0; i < 20; i++) reporter.report('overlay', { ...err(0), source: i % 2 ? 'boundary' : 'onerror' })
    assert.equal(out.length, 1)
    for (let i = 1; i < 30; i++) reporter.report('overlay', err(i))
    assert.equal(out.length, 10, 'one plus nine more')
  })

  test('a payload with a wrong window, an object instead of a string or a 1 MB message: window from the sender, the rest ignored or capped', () => {
    const { out, reporter } = sent()
    reporter.report('notes', { source: 'unhandledrejection', window: 'settings', name: 'Error', message: { text: 'Acmecorp' }, stack: 'Error\n    at a (http://localhost:5180/src/a.tsx:1:1)' })
    reporter.report('cropper', { source: 'onerror', name: 'Error', message: `Bad "${'Acmecorp '.repeat(130_000)}`, stack: '' })
    reporter.report('cropper', { source: 'onerror', name: 'Error', message: 'x'.repeat(1 << 20), stack: '' })
    reporter.report('overlay', { source: { a: 1 }, message: 'Acmecorp' })
    reporter.report('overlay', 'Acmecorp')
    reporter.report(null, err(1))
    reporter.report('Acmecorp', err(2))
    assert.deepEqual(out.map((e) => e.props.window), ['notes', 'cropper', 'cropper'])
    assert.equal(out[0].props.error_message, '')
    assert.equal(out[0].props.source, 'unhandledrejection')
    assert.equal(out[1].props.error_message, 'Bad "…"')
    assert.ok(out[2].props.error_message.length <= 300)
    noWords(JSON.stringify(out), ['Acmecorp'])
  })

  test('a JSON parse error of an answer-like text: the whole event as JSON contains none of that text', () => {
    const { out, reporter } = sent()
    for (const input of [ANSWER, `{"answer": I led the migration at Acmecorp}`, `{"a":1} Tell me about Globexia`]) {
      const e = thrown(() => JSON.parse(input))
      reporter.report('overlay', { source: 'unhandledrejection', name: e.name, message: e.message, stack: e.stack })
    }
    // The first two read the same once their quotes are gone (same type, message and place): one event.
    assert.deepEqual(out.map((e) => e.props.error_message), ['Unexpected token "…", "…" is not valid JSON', 'Unexpected non-whitespace character after JSON at position 8'])
    for (const ev of out) noWords(JSON.stringify(ev))
    for (const k of Object.keys(out[0].props)) assert.ok(['source', 'window', 'component', 'error_type', 'error_message', 'error_where'].includes(k), k)
    assert.equal(out[0].props.error_type, 'SyntaxError')
  })

  test('a React error with a prop value: the value is gone and the component name stays', () => {
    const { out, reporter } = sent()
    reporter.report('overlay', {
      source: 'boundary',
      name: 'Error',
      message: 'Unknown answer style "Tell me about your time at Acmecorp" for card',
      stack: 'Error: Unknown answer style "Tell me about your time at Acmecorp" for card\n    at AnswerCard (http://localhost:5180/src/components/AnswerCard.tsx:41:11)\n    at renderWithHooks (http://localhost:5180/node_modules/.vite/deps/react-dom_client.js?v=1:100:1)',
      componentStack: '\n    at AnswerCard (http://localhost:5180/src/components/AnswerCard.tsx:12:3)\n    at div\n    at ErrorBoundary (http://localhost:5180/src/components/ErrorBoundary.tsx:20:5)',
    })
    assert.deepEqual(out[0].props, { source: 'boundary', window: 'overlay', component: 'AnswerCard', error_type: 'Error', error_message: 'Unknown answer style "…" for card', error_where: 'AnswerCard.tsx:41' })
    noWords(JSON.stringify(out), ['Acmecorp', 'Tell me'])
  })

  test('error_where names a renderer script file: development and packaged paths, macOS and Windows', () => {
    const cases = [
      ['darwin dev', 'http://localhost:5180/src/components/AnswerCard.tsx?t=1734480000000:12:3', 'AnswerCard.tsx:12'],
      ['win32 dev', 'http://localhost:5180/@fs/C:/Users/Zo%C3%AB%20M%C3%BCller/natively/src/App.tsx:40:9', 'App.tsx:40'],
      ['darwin packaged', 'file:///Applications/Natively.app/Contents/Resources/app.asar/dist/assets/index-abc123.js:1:2345', 'index-abc123.js:1'],
      ['darwin packaged, own volume', 'file:///Volumes/John%20Smith%20SSD/Natively.app/Contents/Resources/app.asar/dist/assets/Settings-Bx9.js:1:99', 'Settings-Bx9.js:1'],
      ['win32 packaged per user', 'file:///C:/Users/Zo%C3%AB%20M%C3%BCller/AppData/Local/Programs/natively/resources/app.asar/dist/assets/index-abc123.js:1:2345', 'index-abc123.js:1'],
      ['win32 packaged all users', 'file:///C:/Program%20Files%20(x86)/Natively/resources/app.asar/dist/assets/SettingsOverlay-Bx9.js:1:99', 'SettingsOverlay-Bx9.js:1'],
    ]
    for (const [label, loc, want] of cases) {
      const { out, reporter } = sent()
      const stack = `TypeError: Cannot read properties of undefined (reading 'map')\n    at Ay (http://localhost:5180/node_modules/.vite/deps/react-dom_client.js?v=1:9:1)\n    at Notes (${loc})\n    at file:///Applications/Natively.app/Contents/Resources/app.asar/node_modules/x/y.js:1:1`
      reporter.report('launcher', { source: 'onerror', name: 'TypeError', message: "Cannot read properties of undefined (reading 'map')", stack })
      assert.equal(out[0].props.error_where, want, label)
      assert.ok(!/[\\/]/.test(out[0].props.error_where), label)
    }
  })

  test('never throws, whatever it is given or whatever emit does', () => {
    const reporter = createRendererErrorReporter({ emit: () => { throw new Error('emit broke') } })
    assert.doesNotThrow(() => reporter.report('overlay', err(1)))
    const ok = createRendererErrorReporter({ emit: () => {} })
    for (const v of [undefined, null, 1, 'x', [], {}, new Proxy({}, { get() { throw new Error('no') } })]) assert.doesNotThrow(() => ok.report('overlay', v))
  })
})

// ── What a window sends (src/lib/rendererErrorReport.mjs) ────────────────────

describe('the renderer side: plain strings only, no loop, no flood', () => {
  const make = (send) => { const out = []; return { out, report: createRendererErrorReport({ send: send ?? ((p) => out.push(p)) }) } }

  test('an Error becomes plain strings; anything thrown that is not an Error sends its type and no text', () => {
    const { out, report } = make()
    report('onerror', new TypeError('boom'))
    report('unhandledrejection', 'Tell me about Acmecorp')
    report('unhandledrejection', { message: 'Tell me about Acmecorp', name: 'Error' })
    report('unhandledrejection', 42)
    report('unhandledrejection', undefined)
    assert.deepEqual(Object.keys(out[0]).sort(), ['componentStack', 'message', 'name', 'source', 'stack'])
    assert.equal(out[0].name, 'TypeError')
    assert.equal(out[0].message, 'boom')
    assert.ok(Object.values(out[0]).every((v) => typeof v === 'string'))
    assert.deepEqual(out.slice(1).map((p) => [p.name, p.message]), [['string', ''], ['object', ''], ['number', ''], ['undefined', '']])
    noWords(JSON.stringify(out), ['Acmecorp'])
  })

  test('the boundary sends the component stack; long texts are capped before IPC', () => {
    const { out, report } = make()
    const e = new Error('m'.repeat(1 << 20))
    report('boundary', e, { componentStack: `\n    at AnswerCard (x)${'c'.repeat(1 << 20)}` })
    assert.ok(out[0].message.length <= 2000)
    assert.ok(out[0].stack.length <= 16384)
    assert.ok(out[0].componentStack.startsWith('\n    at AnswerCard') && out[0].componentStack.length <= 4096)
  })

  test('an onerror without an error object (a script error): its message is sent as an Error\'s', () => {
    const { out, report } = make()
    report('onerror', null, { message: 'Script error.' })
    assert.deepEqual([out[0].name, out[0].message], ['Error', 'Script error.'])
  })

  test('errors raised by the reporting itself are not reported again: no loop', () => {
    let calls = 0
    let report
    report = createRendererErrorReport({ send: () => { calls++; report('onerror', new Error('inner')); throw new Error('send broke') } })
    assert.doesNotThrow(() => report('onerror', new Error('outer')))
    assert.equal(calls, 1, 'the error inside send was not reported')
    // An error whose stack runs through this file is never sent.
    const own = new Error('from the reporter')
    own.stack = 'Error: from the reporter\n    at payloadOf (http://localhost:5180/src/lib/rendererErrorReport.mjs:40:9)'
    const { out, report: r2 } = make()
    r2('onerror', own)
    assert.equal(out.length, 0)
  })

  test('identical errors are sent once, and at most a few per window', () => {
    const { out, report } = make()
    for (let i = 0; i < 20; i++) report('onerror', new Error('same'))
    assert.equal(out.length, 1)
    for (let i = 0; i < 50; i++) report('onerror', new Error(`e${i}`))
    assert.equal(out.length, RENDERER_SEND_MAX)
    const noise = make()
    noise.report('onerror', null, { message: 'ResizeObserver loop completed with undelivered notifications.' })
    assert.equal(noise.out.length, 0, 'the browser\'s harmless ResizeObserver notice is not an error of ours')
  })
})

// ── Resources ────────────────────────────────────────────────────────────────

const metric = (type, kb, cpu, pid) => ({ type, pid, memory: { workingSetSize: kb }, cpu: { percentCPUUsage: cpu } })

describe('resourceCore: memory and CPU from the heartbeat', () => {
  test('summary math on fixed samples', () => {
    const s = createResourceSummary()
    assert.deepEqual(s.summary(), { samples: 0 }, 'no sample: no zeros, only the count')
    for (const x of [{ memMb: 500, cpuPct: 10 }, { memMb: 700, cpuPct: 150.25 }, { memMb: 601, cpuPct: 20 }]) s.add(x)
    s.add({ memMb: NaN, cpuPct: 1 })
    s.add({ memMb: -1, cpuPct: 1 })
    s.add(null)
    assert.deepEqual(s.summary(), { mem_peak_mb: 700, mem_mean_mb: 600, cpu_peak_pct: 150.3, cpu_mean_pct: 60.1, samples: 3 })
  })

  test('totals: every process summed, workingSetSize in KB, CPU as a share of the whole machine', () => {
    // Electron divides each process's CPU by the processor count, so the sum stays
    // at or under about 100: 25 on an 8-core machine is about two cores busy.
    const t = totalsFromMetrics([metric('Browser', 400 * 1024, 12, 1), metric('GPU', 300 * 1024, 7, 2), metric('Tab', 512 * 1024, 3.5, 3), { type: 'Utility' }, null, metric('Tab', 'x', 'y', 4)])
    assert.deepEqual(t, { memMb: 1212, cpuPct: 22.5 })
    assert.equal(totalsFromMetrics([]), null)
    assert.equal(totalsFromMetrics(undefined), null)
    assert.equal(totalsFromMetrics([{ type: 'Tab' }]), null)
  })

  // Since 2026-12-26 both say which part of the app held the memory; one memory_high per step (LocalModelDiagnostics2026_12_26 has the steps).
  test('memory_high goes once per run past 1,536 MB; meeting and run summaries each once', () => {
    const out = []
    const mon = createResourceMonitor({ emit: (name, props) => out.push([name, props]) })
    assert.equal(MEMORY_HIGH_MB, 1536)
    // The first reading is the CPU baseline (percentCPUUsage starts at 0): not counted.
    mon.sample([metric('Browser', 1200 * 1024, 0, 1)])
    mon.sample([metric('Browser', 1536 * 1024, 10, 1)])
    assert.deepEqual(out, [], 'exactly 1,536 is not past it')
    mon.meetingStarted()
    mon.sample([metric('Browser', 1000 * 1024, 20, 1), metric('GPU', 600 * 1024, 40, 2)])
    mon.sample([metric('Browser', 2000 * 1024, 30, 1)])
    assert.deepEqual(out, [['memory_high', { step_mb: 1536, mem_mb: 1600, main_mb: 1000, gpu_mb: 600 }]])
    mon.meetingEnded()
    mon.meetingEnded()
    assert.deepEqual(out[1], ['resource_summary', { scope: 'meeting', mem_peak_mb: 2000, mem_mean_mb: 1800, cpu_peak_pct: 60, cpu_mean_pct: 45, samples: 2, main_mb: 2000 }])
    assert.equal(out.length, 2)
    mon.meetingStarted()
    mon.runEnded()
    mon.runEnded()
    assert.deepEqual(out.slice(2), [
      ['resource_summary', { scope: 'meeting', samples: 0 }],
      ['resource_summary', { scope: 'run', mem_peak_mb: 2000, mem_mean_mb: 1712, cpu_peak_pct: 60, cpu_mean_pct: 33.3, samples: 3, main_mb: 2000 }],
    ])
    // memory_high can come from the baseline reading itself.
    const early = []
    createResourceMonitor({ emit: (name, props) => early.push([name, props]) }).sample([metric('Browser', 1600 * 1024, 0, 1)])
    assert.deepEqual(early, [['memory_high', { step_mb: 1536, mem_mb: 1600, main_mb: 1600 }]])
    mon.sample([metric('Browser', 3000 * 1024, 10, 1)])
    assert.equal(out.filter(([n]) => n === 'memory_high').length, 1)
  })

  test('never throws, also when emit does', () => {
    const mon = createResourceMonitor({ emit: () => { throw new Error('no') } })
    assert.doesNotThrow(() => { mon.meetingStarted(); mon.sample([metric('Browser', 4000 * 1024, 1, 1)]); mon.sample('x'); mon.meetingEnded(); mon.runEnded() })
  })

  test('the heartbeat\'s added cost: summing and adding one sample of 16 processes', () => {
    const metrics = Array.from({ length: 16 }, (_, i) => metric(i ? 'Tab' : 'Browser', (100 + i * 13) * 1024, 1.5 * i, 1000 + i))
    const mon = createResourceMonitor({ emit: () => {} })
    mon.meetingStarted()
    for (let i = 0; i < 1000; i++) mon.sample(metrics)
    const n = 20_000
    const t0 = process.hrtime.bigint()
    for (let i = 0; i < n; i++) mon.sample(metrics)
    const us = Number(process.hrtime.bigint() - t0) / 1000 / n
    console.log(`# heartbeat added cost: ${us.toFixed(3)} µs per sample (16 processes, mean of ${n})`)
    assert.ok(us < 200, `${us} µs`)
  })
})

// ── Wiring, read from the sources ────────────────────────────────────────────

const parse = (rel) => ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
const MAIN = parse('electron/main.ts')
const IPC = parse('electron/ipcHandlers.ts')
function calls(file, text) {
  const found = []
  const walk = (n) => { if (ts.isCallExpression(n) && n.getText().startsWith(text)) found.push(n); ts.forEachChild(n, walk) }
  walk(file)
  return found
}
function call(file, text) { const f = calls(file, text); assert.equal(f.length, 1, text); return f[0] }
const appStateMethod = (name) => MAIN.statements.find((n) => ts.isClassDeclaration(n) && n.name?.text === 'AppState').members.find((m) => m.name?.getText() === name && m.body)

describe('wiring', () => {
  test('preload exposes logErrorToMain as a send on renderer:error; ipcHandlers registers it with safeOn', () => {
    const preload = read('electron/preload.ts')
    assert.match(preload, /logErrorToMain: \(payload: RendererErrorPayload\) => ipcRenderer\.send\('renderer:error', payload\)/)
    assert.match(preload, /logErrorToMain: \(payload: RendererErrorPayload\) => void;/)
    assert.match(read('src/types/electron.d.ts'), /logErrorToMain\?: \(payload: \{/)
    assert.equal(calls(IPC, "safeOn('renderer:error'").length, 1)
    assert.ok(!/ipcMain\.(on|handle)\(\s*'renderer:error'/.test(read('electron/ipcHandlers.ts')))
  })

  test('src/main.tsx reports both global handlers; ErrorBoundary reports with its component stack, no @ts-ignore', () => {
    const src = read('src/main.tsx')
    assert.match(src, /import \{ reportRendererError \} from "\.\/lib\/rendererErrorReport\.mjs"|import \{ reportRendererError \} from '\.\/lib\/rendererErrorReport\.mjs'/)
    assert.match(src, /reportRendererError\('onerror', event\.error, \{ message: event\.message \}\)/)
    assert.match(src, /reportRendererError\('unhandledrejection', event\.reason\)/)
    const boundary = read('src/components/ErrorBoundary.tsx')
    assert.match(boundary, /reportRendererError\('boundary', error, \{ componentStack: info\.componentStack \?\? '' \}\)/)
    assert.ok(!/@ts-ignore/.test(boundary))
    assert.ok(!/logErrorToMain/.test(boundary), 'one way to send, in rendererErrorReport.mjs')
  })

  test('the heartbeat feeds the sample from the getAppMetrics call it already makes: no new call, no new timer', () => {
    const node = appStateMethod('startStabilityHeartbeat')
    const hb = node.getText()
    const metricsCalls = []
    const walk = (n) => { if (ts.isCallExpression(n) && /getAppMetrics$/.test(n.expression.getText())) metricsCalls.push(n); ts.forEachChild(n, walk) }
    walk(node)
    assert.equal(metricsCalls.length, 1, 'the one getAppMetrics call the heartbeat already made')
    assert.match(hb, /this\.resourceUsage\.sample\(metrics\)/)
    assert.equal((hb.match(/setInterval\(/g) || []).length, 1)
    assert.equal((hb.match(/setTimeout\(/g) || []).length, 1)
  })

  test('a meeting starts and ends its summary next to meeting_audio: before the meeting id goes', () => {
    const main = read('electron/main.ts')
    const begin = main.indexOf('this.meetingAudio.begin(')
    assert.ok(begin > 0 && main.slice(begin, begin + 200).includes('this.resourceUsage.meetingStarted()'))
    const ends = [...main.matchAll(/this\.meetingAudio\.end\(\);/g)].map((m) => m.index)
    assert.equal(ends.length, 3, 'Stop, its finally, and the quit method')
    for (const at of ends) assert.match(main.slice(at, at + 160), /this\.resourceUsage\.(meetingEnded|runEnded)\(\)/)
    const stopAt = main.indexOf('await this.intelligenceManager.stopMeeting()')
    const lastEndBeforeStop = Math.max(...ends.filter((at) => at < stopAt))
    assert.ok(stopAt - lastEndBeforeStop < 1000)
    assert.match(main.slice(lastEndBeforeStop, stopAt), /this\.resourceUsage\.meetingEnded\(\)/, 'before stopMeeting lets go of the id')
  })

  test('every event is catalogued with plain meanings', () => {
    for (const name of ['renderer_error', 'resource_summary', 'memory_high']) assert.ok(entry(name), name)
    assert.deepEqual(entry('renderer_error').fields.source.values, RENDERER_SOURCES)
    assert.deepEqual(entry('renderer_error').fields.window.values, RENDERER_WINDOWS)
    assert.deepEqual(entry('resource_summary').fields.scope.values, ['meeting', 'run'])
    const cpu = entry('resource_summary').fields.cpu_peak_pct.meaning
    assert.match(cpu, /whole machine/)
    assert.match(cpu, /25 on an 8-core machine/)
    assert.ok(!/over 100|one core/.test(cpu + entry('resource_summary').fields.cpu_mean_pct.meaning), 'not the old per-core meaning')
    assert.ok(!/one core|can pass 100/.test(read('electron/services/telemetry/resourceCore.mjs')), 'the comment says machine share too')
  })
})

// ── Through the real TelemetryService, relay and exits ───────────────────────

const MEETING = '0f0e8d1c-2b3a-4c5d-8e6f-7a8b9c0d1e2f'
process.env.NATIVELY_TELEMETRY_ENDPOINT = 'http://127.0.0.1:9/never-reached'
const js = (code) => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const run = (code, scope) => new Function(...Object.keys(scope), `${js(`const __it = ${code}`)}\nreturn __it`)(...Object.values(scope))
const folders = []
after(() => { for (const f of folders) fs.rmSync(f, { recursive: true, force: true }) })

async function launch({ platform = 'darwin', enabled = true, meeting = true } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'renderer resources ü-'))
  folders.push(userData)
  const fakeElectron = `exports.app = { isPackaged: false, getPath: () => ${JSON.stringify(userData)}, getVersion: () => '0', getAppPath: () => '.', isReady: () => true, on() {} }; exports.BrowserWindow = { getAllWindows: () => [] }; exports.safeStorage = { isEncryptionAvailable: () => false }; exports.ipcMain = { handle() {}, on() {} };`
  const out = await build({
    stdin: {
      contents: `export * from './services/telemetry/desktopRelay'; export { telemetryService } from './services/telemetry/TelemetryService'; export { rendererErrorFromIpc, createResourceUsage } from './services/telemetry/appHealth'; export { registerQuitFlush } from './services/meeting/wireMeetingAutoStop';`,
      resolveDir: path.join(ROOT, 'electron'), loader: 'ts',
    },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', packages: 'external',
    plugins: [{ name: 'electron', setup(b) {
      b.onResolve({ filter: /^electron$/ }, (a) => ({ path: a.path, namespace: 'fake' }))
      b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: fakeElectron, loader: 'js' }))
    } }],
  })
  const dir = path.join(ROOT, 'node_modules/.cache/natively-tests')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(fs.mkdtempSync(path.join(dir, 'renderer-resources-')), 'bundle.cjs')
  fs.writeFileSync(file, out.outputFiles[0].text)
  let m
  try { m = require(file) } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }) }

  const relay = m.startDesktopRelay()
  assert.ok(relay, 'the relay runs')
  m.telemetryService.configure({ enabled, localEnabled: false, userDataPath: userData, sinks: [{ name: 'natively', enabled: true }] })
  const resourceUsage = m.createResourceUsage()
  resourceUsage.sample([metric('Browser', 300 * 1024, 0, 1)]) // the heartbeat's first reading: the CPU baseline
  if (meeting) { m.telemetryService.setMeetingId(MEETING); resourceUsage.meetingStarted() }
  resourceUsage.sample([metric('Browser', 900 * 1024, 40, 1), metric('GPU', 700 * 1024, 30, 2)])

  const modules = { './services/telemetry/desktopRelay': m }
  const load = (id) => { if (modules[id]) return modules[id]; throw new Error(`no ${id} here`) }
  const meetingAudio = { end() {} }
  const appState = Object.assign(run(`new (class { ${appStateMethod('endMeetingAudioForQuit').getText()}\n${appStateMethod('saveMeetingAudioForExit').getText()} })()`, { require: load }), {
    meetingAudio,
    resourceUsage,
    getLiveNotes: () => ({ flushEndedSave() {} }),
    getIntelligenceManager: () => ({ flushLiveMeeting: () => true }),
  })
  const outbox = path.join(userData, 'telemetry_outbox.json')
  const saved = () => (fs.existsSync(outbox) ? JSON.parse(fs.readFileSync(outbox, 'utf8')).launches.flatMap((l) => l.events) : [])
  const named = (name) => saved().filter((e) => e.name === name)
  const order = []
  const app = Object.assign(new EventEmitter(), { relaunch: () => order.push('relaunch'), exit: (code) => order.push(`exit ${code} with ${named('resource_summary').length} saved`) })
  const handler = call(IPC, "safeOn('renderer:error'").arguments[1].getText()
  const onRendererError = run(handler, { rendererErrorFromIpc: m.rendererErrorFromIpc })
  return {
    m, appState, app, order, saved, named, resourceUsage,
    sender: (url) => ({ sender: { getURL: () => url } }),
    onRendererError,
    stop() { meetingAudio.end(); resourceUsage.meetingEnded(); m.telemetryService.setMeetingId(null) },
    restart() { return run(call(IPC, "safeHandle('restart-app'").arguments[1].getText(), { app, appState, require: load, console: { log() {} } })() },
    windows() {
      const open = [new EventEmitter()]
      const options = run(call(MAIN, 'registerQuitFlush(').arguments[0].getText(), {
        process: { platform }, app, appState, BrowserWindow: { getAllWindows: () => open }, require: (id) => (id === 'electron' ? { powerMonitor: new EventEmitter() } : load(id)),
      })
      m.registerQuitFlush({ ...options, log: () => {} })
      return open
    },
    beforeQuit() { appState.endMeetingAudioForQuit(); m.stopAndSaveDesktopRelaySync() },
    close() { relay.stop() },
  }
}
const summaries = (h) => h.named('resource_summary').map((e) => [e.properties.scope, e.meeting_id ?? null, e.properties.samples])

describe('through TelemetryService and the relay', () => {
  test('resource_summary for a meeting carries the meeting\'s id, on Stop', async () => {
    const h = await launch()
    h.stop()
    h.beforeQuit()
    assert.deepEqual(summaries(h), [['meeting', MEETING, 1], ['run', null, 1]])
    const { system, cpu_name, cpu_threads, ram_gb, ram_share_pct, computer_cpu_peak_pct, computer_cpu_mean_pct, ...own } = h.named('resource_summary')[0].properties
    assert.equal(ram_share_pct, Math.round((1600 * 1048576 * 1000) / os.totalmem()) / 10, 'next to what the computer has')
    assert.deepEqual(own, { scope: 'meeting', mem_peak_mb: 1600, mem_mean_mb: 1600, cpu_peak_pct: 70, cpu_mean_pct: 70, samples: 1, main_mb: 900, gpu_mb: 700, models: '', model_ids: '' })
    assert.deepEqual(h.named('memory_high').map((e) => [e.properties.mem_mb, e.meeting_id]), [[1600, MEETING]])
    h.close()
  })

  for (const platform of ['darwin', 'win32']) {
    test(`${platform}: "Restart now" during a meeting: both summaries are on disk before the app exits`, async () => {
      const h = await launch({ platform })
      h.restart()
      assert.deepEqual(h.order, ['relaunch', 'exit 0 with 2 saved'])
      assert.deepEqual(summaries(h), [['meeting', MEETING, 1], ['run', MEETING, 1]])
      h.beforeQuit()
      assert.equal(h.named('resource_summary').length, 2, 'a quit that follows adds nothing')
      h.close()
    })
  }

  test('win32: the session ends during a meeting: both summaries are saved', async () => {
    const h = await launch({ platform: 'win32' })
    const [win] = h.windows()
    win.emit('session-end')
    assert.deepEqual(summaries(h), [['meeting', MEETING, 1], ['run', MEETING, 1]])
    h.close()
  })

  test('darwin and linux: no session-end listener, so the quit sends them', async () => {
    for (const platform of ['darwin', 'linux']) {
      const h = await launch({ platform })
      const [win] = h.windows()
      win.emit('session-end')
      assert.deepEqual(h.named('resource_summary'), [], platform)
      h.beforeQuit()
      assert.deepEqual(summaries(h), [['meeting', MEETING, 1], ['run', MEETING, 1]], platform)
      h.close()
    }
  })

  test('renderer_error through the IPC handler: window from the sender, content gone, at most 10', async () => {
    const h = await launch()
    const e = thrown(() => JSON.parse(ANSWER))
    h.onRendererError(h.sender('http://localhost:5180/?window=overlay'), { source: 'unhandledrejection', window: 'settings', name: e.name, message: e.message, stack: e.stack })
    for (let i = 0; i < 20; i++) h.onRendererError(h.sender('http://localhost:5180/?window=notes'), { source: 'onerror', name: 'Error', message: `e${i}`, stack: '' })
    // A sender that is gone, or a page that is not ours: ignored, never thrown.
    assert.doesNotThrow(() => h.onRendererError({ sender: { getURL() { throw new Error('destroyed') } } }, { source: 'onerror', message: 'x' }))
    assert.doesNotThrow(() => h.onRendererError(h.sender('data:text/html,x'), { source: 'onerror', message: 'y' }))
    assert.doesNotThrow(() => h.onRendererError(undefined, undefined))
    h.beforeQuit()
    const errors = h.named('renderer_error')
    assert.equal(errors.length, 10)
    assert.equal(errors[0].properties.window, 'overlay')
    assert.equal(errors[0].status, 'error')
    noWords(JSON.stringify(errors[0]))
    h.close()
  })

  test('nothing is sent with the Usage statistics switch off', async () => {
    const h = await launch({ enabled: false })
    h.resourceUsage.sample([metric('Browser', 4000 * 1024, 40, 1)])
    h.onRendererError(h.sender('http://localhost:5180/?window=overlay'), { source: 'onerror', name: 'Error', message: 'boom', stack: '' })
    h.stop()
    h.restart()
    h.beforeQuit()
    assert.deepEqual(h.saved().filter((e) => ['renderer_error', 'resource_summary', 'memory_high'].includes(e.name)), [])
    h.close()
  })
})
