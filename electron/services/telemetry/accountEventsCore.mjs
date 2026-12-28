// Keys, licences, plan limits and updates, as diagnostic events (2026-12-17,
// plan C3). What each answer means and which fields go; accountEvents.ts sends.
//
// NEVER A KEY. No field carries a key, a licence key, its hash, a hardware id,
// a Dodo instance id or an email. The sellers' own words (Dodo's error message,
// Gumroad's `message`, a reqwest error) can quote the key, the buyer's email or
// a name, so none of them is sent: each answer is read into one of our results
// and codes below (the stable prefixes the native module writes: OK, REVOKED,
// ERR:dodo:network:, ERR:dodo:limit_reached, ERR:dodo:duplicate, ERR:gumroad:),
// and the event's error_message is our fixed sentence for that code. A network
// failure keeps only a cause chosen from a short list of our own words.
//
// key_entered (the funnel, its own switch) for an API key carries the SERVER's
// verdict (server R16): 'ok' only when the server accepted the key, 'invalid' on
// a refusal, 'error' on a 5xx, 'network' when no reply came. A key with no
// verdict yet (a held pack key not checked, a save whose check never ran, a 429)
// sends nothing until a check gives one; then 'ok' or 'invalid', once. A 429 is
// about how often the app asked, never about the key: no verdict.
//
// Pure: no electron, no fs, no platform branch. Never throws.

export const CHECK_AT = ['entry', 'startup', 'periodic']
export const KEY_CHECK_RESULTS = ['ok', 'no_pro', 'invalid', 'rate_limited', 'error', 'network']
/** The codes our server answers a refused key with (natively-api validateKey, sendAuthFailure). Anything else is 'other'. */
export const KEY_SERVER_CODES = [
  'invalid_key_format', 'key_not_found', 'subscription_inactive', 'account_suspended', 'identity_blocked',
  'unauthorized', 'auth_required', 'rate_limited', 'ip_blocked', 'other',
]
export const LICENCE_PROVIDERS = ['dodo', 'gumroad', 'none']
export const LICENCE_RESULTS = ['valid', 'invalid', 'expired', 'hwid_mismatch', 'network_error', 'not_found', 'unreadable', 'unavailable']
export const NETWORK_CAUSES = ['dns', 'timeout', 'tls', 'refused', 'reset', 'proxy', 'http_429', 'http_5xx', 'other']
export const QUOTA_RESOURCES = ['ai', 'voice', 'knowledge', 'research', 'other']
// 'no_update_file': a copy built by hand, without the file that says where updates come from. No check was made.
export const UPDATE_CHECK_RESULTS = ['available', 'none', 'error', 'no_update_file']
/** quota_exhausted: at most one per resource in this long. */
export const QUOTA_GAP_MS = 60 * 60 * 1000

/** Our sentence for each licence code: what error_message says, with the code (and cause) after it. */
export const LICENCE_SENTENCES = {
  dodo_network: 'Dodo could not be reached',
  dodo_rejected: 'Dodo did not accept the licence key',
  dodo_limit_reached: "Dodo's activation limit is reached and the key could not be confirmed",
  dodo_not_valid: 'Dodo says the licence is no longer valid (disabled, expired or on hold)',
  dodo_unexpected: 'Dodo gave an answer the app does not read',
  dodo_binding: "The Dodo check is missing from this build's native module",
  gumroad_network: 'Gumroad could not be reached',
  gumroad_not_found: 'Gumroad does not know this licence key, or it is disabled',
  gumroad_rejected: 'Gumroad did not accept the licence key',
  gumroad_reversed: 'Gumroad says the purchase was refunded, charged back, disputed or ended',
  gumroad_unexpected: 'Gumroad gave an answer the app does not read',
  gumroad_binding: "The Gumroad check is missing from this build's native module",
  native_unavailable: 'The hardware check (native module) did not load',
  encryption_unavailable: "The system's encryption (Keychain or DPAPI) is not available",
  licence_unreadable: 'The licence file on this device could not be read',
  hwid_mismatch: 'The licence file belongs to another device',
  store_failed: 'The seller confirmed the licence, but it could not be saved on this device',
  kept_lifetime: 'A lifetime licence already on this device was kept',
  activation_error: 'The licence check failed in the app',
}
export const LICENCE_ERROR_CODES = Object.keys(LICENCE_SENTENCES)

