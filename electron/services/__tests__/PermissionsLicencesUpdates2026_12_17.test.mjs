// Permissions, keys and licences, plan limits and updates as diagnostic events
// (2026-12-17, plan C3, Task 8): telemetry/permissionsCore.mjs,
// telemetry/accountEventsCore.mjs, telemetry/accountEvents.ts and their wiring in
// main.ts, ipcHandlers.ts, proEntitlementWiring.ts, nativelyPackFallback.ts and
// premium LicenseManager.ts.
//
// The platform is an argument, so the macOS and the Windows branch both run on
// either machine (process.platform is never touched). The sender is bundled from
// source with esbuild and sends through the real TelemetryService and its
// catalogue. The licence part bundles the real premium LicenseManager with a fake
// native module, a fake keychain and a stubbed fetch: Dodo, Gumroad and our server
// are never called.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import {
  PERMISSION_KINDS, PERMISSION_STATES, FOCUS_GAP_MS, createPermissionWatcher, mediaState, permissionSnapshot, permissionStateProps,
} from '../telemetry/permissionsCore.mjs'
import {
  CHECK_AT, KEY_CHECK_RESULTS, LICENCE_PROVIDERS, LICENCE_RESULTS, QUOTA_GAP_MS, QUOTA_RESOURCES, UPDATE_CHECK_RESULTS,
  appVersionChange, createKeyEnteredReporter, createQuotaLimiter, dodoActivationNote, dodoValidateNote, entryFailureNote,
  funnelVerdict, gumroadNativeNote, gumroadStandingNote, keyCheckProps, keyEnteredFallback, licenceCheckProps, networkCause,
  quotaResource, usageVerdict, versionValue,
} from '../telemetry/accountEventsCore.mjs'
import { catalogueEntries } from '../telemetry/catalogueCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))
const CATALOGUE = catalogueEntries(JSON.parse(read('electron/services/telemetry/eventCatalogue.json')))
const entry = (name) => CATALOGUE.find((e) => e.name === name)

// ── Fake system APIs ─────────────────────────────────────────────────────────

/** systemPreferences as far as permissionSnapshot reads it, recording every call. */
function fakeApi({ mic = 'granted', screen = 'granted', trusted = true, throws = false } = {}) {
  const calls = []
  const state = { mic, screen, trusted }
  return {
    calls,
    state,
    getMediaAccessStatus(kind) {
      calls.push(['getMediaAccessStatus', kind])
      if (throws) throw new Error('not here')
      return kind === 'microphone' ? state.mic : kind === 'screen' ? state.screen : 'unknown'
    },
    isTrustedAccessibilityClient(prompt) {
      calls.push(['isTrustedAccessibilityClient', prompt])
      if (throws) throw new Error('not here')
      return state.trusted
    },
  }
}

// ── Permissions: the snapshot (pure) ─────────────────────────────────────────

describe('permissionSnapshot: what each system reports, read without a prompt', () => {
  test('darwin reads the microphone, the screen and accessibility', () => {
    const api = fakeApi({ mic: 'granted', screen: 'not-determined', trusted: false })
    assert.deepEqual(permissionSnapshot('darwin', api), [
      { kind: 'microphone', state: 'granted' },
      { kind: 'screen', state: 'not_determined' },
      { kind: 'accessibility', state: 'denied' },
    ])
    assert.deepEqual(api.calls, [
      ['getMediaAccessStatus', 'microphone'],
      ['getMediaAccessStatus', 'screen'],
      ['isTrustedAccessibilityClient', false],
    ])
  })

  test('darwin: restricted, denied and a trusted accessibility client', () => {
    const api = fakeApi({ mic: 'restricted', screen: 'denied', trusted: true })
    assert.deepEqual(permissionSnapshot('darwin', api).map((p) => p.state), ['restricted', 'denied', 'granted'])
  })

  test('win32 reads the microphone only (Windows privacy settings); screen and accessibility do not apply', () => {
    const api = fakeApi({ mic: 'denied' })
    assert.deepEqual(permissionSnapshot('win32', api), [
      { kind: 'microphone', state: 'denied' },
      { kind: 'screen', state: 'not_applicable' },
      { kind: 'accessibility', state: 'not_applicable' },
    ])
    assert.deepEqual(api.calls, [['getMediaAccessStatus', 'microphone']], 'no accessibility read, no screen read on Windows')
  })

  test('win32: the device-wide switch off reads restricted, not yet asked reads not_determined', () => {
    assert.equal(permissionSnapshot('win32', fakeApi({ mic: 'restricted' }))[0].state, 'restricted')
    assert.equal(permissionSnapshot('win32', fakeApi({ mic: 'not-determined' }))[0].state, 'not_determined')
  })

  test('any other platform is unknown for every kind, and nothing is read', () => {
    for (const platform of ['linux', 'freebsd', 'aix']) {
      const api = fakeApi()
      assert.deepEqual(permissionSnapshot(platform, api), PERMISSION_KINDS.map((kind) => ({ kind, state: 'unknown' })), platform)
      assert.deepEqual(api.calls, [], `${platform}: no read`)
    }
  })

  test('an API that throws or answers something odd reads unknown, never another state', () => {
    assert.deepEqual(permissionSnapshot('darwin', fakeApi({ throws: true })).map((p) => p.state), ['unknown', 'unknown', 'unknown'])
    assert.deepEqual(permissionSnapshot('win32', fakeApi({ throws: true })).map((p) => p.state), ['unknown', 'not_applicable', 'not_applicable'])
    assert.equal(mediaState('weird'), 'unknown')
    assert.equal(mediaState(undefined), 'unknown')
    assert.deepEqual(permissionSnapshot('darwin', null).map((p) => p.state), ['unknown', 'unknown', 'unknown'])
  })

  test('isTrustedAccessibilityClient is never asked to prompt, on any path through the watcher', () => {
    const api = fakeApi({ trusted: false })
    let t = 0
    const w = createPermissionWatcher({ platform: 'darwin', api, emit: () => {}, now: () => t })
    for (const reason of ['launch', 'focus', 'meeting_start', 'request', 'focus']) { w.check(reason); t += FOCUS_GAP_MS + 1 }
    const prompts = api.calls.filter(([fn]) => fn === 'isTrustedAccessibilityClient').map(([, arg]) => arg)
    assert.ok(prompts.length >= 4)
    assert.ok(prompts.every((arg) => arg === false), 'always false')
  })

  test('every state in a snapshot is one the catalogue lists', () => {
    const values = entry('permission_state').fields.state.values
    assert.deepEqual([...values].sort(), [...PERMISSION_STATES].sort())
    assert.deepEqual([...entry('permission_state').fields.kind.values].sort(), [...PERMISSION_KINDS].sort())
  })
})

// ── Permissions: the watcher (pure) ──────────────────────────────────────────

