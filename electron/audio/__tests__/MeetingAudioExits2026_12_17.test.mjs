// The two ways the app goes without a before-quit (2026-12-17): "Restart now" (the
// restart-app handler calls app.exit, which skips it) and Windows ending the session
// (Electron emits session-end instead). A meeting still running says what it heard then
// too, and the queue is on disk before the process is gone.
//
// The handler from ipcHandlers.ts, the registerQuitFlush call and the AppState methods
// from main.ts run as they are written there, with the real registerQuitFlush, recorder,
// TelemetryService and desktop relay on a folder of their own. Windows is an argument.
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

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const MEETING = '0f0e8d1c-2b3a-4c5d-8e6f-7a8b9c0d1e2f'
// Nothing is sent: the relay holds everything while a meeting runs, and no timer of it fires here.
process.env.NATIVELY_TELEMETRY_ENDPOINT = 'http://127.0.0.1:9/never-reached'

const source = (rel) => ts.createSourceFile(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'), ts.ScriptTarget.Latest, true)
const MAIN = source('electron/main.ts')
const IPC = source('electron/ipcHandlers.ts')
/** The only call in `file` that starts with `text`. */
function call(file, text) {
  const found = []
  const walk = (n) => { if (ts.isCallExpression(n) && n.getText().startsWith(text)) found.push(n); ts.forEachChild(n, walk) }
  walk(file)
  assert.equal(found.length, 1, text)
  return found[0]
}
const js = (code) => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
/** `code` as an expression, with the names in `scope` around it. */
const run = (code, scope) => new Function(...Object.keys(scope), `${js(`const __it = ${code}`)}\nreturn __it`)(...Object.values(scope))
const method = (name) => MAIN.statements.find((n) => ts.isClassDeclaration(n) && n.name?.text === 'AppState').members.find((m) => m.name?.getText() === name && m.body).getText()

const folders = []
after(() => { for (const f of folders) fs.rmSync(f, { recursive: true, force: true }) })

/** A launch of the app in which a meeting runs. */
async function launch(platform) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting exits ü-'))
  folders.push(userData)
  const fakeElectron = `exports.app = { isPackaged: false, getPath: () => ${JSON.stringify(userData)}, getVersion: () => '0', getAppPath: () => '.', isReady: () => true, on() {} }; exports.BrowserWindow = { getAllWindows: () => [] }; exports.safeStorage = { isEncryptionAvailable: () => false }; exports.ipcMain = { handle() {}, on() {} };`
  const out = await build({
    stdin: {
      contents: `export * from './services/telemetry/desktopRelay'; export { telemetryService } from './services/telemetry/TelemetryService'; export { createMeetingAudio } from './audio/meetingAudio'; export { registerQuitFlush } from './services/meeting/wireMeetingAutoStop';`,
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
  const file = path.join(fs.mkdtempSync(path.join(dir, 'exits-')), 'bundle.cjs')
  fs.writeFileSync(file, out.outputFiles[0].text)
  let m
  try { m = require(file) } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }) }

  const relay = m.startDesktopRelay()
  assert.ok(relay, 'the relay runs')
  m.telemetryService.configure({ enabled: true, localEnabled: false, userDataPath: userData, sinks: [{ name: 'natively', enabled: true }] })
  m.telemetryService.setMeetingId(MEETING)
  const meetingAudio = m.createMeetingAudio({ platform, fallback: { mic: null, system: null }, ownSpeechServer: () => false, countDevices: async () => ({ inputs: 1, outputs: 1 }), defer: (fn) => fn() })
  meetingAudio.begin({ audioOff: false })
  const capture = { backend: () => '' }
  meetingAudio.captureOpened('mic', capture)
  const tone = Buffer.alloc(3200)
  for (let i = 0; i < 1600; i++) tone.writeInt16LE(Math.round(4634 * Math.sin(i / 2.5)), i * 2)
  for (let i = 0; i < 20; i++) meetingAudio.audio('mic', tone, 16000, true, capture)

  const order = []
  const modules = { './services/telemetry/desktopRelay': m }
  const load = (id) => { if (modules[id]) return modules[id]; throw new Error(`no ${id} here`) }
  const appState = Object.assign(run(`new (class { ${method('endMeetingAudioForQuit')}\n${method('saveMeetingAudioForExit')} })()`, { require: load }), {
    meetingAudio,
    getLiveNotes: () => ({ flushEndedSave() {} }),
    getIntelligenceManager: () => ({ flushLiveMeeting: (by) => { order.push(`transcript ${by}`); return true } }),
  })
  const outbox = path.join(userData, 'telemetry_outbox.json')
  const saved = () => (fs.existsSync(outbox) ? JSON.parse(fs.readFileSync(outbox, 'utf8')).launches.flatMap((l) => l.events) : [])
  const heard = () => saved().filter((e) => e.name === 'meeting_audio')
  const app = Object.assign(new EventEmitter(), {
    relaunch: () => order.push('relaunch'),
    exit: (code) => order.push(`exit ${code} with ${heard().length} saved`),
  })

  return {
    m, modules, appState, app, order, saved, heard, outbox, meetingAudio,
    /** What main.ts does on a Stop: the two records, then the meeting's id goes. */
    stopMeeting() { meetingAudio.end(); m.telemetryService.setMeetingId(null) },
    restart(over = {}) {
      const handler = call(IPC, "safeHandle('restart-app'").arguments[1].getText()
      return run(handler, { app, appState, require: load, console: { log() {} }, ...over })()
    },
    /** main.ts's own registerQuitFlush({ ... }), on the given platform, with one window open. */
    windows() {
      const open = [new EventEmitter(), new EventEmitter()]
      const powerMonitor = new EventEmitter()
      const options = run(call(MAIN, 'registerQuitFlush(').arguments[0].getText(), {
        process: { platform }, app, appState, BrowserWindow: { getAllWindows: () => open }, require: (id) => (id === 'electron' ? { powerMonitor } : load(id)),
      })
      const lines = []
      m.registerQuitFlush({ ...options, log: (l) => lines.push(l) })
      return { open, powerMonitor, lines }
    },
    /** The before-quit handler's part in this. */
    beforeQuit() { app.emit('before-quit'); appState.endMeetingAudioForQuit(); m.stopAndSaveDesktopRelaySync() },
    close() { relay.stop() },
  }
}
const oneEach = (h) => {
  const records = h.heard()
  assert.deepEqual(records.map((r) => [r.properties.channel, r.meeting_id, r.properties.seconds_captured, r.properties.loudest_dbfs]), [['mic', MEETING, 2, -20], ['system', MEETING, 0, undefined]])
}