const isObj = (v) => v !== null && typeof v === 'object'
const atOf = (at) => (CHECK_AT.includes(at) ? at : 'entry')

// ── Keys ─────────────────────────────────────────────────────────────────────

/**
 * key_check's properties from one /v1/pro/verify reply. `status` 0 or absent:
 * no reply. Only the status and the server's error code (when it is one we
 * know) go: never its message, which can name an address.
 */
export function keyCheckProps({ status, body, at } = {}) {
  const out = { at: atOf(at) }
  const s = Number(status)
  if (!Number.isFinite(s) || s <= 0) return { ...out, result: 'network' }
  out.http_status = Math.trunc(s)
  if (s >= 500) return { ...out, result: 'error' }
  const data = isObj(body) ? body : null
  // Too many tries: the server did not look at the key. Its own result, no verdict.
  if (s === 429) {
    const code = typeof data?.error === 'string' && KEY_SERVER_CODES.includes(data.error) ? data.error : undefined
    return code ? { ...out, result: 'rate_limited', error_code: code } : { ...out, result: 'rate_limited' }
  }
  if (s < 200 || s >= 300 || data?.ok === false) {
    const code = typeof data?.error === 'string' && KEY_SERVER_CODES.includes(data.error) ? data.error : 'other'
    // A refused key is the customer's state (a typo, a lapsed plan), not a fault.
    return { ...out, result: 'invalid', error_code: code, expected: true }
  }
  if (data?.ok !== true) return { ...out, result: 'error' }
  return { ...out, result: data.has_pro === true ? 'ok' : 'no_pro' }
}

/** key_entered's verdict for a key_check result: a plan without Pro is still a key the server accepted; rate_limited is none. */
export function funnelVerdict(result) {
  switch (result) {
    case 'ok':
    case 'no_pro': return 'ok'
    case 'invalid': return 'invalid'
    case 'error': return 'error'
    case 'network': return 'network'
    default: return null
  }
}

/**
 * A /v1/usage reply as a verdict on the key (the route authenticates the key):
 * 2xx accepted, 401/403 refused, 5xx error, no reply network. A 429 or another
 * status says nothing about the key: null.
 */
export function usageVerdict(status) {
  const s = Number(status)
  if (!Number.isFinite(s) || s <= 0) return 'network'
  if (s >= 200 && s < 300) return 'ok'
  if (s === 401 || s === 403) return 'invalid'
  if (s >= 500) return 'error'
  return null
}

/**
 * The verdict read from activateWithApiKey's answer, for a build whose premium
 * code does not report its checks yet. null: the server was not asked (the
 * lifetime-licence guard), so there is nothing to tell.
 */
export function keyEnteredFallback(result) {
  if (!isObj(result)) return null
  if (result.skipped) return null
  // activateWithApiKey reads a 429 as a refused key; it is not a verdict on the key.
  if (result.status === 429) return null
  if (result.success === true) return 'ok'
  if (result.keyRejected === true) return 'invalid'
  if (typeof result.status === 'number') return 'error' // a 5xx, or a 2xx the app could not read
  if (/does not include Natively Pro/i.test(String(result.error ?? ''))) return 'ok'
  return 'network'
}

/**
 * key_entered for an API key, from the server's verdicts. Keeps a hash of each
 * key (never the key) in memory: the latest verdict (`noteCheck`) and the keys
 * entered whose verdict is still open. `send(verdict)` is the funnel's sender.
 *
 *   beginEntry(key)            a save starts: the save reports this key, not an older wait
 *   entered(key, verdict)      the save's verdict: sent; null sends nothing and waits
 *   noteCheck(key, verdict)    any check of a key; a waiting key's first 'ok' or 'invalid' is sent
 *   verdictSince(key, t)       the newest 'ok' or 'invalid' made at or after t; else the newest
 *                              'error' or 'network' made then; else null
 */
