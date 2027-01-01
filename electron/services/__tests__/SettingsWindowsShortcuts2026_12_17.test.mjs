// Settings changes, window trouble and refused shortcuts, as diagnostic events
// (2026-12-17, plan B3 and C3): telemetry/settingsDiffCore.mjs,
// telemetry/windowsShortcutsCore.mjs, telemetry/settingsWindowsShortcuts.ts and
// their wiring in main.ts, WindowHelper.ts, KeybindManager.ts, CredentialsManager.ts,
// ModesManager.ts and ipcHandlers.ts.
//
// The platform is an argument, so the macOS and the Windows branch both run on
// either machine. The sender is bundled from source with esbuild and sends
// through the real TelemetryService and its catalogue; nothing here opens a
// window, a display or a shortcut.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { build, transformSync } from 'esbuild'
import { SETTING_VALUES, aiRoute, modeValue, settingChange } from '../telemetry/settingsDiffCore.mjs'
import {
  RENDERER_WINDOW_VALUES, acceleratorToSend, caughtBy, createShortcutReporter, createWindowSignals,
  offEveryDisplay, rendererGoneProps, rendererWindowName,
} from '../telemetry/windowsShortcutsCore.mjs'
import { catalogueEntries } from '../telemetry/catalogueCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const CATALOGUE = catalogueEntries(JSON.parse(read('electron/services/telemetry/eventCatalogue.json')))
const entry = (name) => CATALOGUE.find((e) => e.name === name)

// Electron as far as SettingsManager needs it (the Windows guard setting is read from it): a
// settings file in a fresh folder, so the guard reads as on, its default.
const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-windows-shortcuts-userdata-'))
const electronStub = {
  name: 'electron-stub',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'electron-stub' }))
    b.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({
      contents: `export const app = { getPath: () => ${JSON.stringify(USER_DATA)}, getVersion: () => '0.0.0', isPackaged: false }; export default { app };`,
      loader: 'js',
    }))
  },
}
async function bundle(contents) {
  const result = await build({
    stdin: { contents, resolveDir: path.join(ROOT, 'electron/services/telemetry'), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', plugins: [electronStub], write: false, logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
  })
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-windows-shortcuts-')), 'bundle.mjs')
  fs.writeFileSync(out, result.outputFiles[0].text)
  return import(pathToFileURL(out).href)
}
const app = await bundle(`
  export * from './settingsWindowsShortcuts';
  export { telemetryService } from './TelemetryService';
`)

const windowHelperSrc = read('electron/WindowHelper.ts')
const countIn = (src, re) => (src.match(re) || []).length
const SENTRY_DSN = 'https://pub@o1.ingest.example.test/42'
/** The real service, sending to a relay stand-in (and to Sentry when asked); fetch stubbed. */
function rig({ enabled = true, sentry = false } = {}) {
  const records = []
  const fetches = []
  const svc = app.telemetryService
  svc.configure({ enabled, localEnabled: false, sinks: [{ name: 'natively', enabled: true }, ...(sentry ? [{ name: 'sentry', enabled: true, dsn: SENTRY_DSN }] : [])] })
  svc.setRelay((r) => records.push(r))
  svc.setMeetingId(null)
  const orig = globalThis.fetch
  globalThis.fetch = (u, o) => { fetches.push({ url: String(u), body: String(o?.body ?? '') }); return Promise.resolve({ ok: true, status: 200 }) }
  const done = () => { globalThis.fetch = orig }
  const sentryPosts = () => fetches.filter((f) => f.url.includes('/api/42/envelope/'))
  const named = (n) => records.filter((r) => r.name === n)
  return { records, named, sentryPosts, done }
}
const turn = () => new Promise((r) => setImmediate(r))

// ── setting_changed: the pure half ───────────────────────────────────────────

describe('settingChange', () => {
  test('an unchanged setting gives nothing, also when the raw value changed inside one route', () => {
    assert.equal(settingChange('auto_answer', true, true), null)
    assert.equal(settingChange('undetectable', false, false), null)
    assert.equal(settingChange('ai_route', 'gemini-3.1-flash-lite', 'gpt-5.2'), null, 'own to own')
    assert.equal(settingChange('stt_route', 'deepgram', 'soniox'), null, 'own to own')
    assert.equal(settingChange('mode', { templateType: 'sales', name: 'Sales' }, { templateType: 'sales', name: 'Sales' }), null)
    assert.equal(settingChange('mode', null, null), null)
    assert.equal(settingChange('not_a_setting', 'a', 'b'), null)
    assert.equal(settingChange('auto_answer', 'yes', true), null, 'a value it cannot read says nothing')
  })

  test('a custom mode reads custom, a built-in one its id, and no mode none: never the name', () => {
    assert.equal(modeValue({ templateType: 'general', name: 'Board prep for Acme' }), 'custom')
    assert.equal(modeValue({ templateType: 'general', name: 'General' }), 'general')
    assert.equal(modeValue({ templateType: 'technical-interview', name: 'Technical Interview' }), 'technical-interview')
    assert.equal(modeValue({ templateType: 'sales', name: 'My sales calls', isCustom: true }), 'custom')
    assert.equal(modeValue({ templateType: 'a-template-from-later', name: 'x' }), 'custom')
    assert.equal(modeValue(null), 'none')
    const c = settingChange('mode', null, { id: 'mode-1234', templateType: 'general', name: 'Board prep for Acme' }, 'user')
    assert.deepEqual(c, { setting: 'mode', from: 'none', to: 'custom', by: 'user' })
    assert.doesNotMatch(JSON.stringify(c), /Acme|mode-1234/)
  })

  test("ai_route for the user's own endpoint carries the route only", () => {
    const own = settingChange('ai_route', 'natively', { model: 'custom-7f3a', local: false })
    assert.deepEqual(own, { setting: 'ai_route', from: 'natively', to: 'own', by: 'app' })
    assert.deepEqual(settingChange('ai_route', 'gpt-5.2', { model: 'custom-7f3a', local: true }), { setting: 'ai_route', from: 'own', to: 'local', by: 'app' })
    assert.equal(aiRoute('ollama-llama3.2'), 'local')
    assert.equal(aiRoute('natively'), 'natively')
    assert.equal(aiRoute(undefined), 'none')
    assert.doesNotMatch(JSON.stringify(own), /custom-7f3a/)
  })

  test("by is 'user' only when said; anything else is the app's", () => {
    assert.equal(settingChange('auto_answer', false, true, 'user').by, 'user')
    assert.equal(settingChange('auto_answer', false, true).by, 'app')
    assert.equal(settingChange('auto_answer', false, true, 'someone').by, 'app')
  })

  test('every value it can give is in the catalogue', () => {
    const e = entry('setting_changed')
    assert.deepEqual([...e.fields.from.values].sort(), [...SETTING_VALUES].sort())
    assert.deepEqual([...e.fields.to.values].sort(), [...SETTING_VALUES].sort())
    assert.deepEqual(e.fields.by.values, ['user', 'app'])
  })
})

// ── setting_changed through the sender and the real service ──────────────────

describe('setting_changed, sent', () => {
  test("a change made inside asUser is by:'user'; one outside it (a trial, a provider switched off) is by:'app'", async () => {
    const h = rig()
    try {
      app.asUser(() => app.tellSettingChange('auto_answer', false, true))
      app.tellSettingChange('auto_answer', true, false)
      assert.equal(h.records.length, 0, 'decided now, written on the next turn: nothing inside the setting call')
      await turn()
      assert.deepEqual(h.named('setting_changed').map((r) => r.properties), [
        { setting: 'auto_answer', from: 'off', to: 'on', by: 'user' },
        { setting: 'auto_answer', from: 'on', to: 'off', by: 'app' },
      ])
      // The mark is gone after the call, also when it threw.
      assert.throws(() => app.asUser(() => { throw new Error('x') }))
      app.tellSettingChange('undetectable', false, true)
      await turn()
      assert.equal(h.named('setting_changed').at(-1).properties.by, 'app')
    } finally { h.done() }
  })

  test('loading the settings at start sends nothing; a later write that moves a route sends one, by the app', async () => {
    const h = rig()
    try {
      const stored = { defaultModel: 'gemini-3.1-flash-lite', sttProvider: 'none', customProviders: [], curlProviders: [] }
      app.primeRoutes(stored)
      app.tellRoutes(stored)
      await turn()
      assert.equal(h.records.length, 0, 'start-up and a save that changed no route')
      // A Natively key stored: the app moves both choices to Natively (setNativelyApiKey).
      app.tellRoutes({ ...stored, defaultModel: 'natively', sttProvider: 'natively' })
      await turn()
      assert.deepEqual(h.named('setting_changed').map((r) => r.properties), [
        { setting: 'ai_route', from: 'own', to: 'natively', by: 'app' },
        { setting: 'stt_route', from: 'none', to: 'natively', by: 'app' },
      ])
      // The user picks their own endpoint on this computer's network; its id and address stay out.
      const endpoint = { id: 'cp-7f3a', name: 'Home box', curlCommand: 'curl http://192.168.1.20:8080/v1/chat/completions -d "{}"' }
      app.asUser(() => app.tellRoutes({ ...stored, defaultModel: 'cp-7f3a', sttProvider: 'natively', customProviders: [endpoint] }))
      await turn()
      const last = h.named('setting_changed').at(-1)
      assert.deepEqual(last.properties, { setting: 'ai_route', from: 'natively', to: 'local', by: 'user' })
      assert.doesNotMatch(JSON.stringify(h.records), /cp-7f3a|192\.168|Home box/)
      // The same endpoint at a public address is the user's own.
      app.tellRoutes({ ...stored, defaultModel: 'cp-7f3a', sttProvider: 'natively', customProviders: [{ ...endpoint, curlCommand: 'curl https://api.example.com/v1/chat -d "{}"' }] })
      await turn()
      assert.deepEqual(h.named('setting_changed').at(-1).properties, { setting: 'ai_route', from: 'local', to: 'own', by: 'app' })
    } finally { h.done() }
  })
})

// ── Windows: the pure half ───────────────────────────────────────────────────

function signalsRig(extra = {}) {
  const sent = []
  const clock = { now: 1000 }
  const timers = []
  const s = createWindowSignals({
    emit: (name, properties) => sent.push({ name, properties }),
    now: () => clock.now,
    setTimer: (fn, ms) => { const t = { fn, at: clock.now + ms }; timers.push(t); return t },
    clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1) },
    ...extra,
  })
  const advance = (ms) => { clock.now += ms; for (const t of timers.filter((x) => x.at <= clock.now)) { timers.splice(timers.indexOf(t), 1); t.fn() } }
  return { s, sent, clock, timers, advance }
}