describe('the permission watcher: the first check of a launch sends, then only changes', () => {
  const rig = (platform = 'darwin', opts = {}) => {
    const api = fakeApi(opts)
    const sent = []
    let t = 1_000_000
    const w = createPermissionWatcher({ platform, api, emit: (p) => sent.push(p), now: () => t })
    return { api, sent, w, tick: (ms) => { t += ms } }
  }

  test('the first check of a launch sends every kind, also when all is granted', () => {
    const r = rig('darwin')
    assert.equal(r.w.check('launch'), 3)
    assert.deepEqual(r.sent, [
      { kind: 'microphone', state: 'granted' },
      { kind: 'screen', state: 'granted' },
      { kind: 'accessibility', state: 'granted' },
    ])
  })

  test('win32: the first check sends the microphone and the two not_applicable kinds once', () => {
    const r = rig('win32', { mic: 'granted' })
    r.w.check('launch')
    assert.deepEqual(r.sent.map((p) => `${p.kind}:${p.state}`), ['microphone:granted', 'screen:not_applicable', 'accessibility:not_applicable'])
    r.tick(FOCUS_GAP_MS + 1)
    r.w.check('focus')
    assert.equal(r.sent.length, 3, 'nothing changed: nothing more')
  })

  test('a state that did not change sends nothing; a change sends that kind only', () => {
    const r = rig('darwin')
    r.w.check('launch')
    r.w.check('meeting_start')
    assert.equal(r.sent.length, 3)
    r.api.state.mic = 'denied'
    r.w.check('meeting_start')
    assert.deepEqual(r.sent.slice(3), [{ kind: 'microphone', state: 'denied', expected: true }])
  })

  test('a focus change within 10 s reads nothing at all; after 10 s it reads again', () => {
    const r = rig('darwin')
    r.w.check('launch')
    const callsAfterLaunch = r.api.calls.length
    r.tick(FOCUS_GAP_MS - 1)
    assert.equal(r.w.check('focus'), 0)
    r.tick(0)
    r.w.check('focus')
    assert.equal(r.api.calls.length, callsAfterLaunch, 'no API call within 10 s of the last read')
    r.tick(2)
    r.api.state.screen = 'denied'
    r.w.check('focus')
    assert.ok(r.api.calls.length > callsAfterLaunch, 'read again after 10 s')
    assert.deepEqual(r.sent.at(-1), { kind: 'screen', state: 'denied', expected: true })
  })

  test('the 10 s gap holds for focus only: a meeting start right after a focus still reads', () => {
    const r = rig('darwin')
    r.w.check('launch')
    const n = r.api.calls.length
    r.w.check('meeting_start')
    assert.ok(r.api.calls.length > n)
  })

  test('a focus before the launch check is the first check of the launch and sends', () => {
    const r = rig('win32', { mic: 'denied' })
    r.w.check('focus')
    assert.equal(r.sent.length, 3)
  })

  test('a denial is expected: true; granted, not_determined, not_applicable and unknown are not', () => {
    assert.deepEqual(permissionStateProps({ kind: 'microphone', state: 'denied' }), { kind: 'microphone', state: 'denied', expected: true })
    assert.deepEqual(permissionStateProps({ kind: 'microphone', state: 'restricted' }), { kind: 'microphone', state: 'restricted', expected: true })
    for (const state of ['granted', 'not_determined', 'not_applicable', 'unknown']) {
      assert.equal(permissionStateProps({ kind: 'screen', state }).expected, undefined, state)
    }
  })

  test('the microphone denied at meeting start leaves a permission_state (granted at launch, refused since)', () => {
    const r = rig('darwin')
    r.w.check('launch')
    r.api.state.mic = 'denied'
    r.w.check('meeting_start')
    assert.deepEqual(r.sent.at(-1), { kind: 'microphone', state: 'denied', expected: true })
  })

  test('denied since launch: one event at launch, none repeated at meeting start (only changes are sent)', () => {
    const r = rig('win32', { mic: 'denied' })
    r.w.check('launch')
    r.w.check('meeting_start')
    assert.deepEqual(r.sent.filter((p) => p.kind === 'microphone'), [{ kind: 'microphone', state: 'denied', expected: true }])
  })

  test('not yet asked at launch, refused at the meeting-start prompt: a denied event', () => {
    const r = rig('darwin', { mic: 'not-determined' })
    r.w.check('launch')
    r.api.state.mic = 'denied' // the user said no to the prompt
    r.w.check('meeting_start')
    assert.deepEqual(r.sent.filter((p) => p.kind === 'microphone').map((p) => p.state), ['not_determined', 'denied'])
  })

  test('a refusal during a meeting (Ambient AI Chat turned off, prompt refused) sends when the state really changed', () => {
    const r = rig('darwin', { mic: 'not-determined' })
    r.w.check('launch')
    r.w.check('meeting_start') // Ambient AI Chat on: nothing asked yet
    r.api.state.mic = 'denied'
    r.w.check('request') // after the 'ambient chat off' prompt
    assert.deepEqual(r.sent.at(-1), { kind: 'microphone', state: 'denied', expected: true })
    r.w.check('request')
    assert.equal(r.sent.filter((p) => p.state === 'denied').length, 1, 'same state again: nothing')
  })

  test('an emit that throws never reaches the caller', () => {
    const w = createPermissionWatcher({ platform: 'darwin', api: fakeApi(), emit: () => { throw new Error('x') }, now: () => 0 })
    assert.doesNotThrow(() => w.check('launch'))
  })
})

// ── The sender, bundled with the real TelemetryService ───────────────────────

const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'permissions-licences-userdata-'))
const LICENSE_PATH = path.join(USER_DATA, 'license.enc')
const electronStub = {
  name: 'electron-stub',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'electron-stub' }))
    b.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({
      contents: `
        const userData = ${JSON.stringify(USER_DATA)};
        export const app = { getPath: () => userData, getAppPath: () => userData + '/__none__', getVersion: () => '0.0.0', isPackaged: false };
        export const safeStorage = {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
          decryptString: (b) => { const s = Buffer.from(b).toString('utf8'); if (!s.startsWith('ENC:')) throw new Error('cannot decrypt'); return s.slice(4); },
        };
        export default { app, safeStorage };`,
      loader: 'js',
    }))
  },
}
// The native module, as the licence code reads it: whatever globalThis.__fakeNative does at call time.
const nativeStub = {
  name: 'native-stub',
  setup(b) {
    b.onResolve({ filter: /nativeModuleLoader$/ }, () => ({ path: 'nativeModuleLoader', namespace: 'native-stub' }))
    b.onLoad({ filter: /.*/, namespace: 'native-stub' }, () => ({
      contents: `
        const n = () => globalThis.__fakeNative || {};
        const mod = {
          getHardwareId: () => n().getHardwareId(),
          verifyGumroadKey: (k) => n().verifyGumroadKey(k),
          verifyDodoKey: (k, l) => n().verifyDodoKey(k, l),
          validateDodoKey: (k) => n().validateDodoKey(k),
          deactivateDodoKey: (k, i) => n().deactivateDodoKey(k, i),
        };
        export function loadNativeModule() { return mod; }`,
      loader: 'js',
    }))
  },
}
async function bundle(contents, name) {
  const result = await build({
    stdin: { contents, resolveDir: path.join(ROOT, 'electron/services/telemetry'), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', plugins: [electronStub, nativeStub], write: false, logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
  })
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)), 'bundle.mjs')
  fs.writeFileSync(out, result.outputFiles[0].text)
  return import(pathToFileURL(out).href)
}

const HAS_PREMIUM = exists('premium/electron/services/LicenseManager.ts')
const app = await bundle(`
  export * from './accountEvents';
  export { telemetryService } from './TelemetryService';
  ${HAS_PREMIUM ? "export { LicenseManager } from '../../../premium/electron/services/LicenseManager';" : ''}
`, 'permissions-licences')

const SENTRY_DSN = 'https://pub@o1.ingest.example.test/42'
/** The real service, sending to a relay stand-in (and to Sentry when asked). fetch answers through `answer`. */
function rig({ enabled = true, sentry = false, answer } = {}) {
  const records = []
  const fetches = []
  const funnel = []
  const svc = app.telemetryService
  svc.configure({ enabled, localEnabled: false, sinks: [{ name: 'natively', enabled: true }, ...(sentry ? [{ name: 'sentry', enabled: true, dsn: SENTRY_DSN }] : [])] })
  svc.setRelay((r) => records.push(r))
  svc.setMeetingId(null)
  app.resetAccountEventsForTests()
  app.setKeyEnteredSender((verdict) => funnel.push(verdict))
  const orig = globalThis.fetch
  globalThis.fetch = async (u, o) => {
    const url = String(u)
    fetches.push({ url, body: String(o?.body ?? '') })
    if (url.includes('/api/42/envelope/')) return { ok: true, status: 200, json: async () => ({}) }
    const a = answer ? await answer(url, o) : { status: 200, body: {} }
    if (a instanceof Error) throw a
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body }
  }
  const done = () => { globalThis.fetch = orig }
  const sentryPosts = () => fetches.filter((f) => f.url.includes('/api/42/envelope/'))
  const named = (n) => records.filter((r) => r.name === n)
  return { records, fetches, funnel, named, sentryPosts, done }
}
const turn = () => new Promise((r) => setImmediate(r))