export function createKeyEnteredReporter({ send, hash, now = Date.now, max = 20 }) {
  const checks = new Map() // hash -> { last: { verdict, at }, definite?: { verdict, at } }
  const waiting = new Map() // hash -> since
  const trim = (m) => { while (m.size > max) m.delete(m.keys().next().value) }
  const h = (key) => { try { return typeof key === 'string' && key ? String(hash(key)) : null } catch { return null } }
  const tell = (verdict) => { try { send(verdict) } catch { /* the funnel never breaks a save */ } }
  const final = (v) => v === 'ok' || v === 'invalid'
  return {
    beginEntry(key) {
      const k = h(key)
      if (k) waiting.delete(k)
    },
    entered(key, verdict) {
      const k = h(key)
      if (!k) return
      const v = ['ok', 'invalid', 'error', 'network'].includes(verdict) ? verdict : null
      if (v) tell(v)
      if (v && final(v)) waiting.delete(k)
      else { waiting.delete(k); waiting.set(k, now()); trim(waiting) }
    },
    noteCheck(key, verdict) {
      const k = h(key)
      if (!k || !['ok', 'invalid', 'error', 'network'].includes(verdict)) return
      const seen = { verdict, at: now() }
      const before = checks.get(k)
      checks.delete(k)
      checks.set(k, { last: seen, definite: final(verdict) ? seen : before?.definite })
      trim(checks)
      if (waiting.has(k) && final(verdict)) {
        waiting.delete(k)
        tell(verdict)
      }
    },
    verdictSince(key, since) {
      const k = h(key)
      const c = k ? checks.get(k) : undefined
      if (!c) return null
      if (c.definite && c.definite.at >= since) return c.definite.verdict
      return c.last.at >= since ? c.last.verdict : null
    },
    /** Tests only: what is kept. */
    debugState() {
      return { checks: [...checks.entries()], waiting: [...waiting.entries()] }
    },
  }
}

// ── Licences ─────────────────────────────────────────────────────────────────

/** A network failure's cause in our words, from any text (a reqwest error, a fetch error, "HTTP 503"). */
export function networkCause(text) {
  const s = typeof text === 'string' ? text : ''
  if (/\bHTTP 429\b/.test(s)) return 'http_429'
  if (/\bHTTP 5\d\d\b/.test(s)) return 'http_5xx'
  if (/dns|ENOTFOUND|EAI_AGAIN|lookup address|getaddrinfo|resolve host/i.test(s)) return 'dns'
  if (/timed? ?out|timeout|ETIMEDOUT|deadline/i.test(s)) return 'timeout'
  if (/certificat|\bcert\b|CERT_|tls|ssl|handshake|UnknownIssuer|self[- ]signed/i.test(s)) return 'tls'
  if (/proxy/i.test(s)) return 'proxy'
  if (/refused|ECONNREFUSED/i.test(s)) return 'refused'
  if (/reset|ECONNRESET|broken pipe|connection closed|socket hang up|EPIPE/i.test(s)) return 'reset'
  return 'other'
}

function httpOf(text) {
  const m = /\bHTTP (\d{3})\b/.exec(typeof text === 'string' ? text : '')
  return m ? Number(m[1]) : undefined
}

function withHttp(note, text) {
  const status = httpOf(text)
  return status ? { ...note, httpStatus: status } : note
}

/** The native verifyDodoKey answer at entry. */
export function dodoActivationNote(result) {
  const s = typeof result === 'string' ? result : ''
  if (s.startsWith('OK:') || s.startsWith('ERR:dodo:duplicate')) return { provider: 'dodo', result: 'valid' }
  if (s === 'ERR:dodo:limit_reached') return { provider: 'dodo', result: 'network_error', code: 'dodo_limit_reached' }
  if (s.startsWith('ERR:dodo:network:')) return withHttp({ provider: 'dodo', result: 'network_error', code: 'dodo_network', cause: networkCause(s.slice(17)) }, s)
  if (s.startsWith('ERR:dodo:')) return { provider: 'dodo', result: 'invalid', code: 'dodo_rejected' }
  return { provider: 'dodo', result: 'unavailable', code: 'dodo_binding' }
}