describe('window signals', () => {
  test('two overlay_visibility calls with the same state give one event; click_through the same', () => {
    const { s, sent } = signalsRig()
    s.overlayVisibility(true)
    s.overlayVisibility(true)
    s.overlayVisibility(false)
    s.overlayVisibility(false)
    s.clickThrough(true)
    s.clickThrough(true)
    s.clickThrough(false)
    assert.deepEqual(sent, [
      { name: 'overlay_visibility', properties: { shown: true } },
      { name: 'overlay_visibility', properties: { shown: false } },
      { name: 'click_through', properties: { on: true } },
      { name: 'click_through', properties: { on: false } },
    ])
  })

  test('unresponsive then responsive gives one of each; a second unresponsive before it answers gives none', () => {
    const { s, sent, clock } = signalsRig()
    s.unresponsive('overlay')
    clock.now += 4200
    s.unresponsive('overlay')
    s.responsive('overlay')
    s.responsive('overlay')
    assert.deepEqual(sent, [
      { name: 'renderer_unresponsive', properties: { window: 'overlay' } },
      { name: 'renderer_responsive', properties: { window: 'overlay', ms: 4200 } },
    ])
    // A reload or a crash ends the hang without a word, and the next one is told again.
    s.unresponsive('launcher')
    s.rendererReset('launcher')
    s.responsive('launcher')
    s.unresponsive('launcher')
    assert.deepEqual(sent.slice(2).map((e) => e.name), ['renderer_unresponsive', 'renderer_unresponsive'])
  })

  test('renderer_gone carries the window name only, once per crash', () => {
    const { s, sent } = signalsRig()
    const url = 'file:///Users/Ann%20Lee/Applications/Natively.app/Contents/Resources/app.asar/dist/index.html?window=overlay&token=abc'
    s.rendererGone(rendererWindowName(url), { reason: 'crashed', exitCode: 11, title: 'Interview with Acme' })
    s.rendererGone(rendererWindowName(url), { reason: 'crashed', exitCode: 11 })
    assert.deepEqual(sent, [
      { name: 'renderer_gone', properties: { window: 'overlay', reason: 'crashed', exit_code: 11 } },
      { name: 'renderer_gone', properties: { window: 'overlay', reason: 'crashed', exit_code: 11 } },
    ])
    assert.doesNotMatch(JSON.stringify(sent), /Ann|Acme|token|asar/)
    assert.equal(rendererWindowName('http://localhost:5173/?window=overlay-pill'), 'overlay-pill')
    assert.equal(rendererWindowName('C:\\Users\\Ann\\AppData\\Local\\Programs\\natively\\resources\\app.asar\\dist\\index.html?window=launcher'), 'launcher', 'a bare Windows path: still only the ?window= name is read')
    assert.equal(rendererWindowName('file:///C:/Program%20Files/Natively/resources/app.asar/dist/index.html?window=launcher'), 'launcher')
    assert.equal(rendererWindowName('file:///opt/x/capture.html'), 'capture')
    assert.equal(rendererWindowName('https://example.com/?window=my-secret-window'), 'other')
    assert.equal(rendererWindowName(''), 'unknown')
    assert.deepEqual(rendererGoneProps('overlay', { reason: 'something-new' }), { window: 'overlay', reason: 'unknown' })
    for (const w of RENDERER_WINDOW_VALUES) assert.ok(entry('renderer_gone').fields.window.values.includes(w), w)
  })

  test('displays: one event per burst, only when the count or the main scale moved; the launch state is never sent', () => {
    let now = { count: 1, primaryScale: 2 }
    let checks = 0
    const { s, sent, advance } = signalsRig({ readDisplays: () => now, afterDisplays: () => checks++ })
    s.primeDisplays()
    s.displaysChanged(); s.displaysChanged(); s.displaysChanged()
    advance(2000)
    assert.deepEqual(sent, [], 'the same count and scale: nothing')
    assert.equal(checks, 1, 'the off-screen check runs once per burst')
    now = { count: 2, primaryScale: 2 }
    s.displaysChanged(); advance(500)
    now = { count: 2, primaryScale: 1 }
    s.displaysChanged(); advance(1999)
    assert.deepEqual(sent, [], 'still in the burst')
    advance(1)
    assert.deepEqual(sent, [{ name: 'displays_changed', properties: { count: 2, primary_scale: 1 } }])
  })

  test('overlay_offscreen: false when the visible overlay is off every display, true when it is back; capped', () => {
    const displays = [{ bounds: { x: 0, y: 0, width: 1440, height: 900 } }, { bounds: { x: 1440, y: 0, width: 1920, height: 1080 } }]
    assert.equal(offEveryDisplay({ x: 100, y: 100, width: 600, height: 400 }, displays), false)
    assert.equal(offEveryDisplay({ x: 1400, y: 100, width: 600, height: 400 }, displays), false, 'across two screens')
    assert.equal(offEveryDisplay({ x: 3400, y: 100, width: 600, height: 400 }, displays), true, 'right of everything')
    assert.equal(offEveryDisplay({ x: 3352, y: 100, width: 600, height: 400 }, displays), true, '8 pixels on screen is off')
    assert.equal(offEveryDisplay({ x: -2000, y: -1000, width: 600, height: 400 }, [{ bounds: { x: -2560, y: -1440, width: 2560, height: 1440 } }]), false, 'a screen left of and above the main one (negative coordinates)')
    assert.equal(offEveryDisplay({ x: -2000, y: -2000, width: 600, height: 400 }, [{ bounds: { x: -2560, y: -1440, width: 2560, height: 1440 } }]), true, 'above that screen')
    assert.equal(offEveryDisplay(null, displays), false)
    assert.equal(offEveryDisplay({ x: 0, y: 0, width: 10, height: 10 }, []), false)
    const { s, sent } = signalsRig({ offscreenCap: 3 })
    s.overlayPlacement(false)
    s.overlayPlacement(true); s.overlayPlacement(true)
    s.overlayPlacement(false)
    s.overlayPlacement(true); s.overlayPlacement(false)
    assert.deepEqual(sent.map((e) => e.properties.recovered), [false, true, false])
  })

  test('nothing it is given can throw into window code', () => {
    const s = createWindowSignals({ emit: () => { throw new Error('boom') }, now: () => { throw new Error('clock') }, setTimer: () => { throw new Error('t') }, clearTimer: () => {}, readDisplays: () => { throw new Error('screen') } })
    assert.doesNotThrow(() => {
      s.overlayVisibility(true); s.clickThrough(true); s.unresponsive('overlay'); s.responsive('overlay')
      s.rendererGone('overlay', null); s.primeDisplays(); s.displaysChanged(); s.overlayPlacement(true); s.dispose()
    })
  })
})