describe('permission_state through the real service', () => {
  test('launch on macOS: three events through the catalogue; the denial is expected and never reaches Sentry', async () => {
    const r = rig({ sentry: true })
    try {
      const api = fakeApi({ mic: 'denied', screen: 'granted', trusted: false })
      app.startPermissionWatch('darwin', api)
      app.checkPermissions('launch')
      await turn()
      const ev = r.named('permission_state')
      assert.deepEqual(ev.map((e) => e.properties), [
        { kind: 'microphone', state: 'denied', expected: true },
        { kind: 'screen', state: 'granted' },
        { kind: 'accessibility', state: 'denied', expected: true },
      ])
      assert.ok(ev.every((e) => !e.status), 'no failure status: a refused permission is not a fault')
      assert.equal(r.sentryPosts().length, 0, 'never Sentry')
    } finally { r.done() }
  })

  test('Windows: the microphone off in Windows privacy settings at launch is one expected event; a focus 5 s later reads nothing', async () => {
    const r = rig()
    try {
      let t = 0
      const api = fakeApi({ mic: 'denied' })
      app.startPermissionWatch('win32', api, () => t)
      app.checkPermissions('launch')
      const n = api.calls.length
      t = 5_000
      app.checkPermissions('focus')
      await turn()
      assert.equal(api.calls.length, n)
      assert.deepEqual(r.named('permission_state').map((e) => `${e.properties.kind}:${e.properties.state}`), ['microphone:denied', 'screen:not_applicable', 'accessibility:not_applicable'])
    } finally { r.done() }
  })

  test('a check before the watch is started, or with an API that throws, does nothing and never throws', () => {
    const r = rig()
    try {
      assert.doesNotThrow(() => app.checkPermissions('launch'))
      app.startPermissionWatch('darwin', fakeApi({ throws: true }))
      assert.doesNotThrow(() => app.checkPermissions('launch'))
    } finally { r.done() }
  })

  test('Usage statistics off: no permission_state leaves', async () => {
    const r = rig({ enabled: false })
    try {
      app.startPermissionWatch('darwin', fakeApi({ mic: 'denied' }))
      app.checkPermissions('launch')
      await turn()
      assert.equal(r.records.length, 0)
    } finally { r.done() }
  })
})

// ── Keys: the server's verdict ───────────────────────────────────────────────

describe('key_check: what the server said about a Natively key', () => {
  test('each reply reads as one result, with the status and the server code only', () => {
    assert.deepEqual(keyCheckProps({ status: 200, body: { ok: true, has_pro: true, plan: 'pro' }, at: 'entry' }), { at: 'entry', http_status: 200, result: 'ok' })
    assert.deepEqual(keyCheckProps({ status: 200, body: { ok: true, has_pro: false, plan: 'standard' }, at: 'periodic' }), { at: 'periodic', http_status: 200, result: 'no_pro' })
    assert.deepEqual(keyCheckProps({ status: 401, body: { ok: false, error: 'key_not_found', message: 'Write to jo@example.com' }, at: 'entry' }), { at: 'entry', http_status: 401, result: 'invalid', error_code: 'key_not_found', expected: true })
    assert.deepEqual(keyCheckProps({ status: 403, body: { ok: false, error: 'subscription_inactive' }, at: 'startup' }), { at: 'startup', http_status: 403, result: 'invalid', error_code: 'subscription_inactive', expected: true })
    // A 429 says nothing about the key (final fix wave F4, KeyVerdict2026_12_18).
    assert.deepEqual(keyCheckProps({ status: 429, body: { ok: false, error: 'rate_limited' }, at: 'entry' }), { at: 'entry', http_status: 429, result: 'rate_limited', error_code: 'rate_limited' })
    assert.deepEqual(keyCheckProps({ status: 404, body: {}, at: 'entry' }), { at: 'entry', http_status: 404, result: 'invalid', error_code: 'other', expected: true })
    assert.deepEqual(keyCheckProps({ status: 401, body: { ok: false, error: 'natively_sk_live_ABCDEFGHIJKLMNOP' }, at: 'entry' }).error_code, 'other', 'a code the app does not know is never sent as it came')
    assert.deepEqual(keyCheckProps({ status: 503, body: {}, at: 'entry' }), { at: 'entry', http_status: 503, result: 'error' })
    assert.deepEqual(keyCheckProps({ status: 200, body: null, at: 'entry' }), { at: 'entry', http_status: 200, result: 'error' })
    assert.deepEqual(keyCheckProps({ status: 0, at: 'entry' }), { at: 'entry', result: 'network' })
    assert.deepEqual(keyCheckProps({ status: undefined, at: 'nonsense' }), { at: 'entry', result: 'network' })
  })

  test('the funnel verdict of each result', () => {
    assert.equal(funnelVerdict('ok'), 'ok')
    assert.equal(funnelVerdict('no_pro'), 'ok', 'a plan without Pro is still a key the server accepted')
    assert.equal(funnelVerdict('invalid'), 'invalid')
    assert.equal(funnelVerdict('error'), 'error')
    assert.equal(funnelVerdict('network'), 'network')
    assert.equal(funnelVerdict('nonsense'), null)
  })

  test('a /v1/usage reply: 2xx accepted, 401 or 403 refused, 5xx error, no reply network, other answers nothing', () => {
    assert.equal(usageVerdict(200), 'ok')
    assert.equal(usageVerdict(401), 'invalid')
    assert.equal(usageVerdict(403), 'invalid')
    assert.equal(usageVerdict(502), 'error')
    assert.equal(usageVerdict(0), 'network')
    assert.equal(usageVerdict(429), null)
    assert.equal(usageVerdict(404), null)
  })

  test('KEY_CHECK_RESULTS and CHECK_AT are the catalogue values', () => {
    assert.deepEqual([...entry('key_check').fields.result.values].sort(), [...KEY_CHECK_RESULTS].sort())
    assert.deepEqual([...entry('key_check').fields.at.values].sort(), [...CHECK_AT].sort())
    assert.deepEqual([...entry('licence_check').fields.at.values].sort(), ['entry', 'periodic', 'startup'])
  })
})

describe('key_entered for api_key carries the server verdict (server R16)', () => {
  const reporter = () => {
    const sent = []
    let t = 1000
    const r = createKeyEnteredReporter({ send: (v) => sent.push(v), hash: (k) => `h:${k}`, now: () => t })
    return { r, sent, tick: (ms) => { t += ms }, now: () => t }
  }

  test('ok: sent once when the server accepted the key', () => {
    const { r, sent } = reporter()
    r.beginEntry('K1')
    r.entered('K1', 'ok')
    assert.deepEqual(sent, ['ok'])
  })

  test('invalid: a 4xx refusal', () => {
    const { r, sent } = reporter()
    r.entered('K1', 'invalid')
    assert.deepEqual(sent, ['invalid'])
    r.noteCheck('K1', 'ok')
    assert.deepEqual(sent, ['invalid'], 'a final verdict ends the entry: a later check sends nothing')
  })

  test('error: a 5xx; the key waits, and the first later check that vouches sends ok once', () => {
    const { r, sent } = reporter()
    r.entered('K1', 'error')
    r.noteCheck('K1', 'error')
    r.noteCheck('K1', 'network')
    assert.deepEqual(sent, ['error'], 'another unanswered check sends nothing')
    r.noteCheck('K1', 'ok')
    r.noteCheck('K1', 'ok')
    assert.deepEqual(sent, ['error', 'ok'])
  })

  test('network: no reply; a later refusal sends invalid once', () => {
    const { r, sent } = reporter()
    r.entered('K1', 'network')
    r.noteCheck('K1', 'invalid')
    assert.deepEqual(sent, ['network', 'invalid'])
  })

  test('a held pack key that was not checked sends nothing until it is checked, then ok once', () => {
    const { r, sent } = reporter()
    r.beginEntry('PACK')
    r.entered('PACK', r.verdictSince('PACK', 0))
    assert.deepEqual(sent, [], 'unchecked: nothing')
    r.noteCheck('OTHER', 'ok')
    assert.deepEqual(sent, [], "another key's check says nothing about this one")
    r.noteCheck('PACK', 'ok')
    r.noteCheck('PACK', 'ok')
    assert.deepEqual(sent, ['ok'])
  })

  test('a held pack key checked during the save (its /v1/usage answered 2xx) sends ok at once', () => {
    const { r, sent, now } = reporter()
    const since = now()
    r.beginEntry('PACK')
    r.noteCheck('PACK', 'ok') // slotForSave asked /v1/usage about the pasted key
    assert.deepEqual(sent, [], 'a check inside the entry is not sent by itself')
    r.entered('PACK', r.verdictSince('PACK', since))
    assert.deepEqual(sent, ['ok'])
  })

  test('verdictSince reads only a check made since the entry began', () => {
    const { r, tick, now } = reporter()
    r.noteCheck('K1', 'ok')
    tick(10)
    const since = now()
    assert.equal(r.verdictSince('K1', since), null, 'an older check does not count')
    r.noteCheck('K1', 'invalid')
    assert.equal(r.verdictSince('K1', since), 'invalid')
  })

  test('a key entered again while it waits is reported once, by the new entry', () => {
    const { r, sent } = reporter()
    r.entered('K1', 'network')
    r.beginEntry('K1')
    r.noteCheck('K1', 'ok') // the new save's own check
    r.entered('K1', 'ok')
    assert.deepEqual(sent, ['network', 'ok'])
  })

  test('the fallback when no check was recorded (a premium build without the hook): each activateWithApiKey answer', () => {
    assert.equal(keyEnteredFallback({ success: true }), 'ok')
    assert.equal(keyEnteredFallback({ success: false, error: 'Your plan does not include Natively Pro.' }), 'ok')
    assert.equal(keyEnteredFallback({ success: false, keyRejected: true, status: 401, code: 'key_not_found', error: 'x' }), 'invalid')
    assert.equal(keyEnteredFallback({ success: false, status: 503, error: 'Natively could not verify your key right now.' }), 'error')
    assert.equal(keyEnteredFallback({ success: false, status: 200, error: 'Natively could not verify your key right now.' }), 'error')
    assert.equal(keyEnteredFallback({ success: false, error: 'Could not reach server. Please try again.' }), 'network')
    assert.equal(keyEnteredFallback({ success: false, skipped: true }), null, 'the lifetime-licence guard: never asked')
    assert.equal(keyEnteredFallback({ success: false, skipped: true, error: 'A lifetime license is stored…' }), null)
    assert.equal(keyEnteredFallback(null), null)
    assert.equal(keyEnteredFallback(undefined), null)
  })

  test('the hash is all the reporter keeps: no key in its state', () => {
    const seen = []
    const r = createKeyEnteredReporter({ send: () => {}, hash: (k) => { seen.push(k); return 'x' + k.length }, now: () => 0 })
    r.entered('natively_sk_secret', 'network')
    assert.ok(!JSON.stringify(r.debugState()).includes('natively_sk_secret'))
  })
})