/** The native validateDodoKey answer (startup and periodic checks, and the entry's limit-reached path). */
export function dodoValidateNote(result) {
  const s = typeof result === 'string' ? result : ''
  if (s === 'OK') return { provider: 'dodo', result: 'valid' }
  if (s === 'REVOKED') return { provider: 'dodo', result: 'expired', code: 'dodo_not_valid' }
  if (s.startsWith('ERR:dodo:network:')) return withHttp({ provider: 'dodo', result: 'network_error', code: 'dodo_network', cause: networkCause(s.slice(17)) }, s)
  if (/^ERR:dodo:validate unexpected/.test(s)) return withHttp({ provider: 'dodo', result: 'network_error', code: 'dodo_unexpected' }, s)
  return { provider: 'dodo', result: 'unavailable', code: 'dodo_binding' }
}

/** The native verifyGumroadKey answer at entry. Gumroad's own message is read, never kept. */
export function gumroadNativeNote(result) {
  const s = typeof result === 'string' ? result : ''
  if (s === 'OK') return { provider: 'gumroad', result: 'valid' }
  if (!s.startsWith('ERR:gumroad:')) return { provider: 'gumroad', result: 'unavailable', code: 'gumroad_binding' }
  const msg = s.slice('ERR:gumroad:'.length)
  if (msg.startsWith('network:')) return { provider: 'gumroad', result: 'network_error', code: 'gumroad_network', cause: networkCause(msg) }
  if (msg === 'parse error') return { provider: 'gumroad', result: 'network_error', code: 'gumroad_unexpected' }
  if (/does not exist|not found/i.test(msg)) return { provider: 'gumroad', result: 'not_found', code: 'gumroad_not_found' }
  return { provider: 'gumroad', result: 'invalid', code: 'gumroad_rejected' }
}

/** LicenseManager's gumroadStanding answer ({ verdict, why }, its why strings are the app's own). */
export function gumroadStandingNote(standing) {
  const verdict = isObj(standing) ? standing.verdict : undefined
  const why = isObj(standing) && typeof standing.why === 'string' ? standing.why : ''
  if (verdict === 'active') return { provider: 'gumroad', result: 'valid' }
  if (verdict === 'revoke') {
    return why === 'licence not found or disabled'
      ? { provider: 'gumroad', result: 'not_found', code: 'gumroad_not_found' }
      : { provider: 'gumroad', result: 'expired', code: 'gumroad_reversed' }
  }
  return withHttp({ provider: 'gumroad', result: 'network_error', code: 'gumroad_network', cause: why === 'no answer' ? 'other' : networkCause(why) }, why)
}

/**
 * An entered key neither seller took. Dodo unreachable names Dodo (the key may
 * be Dodo's, and Gumroad's refusal then says nothing); Gumroad unreachable or
 * missing names Gumroad; both answered: no seller knows it ('none').
 */
export function entryFailureNote(dodo, gumroad) {
  if (dodo && dodo.result === 'network_error') return dodo
  if (!gumroad) return dodo ?? { provider: 'none', result: 'unavailable', code: 'native_unavailable' }
  if (gumroad.result === 'network_error' || gumroad.result === 'unavailable') return gumroad
  return { ...gumroad, provider: 'none' }
}

/**
 * licence_check from a note: `{ status?, properties }`. The note holds only our
 * enums (provider, result, code, cause, httpStatus) and, for a failure thrown
 * inside the app, `errorFields` (scrubCore.mjs) already applied by the caller.
 */