// ── Windows through the sender: off the caller's turn, and through the catalogue ──

// ── overlay_visibility comes from the app's show and hide paths, not the window's events ──
// On macOS Electron fires the window's 'show'/'hide' when it is covered or uncovered
// (windowDidChangeOcclusionState: a screen lock, display sleep). That is not the
// overlay being shown or hidden, so no listener is attached to them.

function fakeWindow({ visible = false, bounds = { x: 100, y: 100, width: 600, height: 400 } } = {}) {
  const w = new EventEmitter()
  w.visible = visible
  w.bounds = bounds
  w.isVisible = () => w.visible
  w.isDestroyed = () => false
  w.getBounds = () => w.bounds
  return w
}

describe('overlay_visibility, from the app', () => {
  for (const platform of ['darwin', 'win32']) {
    test(`${platform}: an occlusion-style native hide/show with no app call sends nothing; each app show and hide sends one`, async () => {
      const h = rig()
      try {
        const win = fakeWindow()
        app.watchOverlayWindow(win)
        assert.equal(win.listenerCount('show') + win.listenerCount('hide'), 0, 'no native listener')
        // The overlay is up; the screen locks and unlocks (macOS occlusion).
        win.visible = true
        win.emit('hide'); win.emit('show'); win.emit('hide'); win.emit('show')
        await turn()
        assert.equal(h.named('overlay_visibility').length, 0, 'occlusion is not a hide')
        // The app's show path, twice (same state), then its hide path, twice.
        app.tellOverlayShown(); app.tellOverlayShown()
        await turn()
        assert.deepEqual(h.named('overlay_visibility').map((r) => r.properties), [{ shown: true }])
        win.visible = false
        app.tellOverlayHidden(); app.tellOverlayHidden()
        await turn()
        assert.deepEqual(h.named('overlay_visibility').map((r) => r.properties), [{ shown: true }, { shown: false }])
      } finally { h.done() }
    })
  }

  test('the off-screen check runs after an app show, on the next turn', async () => {
    const h = rig()
    try {
      const screen = new EventEmitter()
      screen.getAllDisplays = () => [{ bounds: { x: 0, y: 0, width: 1440, height: 900 } }]
      screen.getPrimaryDisplay = () => ({ scaleFactor: 2 })
      app.watchDisplays(screen)
      const win = fakeWindow({ visible: true, bounds: { x: 5000, y: 100, width: 600, height: 400 } })
      app.watchOverlayWindow(win)
      app.tellOverlayShown()
      await turn(); await turn()
      assert.deepEqual(h.named('overlay_offscreen').map((r) => r.properties), [{ recovered: false }])
      win.bounds = { x: 100, y: 100, width: 600, height: 400 }
      app.tellOverlayHidden(); app.tellOverlayShown()
      await turn(); await turn()
      assert.deepEqual(h.named('overlay_offscreen').map((r) => r.properties), [{ recovered: false }, { recovered: true }])
      app.tellOverlayHidden()
      await turn()
    } finally { h.done() }
  })

  test("every overlay show and hide call in WindowHelper is followed by the matching tell; the sender listens to no window event", () => {
    const calls = [...windowHelperSrc.matchAll(/this\.overlayWindow\??\.(show|showInactive|hide)\(\)/g)]
    assert.ok(calls.length >= 8, `found ${calls.length}`)
    for (const c of calls) {
      const after = windowHelperSrc.slice(c.index + c[0].length, c.index + c[0].length + 400)
      const want = c[1] === 'hide' ? 'tellOverlayHidden?.()' : 'tellOverlayShown?.()'
      const other = c[1] === 'hide' ? 'tellOverlayShown?.()' : 'tellOverlayHidden?.()'
      const before = windowHelperSrc.slice(Math.max(0, c.index - 200), c.index)
      if (/if \(opts\?\.hidden\) \{[^}]*$/.test(before)) {
        // The notepad meeting's hidden switch: its branch is pinned (MeetingNotesWindow), so it is
        // told once after the if/else block, still in switchToOverlay.
        const sw = body(windowHelperSrc, 'public switchToOverlay(')
        assert.match(sw, /this\.setWindowVisible\(!opts\?\.hidden\);\s*\/\/[^\n]*\n\s*if \(opts\?\.hidden\) windowTelemetry\(\)\?\.tellOverlayHidden\?\.\(\);/)
        continue
      }
      const at = after.indexOf(want)
      assert.ok(at >= 0, `${c[0]} at ${c.index}: ${want} follows`)
      assert.ok(after.indexOf(other) < 0 || after.indexOf(other) > at, `${c[0]}: not the other tell first`)
    }
    assert.equal(countIn(windowHelperSrc, /windowTelemetry\(\)\?\.tellOverlayShown\?\.\(\)/g), 4)
    assert.equal(countIn(windowHelperSrc, /windowTelemetry\(\)\?\.tellOverlayHidden\?\.\(\)/g), 4)
    const sender = read('electron/services/telemetry/settingsWindowsShortcuts.ts')
    assert.doesNotMatch(sender, /win\.on\(\s*'(show|hide)'/)
  })
})

// ── The real WindowHelper show and hide paths, run in a VM on fake windows ──
// The platform is injected, so the win32-only shield branch of switchToOverlay
// runs on any host. The sender is the real bundled one (or `{}`, as a load
// failure would leave it), and every call on the fake windows is recorded, so
// the window calls can be compared with and without telemetry.
const nodeRequire = createRequire(import.meta.url)
const WINDOW_HELPER_JS = transformSync(windowHelperSrc, { loader: 'ts', format: 'cjs' }).code
function fakeBrowserWindow(label, log, { visible = false } = {}) {
  const state = { visible, bounds: { x: 200, y: 100, width: 600, height: 400 } }
  const known = {
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isMinimized: () => false,
    isFocused: () => false,
    getBounds: () => ({ ...state.bounds }),
    getPosition: () => [state.bounds.x, state.bounds.y],
    getSize: () => [state.bounds.width, state.bounds.height],
    getMinimumSize: () => [0, 0],
    webContents: { id: 1, send() {}, isDestroyed: () => false },
    show: () => { log.push([label, 'show']); state.visible = true },
    showInactive: () => { log.push([label, 'showInactive']); state.visible = true },
    hide: () => { log.push([label, 'hide']); state.visible = false },
    setBounds: (b) => { log.push([label, 'setBounds']); state.bounds = { ...state.bounds, ...b } },
  }
  return new Proxy(known, {
    get(t, name) {
      if (name in t) return t[name]
      if (typeof name !== 'string') return undefined
      return (...args) => { log.push([label, name, ...args.filter((a) => typeof a !== 'function')]) }
    },
  })
}
function helperRun(platform, sender, { mode = 'overlay', overlayVisible = false, passthrough = false, contentProtection = false } = {}) {
  const log = []
  const module = { exports: {} }
  vm.runInNewContext(WINDOW_HELPER_JS, {
    module, exports: module.exports, __dirname: os.tmpdir(), console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    process: Object.create(process, { platform: { value: platform } }),
    setTimeout: (fn, ms) => { log.push(['timer', ms]); return { unref() {} } },
    clearTimeout: () => {},
    setImmediate, Buffer,
    require: (name) => {
      if (name === './services/telemetry/settingsWindowsShortcuts') return sender
      if (name === 'electron') return { app: { isPackaged: false, dock: undefined }, BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] }, screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }), getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) } }
      if (name === './services/KeybindManager') return { KeybindManager: { getInstance: () => ({ setMode() {} }) } }
      if (name === './utils/overlayKeyHandover') return nodeRequire(path.join(ROOT, 'dist-electron/electron/utils/overlayKeyHandover.js'))
      if (name.startsWith('node:') || name === 'path' || name === 'fs' || name === 'os') return nodeRequire(name)
      return {}
    },
  })
  const overlay = fakeBrowserWindow('overlay', log, { visible: overlayVisible })
  const launcher = fakeBrowserWindow('launcher', log, { visible: !overlayVisible })
  const helper = Object.create(module.exports.WindowHelper.prototype)
  Object.assign(helper, {
    currentWindowMode: mode, overlayWindow: overlay, launcherWindow: launcher, pillWindow: null, toggleWindow: null,
    isWindowVisible: true, contentProtection, overlayBounds: null, lastOverlayUiState: null, lastLauncherShowInactive: null,
    opacityTimeout: null, launcherShowOwed: false, overlayHeldHidden: false,
    appState: { getOverlayMousePassthrough: () => passthrough, getUndetectable: () => false, getHideDockIcon: () => false, reassertUndetectableStealth() {}, settingsWindowHelper: { reposition() {} }, recordNativeOomOutboundIpc() {} },
    stopStealthTyping: () => log.push(['stopStealthTyping']),
    applyOverlayAuxVisibility: (want) => log.push(['aux', want]),
    setWindowVisible: (v) => log.push(['setWindowVisible', v]),
    setOverlayUiState: () => log.push(['setOverlayUiState']),
    getDisplayWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
  })
  return { helper, log, overlay }
}
const PATHS = [
  { name: 'showOverlay, click-through on', shown: true, opts: { passthrough: true }, run: (h) => h.showOverlay() },
  { name: 'showOverlay, interactive', shown: true, opts: {}, run: (h) => h.showOverlay() },
  { name: 'switchToOverlay, plain', shown: true, opts: { mode: 'launcher' }, run: (h) => h.switchToOverlay(true) },
  { name: 'switchToOverlay, focused', shown: true, opts: { mode: 'launcher' }, run: (h) => h.switchToOverlay(false) },
  { name: 'switchToOverlay, undetectable (win32 shield)', shown: true, opts: { mode: 'launcher', contentProtection: true }, run: (h) => h.switchToOverlay(true) },
  { name: 'hideMainWindow', shown: false, opts: { overlayVisible: true }, run: (h) => h.hideMainWindow() },
  { name: 'hideOverlay', shown: false, opts: { overlayVisible: true }, run: (h) => h.hideOverlay() },
  { name: 'switchToOverlay, notepad meeting (hidden)', shown: false, opts: { mode: 'launcher', overlayVisible: true }, run: (h) => h.switchToOverlay(true, { hidden: true }) },
  { name: 'switchToLauncher', shown: false, opts: { overlayVisible: true }, run: (h) => h.switchToLauncher(true) },
]

