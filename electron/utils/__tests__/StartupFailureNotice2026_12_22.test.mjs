// 2026-12-22: a failed start-up tells the person what to try instead of
// closing without a word (electron/utils/startupFailureNotice.ts), and a
// launch whose imports fail no longer stays alive with no window.
// The platform is injected: the macOS and Windows texts both run here.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const mod = await import(pathToFileURL(path.join(ROOT, 'dist-electron/electron/utils/startupFailureNotice.js')).href)
const { startupFailureText, startupFailureFactsOf, createStartupFailureNotice, earlyStartupExitApplies, isNativeArchError } = mod.default ?? mod

const WIN_DLOPEN = (text, file) => Object.assign(new Error(`${text}\r\n\\\\?\\C:\\Users\\Jo Smith\\AppData\\Local\\Programs\\natively\\resources\\app.asar.unpacked\\node_modules\\${file}`), { code: 'ERR_DLOPEN_FAILED' })

function harness(over = {}) {
  const shown = []
  const logs = []
  const notice = createStartupFailureNotice({
    platform: 'win32',
    isPackaged: () => true,
    undetectableOn: () => false,
    showErrorBox: (title, detail) => shown.push({ title, detail }),
    log: (m) => logs.push(m),
    fileExists: () => true,
    ...over,
  })
  return { notice, shown, logs }
}

