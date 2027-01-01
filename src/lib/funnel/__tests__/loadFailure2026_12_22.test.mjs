// 2026-12-22: which file failed to load at start-up, and why. Windows 3.3.x
// launches died on err_dlopen_failed (33 installs) and module_not_found (24)
// with nothing saying which file; these pin the classifier that now says it,
// from fixed lists only, never the loader's message (it holds the install
// path, which holds the user's name). Pure: both platforms' messages run anywhere.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  loadFailureFacts, loadFailureFactsOf, dlopenPathOf, fatalErrorFacts, summarizeRunEnd,
  LOAD_MODULES, LOAD_ERRORS,
} from '../runEnd.mjs'
import { checkFunnelProps, FUNNEL_CATALOG } from '../funnelCatalog.mjs'

const WIN = '\\\\?\\C:\\Users\\Jo Smith\\AppData\\Local\\Programs\\natively\\resources\\app.asar.unpacked\\node_modules'
const winDlopen = (text, file) => `${text}\r\n${WIN}\\${file}`
const MAC = '/Applications/Natively.app/Contents/Resources/app.asar.unpacked/node_modules'

const DLOPEN = 'ERR_DLOPEN_FAILED'

test('Windows system messages read as the reason they give', () => {
  const file = 'better-sqlite3\\build\\Release\\better_sqlite3.node'
  const cases = [
    ['%1 is not a valid Win32 application.', 'wrong_arch'],
    ['Access is denied.', 'access_denied'],
    ['A dynamic link library (DLL) initialization routine failed.', 'init_failed'],
    ['The specified procedure could not be found.', 'missing_symbol'],
    ['The paging file is too small for this operation to complete.', 'out_of_memory'],
    ['Operation did not complete successfully because the file contains a virus or potentially unwanted software.', 'blocked_by_antivirus'],
    ['An Application Control policy has blocked this file.', 'blocked_by_policy'],
    ['This program is blocked by group policy. For more information, contact your system administrator.', 'blocked_by_policy'],
    ['Windows cannot verify the digital signature for this file.', 'code_signature'],
    ['The process cannot access the file because it is being used by another process.', 'file_in_use'],
    ['The filename or extension is too long.', 'path_too_long'],
    ['The file or directory is corrupted and unreadable.', 'file_corrupt'],
    ['The specified module could not be found.', 'missing_dependency'],
  ]
  for (const [text, load] of cases) {
    assert.deepEqual(loadFailureFacts(winDlopen(text, file), DLOPEN), { module: 'better_sqlite3', load }, text)
  }
})

test('"the specified module could not be found" splits on whether the file is there', () => {
  const msg = winDlopen('The specified module could not be found.', 'onnxruntime-node\\bin\\napi-v3\\win32\\x64\\onnxruntime_binding.node')
  const seen = []
  const gone = loadFailureFacts(msg, DLOPEN, { fileExists: (p) => { seen.push(p); return false } })
  assert.deepEqual(gone, { module: 'onnxruntime', load: 'file_missing' })
  assert.match(seen[0], /^C:\\Users\\Jo Smith\\.*onnxruntime_binding\.node$/, 'checked without the \\\\?\\ prefix')
  assert.deepEqual(loadFailureFacts(msg, DLOPEN, { fileExists: () => true }), { module: 'onnxruntime', load: 'missing_dependency' })
  assert.deepEqual(loadFailureFacts(msg, DLOPEN), { module: 'onnxruntime', load: 'missing_dependency' }, 'no check: as Windows says it')
  assert.deepEqual(loadFailureFacts(msg, DLOPEN, { fileExists: () => { throw new Error('x') } }), { module: 'onnxruntime', load: 'missing_dependency' })
})