export function licenceCheckProps(note, at, pro) {
  const n = isObj(note) ? note : {}
  const provider = LICENCE_PROVIDERS.includes(n.provider) ? n.provider : 'none'
  const result = LICENCE_RESULTS.includes(n.result) ? n.result : 'unavailable'
  const properties = { provider, result, at: atOf(at) }
  if (typeof pro === 'boolean') properties.pro = pro
  const code = LICENCE_ERROR_CODES.includes(n.code) ? n.code : undefined
  const cause = NETWORK_CAUSES.includes(n.cause) ? n.cause : undefined
  const http = Number.isInteger(n.httpStatus) && n.httpStatus >= 100 && n.httpStatus <= 599 ? n.httpStatus : undefined
  if (code) properties.error_code = code
  if (cause) properties.network_cause = cause
  if (http) properties.http_status = http
  if (isObj(n.errorFields)) {
    for (const f of ['error_type', 'error_message', 'error_where']) if (typeof n.errorFields[f] === 'string') properties[f] = n.errorFields[f]
  } else if (code) {
    const extra = [code, cause, http ? `HTTP ${http}` : undefined].filter(Boolean).join(', ')
    properties.error_message = `${LICENCE_SENTENCES[code]} (${extra})`
  }
  // The customer's state, not a fault: a mistyped or refunded key, a licence from another device.
  // No licence stored at all (provider 'none' outside an entry) is no failure: nothing to mark.
  const noLicence = result === 'not_found' && provider === 'none' && properties.at !== 'entry'
  if (['invalid', 'expired', 'not_found', 'hwid_mismatch'].includes(result) && !noLicence) properties.expected = true
  // A broken install (the native module or the system's encryption missing): a real fault.
  return result === 'unavailable' ? { status: 'error', properties } : { properties }
}

// ── Plan limits ──────────────────────────────────────────────────────────────

/**
 * The resource whose allowance a server code says is used up, or null when the
 * code is no used allowance (a rate limit, a refused key).
 */
export function quotaResource(code) {
  if (typeof code !== 'string' || !/^[a-z_]{1,64}$/.test(code)) return null
  if (!/(quota_exceeded|plan_limit|limit_exceeded|lifetime_exceeded)$/.test(code)) return null
  if (/^ai_/.test(code)) return 'ai'
  if (/^(transcription|voice|stt)_/.test(code)) return 'voice'
  if (/^(embedding|reranker|rerank|knowledge)_/.test(code)) return 'knowledge'
  if (/^(search|research)_/.test(code)) return 'research'
  return 'other'
}

/** At most one per resource per QUOTA_GAP_MS. `take(resource)`: may this one go? */
export function createQuotaLimiter({ now = Date.now, gapMs = QUOTA_GAP_MS } = {}) {
  const last = new Map()
  return {
    take(resource) {
      const t = now()
      const at = last.get(resource)
      if (at !== undefined && t - at < gapMs) return false
      last.set(resource, t)
      return true
    },
  }
}

// ── Updates ──────────────────────────────────────────────────────────────────

/** A version as the app names it (3.3.2, 3.3.2-beta.1), a leading v dropped; anything else undefined. */
export function versionValue(v) {
  if (typeof v !== 'string') return undefined
  const s = v.trim().replace(/^v/i, '')
  return /^\d{1,4}(\.\d{1,4}){1,3}(-[0-9A-Za-z.]{1,24})?$/.test(s) ? s : undefined
}

/**
 * Whether this launch is the first on a new version: `{ change: { from, to } | null, store }`.
 * `stored`: the version the last launch saved; `previousRun`: the version in the
 * previous launch's lifecycle marker, for installs upgrading into the release
 * that starts saving it. A fresh install has no previous version: nothing.
 */
export function appVersionChange({ stored, previousRun, current, freshInstall } = {}) {
  const to = versionValue(current)
  if (!to) return { change: null, store: false }
  const saved = versionValue(stored)
  if (saved === to) return { change: null, store: false }
  const from = saved ?? (freshInstall || stored !== undefined ? undefined : versionValue(previousRun))
  return { change: from && from !== to ? { from, to } : null, store: true }
}