test('each platform gets its own advice, and only where the cause differs', () => {
  for (const platform of ['darwin', 'win32']) {
    const generic = startupFailureText(platform, { module: 'better_sqlite3', load: 'file_missing' })
    assert.equal(generic.title, "Natively couldn't start")
    assert.match(generic.detail, /couldn't load one of its files/)
    assert.match(generic.detail, /natively\.software/)
    assert.match(generic.detail, /Reference: better_sqlite3, file_missing$/)
  }
  const winDep = startupFailureText('win32', { module: 'onnxruntime', load: 'missing_dependency' }).detail
  assert.match(winDep, /Visual C\+\+ Redistributable/, 'Windows: a DLL the file needs is missing')
  const macDep = startupFailureText('darwin', { module: 'onnxruntime', load: 'missing_dependency' }).detail
  assert.doesNotMatch(macDep, /Visual C\+\+|Windows/, 'never Windows advice on macOS')
  const macSig = startupFailureText('darwin', { module: 'natively_audio', load: 'code_signature' }).detail
  assert.match(macSig, /^macOS refused/)
  const winSig = startupFailureText('win32', { module: 'natively_audio', load: 'code_signature' }).detail
  assert.match(winSig, /^Windows refused/)
  assert.doesNotMatch(winSig, /macOS/, 'never macOS advice on Windows')
  assert.match(startupFailureText('win32', { module: 'keytar', load: 'blocked_by_policy' }).detail, /IT team/)
  assert.match(startupFailureText('darwin', { module: 'keytar', load: 'blocked_by_policy' }).detail, /^macOS blocked/)
  assert.match(startupFailureText('darwin', { module: 'x', load: 'out_of_memory' }).detail, /^Your Mac ran low on memory/)
  assert.match(startupFailureText('win32', { module: 'x', load: 'out_of_memory' }).detail, /^Your computer ran low on memory/)
  assert.match(startupFailureText('win32', { module: 'sharp', load: 'blocked_by_antivirus' }).detail, /antivirus/)
  // A failure that is not a load gives the general text and its code.
  const other = startupFailureText('darwin', { code: 'TypeError' }).detail
  assert.match(other, /Something went wrong while Natively was starting/)
  assert.match(other, /Reference: startup, TypeError$/)
  assert.match(startupFailureText('linux', {}).detail, /Reference: startup$/, 'an unknown platform still gets plain text')
})

test('the facts come from the error and never carry its path', () => {
  const err = WIN_DLOPEN('The specified module could not be found.', 'keytar\\build\\Release\\keytar.node')
  assert.deepEqual(startupFailureFactsOf(err, () => false), { module: 'keytar', load: 'file_missing' })
  assert.deepEqual(startupFailureFactsOf(err, () => true), { module: 'keytar', load: 'missing_dependency' })
  assert.deepEqual(startupFailureFactsOf(Object.assign(new Error('x'), { code: 'EACCES' })), { code: 'EACCES' })
  assert.deepEqual(startupFailureFactsOf(new TypeError('x')), { code: 'TypeError' })
  assert.deepEqual(startupFailureFactsOf(new Error('plain')), {})
  const { detail } = startupFailureText('win32', startupFailureFactsOf(err, () => false))
  assert.doesNotMatch(detail, /Jo Smith|Users|AppData/)
})

test('a packaged start-up failure shows one dialog, once', () => {
  const { notice, shown } = harness()
  assert.equal(notice.show(WIN_DLOPEN('Access is denied.', 'keytar\\keytar.node')), true)
  assert.equal(notice.show(new Error('a second failure')), false, 'one dialog per process')
  assert.equal(shown.length, 1)
  assert.match(shown[0].detail, /Reference: keytar, access_denied/)
})

test('no dialog with Undetectable saved on, in a development build, or after start-up', () => {
  const hidden = harness({ undetectableOn: () => true })
  assert.equal(hidden.notice.show(new Error('x')), false)
  assert.equal(hidden.shown.length, 0)
  assert.match(hidden.logs.join('\n'), /dialog skipped: Undetectable is on/)

  const dev = harness({ isPackaged: () => false })
  assert.equal(dev.notice.show(new Error('x')), false)
  assert.equal(dev.shown.length, 0)
  assert.match(dev.logs.join('\n'), /no dialog in a development build/)

  const late = harness()
  late.notice.markStartupComplete()
  assert.equal(late.notice.isStartupComplete(), true)
  assert.equal(late.notice.show(new Error('x')), false)
  assert.equal(late.shown.length, 0)
})

test('unreadable settings still get the dialog; a failing dialog is logged, not thrown', () => {
  const unreadable = harness({ undetectableOn: () => { throw new Error('EACCES') } })
  assert.equal(unreadable.notice.show(new Error('x')), true)
  const broken = harness({ showErrorBox: () => { throw new Error('no display') } })
  assert.equal(broken.notice.show(new Error('x')), false)
  assert.match(broken.logs.join('\n'), /could not show the dialog: no display/)
})

test('the native-arch gate keeps its own dialog', () => {
  const { notice, shown } = harness()
  const arch = new Error('[nativeArch:packaged] Architecture mismatch: x')
  assert.equal(isNativeArchError(arch), true)
  assert.equal(notice.show(arch), false)
  assert.equal(shown.length, 0)
  assert.equal(notice.show(new Error('a real failure afterwards')), true, 'the arch error does not use up the one dialog')
})

test('the early exit acts only before main.ts has its handler, and never for the arch gate', () => {
  assert.equal(earlyStartupExitApplies(new Error('Cannot find module x'), false), true)
  assert.equal(earlyStartupExitApplies(new Error('Cannot find module x'), true), false)
  assert.equal(earlyStartupExitApplies(new Error('[nativeArch] mismatch'), false), false)
})

// ── Wiring (source) ──────────────────────────────────────────────────────

const MAIN = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8')
const GATE = fs.readFileSync(path.join(ROOT, 'electron/nativeArchGate.ts'), 'utf8')

test('main.ts takes over from the early handler as soon as its own is registered', () => {
  const handler = MAIN.indexOf("process.on('uncaughtException', (err) => {")
  assert.ok(handler > 0)
  const end = MAIN.indexOf('\n});\n', handler)
  const ready = MAIN.indexOf('markMainHandlerReady();', handler)
  assert.ok(ready > end, 'after the handler')
  assert.equal(MAIN.slice(end + 5, ready).replace(/\/\/[^\n]*\n/g, '').trim(), '', 'nothing between the handler and the mark')
})

test('both fatal start-up paths show the notice before ending the process', () => {
  const handler = MAIN.slice(MAIN.indexOf("process.on('uncaughtException', (err) => {"), MAIN.indexOf('markMainHandlerReady();'))
  assert.ok(handler.indexOf('showStartupFailureNotice(err)') < handler.indexOf("terminateAfterFatalError('uncaughtException'"))
  assert.ok(handler.indexOf('showStartupFailureNotice(err)') > 0)
  const init = MAIN.slice(MAIN.indexOf('initializeApp().catch((err) => {'))
  assert.ok(init.indexOf('showStartupFailureNotice(err)') > 0)
  assert.ok(init.indexOf('showStartupFailureNotice(err)') < init.indexOf("terminateAfterFatalError('initializeApp-failed'"))
  const done = MAIN.indexOf("logStartupPhase('initializeApp:complete')")
  assert.ok(MAIN.indexOf('markStartupComplete();', done) > done, 'start-up complete is marked where it completes')
})

test('the arch gate registers the early exit after the tracker, and also when the gate is skipped', () => {
  const tracker = GATE.indexOf('LifecycleTracker.installBeforeReady(')
  const early = GATE.indexOf('installEarlyStartupExitSafely();', tracker)
  assert.ok(tracker > 0 && early > tracker, 'after the tracker, so the run is marked fatal before the exit')
  const skip = GATE.slice(GATE.indexOf("NATIVELY_SKIP_ARCH_GATE === '1'"), tracker)
  assert.match(skip, /installEarlyStartupExitSafely\(\);\s*return;/)
})
