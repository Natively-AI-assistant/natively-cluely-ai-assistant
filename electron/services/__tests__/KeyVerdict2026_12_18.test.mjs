// key_entered's verdict on a Natively key (final fix wave F4, 2026-12-18). The server
// counts key_entered 'ok' (server R16), so a verdict must never be wrong:
//
//   - a 429 on /v1/pro/verify says nothing about the key: no verdict, the key keeps
//     waiting, and the next check that answers settles it (key_check still reports
//     the 429, as its own result 'rate_limited');
//   - within the entry's window, a definite verdict (ok, invalid) wins over a later
//     unanswered one (error, network): a 5xx usage read after a verify 2xx is not
//     the verdict on a key the server accepted.
//
// What the app does with the key (Pro on or off) is premium code and unchanged; this
// is the diagnostics' reading of the same replies. Pure: accountEventsCore.mjs, and
// the same steps accountEvents.ts takes (reportKeyCheck: keyCheckProps, then
// noteCheck(funnelVerdict(result)); the save: verdictSince ?? keyEnteredFallback).
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  KEY_CHECK_RESULTS, createKeyEnteredReporter, funnelVerdict, keyCheckProps, keyEnteredFallback, usageVerdict,
} from '../telemetry/accountEventsCore.mjs'
import { catalogueEntry, routeByCatalogue } from '../telemetry/catalogueCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const CATALOGUE = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'))

/** The reporter, driven the way accountEvents.ts drives it. */
function app() {
  const funnel = []
  const keyChecks = []
  let t = 1000
  const r = createKeyEnteredReporter({ send: (v) => funnel.push(v), hash: (k) => `h${[...k].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`, now: () => t })
  return {
    funnel, keyChecks, r,
    tick: (ms) => { t += ms },
    beginKeyEntry: (key) => { r.beginEntry(key); return t },
    reportKeyCheck: (key, reply, at = 'entry') => {
      const props = keyCheckProps({ status: reply.status, body: reply.body, at })
      keyChecks.push(routeByCatalogue({ name: 'key_check', properties: props }, CATALOGUE).event.properties)
      r.noteCheck(key, funnelVerdict(props.result))
    },
    observeKeyUsage: (key, status) => r.noteCheck(key, usageVerdict(status)),
    /** The save handler: ipcHandlers.ts `keyVerdictSince(apiKey, keyCheckSince) ?? keyEnteredFallback(result)`. */
    saved: (key, since, result) => r.entered(key, r.verdictSince(key, since) ?? keyEnteredFallback(result)),
  }
}

/** activateWithApiKey's answer to a 429 (premium LicenseManager: any non-2xx below 500 is keyRejected). */
const RATE_LIMITED_RESULT = { success: false, keyRejected: true, code: 'rate_limited', status: 429, error: 'Too many tries' }