test('macOS dyld messages read as the reason they give', () => {
  const node = `${MAC}/better-sqlite3/build/Release/better_sqlite3.node`
  const cases = [
    [`dlopen(${node}, 0x0001): tried: '${node}' (mach-o file, but is an incompatible architecture (have 'x86_64', need 'arm64e' or 'arm64'))`, 'wrong_arch'],
    [`dlopen(${node}, 0x0001): code signature in <8A1B> '${node}' not valid for use in process: mapped file has no Team ID`, 'code_signature'],
    [`dlopen(${node}, 0x0001): Library not loaded: @rpath/libonnxruntime.1.20.0.dylib\n  Reason: tried: '/x/libonnxruntime.1.20.0.dylib' (no such file)`, 'missing_dependency'],
    [`dlopen(${node}, 0x0001): tried: '${node}' (no such file)`, 'file_missing'],
    [`dlopen(${node}, 0x0001): symbol not found in flat namespace '_napi_create_buffer'`, 'missing_symbol'],
    [`dlopen(${node}, 0x0001): library load disallowed by system policy`, 'blocked_by_policy'],
  ]
  for (const [text, load] of cases) assert.equal(loadFailureFacts(text, DLOPEN).load, load, text)
})

test('the module comes from the path: each native dependency has its own value', () => {
  const cases = [
    ['better-sqlite3\\build\\Release\\better_sqlite3.node', 'better_sqlite3'],
    ['keytar\\build\\Release\\keytar.node', 'keytar'],
    ['@img\\sharp-win32-x64\\lib\\sharp-win32-x64.node', 'sharp'],
    ['sqlite-vec-windows-x64\\vec0.dll', 'sqlite_vec'],
    ['onnxruntime-node-decider\\bin\\napi-v3\\win32\\x64\\onnxruntime_binding.node', 'onnxruntime_decider'],
    ['onnxruntime-node\\bin\\napi-v3\\win32\\x64\\onnxruntime_binding.node', 'onnxruntime'],
    ['@node-llama-cpp\\win-x64\\bins\\win-x64\\llama-addon.node', 'node_llama_cpp'],
    ['some-other-addon\\build\\Release\\addon.node', 'other_package'],
  ]
  for (const [file, module] of cases) {
    assert.equal(loadFailureFacts(winDlopen('Access is denied.', file), DLOPEN).module, module, file)
  }
  const ours = `\\\\?\\C:\\x\\resources\\app.asar.unpacked\\native-module\\index.win32-x64-msvc.node`
  assert.equal(loadFailureFacts(`Access is denied.\r\n${ours}`, DLOPEN).module, 'natively_audio')
})

test('a missing module is named from its specifier, not the require stack', () => {
  const stack = '\nRequire stack:\n- C:\\Users\\Jo Smith\\x\\dist-electron\\electron\\main.js'
  const cases = [
    ['keytar', 'keytar'],
    ['better-sqlite3', 'better_sqlite3'],
    ['./premium/electron/licenseCheck', 'app'],
    ['../src/lib/x', 'app'],
    ['zod', 'other_package'],
    ['@scope/pkg/sub', 'other_package'],
  ]
  for (const [spec, module] of cases) {
    assert.deepEqual(loadFailureFacts(`Cannot find module '${spec}'${stack}`, 'MODULE_NOT_FOUND'), { module, load: 'file_missing' }, spec)
  }
})

test('a loader that wraps the real error (napi-rs, as natively-audio does) is followed through cause', () => {
  const inner = Object.assign(new Error(`dlopen(${MAC}/../native-module/index.darwin-arm64.node, 0x0001): code signature in <1> not valid for use in process`), { code: DLOPEN })
  const outer = new Error('Cannot find native binding. npm has a bug related to optional dependencies', { cause: inner })
  assert.deepEqual(loadFailureFactsOf(outer), { module: 'natively_audio', load: 'code_signature' })
  assert.deepEqual(fatalErrorFacts(outer).module, 'natively_audio')
  const sharp = new Error('Could not load the "sharp" module using the win32-x64 runtime')
  assert.deepEqual(loadFailureFactsOf(sharp), { module: 'sharp', load: 'other' })
  // A cycle in cause ends; it does not loop.
  const a = new Error('Cannot find native binding'); a.cause = a
  assert.deepEqual(loadFailureFactsOf(a), { module: 'natively_audio', load: 'other' })
})