describe('key_check and key_entered through the real service', () => {
  test('a check sends key_check and feeds the funnel verdict for a waiting key', async () => {
    const r = rig()
    try {
      app.apiKeyEntered('natively_sk_test_aaaa', 'network')
      app.reportKeyCheck('natively_sk_test_aaaa', { status: 200, body: { ok: true, has_pro: false, plan: 'standard' } }, 'periodic')
      await turn()
      assert.deepEqual(r.named('key_check').map((e) => e.properties), [{ at: 'periodic', http_status: 200, result: 'no_pro' }])
      assert.deepEqual(r.funnel, ['network', 'ok'])
    } finally { r.done() }
  })

  test('a wrong key typed: key_check invalid is expected and never reaches Sentry; the server message stays out', async () => {
    const r = rig({ sentry: true })
    try {
      app.reportKeyCheck('natively_sk_typo', { status: 401, body: { ok: false, error: 'key_not_found', message: 'Contact jo.doe@example.com' } }, 'entry')
      await turn()
      const [ev] = r.named('key_check')
      assert.equal(ev.properties.expected, true)
      assert.equal(ev.properties.error_code, 'key_not_found')
      assert.equal(r.sentryPosts().length, 0)
      assert.ok(!JSON.stringify(r.records).includes('jo.doe'))
      assert.ok(!JSON.stringify(r.records).includes('natively_sk_typo'))
    } finally { r.done() }
  })

  test('Usage statistics off: no key_check, and the funnel still gets its verdict (it follows its own switch)', async () => {
    const r = rig({ enabled: false })
    try {
      const since = app.beginKeyEntry('natively_sk_test_bbbb')
      app.reportKeyCheck('natively_sk_test_bbbb', { status: 200, body: { ok: true, has_pro: true } }, 'entry')
      app.apiKeyEntered('natively_sk_test_bbbb', app.keyVerdictSince('natively_sk_test_bbbb', since))
      await turn()
      assert.equal(r.records.length, 0)
      assert.deepEqual(r.funnel, ['ok'])
    } finally { r.done() }
  })

  test('a key saved while a lifetime licence is kept (skipped, never asked): nothing, then ok at the usage card\'s read', async () => {
    const r = rig()
    try {
      const since = app.beginKeyEntry('natively_sk_test_hhhh')
      const verdict = app.keyVerdictSince('natively_sk_test_hhhh', since) ?? keyEnteredFallback({ success: false, skipped: true })
      app.apiKeyEntered('natively_sk_test_hhhh', verdict)
      assert.deepEqual(r.funnel, [], 'not asked: nothing yet')
      app.observeKeyUsage('natively_sk_test_hhhh', 200) // get-natively-usage reads the key
      assert.deepEqual(r.funnel, ['ok'])
    } finally { r.done() }
  })

  test('a /v1/usage read is a check for the funnel but never a key_check (it is a request, not a key check)', async () => {
    const r = rig()
    try {
      app.apiKeyEntered('natively_sk_test_cccc', null)
      app.observeKeyUsage('natively_sk_test_cccc', 200)
      app.observeKeyUsage('natively_sk_test_cccc', 200)
      await turn()
      assert.deepEqual(r.funnel, ['ok'])
      assert.equal(r.named('key_check').length, 0)
    } finally { r.done() }
  })
})

// ── Licences ────────────────────────────────────────────────────────────────