describe('overlay_visibility, through the real WindowHelper paths', () => {
  for (const platform of ['darwin', 'win32']) {
    for (const p of PATHS) {
      test(`${platform}: ${p.name} sends one overlay_visibility (shown: ${p.shown}); the same state again sends none; window calls unchanged`, async () => {
        const h = rig()
        try {
          // Baseline: the opposite state, told by the matching path, so this path is a real change.
          const { helper, log, overlay } = helperRun(platform, app, p.opts)
          app.watchOverlayWindow(overlay)
          if (p.shown) app.tellOverlayHidden(); else app.tellOverlayShown()
          await turn(); await turn()
          const before = h.named('overlay_visibility').length
          p.run(helper)
          p.run(helper)
          await turn(); await turn()
          assert.deepEqual(h.named('overlay_visibility').slice(before).map((r) => r.properties), [{ shown: p.shown }])
          // The same path with the sender missing (`{}`): the window calls, their order and arguments are identical.
          const bare = helperRun(platform, {}, p.opts)
          p.run(bare.helper)
          p.run(bare.helper)
          assert.deepEqual(log, bare.log)
          assert.ok(log.some(([w, m]) => w === 'overlay' && /^(show|showInactive|hide)$/.test(m)), 'the path touched the overlay')
          if (p.opts.contentProtection) {
            // The opacity shield is the win32 branch only.
            const shielded = log.some(([w, m, v]) => w === 'overlay' && m === 'setOpacity' && v === 0)
            assert.equal(shielded, platform === 'win32')
          }
        } finally { h.done() }
      })
    }
  }
})

