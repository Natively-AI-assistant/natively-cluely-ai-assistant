// Which device and which Pro licence a request to our server comes from
// (2026-12-17). Two headers, on requests to the Natively API only:
//
//   x-natively-device    the hardware id, as it is. Not sent when there is none.
//   x-natively-licence   sha256 of the Pro licence key, never the key. Only for
//                        a licence bought from Dodo or Gumroad: a natively_api
//                        "licence" is the API key itself, which the request
//                        already carries.
//
// The server cannot look a Gumroad licence up by its hash, so the key of one is
// sent to it once (createGumroadIdentifier). Nothing here logs a key, a hash or
// a token.
//
// Pure: the reads and the network are passed in, so both platforms run the same
// code.

import { createHash } from 'node:crypto'

const SELLERS = ['dodo', 'gumroad']
/** The licence header's name, for a module that must tell whether one is there (evidencePresenceCore.mjs). */
export const LICENCE_HEADER = 'x-natively-licence'
/** What the server accepts as a device id (lib/accessLog.js). */
const DEVICE_ID = /^[A-Za-z0-9_.:-]{8,128}$/
/** LicenseManager.getHardwareId() when the native module did not load. */
const NO_DEVICE_ID = 'unavailable'
const MAX_KEY_LENGTH = 200

/**
 * sha256 hex of the trimmed key, letter case kept: the same as hashLicenceKey
 * in natively-api (lib/licenceIdentity.js), or the two sides never match. Null
 * for what is not a key.
 * @param {unknown} key
 * @returns {string | null}
 */
export function licenceHash(key) {
  if (typeof key !== 'string') return null
  const trimmed = key.trim()
  if (!trimmed || trimmed.length > MAX_KEY_LENGTH) return null
  return createHash('sha256').update(trimmed, 'utf8').digest('hex')
}

/**
 * No value, no header: never a placeholder.
 * @param {{ hardwareId?: unknown, licenceKey?: unknown, provider?: unknown }} [who]
 * @returns {Record<string, string>}
 */
export function identityHeaders({ hardwareId, licenceKey, provider } = {}) {
  /** @type {Record<string, string>} */
  const headers = {}
  if (typeof hardwareId === 'string' && DEVICE_ID.test(hardwareId) && hardwareId.toLowerCase() !== NO_DEVICE_ID) headers['x-natively-device'] = hardwareId
  const hash = SELLERS.includes(/** @type {string} */ (provider)) ? licenceHash(licenceKey) : null
  if (hash) headers[LICENCE_HEADER] = hash
  return headers
}

const serverOf = (/** @type {unknown} */ url) => {
  try {
    const u = new URL(String(url))
    // A WebSocket address is the same server as its https one.
    return `${u.protocol.replace(/^ws/, 'http')}//${u.hostname}:${u.port || (/^(?:https|wss):$/.test(u.protocol) ? '443' : '80')}`
  } catch { return null }
}

/**
 * Whether `url` is on one of these servers: scheme, host and port, never a text
 * match (https://api.natively.software.example is not ours).
 * @param {unknown} url
 * @param {string[]} servers
 */
export function isSameServer(url, servers) {
  const server = serverOf(url)
  return server !== null && servers.some((s) => serverOf(s) === server)
}

/**
 * The two values, read once for the run by `load()` and kept as headers: the
 * key itself is not kept. `headers()` only answers from memory, so a request
 * made before `load()` goes without them rather than waiting. A licence stored
 * or removed later comes in through `setLicence`.
 * @param {{ readHardwareId: () => unknown, readLicence: () => ({ key?: unknown, provider?: unknown } | null | undefined) }} deps
 */
export function createNativelyIdentity({ readHardwareId, readLicence }) {
  /** @type {Record<string, string>} */
  let device = {}
  /** @type {Record<string, string>} */
  let licence = {}
  /** @template T @param {() => T} read @returns {T | null} */
  const attempt = (read) => { try { return read() } catch { return null } }
  /** @param {{ key?: unknown, provider?: unknown } | null | undefined} stored */
  const setLicence = (stored) => { licence = identityHeaders({ licenceKey: stored?.key, provider: stored?.provider }) }
  return {
    load() {
      device = identityHeaders({ hardwareId: attempt(readHardwareId) })
      setLicence(attempt(readLicence))
    },
    setLicence,
    headers: () => ({ ...device, ...licence }),
  }
}

/**
 * Tells the server once which customer a Gumroad licence belongs to: it asks
 * Gumroad and keeps the hash. Once it answered ok, the hash is written to
 * `store` and that licence is never sent again. Any other answer writes
 * nothing; the next launch tries again. At most one try per launch, never while
 * a meeting runs (a meeting does not use the try up). Never rejects.
 * @param {{
 *   endpoint: string, fetchImpl: typeof fetch,
 *   isEnabled: () => boolean, meetingRunning: () => boolean,
 *   getInstallId: () => string | undefined,
 *   getToken: (installId: string) => Promise<string | undefined>,
 *   invalidateToken: (installId: string) => void,
 *   store: { load: () => any, save: (read: () => unknown) => Promise<boolean> },
 *   headers?: () => Record<string, string>, timeoutMs?: number, log?: (line: string) => void,
 * }} deps
 */
export function createGumroadIdentifier({ endpoint, fetchImpl, isEnabled, meetingRunning, getInstallId, getToken, invalidateToken, store, headers = () => ({}), timeoutMs = 10_000, log = () => {} }) {
  let tried = false
  /** @param {unknown} key */
  return async function identify(key) {
    try {
      const hash = licenceHash(key)
      if (!hash) return 'no_key'
      if (tried) return 'tried'
      if (!isEnabled()) return 'off'
      if (meetingRunning()) return 'meeting'
      if (store.load()?.hash === hash) return 'already'
      tried = true
      const installId = getInstallId()
      const token = installId ? await getToken(installId) : undefined
      if (!installId || !token) return 'no_token'
      // Registering can take a while; a meeting may have begun.
      if (meetingRunning()) { tried = false; return 'meeting' }

      let res
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers(), 'x-install-token': token },
          body: JSON.stringify({ install_id: installId, provider: 'gumroad', key: String(key).trim() }),
          // The key goes to this address and no other.
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        // Not the error's own text: it may quote the request.
        log('[Identity] Gumroad licence identify: no answer')
        return 'failed'
      }
      log(`[Identity] Gumroad licence identify: status ${res.status}`)
      if (res.status === 401) invalidateToken(installId)
      const body = res.status === 200 ? await res.json().catch(() => null) : null
      if (body?.ok !== true) return 'failed'
      // `known: false`: Gumroad or the server does not know this key. Written
      // too, or the key would be sent again at every launch.
      await store.save(() => ({ hash, known: body.known === true }))
      return 'identified'
    } catch { return 'failed' }
  }
}