describe('licence notes from the sellers’ answers: only our own words and codes', () => {
  const KEY = 'QZ7XK-PL3M9-WV2RT-HN8BD' // a shape the scrubber does not know
  const EMAIL = 'jo.doe@example.com'

  test('Dodo activation answers', () => {
    assert.deepEqual(dodoActivationNote('OK:lki_123'), { provider: 'dodo', result: 'valid' })
    assert.deepEqual(dodoActivationNote('ERR:dodo:duplicate:lki_123'), { provider: 'dodo', result: 'valid' })
    assert.deepEqual(dodoActivationNote('ERR:dodo:limit_reached'), { provider: 'dodo', result: 'network_error', code: 'dodo_limit_reached' })
    assert.deepEqual(dodoActivationNote(`ERR:dodo:License key ${KEY} for ${EMAIL} not found`), { provider: 'dodo', result: 'invalid', code: 'dodo_rejected' })
    assert.deepEqual(dodoActivationNote('ERR:dodo:network:error sending request: dns error: failed to lookup address'), { provider: 'dodo', result: 'network_error', code: 'dodo_network', cause: 'dns' })
    assert.deepEqual(dodoActivationNote('ERR:client:builder error'), { provider: 'dodo', result: 'unavailable', code: 'dodo_binding' })
  })

  test('Dodo validate answers', () => {
    assert.deepEqual(dodoValidateNote('OK'), { provider: 'dodo', result: 'valid' })
    assert.deepEqual(dodoValidateNote('REVOKED'), { provider: 'dodo', result: 'expired', code: 'dodo_not_valid' })
    assert.deepEqual(dodoValidateNote('ERR:dodo:network:HTTP 429'), { provider: 'dodo', result: 'network_error', code: 'dodo_network', cause: 'http_429', httpStatus: 429 })
    assert.deepEqual(dodoValidateNote('ERR:dodo:network:HTTP 503'), { provider: 'dodo', result: 'network_error', code: 'dodo_network', cause: 'http_5xx', httpStatus: 503 })
    assert.deepEqual(dodoValidateNote('ERR:dodo:validate unexpected state (HTTP 302)'), { provider: 'dodo', result: 'network_error', code: 'dodo_unexpected', httpStatus: 302 })
    assert.deepEqual(dodoValidateNote('ERR:dodo:unavailable'), { provider: 'dodo', result: 'unavailable', code: 'dodo_binding' })
  })

  test('Gumroad answers, from the native verify and from the standing check', () => {
    assert.deepEqual(gumroadNativeNote('OK'), { provider: 'gumroad', result: 'valid' })
    assert.deepEqual(gumroadNativeNote(`ERR:gumroad:That license ${KEY} does not exist for the provided product.`), { provider: 'gumroad', result: 'not_found', code: 'gumroad_not_found' })
    assert.deepEqual(gumroadNativeNote(`ERR:gumroad:Sorry ${EMAIL}, this licence is disabled`), { provider: 'gumroad', result: 'invalid', code: 'gumroad_rejected' })
    assert.deepEqual(gumroadNativeNote('ERR:gumroad:network: error sending request: operation timed out'), { provider: 'gumroad', result: 'network_error', code: 'gumroad_network', cause: 'timeout' })
    assert.deepEqual(gumroadNativeNote('ERR:gumroad:parse error'), { provider: 'gumroad', result: 'network_error', code: 'gumroad_unexpected' })
    assert.deepEqual(gumroadStandingNote({ verdict: 'active', why: 'valid' }), { provider: 'gumroad', result: 'valid' })
    assert.deepEqual(gumroadStandingNote({ verdict: 'revoke', why: 'refunded' }), { provider: 'gumroad', result: 'expired', code: 'gumroad_reversed' })
    assert.deepEqual(gumroadStandingNote({ verdict: 'revoke', why: 'licence not found or disabled' }), { provider: 'gumroad', result: 'not_found', code: 'gumroad_not_found' })
    assert.deepEqual(gumroadStandingNote({ verdict: 'keep', why: 'HTTP 503' }), { provider: 'gumroad', result: 'network_error', code: 'gumroad_network', cause: 'http_5xx', httpStatus: 503 })
    assert.deepEqual(gumroadStandingNote({ verdict: 'keep', why: 'network error: certificate has expired' }), { provider: 'gumroad', result: 'network_error', code: 'gumroad_network', cause: 'tls' })
  })

  test('a key neither seller takes: Dodo unreachable names Dodo; both answered names none', () => {
    const dodoDown = dodoActivationNote('ERR:dodo:network:connection refused')
    const gumNo = gumroadNativeNote('ERR:gumroad:That license does not exist for the provided product.')
    assert.deepEqual(entryFailureNote(dodoDown, gumNo), dodoDown)
    assert.deepEqual(entryFailureNote(dodoActivationNote('ERR:dodo:not found'), gumNo), { provider: 'none', result: 'not_found', code: 'gumroad_not_found' })
    const gumDown = gumroadNativeNote('ERR:gumroad:network: connection reset by peer')
    assert.deepEqual(entryFailureNote(dodoActivationNote('ERR:dodo:not found'), gumDown), gumDown)
    assert.deepEqual(entryFailureNote(null, gumNo), { provider: 'none', result: 'not_found', code: 'gumroad_not_found' })
  })

  test('network causes are words the app chose', () => {
    assert.equal(networkCause('dns error: failed to lookup address information'), 'dns')
    assert.equal(networkCause('getaddrinfo ENOTFOUND api.gumroad.com'), 'dns')
    assert.equal(networkCause('operation timed out'), 'timeout')
    assert.equal(networkCause('invalid peer certificate: UnknownIssuer'), 'tls')
    assert.equal(networkCause('connection refused'), 'refused')
    assert.equal(networkCause('connection reset by peer'), 'reset')
    assert.equal(networkCause('HTTP 429'), 'http_429')
    assert.equal(networkCause('HTTP 502'), 'http_5xx')
    assert.equal(networkCause(`something about ${KEY}`), 'other')
    assert.equal(networkCause(undefined), 'other')
  })

  test('licenceCheckProps: our sentence and code, expected for a customer state, an error status only for a broken install', () => {
    const p = licenceCheckProps({ provider: 'dodo', result: 'network_error', code: 'dodo_network', cause: 'tls' }, 'periodic', true)
    assert.equal(p.properties.provider, 'dodo')
    assert.equal(p.properties.result, 'network_error')
    assert.equal(p.properties.at, 'periodic')
    assert.equal(p.properties.pro, true)
    assert.equal(p.properties.error_code, 'dodo_network')
    assert.equal(p.properties.network_cause, 'tls')
    assert.match(p.properties.error_message, /^Dodo could not be reached \(dodo_network, tls\)$/)
    assert.equal(p.status, undefined)
    assert.equal(p.properties.expected, undefined)
    for (const result of ['invalid', 'expired', 'not_found', 'hwid_mismatch']) {
      assert.equal(licenceCheckProps({ provider: 'gumroad', result }, 'entry', false).properties.expected, true, result)
    }
    assert.equal(licenceCheckProps({ provider: 'none', result: 'unavailable', code: 'native_unavailable' }, 'entry', false).status, 'error')
    const ok = licenceCheckProps({ provider: 'gumroad', result: 'valid' }, 'startup', true)
    assert.deepEqual(ok.properties, { provider: 'gumroad', result: 'valid', at: 'startup', pro: true })
    assert.equal(licenceCheckProps({ provider: 'x', result: 'y' }, 'z', 1).properties.provider, 'none')
  })

  test('the catalogue lists the providers and results', () => {
    assert.deepEqual([...entry('licence_check').fields.provider.values].sort(), [...LICENCE_PROVIDERS].sort())
    assert.deepEqual([...entry('licence_check').fields.result.values].sort(), [...LICENCE_RESULTS].sort())
    for (const v of ['dodo', 'gumroad', 'none']) assert.ok(LICENCE_PROVIDERS.includes(v))
    for (const v of ['valid', 'invalid', 'expired', 'hwid_mismatch', 'network_error', 'not_found']) assert.ok(LICENCE_RESULTS.includes(v), v)
  })
})