describe('window events, sent', () => {
  test('click_through and overlay_visibility are written on the next turn, never inside the window call', async () => {
    const h = rig()
    try {
      app.tellClickThrough(true)
      app.tellClickThrough(true)
      assert.equal(h.records.length, 0, 'nothing written during the call')
      await turn()
      assert.deepEqual(h.named('click_through').map((r) => r.properties), [{ on: true }])
      app.tellClickThrough(false)
      await turn()
      assert.deepEqual(h.named('click_through').map((r) => r.properties), [{ on: true }, { on: false }])
    } finally { h.done() }
  })

  // The pill, the toggle and the popups share one page process: Electron says it ended once for each of them.
  test('a page process that several windows share is told once, and two processes are two', async () => {
    const h = rig({ sentry: true })
    try {
      const page = (pid) => { let loaded; const c = { on: (e, f) => { if (e === 'did-finish-load') loaded = f }, getOSProcessId: () => pid }; app.watchRendererProcess(c); loaded(); pid = 0; return c }
      const crash = { reason: 'crashed', exitCode: 11 }, [pill, toggle, notes, mine] = [page(71), page(71), page(72), page(73)]
      app.tellRendererGone('http://localhost/?window=overlay-pill', crash, pill)
      app.tellRendererGone('http://localhost/?window=overlay-toggle', crash, toggle)
      app.tellRendererGone('http://localhost/?window=notes', crash, notes)
      app.tellRendererGone('http://localhost/?window=launcher', crash, mine)
      const unknown = { on() {} }
      app.tellRendererGone('http://localhost/?window=cropper', crash, unknown); app.tellRendererGone('http://localhost/?window=cropper', crash, unknown)
      await turn()
      assert.equal(h.named('renderer_gone').length, 5, 'one of the shared process, two of others, and what is not known is never left out')
      assert.equal(h.named('renderer_gone').filter((r) => r.properties.window === 'overlay-toggle').length, 0)
    } finally { h.done() }
  })

  // Five Windows PCs lost windows with no crash report after it: did they die at once, or later?
  test('a crashed page says how long it lived and whether it had loaded; loaded again, it counts anew', async () => {
    const h = rig({ sentry: true })
    try {
      let loaded; let pid = 81
      const c = { on: (e, f) => { if (e === 'did-finish-load') loaded = f }, getOSProcessId: () => pid }
      app.watchRendererProcess(c)
      app.tellRendererGone('http://localhost/?window=launcher', { reason: 'crashed', exitCode: -2147483645 }, c)
      loaded()
      app.tellRendererGone('http://localhost/?window=launcher', { reason: 'crashed', exitCode: 11 }, c)
      app.tellRendererGone('http://localhost/?window=notes', { reason: 'crashed', exitCode: 11 }, { on() {} })
      await turn()
      const gone = h.named('renderer_gone').map((r) => r.properties)
      assert.deepEqual(gone.map((p) => p.loaded), [false, true, undefined])
      for (const p of gone.slice(0, 2)) assert.ok(p.lived_sec >= 0 && p.lived_sec < 5, JSON.stringify(p))
      assert.equal('lived_sec' in gone[2], false, 'a page nobody watched')
      for (const p of gone) assert.ok(p.run_sec > 0, JSON.stringify(p))
    } finally { h.done() }
  })

  test('a renderer crash is an error that reaches Sentry; a clean exit is not', async () => {
    const h = rig({ sentry: true })
    try {
      app.tellRendererGone('http://localhost:5173/?window=launcher', { reason: 'oom', exitCode: -536870904 })
      app.tellRendererGone('http://localhost:5173/?window=notes', { reason: 'clean-exit', exitCode: 0 })
      await turn()
      const gone = h.named('renderer_gone')
      assert.deepEqual(gone.map((r) => [r.properties.window, r.properties.reason, r.status]), [['launcher', 'oom', 'error'], ['notes', 'clean-exit', undefined]])
      assert.equal(h.sentryPosts().length, 1, 'only the crash')
      app.tellUnresponsive('overlay'); app.tellUnresponsive('overlay')
      app.tellResponsive('overlay')
      await turn()
      assert.deepEqual(h.records.filter((r) => r.name.startsWith('renderer_') && r.name !== 'renderer_gone').map((r) => r.name), ['renderer_unresponsive', 'renderer_responsive'])
      assert.equal(h.sentryPosts().length, 1)
    } finally { h.done() }
  })

  test('displays: the sender reads only the count and the main scale', () => {
    const src = read('electron/services/telemetry/settingsWindowsShortcuts.ts')
    const reads = [...src.matchAll(/screenApi\.(\w+)\(\)(?:\.(\w+))?/g)].map((m) => m.slice(1).filter(Boolean).join('.'))
    assert.deepEqual([...new Set(reads)].sort(), ['getAllDisplays', 'getAllDisplays.length', 'getPrimaryDisplay.scaleFactor'].sort())
    assert.doesNotMatch(src, /\.label\b|\.id\b.*display|getTitle\(|\.name\b.*display/i)
  })
})

// ── Shortcuts ────────────────────────────────────────────────────────────────

describe('shortcuts', () => {
  test('the combination is sent only when it is modifiers and one key', () => {
    assert.equal(acceleratorToSend('CommandOrControl+Shift+H'), 'CommandOrControl+Shift+H')
    assert.equal(acceleratorToSend(' CommandOrControl+Alt+Left '), 'CommandOrControl+Alt+Left')
    assert.equal(acceleratorToSend('F5'), 'F5')
    assert.equal(acceleratorToSend('CommandOrControl+A+B'), undefined, 'two keys')
    assert.equal(acceleratorToSend('CommandOrControl+my password'), undefined, 'words')
    assert.equal(acceleratorToSend('CommandOrControl+₹'), undefined, 'not in the vocabulary')
    assert.equal(acceleratorToSend('Shift+'), undefined)
    assert.equal(acceleratorToSend(''), undefined)
  })

  test("who still fires a refused key: Windows' guard when it is on and covers it, nothing on macOS, unknown elsewhere", () => {
    assert.equal(caughtBy('win32', { guardEnabled: true, inGuardTable: true }), 'windows_guard')
    assert.equal(caughtBy('win32', { guardEnabled: false, inGuardTable: true }), 'nothing')
    assert.equal(caughtBy('win32', { guardEnabled: true, inGuardTable: false }), 'nothing')
    assert.equal(caughtBy('darwin', { guardEnabled: true, inGuardTable: true }), 'nothing')
    assert.equal(caughtBy('linux', { guardEnabled: true, inGuardTable: true }), 'unknown')
  })

  for (const platform of ['win32', 'darwin']) {
    test(`a shortcut refused on ${platform} is expected:true and never reaches Sentry`, async () => {
      const h = rig({ sentry: true })
      try {
        const r = app.shortcutReporterFor(platform)
        r.beginPass()
        r.verdict('chat:whatToAnswer', 'CommandOrControl+1', true)
        r.verdict('general:selective-screenshot', 'CommandOrControl+Shift+H', false, () => ({ guardEnabled: true, inGuardTable: true }))
        r.endPass()
        await turn()
        const refused = h.named('shortcut_refused')
        assert.equal(refused.length, 1)
        assert.deepEqual(refused[0].properties, {
          action: 'general:selective-screenshot', accelerator: 'CommandOrControl+Shift+H', cause: 'refused',
          caught_by: platform === 'win32' ? 'windows_guard' : 'nothing', expected: true,
        })
        // Even marked as a failure by its caller, it stays out of Sentry: expected wins.
        app.telemetryService.track({ name: 'shortcut_refused', status: 'error', properties: { action: 'chat:clarify', cause: 'refused', caught_by: 'nothing' } })
        assert.equal(h.sentryPosts().length, 0)
        // The control: an unexpected failure through the same sinks does reach Sentry.
        app.telemetryService.track({ name: 'renderer_gone', status: 'error', properties: { window: 'overlay', reason: 'crashed' } })
        assert.equal(h.sentryPosts().length, 1)
      } finally { h.done() }
    })
  }

  test('shortcuts_registered once per launch; later passes send shortcut_refused only for a newly refused shortcut', () => {
    const sent = []
    const r = createShortcutReporter({ emit: (name, properties) => sent.push({ name, properties }), platform: 'darwin' })
    r.beginPass()
    r.verdict('general:toggle-visibility', 'CommandOrControl+B', true)
    r.verdict('general:take-screenshot', 'CommandOrControl+H', false)
    r.verdict('chat:whatToAnswer', 'CommandOrControl+1', true) // a meeting-only probe
    r.verdict('dictation:toggle', 'CommandOrControl+₹', false)
    r.endPass()
    assert.deepEqual(sent, [
      { name: 'shortcut_refused', properties: { action: 'general:take-screenshot', accelerator: 'CommandOrControl+H', cause: 'refused', caught_by: 'nothing' } },
      { name: 'shortcut_refused', properties: { action: 'dictation:toggle', cause: 'unusable', caught_by: 'nothing' } },
      { name: 'shortcuts_registered', properties: { total: 4, failed: 2 } },
    ])
    // The launcher to overlay switch runs a full pass again, and the health check re-tests every 10 s.
    r.beginPass()
    r.verdict('general:take-screenshot', 'CommandOrControl+H', false)
    r.endPass()
    r.verdict('general:take-screenshot', 'CommandOrControl+H', false)
    assert.equal(sent.length, 3, 'nothing new')
    // It worked, then another app took it again: told again. Rebound and refused: told again.
    r.verdict('general:take-screenshot', 'CommandOrControl+H', true)
    r.verdict('general:take-screenshot', 'CommandOrControl+H', false)
    r.verdict('general:take-screenshot', 'CommandOrControl+Shift+J', false)
    assert.deepEqual(sent.slice(3).map((e) => [e.name, e.properties.accelerator]), [['shortcut_refused', 'CommandOrControl+H'], ['shortcut_refused', 'CommandOrControl+Shift+J']])
  })

  test('the guard facts are only looked up when an event goes', () => {
    let asked = 0
    const r = createShortcutReporter({ emit: () => {}, platform: 'win32' })
    const facts = () => { asked++; return { guardEnabled: true, inGuardTable: true } }
    r.verdict('chat:clarify', 'CommandOrControl+2', false, facts)
    for (let i = 0; i < 5; i++) r.verdict('chat:clarify', 'CommandOrControl+2', false, facts)
    assert.equal(asked, 1)
  })

  test('at most 30 shortcut_refused a launch, and nothing it is given throws', () => {
    const sent = []
    const r = createShortcutReporter({ emit: (n) => sent.push(n), platform: 'win32' })
    for (let i = 0; i < 40; i++) r.verdict(`a${i}`, 'CommandOrControl+K', false)
    assert.equal(sent.length, 30)
    const bad = createShortcutReporter({ emit: () => { throw new Error('x') }, platform: 'win32' })
    assert.doesNotThrow(() => { bad.beginPass(); bad.verdict('x', null, false, () => { throw new Error('y') }); bad.endPass() })
  })

  test("the catalogue's action list is KeybindManager's action ids (drift)", () => {
    const km = read('electron/services/KeybindManager.ts')
    const defaults = km.slice(km.indexOf('export const DEFAULT_KEYBINDS'), km.indexOf('export class KeybindManager'))
    const ids = [...defaults.matchAll(/\{\s*id:\s*'([^']+)'/g)].map((m) => m[1])
    assert.ok(ids.length >= 20)
    assert.deepEqual([...entry('shortcut_refused').fields.action.values].sort(), [...ids].sort())
  })
})

// ── The catalogue ────────────────────────────────────────────────────────────

describe('catalogue entries', () => {
  test('each event is catalogued with its fields; the routine ones and the expected one are marked', () => {
    const want = {
      setting_changed: ['setting', 'from', 'to', 'by'],
      overlay_visibility: ['shown'],
      click_through: ['on'],
      displays_changed: ['count', 'primary_scale'],
      overlay_offscreen: ['recovered'],
      renderer_gone: ['window', 'reason', 'exit_code', 'lived_sec', 'loaded', 'run_sec'],
      renderer_unresponsive: ['window'],
      renderer_responsive: ['window', 'ms'],
      shortcuts_registered: ['total', 'failed'],
      shortcut_refused: ['action', 'accelerator', 'cause', 'caught_by'],
    }
    for (const [name, fields] of Object.entries(want)) {
      const e = entry(name)
      assert.ok(e, name)
      assert.deepEqual(Object.keys(e.fields).sort(), [...fields].sort(), name)
    }
    assert.equal(entry('overlay_visibility').routine, true)
    assert.equal(entry('click_through').routine, true)
    assert.equal(entry('shortcut_refused').expected, true)
    for (const n of ['setting_changed', 'renderer_gone', 'displays_changed', 'shortcuts_registered', 'renderer_unresponsive']) {
      assert.equal(entry(n).routine, undefined, `${n} is not routine`)
      assert.equal(entry(n).expected, undefined, `${n} is not expected`)
    }
  })
})

// ── The switch off ───────────────────────────────────────────────────────────

describe('the Usage statistics switch', () => {
  test('nothing is sent with it off', async () => {
    const h = rig({ enabled: false, sentry: true })
    try {
      app.asUser(() => app.tellSettingChange('undetectable', false, true))
      app.tellSettingChange('mode', null, { templateType: 'sales', name: 'Sales' })
      app.tellClickThrough(false); app.tellClickThrough(true)
      app.tellUnresponsive('notes'); app.tellResponsive('notes')
      app.tellRendererGone('http://localhost/?window=cropper', { reason: 'crashed', exitCode: 1 })
      const r = app.shortcutReporterFor('win32')
      r.verdict('window:move-up', 'CommandOrControl+Shift+Up', false)
      await turn()
      assert.equal(h.records.length, 0)
      assert.equal(h.sentryPosts().length, 0)
    } finally { h.done() }
  })
})

// ── The wiring ───────────────────────────────────────────────────────────────
// Read from source: each call site is where the plan says, after the change it
// reports, and inside code that cannot be thrown out of.

const main = read('electron/main.ts')
const ipc = read('electron/ipcHandlers.ts')
const windowHelper = read('electron/WindowHelper.ts')
const keybinds = read('electron/services/KeybindManager.ts')
const credentials = read('electron/services/CredentialsManager.ts')
const modes = read('electron/services/ModesManager.ts')

/** The body of a method: from its signature to the next method at the same indent. */
function body(src, signature) {
  const at = src.indexOf(signature)
  assert.ok(at >= 0, `missing: ${signature}`)
  const indent = src.slice(src.lastIndexOf('\n', at) + 1, at).match(/^\s*/)[0]
  const end = src.indexOf(`\n${indent}}`, at)
  return src.slice(at, end)
}
const count = (src, re) => (src.match(re) || []).length

describe('wiring', () => {
  test('Undetectable: told after the sink change, so turning it on goes out with the stealth sinks only', () => {
    const b = body(main, 'public setUndetectable(')
    const sinks = b.indexOf('telemetryService.configure({ sinks: buildTelemetrySinks(state')
    const told = b.indexOf("tellSettingChange('undetectable'")
    assert.ok(sinks > 0 && told > sinks, 'after the sinks are rebuilt')
    assert.ok(b.indexOf("set('isUndetectable', state)") < told, 'after it is saved')
  })

  test('Auto Answer: told inside setAutoAnswerEnabled after it is saved; the signature and callers are unchanged', () => {
    const b = body(main, 'public setAutoAnswerEnabled(enabled: boolean): boolean {')
    assert.ok(b.indexOf("tellSettingChange('auto_answer'") > b.indexOf('this._autoAnswerEnabled = enabled;'))
  })

  test('click-through: told after the state is set, never in the hover gate', () => {
    const b = body(main, 'public setOverlayMousePassthrough(')
    assert.ok(b.indexOf('tellClickThrough(') > b.indexOf('this.overlayMousePassthrough = state;'))
    assert.equal(count(windowHelper, /tellClickThrough\(/g), 0)
    assert.equal(count(body(windowHelper, 'public syncOverlayInteractionPolicy('), /settingsWindowsShortcuts|tell[A-Z]\w*\(/g), 0)
  })

  test('renderer_gone: one call, in the one render-process-gone handler', () => {
    assert.equal(count(main, /tellRendererGone\(/g), 1)
    const at = main.indexOf("app.on('render-process-gone'")
    assert.match(main, /app\.on\('web-contents-created', \(_event, contents\) => \{\n\s+watchRendererProcess\(contents\);/)
    assert.ok(at > 0 && main.indexOf('tellRendererGone(', at) > at && main.indexOf('tellRendererGone(', at) - at < 1500)
  })

  test('displays and the overlay window are watched once', () => {
    assert.equal(count(main, /watchDisplays\(screen\)/g), 1)
    assert.equal(count(windowHelper, /watchOverlayWindow\?\.\(/g), 1)
  })

  test('unresponsive and responsive: the existing handlers tell, with the window tag', () => {
    const b = body(windowHelper, 'private attachRendererDiagnostics(')
    assert.match(b, /on\('unresponsive'[\s\S]{0,400}tellUnresponsive\?\.\(tag\)/)
    assert.match(b, /on\('responsive'[\s\S]{0,400}tellResponsive\?\.\(tag\)/)
    assert.match(b, /on\('did-finish-load'[\s\S]{0,300}forgetHang\?\.\(tag\)/, 'a reload ends a hang')
    assert.match(b, /on\('closed', \(\) => windowTelemetry\(\)\?\.forgetHang\?\.\(tag\)\)/)
  })

  test('shortcuts: every verdict goes through markRegistration; a full pass is bracketed', () => {
    const m = body(keybinds, 'private markRegistration(')
    assert.ok(m.indexOf('shortcutVerdict(id, accelerator, ok)') >= 0)
    assert.ok(m.indexOf('shortcutVerdict(') < m.indexOf('if (this.registrationFailures === before) return;'), 'before the no-change return')
    const r = body(keybinds, 'public registerGlobalShortcuts()')
    assert.ok(r.indexOf('shortcutPassBegins()') >= 0 && r.indexOf('shortcutPassEnds()') > r.indexOf('this.probeMeetingOnlyShortcuts();'))
  })

  test('routes: told after every successful save, baselined after the load', () => {
    const s = body(credentials, 'private saveCredentials(): boolean')
    assert.match(s, /tellRoutes\(/)
    assert.match(credentials, /this\.loadCredentials\(\);[\s\S]{0,300}primeRoutes\(/)
    assert.doesNotMatch(s.slice(s.indexOf('tellRoutes(') - 200, s.indexOf('tellRoutes(') + 200), /getSttProvider\(\)|getDefaultModel\(\)/, 'never through a getter (getSttProvider saves)')
  })

  test('mode: told by the one place that sets it, and when the active mode is deleted', () => {
    assert.match(body(modes, 'public setActiveMode('), /tellSettingChange\('mode'/)
    assert.match(body(modes, 'public deleteMode('), /tellSettingChange\('mode'/)
    // Renaming the active mode to or from General, or changing its template, changes its value too.
    const u = body(modes, 'public updateMode(')
    assert.match(u, /const namesMode = updates\.name !== undefined \|\| updates\.templateType !== undefined;/)
    assert.match(u, /before\.mode\?\.id === id[\s\S]{0,200}tellSettingChange\('mode'/)
  })

  test("the user's own changes run inside asUser, synchronously; the app's own run of a handler does not", () => {
    const sites = [
      ['set-undetectable', 'appState.setUndetectable('],
      ['set-auto-answer-enabled', 'appState.setAutoAnswerEnabled(Boolean(enabled))'],
      ['modes:delete', 'deleteMode('],
      ['modes:update', 'mgr.updateMode(id, updates)'],
      ['set-default-model', 'cm.setDefaultModel(modelId)'],
      ['set-stt-provider', 'setSttProvider('],
    ]
    const handler = (name) => {
      const m = ipc.match(new RegExp(`safeHandle\\(\\s*'${name}'`))
      assert.ok(m, name)
      const next = ipc.indexOf('safeHandle(', m.index + m[0].length)
      return ipc.slice(m.index, next)
    }
    for (const [name, call] of sites) {
      const h = handler(name)
      const c = h.indexOf(call)
      assert.ok(c > 0, `${name}: ${call}`)
      const line = h.slice(h.lastIndexOf('\n', c), h.indexOf('\n', c))
      assert.match(line, /asUser\(\(\) => /, `${name}: inside asUser`)
      assert.doesNotMatch(line, /asUser\(async/, `${name}: never across an await`)
    }
    // The Pro pack restore runs modes:set-active itself, with no event: the app's change.
    assert.match(handler('modes:set-active'), /if \(_ === null\) ModesManager\.getInstance\(\)\.setActiveMode\(id\);\s*else asUser\(\(\) => ModesManager\.getInstance\(\)\.setActiveMode\(id\)\);/)
    assert.match(ipc, /const applyActiveMode = async \(id: string \| null\): Promise<any> => \{\s*const handler = registeredHandlers\.get\('modes:set-active'\);\s*return handler \? handler\(null, id\)/)
    // The Auto Answer card's button (auto-answer:offer-accept, pinned elsewhere) is the user's click.
    assert.match(main, /public acceptAutoAnswerOffer\(shown: unknown, share: unknown\)[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*return asUser\(\(\) => \{/)
  })
})