describe('"Restart now" during a meeting', () => {
  for (const platform of ['darwin', 'win32']) {
    test(`${platform}: one record per channel is on disk before the app exits`, async () => {
      const h = await launch(platform)
      assert.deepEqual(h.heard(), [])
      h.restart()
      assert.deepEqual(h.order, ['relaunch', 'exit 0 with 2 saved'])
      oneEach(h)
      h.beforeQuit() // another way out that runs as well adds nothing
      oneEach(h)
      h.close()
    })
  }

  test('whatever breaks, the app restarts', async () => {
    const h = await launch('darwin')
    h.restart({ appState: { saveMeetingAudioForExit() { throw new Error('no') } } })
    h.modules['./services/telemetry/desktopRelay'] = { stopAndSaveDesktopRelaySync() { throw new Error('disk full') } }
    h.restart()
    assert.deepEqual(h.order.filter((o) => o !== 'relaunch'), ['exit 0 with 0 saved', 'exit 0 with 0 saved'])
    assert.equal(h.order.filter((o) => o === 'relaunch').length, 2)
    h.close()
  })
})

describe('the session ends', () => {
  test('win32: every window hears it, one record per channel is saved, after the transcript; a quit that follows adds nothing', async () => {
    const h = await launch('win32')
    const { open } = h.windows()
    const late = new EventEmitter()
    h.app.emit('browser-window-created', {}, late)
    for (const win of [...open, late]) win.emit('session-end')
    assert.deepEqual(h.order, ['transcript os_session_end'])
    oneEach(h)
    h.beforeQuit()
    h.app.emit('will-quit')
    oneEach(h)
    h.close()
  })

  test('win32: a transcript that cannot be written does not stop it, and nothing of it reaches the window', async () => {
    const h = await launch('win32')
    const { open, lines } = h.windows()
    h.appState.getIntelligenceManager = () => { throw new Error('disk full') }
    assert.doesNotThrow(() => open[0].emit('session-end'))
    assert.match(lines.join('\n'), /Windows session end failed: disk full/)
    oneEach(h)
    h.close()
    const broken = await launch('win32')
    broken.meetingAudio.end = () => { throw new Error('no') }
    const w = broken.windows()
    assert.doesNotThrow(() => w.open[0].emit('session-end'))
    assert.deepEqual(broken.order, ['transcript os_session_end'])
    broken.close()
  })

  test('darwin: a shutdown can be called off, so the meeting goes on counting until the app quits', async () => {
    const h = await launch('darwin')
    const { powerMonitor } = h.windows()
    powerMonitor.emit('shutdown')
    assert.deepEqual(h.order, ['transcript os_session_end'])
    assert.deepEqual(h.heard(), [])
    h.beforeQuit()
    oneEach(h)
    h.close()
  })
})

test('after a normal Stop neither exit sends anything more', async () => {
  for (const platform of ['darwin', 'win32']) {
    const h = await launch(platform)
    h.stopMeeting()
    const { open } = h.windows()
    h.restart()
    open[0].emit('session-end')
    h.beforeQuit()
    oneEach(h)
    h.close()
  }
})