describe('licence_check and key_check from the real LicenseManager (premium)', { skip: HAS_PREMIUM ? false : 'premium/ is not in this checkout' }, () => {
  const HWID = 'hw-1234567890abcdef1234567890abcdef'
  const KEY = 'QZ7XK-PL3M9-WV2RT-HN8BD'
  const EMAIL = 'jo.doe@example.com'
  let lm
  const fresh = () => {
    delete globalThis.__nativelyLicenseManagerV1__
    app.LicenseManager.instance = undefined
    return app.LicenseManager.getInstance()
  }
  const store = (license) => fs.writeFileSync(LICENSE_PATH, Buffer.from('ENC:' + JSON.stringify(license), 'utf8'))
  const native = (over = {}) => {
    globalThis.__fakeNative = {
      getHardwareId: () => HWID,
      verifyDodoKey: async () => 'OK:lki_abc',
      validateDodoKey: async () => 'OK',
      verifyGumroadKey: async () => 'OK',
      deactivateDodoKey: async () => 'OK',
      ...over,
    }
  }
  const gumroadActive = async (url) => (url.includes('gumroad.com') ? { status: 200, body: { success: true, purchase: {} } } : { status: 200, body: {} })
  before(() => { native() })
  after(() => { try { fs.rmSync(USER_DATA, { recursive: true, force: true }) } catch { /* best effort */ } })
  const reset = () => { try { fs.unlinkSync(LICENSE_PATH) } catch { /* none */ } lm = fresh() }
  const leaks = (r) => {
    const all = JSON.stringify(r.records)
    for (const secret of [KEY, EMAIL, 'jo.doe', HWID, 'lki_abc']) assert.ok(!all.includes(secret), `no ${secret} in any event`)
  }

  test('entry, Dodo: a key Dodo activates is licence_check dodo valid at entry, Pro on', async () => {
    reset(); native()
    const r = rig({ answer: gumroadActive })
    try {
      const res = await lm.activateLicense(KEY)
      assert.equal(res.success, true)
      await turn()
      assert.deepEqual(r.named('licence_check').map((e) => e.properties), [{ provider: 'dodo', result: 'valid', at: 'entry', pro: true }])
      leaks(r)
    } finally { r.done() }
  })

  test('entry, Dodo activation limit full, then Dodo confirms the key: valid, with no limit code or sentence left on it', async () => {
    reset(); native({ verifyDodoKey: async () => 'ERR:dodo:limit_reached', validateDodoKey: async () => 'OK' })
    const r = rig({ answer: gumroadActive })
    try {
      const res = await lm.activateLicense(KEY)
      assert.equal(res.success, true)
      await turn()
      assert.deepEqual(r.named('licence_check').map((e) => e.properties), [{ provider: 'dodo', result: 'valid', at: 'entry', pro: true }])
    } finally { r.done() }
  })

  test('entry, Dodo activation limit full and no answer to the confirmation: stored, network_error with the limit code', async () => {
    reset(); native({ verifyDodoKey: async () => 'ERR:dodo:limit_reached', validateDodoKey: async () => 'ERR:dodo:network:HTTP 503' })
    const r = rig({ answer: gumroadActive })
    try {
      const res = await lm.activateLicense(KEY)
      assert.equal(res.success, true)
      await turn()
      const [ev] = r.named('licence_check')
      assert.equal(ev.properties.result, 'network_error')
      assert.equal(ev.properties.error_code, 'dodo_limit_reached')
      assert.equal(ev.properties.pro, true)
    } finally { r.done() }
  })

  test('entry, Gumroad: Dodo does not know it, Gumroad does: gumroad valid at entry (one event per activation)', async () => {
    reset(); native({ verifyDodoKey: async () => 'ERR:dodo:License key not found' })
    const r = rig({ answer: gumroadActive })
    try {
      const res = await lm.activateLicense(KEY)
      assert.equal(res.success, true)
      await turn()
      assert.deepEqual(r.named('licence_check').map((e) => e.properties), [{ provider: 'gumroad', result: 'valid', at: 'entry', pro: true }])
    } finally { r.done() }
  })

  test('entry, a wrong key whose seller texts quote the key and an email: one expected event, neither in it', async () => {
    reset(); native({
      verifyDodoKey: async (k) => `ERR:dodo:License key ${k} for ${EMAIL} not found`,
      verifyGumroadKey: async (k) => `ERR:gumroad:That license ${k} does not exist for ${EMAIL}.`,
    })
    const r = rig({ answer: gumroadActive, sentry: true })
    try {
      const res = await lm.activateLicense(KEY)
      assert.equal(res.success, false)
      await turn()
      const ev = r.named('licence_check')
      assert.equal(ev.length, 1)
      assert.equal(ev[0].properties.provider, 'none')
      assert.equal(ev[0].properties.result, 'not_found')
      assert.equal(ev[0].properties.expected, true)
      assert.equal(ev[0].properties.at, 'entry')
      assert.equal(r.sentryPosts().length, 0)
      leaks(r)
    } finally { r.done() }
  })

  test('entry, Dodo unreachable with an error that quotes the key: network_error names Dodo, no key in the event', async () => {
    reset(); native({
      verifyDodoKey: async (k) => `ERR:dodo:network:error sending request for ${k}: dns error`,
      verifyGumroadKey: async () => 'ERR:gumroad:That license does not exist for the provided product.',
    })
    const r = rig({ answer: gumroadActive })
    try {
      await lm.activateLicense(KEY)
      await turn()
      const [ev] = r.named('licence_check')
      assert.equal(ev.properties.provider, 'dodo')
      assert.equal(ev.properties.result, 'network_error')
      assert.equal(ev.properties.network_cause, 'dns')
      leaks(r)
    } finally { r.done() }
  })

  test('startup and periodic, Dodo: OK, then on hold (expired), then no answer', async () => {
    reset(); native()
    store({ key: KEY, hwid: HWID, activatedAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), provider: 'dodo', instanceId: 'lki_abc' })
    const r = rig()
    try {
      assert.equal(await lm.isPremiumAsync('startup'), true)
      globalThis.__fakeNative.validateDodoKey = async () => 'REVOKED'
      assert.equal(await lm.isPremiumAsync('periodic'), false)
      globalThis.__fakeNative.validateDodoKey = async (k) => `ERR:dodo:network:connection reset while sending ${k}`
      await lm.isPremiumAsync('periodic')
      await turn()
      assert.deepEqual(r.named('licence_check').map((e) => [e.properties.provider, e.properties.result, e.properties.at, e.properties.pro]), [
        ['dodo', 'valid', 'startup', true],
        ['dodo', 'expired', 'periodic', false],
        ['dodo', 'network_error', 'periodic', false],
      ])
      leaks(r)
    } finally { r.done() }
  })

  test('startup and periodic, Gumroad: active at startup, refunded at the periodic check', async () => {
    reset(); native()
    store({ key: KEY, hwid: HWID, activatedAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), provider: 'gumroad' })
    let refunded = false
    const r = rig({ answer: async (url) => (url.includes('gumroad.com') ? { status: 200, body: { success: true, purchase: { refunded, email: EMAIL } } } : { status: 200, body: {} }) })
    try {
      assert.equal(await lm.isPremiumAsync('startup'), true)
      refunded = true
      assert.equal(await lm.isPremiumAsync('periodic'), false)
      await turn()
      assert.deepEqual(r.named('licence_check').map((e) => [e.properties.provider, e.properties.result, e.properties.at, e.properties.pro]), [
        ['gumroad', 'valid', 'startup', true],
        ['gumroad', 'expired', 'periodic', false],
      ])
      leaks(r)
    } finally { r.done() }
  })

  test('the default is periodic: a check with no reason given (the IPC fallback, the pack clock)', async () => {
    reset(); native()
    store({ key: KEY, hwid: HWID, activatedAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), provider: 'dodo' })
    const r = rig()
    try {
      await lm.isPremiumAsync()
      await turn()
      assert.equal(r.named('licence_check')[0].properties.at, 'periodic')
    } finally { r.done() }
  })

  test('a licence file from another device at startup: hwid_mismatch, expected, no hardware id in it; not repeated at periodic checks', async () => {
    reset(); native()
    store({ key: KEY, hwid: 'hw-another-machine-0000000000000000', activatedAt: new Date().toISOString(), provider: 'dodo' })
    const r = rig()
    try {
      assert.equal(await lm.isPremiumAsync('startup'), false)
      assert.equal(await lm.isPremiumAsync('periodic'), false)
      await turn()
      const ev = r.named('licence_check')
      assert.deepEqual(ev.map((e) => [e.properties.provider, e.properties.result, e.properties.at, e.properties.expected]), [['dodo', 'hwid_mismatch', 'startup', true]])
      assert.ok(!JSON.stringify(r.records).includes('hw-another'))
      leaks(r)
    } finally { r.done() }
  })

  test('no licence at all: provider none, not_found, at startup only', async () => {
    reset(); native()
    const r = rig()
    try {
      await lm.isPremiumAsync('startup')
      await lm.isPremiumAsync('periodic')
      await turn()
      assert.deepEqual(r.named('licence_check').map((e) => e.properties), [{ provider: 'none', result: 'not_found', at: 'startup', pro: false }])
    } finally { r.done() }
  })

  test('the hardware check missing at entry: unavailable, an error status (a broken install)', async () => {
    reset(); native({ getHardwareId: undefined })
    // getHardwareId is read when the module loads: a manager made now still has the stub's function,
    // so make it throw instead, which is what a broken binding does.
    // The thrown text quotes the key in a shape the scrubber does not know, and an email.
    globalThis.__fakeNative.getHardwareId = () => { throw new Error(`native binding failed for ${EMAIL} on key ${KEY}`) }
    const r = rig()
    try {
      const res = await lm.activateLicense(KEY)
      assert.equal(res.success, false)
      await turn()
      const [ev] = r.named('licence_check')
      assert.equal(ev.properties.result, 'unavailable')
      assert.equal(ev.properties.error_code, 'activation_error')
      assert.equal(ev.status, 'error')
      assert.equal(ev.properties.error_message, 'The licence check failed in the app (activation_error)', 'a message holding the key is replaced by our sentence')
      leaks(r)
    } finally { r.done(); native() }
  })

  test('activateWithApiKey: one key_check per real check (entry), with the status and the code, and the funnel verdict for a waiting key', async () => {
    reset(); native()
    const r = rig({ answer: async (url) => (url.endsWith('/v1/pro/verify') ? { status: 401, body: { ok: false, error: 'key_not_found', message: `Write to ${EMAIL}` } } : { status: 200, body: {} }) })
    try {
      const res = await lm.activateWithApiKey('natively_sk_test_dddd')
      assert.equal(res.keyRejected, true)
      await turn()
      assert.deepEqual(r.named('key_check').map((e) => e.properties), [{ at: 'entry', http_status: 401, result: 'invalid', error_code: 'key_not_found', expected: true }])
      assert.ok(!JSON.stringify(r.records).includes('natively_sk_test_dddd'))
      leaks(r)
    } finally { r.done() }
  })

  test('activateWithApiKey with a lifetime licence stored: never asked, so no key_check', async () => {
    reset(); native()
    store({ key: KEY, hwid: HWID, activatedAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), provider: 'gumroad' })
    const r = rig()
    try {
      const res = await lm.activateWithApiKey('natively_sk_test_eeee')
      assert.equal(res.skipped, true)
      await turn()
      assert.equal(r.named('key_check').length, 0)
      assert.equal(r.fetches.filter((f) => f.url.endsWith('/v1/pro/verify')).length, 0)
    } finally { r.done() }
  })

  test('activateWithApiKey offline: key_check network; at is passed through (periodic)', async () => {
    reset(); native()
    const r = rig({ answer: async () => new TypeError('fetch failed') })
    try {
      await lm.activateWithApiKey('natively_sk_test_ffff', 'periodic')
      await turn()
      assert.deepEqual(r.named('key_check').map((e) => e.properties), [{ at: 'periodic', result: 'network' }])
    } finally { r.done() }
  })

  test('a natively_api licence re-check is a key_check (startup), not a licence_check', async () => {
    reset(); native()
    store({ key: 'natively_sk_test_gggg', hwid: '', activatedAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), provider: 'natively_api', plan: 'pro' })
    const r = rig({ answer: async () => ({ status: 200, body: { ok: true, has_pro: true, plan: 'pro' } }) })
    try {
      assert.equal(await lm.isPremiumAsync('startup'), true)
      await turn()
      assert.deepEqual(r.named('key_check').map((e) => e.properties), [{ at: 'startup', http_status: 200, result: 'ok' }])
      assert.equal(r.named('licence_check').length, 0)
    } finally { r.done() }
  })

  test('Usage statistics off: no licence_check or key_check leaves', async () => {
    reset(); native()
    const r = rig({ enabled: false, answer: gumroadActive })
    try {
      await lm.activateLicense(KEY)
      await lm.isPremiumAsync('startup')
      await turn()
      assert.equal(r.records.length, 0)
    } finally { r.done() }
  })
})