describe('a 429 is no verdict', () => {
  test('key_check says rate_limited with the status, never invalid, and the catalogue keeps it', () => {
    const props = keyCheckProps({ status: 429, body: { ok: false, error: 'rate_limited' }, at: 'entry' })
    assert.deepEqual(props, { at: 'entry', http_status: 429, result: 'rate_limited', error_code: 'rate_limited' })
    assert.deepEqual(keyCheckProps({ status: 429, body: null, at: 'periodic' }), { at: 'periodic', http_status: 429, result: 'rate_limited' })
    assert.ok(KEY_CHECK_RESULTS.includes('rate_limited'))
    assert.ok(catalogueEntry('key_check', CATALOGUE).fields.result.values.includes('rate_limited'))
    assert.deepEqual(routeByCatalogue({ name: 'key_check', properties: props }, CATALOGUE).event.properties, props)
  })

  test('no funnel verdict for rate_limited, and the fallback reads activateWithApiKey\'s 429 as none either', () => {
    assert.equal(funnelVerdict('rate_limited'), null)
    assert.equal(usageVerdict(429), null)
    assert.equal(keyEnteredFallback(RATE_LIMITED_RESULT), null)
    // A real refusal stays a refusal.
    assert.equal(keyEnteredFallback({ success: false, keyRejected: true, status: 401, code: 'key_not_found' }), 'invalid')
    assert.equal(keyEnteredFallback({ success: false, keyRejected: true, status: 403, code: 'subscription_inactive' }), 'invalid')
  })

  test('a key saved into a 429 waits, and the next check that answers settles it once', () => {
    const a = app()
    const since = a.beginKeyEntry('K1')
    a.reportKeyCheck('K1', { status: 429, body: { ok: false, error: 'rate_limited' } })
    a.saved('K1', since, RATE_LIMITED_RESULT)
    assert.deepEqual(a.funnel, [], 'nothing yet: the key waits')
    a.reportKeyCheck('K1', { status: 429, body: { ok: false, error: 'rate_limited' } }, 'periodic')
    assert.deepEqual(a.funnel, [], 'another 429: still waiting')
    a.reportKeyCheck('K1', { status: 200, body: { ok: true, has_pro: true } }, 'periodic')
    a.observeKeyUsage('K1', 200)
    assert.deepEqual(a.funnel, ['ok'])
    assert.deepEqual(a.keyChecks.map((p) => p.result), ['rate_limited', 'rate_limited', 'ok'])
  })

  test('a waiting key is never settled as invalid by a 429', () => {
    const a = app()
    a.saved('K1', 0, { success: false, error: 'Could not reach server. Please try again.' }) // network: waits
    assert.deepEqual(a.funnel, ['network'])
    a.reportKeyCheck('K1', { status: 429, body: { ok: false, error: 'rate_limited' } }, 'periodic')
    assert.deepEqual(a.funnel, ['network'])
    a.reportKeyCheck('K1', { status: 401, body: { ok: false, error: 'key_not_found' } }, 'periodic')
    assert.deepEqual(a.funnel, ['network', 'invalid'], 'a real refusal still settles it')
  })
})

describe('verdictSince prefers the definite verdict within the window', () => {
  test('a verify 2xx, then a 5xx usage read: ok', () => {
    const a = app()
    const since = a.beginKeyEntry('K1')
    a.reportKeyCheck('K1', { status: 200, body: { ok: true, has_pro: true } })
    a.tick(5)
    a.observeKeyUsage('K1', 503)
    a.tick(5)
    a.observeKeyUsage('K1', 0)
    assert.equal(a.r.verdictSince('K1', since), 'ok')
    a.saved('K1', since, { success: false, status: 503 })
    assert.deepEqual(a.funnel, ['ok'])
  })

  test('a refusal, then no reply: invalid', () => {
    const a = app()
    const since = a.beginKeyEntry('K1')
    a.observeKeyUsage('K1', 401)
    a.tick(5)
    a.observeKeyUsage('K1', 0)
    assert.equal(a.r.verdictSince('K1', since), 'invalid')
  })

  test('only unanswered checks in the window: the newest of them', () => {
    const a = app()
    const since = a.beginKeyEntry('K1')
    a.observeKeyUsage('K1', 0)
    a.tick(5)
    a.observeKeyUsage('K1', 502)
    assert.equal(a.r.verdictSince('K1', since), 'error')
  })

  test('the newest definite verdict wins over an older definite one', () => {
    const a = app()
    const since = a.beginKeyEntry('K1')
    a.observeKeyUsage('K1', 401)
    a.tick(5)
    a.observeKeyUsage('K1', 200)
    assert.equal(a.r.verdictSince('K1', since), 'ok')
  })

  test('a definite verdict from before the window does not count, not even behind an unanswered one inside it', () => {
    const a = app()
    a.observeKeyUsage('K1', 200)
    a.tick(10)
    const since = a.beginKeyEntry('K1')
    assert.equal(a.r.verdictSince('K1', since), null)
    a.observeKeyUsage('K1', 0)
    assert.equal(a.r.verdictSince('K1', since), 'network')
  })

  test('the reporter keeps hashes only', () => {
    const a = app()
    a.observeKeyUsage('natively_sk_live_SECRET', 200)
    a.observeKeyUsage('natively_sk_live_SECRET', 0)
    assert.doesNotMatch(JSON.stringify(a.r.debugState()), /SECRET/)
  })
})

describe('the save handler still reads the verdict this way (ipcHandlers.ts)', () => {
  test('the expression is unchanged, so a 429 reaches keyEnteredFallback and gets null', () => {
    assert.match(read('electron/ipcHandlers.ts'), /keyVerdict = keyVerdictSince\(apiKey, keyCheckSince\) \?\? keyEnteredFallback\(result\);/)
  })
})