test('the ABI mismatch and a localised message', () => {
  const abi = `The module '${MAC}/better-sqlite3/build/Release/better_sqlite3.node' was compiled against a different Node.js version using NODE_MODULE_VERSION 127.`
  assert.deepEqual(loadFailureFacts(abi, DLOPEN), { module: 'better_sqlite3', load: 'abi_mismatch' })
  // libuv asks Windows for US English; where it is not installed the text is
  // local. The file still names the module; the reason reads 'other'.
  const de = winDlopen('Das angegebene Modul wurde nicht gefunden.', 'keytar\\build\\Release\\keytar.node')
  assert.deepEqual(loadFailureFacts(de, DLOPEN), { module: 'keytar', load: 'other' })
})

test('anything that is not a load failure gives nothing, and nothing from the message leaks', () => {
  assert.deepEqual(loadFailureFacts('ENOENT: no such file or directory, open settings.json', 'ENOENT'), {})
  assert.deepEqual(loadFailureFacts(undefined, DLOPEN), {})
  assert.deepEqual(loadFailureFactsOf(null), {})
  assert.deepEqual(loadFailureFactsOf('Cannot find module x'), {}, 'a thrown string is not an error object')
  const evil = { get message() { throw new Error('getter') }, code: DLOPEN }
  assert.deepEqual(loadFailureFactsOf(evil), {})
  const facts = fatalErrorFacts(Object.assign(new Error(winDlopen('Access is denied.', 'keytar\\keytar.node')), { code: DLOPEN }))
  for (const v of Object.values(facts)) assert.doesNotMatch(String(v), /Jo Smith|Users|\\/, 'no path or name in the facts')
  assert.ok(LOAD_MODULES.includes(facts.module) && LOAD_ERRORS.includes(facts.load))
})

test('dlopenPathOf finds the file on both platforms and nothing elsewhere', () => {
  assert.equal(dlopenPathOf('The specified module could not be found.\r\n\\\\?\\C:\\A B\\x.node'), 'C:\\A B\\x.node')
  assert.equal(dlopenPathOf('dlopen(/Applications/N.app/x.node, 0x0001): tried'), '/Applications/N.app/x.node')
  assert.equal(dlopenPathOf('The specified module could not be found.'), null)
  assert.equal(dlopenPathOf("Cannot find module 'x'\nRequire stack:\n- C:\\a\\main.js"), null)
})

test('a crash marker with a load failure reports which file and why', () => {
  const T = Date.parse('2026-12-22T10:00:00Z')
  const iso = (ms) => new Date(ms).toISOString()
  const err = Object.assign(new Error(winDlopen('The specified module could not be found.', 'keytar\\build\\Release\\keytar.node')), { code: DLOPEN, name: 'Error' })
  const marker = {
    pid: 7, startedAt: iso(T), lastEvent: 'uncaughtException', lastEventAt: iso(T + 2000), aliveAt: iso(T + 2000),
    version: '3.3.2', startedUp: false, startupPhase: 'single-instance-lock',
    quitReason: 'fatal-main-error', quitMeta: { message: err.message, ...fatalErrorFacts(err, { fileExists: () => false }) },
  }
  const r = summarizeRunEnd(marker, '3.3.2')
  assert.equal(r.props.how, 'crash')
  assert.equal(r.props.error_code, 'err_dlopen_failed')
  assert.equal(r.props.error_module, 'keytar')
  assert.equal(r.props.load_error, 'file_missing')
  assert.equal(checkFunnelProps('app_run_ended', r.props).ok, true, JSON.stringify(checkFunnelProps('app_run_ended', r.props)))
  for (const v of Object.values(r.props)) assert.doesNotMatch(String(v), /Jo Smith/)
  // An unknown value in an old or hand-edited marker reads 'other', never passes through.
  const odd = summarizeRunEnd({ ...marker, quitMeta: { ...marker.quitMeta, module: 'C:\\Users\\x', load: 'weird' } }, '3.3.2')
  assert.equal(odd.props.error_module, 'other')
  assert.equal(odd.props.load_error, 'other')
})

test('the catalogue lists exactly what the classifier can say', () => {
  assert.deepEqual(FUNNEL_CATALOG.app_run_ended.error_module, [...LOAD_MODULES])
  assert.deepEqual(FUNNEL_CATALOG.app_run_ended.load_error, [...LOAD_ERRORS])
})
