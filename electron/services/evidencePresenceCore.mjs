// Purchase evidence check-ins (2026-12-20). The app tells our server when a
// licence is activated, and checks in once a UTC day while a licence or an API
// key is saved in the app: POST /v1/evidence/presence, body { kind, install_id }.
// The server keeps the IP, the app's user agent and the time as evidence for a
// disputed payment; the app ignores the answer.
//
//   licence_activated   a Dodo or Gumroad licence names itself by its hash
//                       (x-natively-licence, never the key); a natively_api
//                       licence is the API key, sent as x-natively-key.
//   daily               the identity headers as they are (with the stored
//                       licence's hash, if any) and the API key, if any.
//                       Nothing when there is neither. A trial's placeholder
//                       ('__trial__', TRIAL_SENTINEL_KEY) is not a key: only a
//                       natively_sk_ key counts, as the server reads them.
//
// Switched by `isEnabled` (a packaged app, or one pointed at its own server),
// never by Usage statistics (Evin, spec §8). Fire-and-forget: one retry 60 s
// after a network error, and nothing ever throws into the caller.
//
// Pure: the network, the clock and the store are passed in, so macOS and
// Windows run the same code. Nothing here logs a key, a hash or the install id.

import { LICENCE_HEADER, identityHeaders } from './nativelyIdentityCore.mjs'

const RETRY_AFTER_MS = 60_000

/** @param {number} ms */
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10)

/** @param {unknown} v */
const trimmed = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

// natively-api's own test for a key (lib/funnelIdentity.js KEY_SHAPE).
const API_KEY_SHAPE = /^natively_sk_[A-Za-z0-9_-]{8,200}$/

/**
 * A Natively API key, or undefined for anything else: a free trial keeps the
 * placeholder '__trial__' where the key goes, and a trial user has no licence
 * and no key, so sends nothing.
 * @param {unknown} v
 */
const apiKeyOf = (v) => { const k = trimmed(v); return k && API_KEY_SHAPE.test(k) ? k : undefined }

/**
 * @param {{
 *   endpoint: string, fetchImpl: typeof fetch,
 *   headers: () => Record<string, string>,
 *   installId: () => string | undefined,
 *   apiKey: () => string | undefined,
 *   store: { load: () => ({ lastDay?: string } | null), save: (read: () => unknown) => Promise<boolean> },
 *   isEnabled: () => boolean,
 *   now?: () => number, timeoutMs?: number, log?: (line: string) => void,
 *   userAgent?: string,
 * }} deps
 *   userAgent: the app's own, sent as user-agent on every check-in.
 */
export function createEvidencePresence({ endpoint, fetchImpl, headers, installId, apiKey, store, isEnabled, now = Date.now, timeoutMs = 10_000, log = () => {}, userAgent }) {
  /** @type {Record<string, string>} */
  const agent = trimmed(userAgent) ? { 'user-agent': trimmed(userAgent) } : {}
  /** @type {string | undefined} */
  let lastDay
  let lastDayRead = false
  let dailyRunning = false

  /** @template T @param {() => T} read @returns {T | undefined} */
  const attempt = (read) => { try { return read() } catch { return undefined } }

  /**
   * Who is calling. The identity headers; with `licence`, its licence header in
   * place of the stored one (none for a licence that is not Dodo's or
   * Gumroad's); with `key`, the API key. Null when that names neither a licence
   * nor a key: there is nothing to check in for.
   * @param {{ key?: unknown, provider?: unknown } | null} licence
   * @param {string | undefined} key
   * @returns {Record<string, string> | null}
   */
  function callerHeaders(licence, key) {
    /** @type {Record<string, string>} */
    const out = { ...(attempt(headers) ?? {}) }
    if (licence) {
      delete out[LICENCE_HEADER]
      Object.assign(out, identityHeaders({ licenceKey: licence.key, provider: licence.provider }))
    }
    if (key) out['x-natively-key'] = key
    return out[LICENCE_HEADER] || key ? out : null
  }

  /**
   * One check-in, and one retry 60 s after a network error. Resolves when it
   * is over, whatever happened; never rejects.
   * @param {'licence_activated' | 'daily'} kind
   * @param {Record<string, string>} caller
   * @param {string} id
   */
  async function send(kind, caller, id) {
    try {
      for (let tries = 0; tries < 2; tries++) {
        if (tries) await new Promise((resolve) => { const t = setTimeout(resolve, RETRY_AFTER_MS); t?.unref?.() })
        try {
          const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...agent, ...caller },
            body: JSON.stringify({ kind, install_id: id }),
            // The API key goes to this address and no other.
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
          })
          if (res.status !== 204) log(`[Evidence] presence ${kind}: status ${res.status}`)
          return
        } catch {
          // Not the error's own text: it may quote the request.
          log(`[Evidence] presence ${kind}: no answer${tries ? '' : ', one retry in 60 s'}`)
        }
      }
    } catch { /* best effort */ }
  }

  return {
    /**
     * A licence was just activated (LicenseManager). Returns at once.
     * @param {{ key?: string, provider?: string } | null | undefined} licence
     */
    licenceActivated(licence) {
      try {
        if (!licence || !isEnabled()) return
        const key = trimmed(licence.key)
        if (!key) return
        let caller = null
        if (licence.provider === 'natively_api') {
          const apiKey = apiKeyOf(key)
          if (apiKey) caller = callerHeaders({}, apiKey)
        } else {
          caller = callerHeaders(licence, undefined)
        }
        const id = trimmed(attempt(installId))
        if (!caller || !id) return
        void send('licence_activated', caller, id)
      } catch { /* best effort */ }
    },

    /**
     * Called every hour. Checks in once per UTC day. The day is used up once
     * the attempt is over, whether it worked or failed after its retry: a
     * failed day is not tried again at the next tick.
     */
    dailyTick() {
      try {
        if (dailyRunning || !isEnabled()) return
        const day = utcDay(now())
        if (!lastDayRead) {
          lastDayRead = true
          lastDay = attempt(() => store.load()?.lastDay)
        }
        if (lastDay === day) return
        const caller = callerHeaders(null, apiKeyOf(attempt(apiKey)))
        const id = trimmed(attempt(installId))
        if (!caller || !id) return
        dailyRunning = true
        void send('daily', caller, id).finally(() => {
          lastDay = day
          dailyRunning = false
          try { Promise.resolve(store.save(() => ({ lastDay: day }))).catch(() => {}) } catch { /* kept in memory for this launch */ }
        })
      } catch { /* best effort */ }
    },
  }
}