// ── Plan limits ─────────────────────────────────────────────────────────────

describe('quota_exhausted: once per resource per hour', () => {
  test('the server codes map to a resource; anything that is not a used allowance is nothing', () => {
    assert.equal(quotaResource('ai_quota_exceeded'), 'ai')
    assert.equal(quotaResource('transcription_quota_exceeded'), 'voice')
    assert.equal(quotaResource('embedding_quota_exceeded'), 'knowledge')
    assert.equal(quotaResource('reranker_quota_exceeded'), 'knowledge')
    assert.equal(quotaResource('search_quota_exceeded'), 'research')
    assert.equal(quotaResource('pack_lifetime_exceeded'), 'other')
    assert.equal(quotaResource('rate_limited'), null)
    assert.equal(quotaResource('key_refused'), null)
    assert.equal(quotaResource('subscription_inactive'), null)
    assert.equal(quotaResource(undefined), null)
    assert.deepEqual([...entry('quota_exhausted').fields.resource.values].sort(), [...QUOTA_RESOURCES].sort())
  })

  test('the limiter: twice within an hour is one; another resource is its own; after an hour again', () => {
    let t = 0
    const l = createQuotaLimiter({ now: () => t })
    assert.equal(l.take('ai'), true)
    t += QUOTA_GAP_MS - 1
    assert.equal(l.take('ai'), false)
    assert.equal(l.take('voice'), true)
    t += 1
    assert.equal(l.take('ai'), true)
  })

  test('through the real service: two refusals within an hour give one expected event', async () => {
    const r = rig({ sentry: true })
    try {
      app.reportQuotaExhausted('ai_quota_exceeded', false)
      app.reportQuotaExhausted('ai_quota_exceeded', false)
      app.reportQuotaExhausted('rate_limited', false)
      app.reportQuotaExhausted('search_quota_exceeded', false)
      await turn()
      assert.deepEqual(r.named('quota_exhausted').map((e) => e.properties), [
        { resource: 'ai', on_trial: false, expected: true },
        { resource: 'research', on_trial: false, expected: true },
      ])
      assert.equal(r.sentryPosts().length, 0)
    } finally { r.done() }
  })
})

// ── Updates ─────────────────────────────────────────────────────────────────

describe('update_check, update_downloaded and app_updated', () => {
  test('appVersionChange: a fresh install sends nothing, a new version once, the same version nothing', () => {
    assert.deepEqual(appVersionChange({ stored: undefined, previousRun: undefined, current: '3.3.3', freshInstall: true }), { change: null, store: true })
    assert.deepEqual(appVersionChange({ stored: undefined, previousRun: '3.3.2', current: '3.3.3', freshInstall: true }), { change: null, store: true }, 'fresh: never from a marker')
    assert.deepEqual(appVersionChange({ stored: '3.3.2', previousRun: '3.3.2', current: '3.3.3', freshInstall: false }), { change: { from: '3.3.2', to: '3.3.3' }, store: true })
    assert.deepEqual(appVersionChange({ stored: '3.3.3', previousRun: '3.3.2', current: '3.3.3', freshInstall: false }), { change: null, store: false })
    assert.deepEqual(appVersionChange({ stored: undefined, previousRun: '3.3.2', current: '3.3.3', freshInstall: false }), { change: { from: '3.3.2', to: '3.3.3' }, store: true }, 'upgrading into the release that starts storing it')
    assert.deepEqual(appVersionChange({ stored: undefined, previousRun: '3.3.3', current: '3.3.3', freshInstall: false }), { change: null, store: true })
    assert.deepEqual(appVersionChange({ stored: '3.4.0', previousRun: undefined, current: '3.3.3', freshInstall: false }), { change: { from: '3.4.0', to: '3.3.3' }, store: true }, 'a downgrade is a change too')
    assert.deepEqual(appVersionChange({ stored: 'C:\\Users\\jo', previousRun: undefined, current: '3.3.3', freshInstall: false }), { change: null, store: true })
    assert.deepEqual(appVersionChange({ stored: '3.3.2', previousRun: undefined, current: 'unknown', freshInstall: false }), { change: null, store: false })
    assert.equal(versionValue('v3.3.2'), '3.3.2')
    assert.equal(versionValue('3.3.2-beta.1'), '3.3.2-beta.1')
    assert.equal(versionValue('jo@example.com'), undefined)
  })

  test('reportAppVersion: a fresh install stores and sends nothing; the next launch on a new version sends app_updated once', async () => {
    const r = rig()
    try {
      let stored
      const store = (v) => { stored = v; return true }
      app.reportAppVersion({ current: '3.3.3', stored, previousRun: undefined, freshInstall: true, store })
      assert.equal(stored, '3.3.3')
      app.reportAppVersion({ current: '3.3.3', stored, previousRun: '3.3.3', freshInstall: false, store })
      app.reportAppVersion({ current: '3.3.4', stored, previousRun: '3.3.3', freshInstall: false, store })
      app.reportAppVersion({ current: '3.3.4', stored, previousRun: '3.3.4', freshInstall: false, store })
      await turn()
      assert.deepEqual(r.named('app_updated').map((e) => e.properties), [{ from: '3.3.3', to: '3.3.4' }])
    } finally { r.done() }
  })

  test('reportAppVersion: a store that refuses the write sends nothing (it would repeat every launch)', async () => {
    const r = rig()
    try {
      app.reportAppVersion({ current: '3.3.4', stored: '3.3.3', previousRun: undefined, freshInstall: false, store: () => false })
      await turn()
      assert.equal(r.named('app_updated').length, 0)
    } finally { r.done() }
  })

  test('update_check and update_downloaded through the real service; no update_check result is routine (AR22)', async () => {
    const r = rig()
    try {
      app.reportUpdateCheck('none')
      app.reportUpdateCheck('available')
      app.reportUpdateCheck('error')
      app.reportUpdateCheck('bogus')
      app.reportUpdateDownloaded('v3.3.4')
      app.reportUpdateDownloaded('/Users/jo/Library/Caches/x.zip')
      await turn()
      assert.deepEqual(r.named('update_check').map((e) => e.properties.result), ['none', 'available', 'error'])
      assert.ok(r.named('update_check').every((e) => !e.status), 'update_error stays the failure event')
      assert.deepEqual(r.named('update_downloaded').map((e) => e.properties), [{ version: '3.3.4' }])
      // AR22: no result is routine ('available' must survive the routine budget, or
      // update_downloaded shows up with nothing before it). The flag is per name, so
      // the entry carries none, and each result routes as not routine.
      assert.equal(entry('update_check').routine, undefined)
      const { routeByCatalogue } = await import('../telemetry/catalogueCore.mjs')
      const catalogue = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'))
      for (const result of UPDATE_CHECK_RESULTS) {
        assert.equal(routeByCatalogue({ name: 'update_check', properties: { result } }, catalogue).routine, false, result)
      }
      assert.deepEqual([...entry('update_check').fields.result.values].sort(), [...UPDATE_CHECK_RESULTS].sort())
    } finally { r.done() }
  })

  test('Usage statistics off: no update or version event leaves', async () => {
    const r = rig({ enabled: false })
    try {
      app.reportUpdateCheck('none')
      app.reportUpdateDownloaded('3.3.4')
      app.reportAppVersion({ current: '3.3.4', stored: '3.3.3', previousRun: undefined, freshInstall: false, store: () => true })
      app.reportQuotaExhausted('ai_quota_exceeded', true)
      await turn()
      assert.equal(r.records.length, 0)
    } finally { r.done() }
  })
})

// ── The wiring, read from the source ─────────────────────────────────────────

describe('wiring in main.ts, ipcHandlers.ts and the licence code', () => {
  const main = read('electron/main.ts')
  const ipc = read('electron/ipcHandlers.ts')

  test('permissions: started with systemPreferences, checked at launch, on window focus and at meeting start', () => {
    assert.match(main, /startPermissionWatch\(process\.platform, systemPreferences\)/)
    assert.match(main, /checkPermissions\('launch'\)/)
    assert.match(main, /app\.on\('browser-window-focus', \(\) => [^\n]*checkPermissions\('focus'\)/)
    // Meeting start: read after the microphone prompt and before the refusal throws.
    const start = main.indexOf("ensureMacMicrophoneAccess('meeting start')")
    assert.ok(start > 0)
    const after = main.slice(start, start + 1200)
    assert.match(after, /checkPermissions\('meeting_start'\)[\s\S]*throw err/)
    // An Ambient AI Chat meeting reads too (it never prompts).
    assert.ok((main.match(/checkPermissions\('meeting_start'\)/g) || []).length >= 2, 'also when Ambient AI Chat skips the prompt')
    // Ambient AI Chat turned off mid-meeting: after its prompt.
    const amb = main.indexOf("ensureMacMicrophoneAccess('ambient chat off')")
    assert.match(main.slice(amb - 200, amb + 300), /checkPermissions\('request'\)/)
  })

  test('no permission read prompts: isTrustedAccessibilityClient(true) only where it already was (the explicit request)', () => {
    const code = (rel) => read(rel).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\/\/.*$/, '')).join('\n')
    const core = code('electron/services/telemetry/permissionsCore.mjs')
    assert.ok(!/isTrustedAccessibilityClient\(true\)/.test(core))
    assert.match(core, /isTrustedAccessibilityClient\(false\)/)
    assert.ok(!/askForMediaAccess|desktopCapturer/.test(core))
    assert.ok(!/isTrustedAccessibilityClient|askForMediaAccess|desktopCapturer/.test(code('electron/services/telemetry/accountEvents.ts')))
  })

  test('the microphone request in Settings reads the state after the prompt', () => {
    const at = ipc.indexOf("safeHandle('permissions:request-mic'")
    assert.match(ipc.slice(at, at + 1400), /checkPermissions\('request'\)/)
  })

  test('updates: update_check from the updater events, error only while checking, update_downloaded once, app_updated at launch', () => {
    assert.match(main, /reportUpdateCheck\('none'\)/)
    assert.match(main, /reportUpdateCheck\('available'\)/)
    assert.match(main, /if \(this\.updateChecking\)[^\n]*reportUpdateCheck\('error'\)/)
    assert.match(main, /reportUpdateDownloaded\(info\?\.version\)/)
    // 2026-12-28: a copy without app-update.yml is no release; its automatic check could only fail.
    const auto = main.slice(main.indexOf("Undetectable mode: Skipping auto check"), main.indexOf('[AutoUpdater] Failed to check for updates:'))
    assert.ok(auto.indexOf("app.isPackaged && !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))") > 0)
    assert.ok(auto.indexOf("reportUpdateCheck('no_update_file')") < auto.indexOf('autoUpdater.checkForUpdatesAndNotify()'))
    assert.equal((main.match(/reportUpdateDownloaded\(/g) || []).length, 1, 'not from the re-broadcast in downloadUpdate')
    const appStart = main.indexOf("telemetryService.track({ name: 'app_start'")
    const ver = main.indexOf('reportAppVersion(')
    assert.ok(appStart > 0 && ver > appStart, 'after the service is configured')
    assert.match(main.slice(ver - 400, ver + 600), /lastAppVersion/)
    assert.match(main.slice(ver - 400, ver + 600), /readPreviousSessionMarker\(\)/)
    assert.match(main.slice(ver - 400, ver + 600), /isFreshInstall\(\)/)
  })

  test('key_entered for api_key: no unconditional ok left; the verdict comes from the check', () => {
    assert.ok(!/keyEntered\('api_key', 'ok'\)/.test(ipc), "no keyEntered('api_key', 'ok')")
    assert.ok(!/keyEntered\('api_key', keyRejection \? 'invalid' : 'ok'\)/.test(ipc))
    assert.match(ipc, /setKeyEnteredSender\(\(verdict\) => funnelTelemetry\.keyEntered\('api_key', verdict\)\)/)
    const h = ipc.indexOf("safeHandle('set-natively-api-key'")
    const handler = ipc.slice(h, ipc.indexOf("safeHandle('", h + 40))
    assert.match(handler, /beginKeyEntry\(apiKey\)/)
    assert.match(handler, /apiKeyEntered\(apiKey, keyVerdict\)/)
    assert.match(handler, /keyVerdictSince\(apiKey, keyCheckSince\) \?\? keyEnteredFallback\(result\)/)
    assert.match(handler, /apiKeyEntered\(apiKey, keyVerdict \?\? 'error'\)/)
    // A later check in the same save (the Pro retry's /v1/usage read after a 5xx) gives the verdict.
    assert.match(handler, /const later = [^\n]*keyVerdictSince\(apiKey, keyCheckSince\)[^\n]*\n\s*if \(later === 'ok' \|\| later === 'invalid'\) keyVerdict = later;/)
    // The held pack key: the verdict of its own /v1/usage answer during this save, else nothing yet.
    const held = ipc.indexOf("console.log('[IPC] set-natively-api-key: pack key held beside the saved plan key')")
    assert.match(ipc.slice(held - 900, held), /apiKeyEntered\(pastedKey, keyVerdictSince\(pastedKey, checkedSince\)\)/)
    // The pro_licence entry is left as it was.
    assert.match(ipc, /funnelTelemetry\.keyEntered\('pro_licence', result\?\.success \? 'ok' : 'invalid'\)/)
  })

  test('every /v1/usage read the app makes for a key feeds the funnel verdict', () => {
    const panel = ipc.slice(ipc.indexOf("safeHandle('get-natively-usage'"), ipc.indexOf("safeHandle('get-natively-usage'") + 2500)
    assert.match(panel, /fetch\(`\$\{NATIVELY_API_BASE\}\/v1\/usage`[\s\S]{0,400}observeKeyUsage\(key, res\.status\)/)
    const fetchKeyUsage = ipc.slice(ipc.indexOf('const fetchKeyUsage = async'), ipc.indexOf('const resyncNativelyKeyInUse'))
    assert.match(fetchKeyUsage, /observeKeyUsage\(key, res\.status\)/)
    assert.match(fetchKeyUsage, /observeKeyUsage\(key, 0\)/)
    assert.match(read('electron/services/proEntitlementWiring.ts'), /observeKeyUsage\(key, res\.status\)/)
  })

  test('licence checks: at is threaded from the recheck reasons; quota from the plan-limit bus and the pack nudge', () => {
    assert.match(ipc, /runLicenceRecheck\(reason === 'launch' \? 'startup' : 'periodic'\)/)
    assert.match(ipc, /safeHandle\('license:check-premium-async', async \(\) => \(await runLicenceRecheck\('periodic'\)\)/)
    assert.match(read('electron/services/proAccess.ts'), /isPremiumAsync\(at\)/)
    assert.match(read('electron/services/packs/packClockWiring.ts'), /isPremiumAsync\('periodic'\)/)
    assert.match(read('electron/services/proEntitlementWiring.ts'), /activateWithApiKey\(key, 'periodic'\)/)
    assert.match(ipc, /onNativelyPlanLimit\(\(limit\) => \{ reportQuotaExhausted\(limit\.code, limit\.onTrial\); void packFallback\.onPlanLimit\(limit\); \}\)/)
    assert.match(read('electron/services/packs/nativelyPackFallback.ts'), /reportQuotaExhausted\(code, false\)/)
  })

  test('premium LicenseManager reports through accountEvents (when premium/ is here)', { skip: HAS_PREMIUM ? false : 'premium/ is not in this checkout' }, () => {
    const lmSrc = read('premium/electron/services/LicenseManager.ts')
    assert.match(lmSrc, /from '\.\.\/\.\.\/\.\.\/electron\/services\/telemetry\/accountEvents'/)
    assert.match(lmSrc, /public async isPremiumAsync\(at: CheckAt = 'periodic'\)/)
    assert.match(lmSrc, /public async activateWithApiKey\(\s*apiKey: string,\s*at: CheckAt = 'entry'/)
    assert.ok(!/reportLicenceCheck[^\n]*(key|hwid|instanceId)\b/.test(lmSrc.replace(/reportLicenceCheck\(note, [^\n]*\)/g, '')), 'no key passed to the licence report')
  })
})
