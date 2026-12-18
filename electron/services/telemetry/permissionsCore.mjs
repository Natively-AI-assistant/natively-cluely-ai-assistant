// What the system allows the app, as a diagnostic event (2026-12-17, plan C3).
//
// Support cannot see whether a customer's microphone or screen permission was
// refused: a refused microphone sends no capture_failed (before a meeting there
// is no meeting; during one the app can only suspect). So the state itself is
// reported: `permission_state { kind, state }` at the first check of a launch
// (every kind) and then only when a state changes. The app checks at launch,
// when one of its windows gains focus (at most once every 10 s: a user coming
// back from System Settings or Windows Settings) and when a meeting starts.
//
// Read only, never a prompt: getMediaAccessStatus and
// isTrustedAccessibilityClient(false). No askForMediaAccess, no desktopCapturer
// probe (it can block on macOS's privacy database), no dev bypass.
//
//   darwin  microphone and screen from getMediaAccessStatus, accessibility from
//           isTrustedAccessibilityClient(false). The screen value is macOS's raw
//           answer: after a grant in System Settings it can read 'denied' until
//           the app restarts, and on macOS 14.2+ system audio does not need it.
//           Accessibility is a yes or no: macOS cannot tell "never asked" from
//           "refused", so not trusted reads 'denied'.
//   win32   microphone from getMediaAccessStatus('microphone'), which follows
//           Windows privacy settings ('restricted' is the device-wide switch);
//           screen and accessibility have no Windows permission: 'not_applicable'.
//   other   'unknown' for every kind, nothing read: never another system's answer.
//
// `api` is injected (Electron's systemPreferences in the app), and so is the
// platform: tests run the macOS and the Windows branch on any machine.
//
// Pure: no electron import, no fs. Never throws.

export const PERMISSION_KINDS = ['microphone', 'screen', 'accessibility']
export const PERMISSION_STATES = ['granted', 'denied', 'not_determined', 'restricted', 'not_applicable', 'unknown']
/** A focus change reads again only this long after the last read. */
export const FOCUS_GAP_MS = 10_000

/** getMediaAccessStatus's answer as one of PERMISSION_STATES. */
export function mediaState(raw) {
  switch (raw) {
    case 'granted': return 'granted'
    case 'denied': return 'denied'
    case 'restricted': return 'restricted'
    case 'not-determined':
    case 'not_determined': return 'not_determined'
    default: return 'unknown'
  }
}

function accessibilityState(raw) {
  if (raw === true) return 'granted'
  if (raw === false) return 'denied'
  return 'unknown'
}

function attempt(fn) {
  try { return fn() } catch { return undefined }
}

/**
 * The three kinds as this system reports them now.
 * @param {string} platform process.platform
 * @param {{ getMediaAccessStatus?: (kind: string) => string, isTrustedAccessibilityClient?: (prompt: boolean) => boolean } | null | undefined} api
 */
export function permissionSnapshot(platform, api) {
  if (platform === 'darwin') {
    return [
      { kind: 'microphone', state: mediaState(attempt(() => api.getMediaAccessStatus('microphone'))) },
      { kind: 'screen', state: mediaState(attempt(() => api.getMediaAccessStatus('screen'))) },
      // false: read only. true would show macOS's "control your computer" prompt.
      { kind: 'accessibility', state: accessibilityState(attempt(() => api.isTrustedAccessibilityClient(false))) },
    ]
  }
  if (platform === 'win32') {
    return [
      { kind: 'microphone', state: mediaState(attempt(() => api.getMediaAccessStatus('microphone'))) },
      { kind: 'screen', state: 'not_applicable' },
      { kind: 'accessibility', state: 'not_applicable' },
    ]
  }
  return PERMISSION_KINDS.map((kind) => ({ kind, state: 'unknown' }))
}

/** A refusal: the user's or the device's. Expected, so never a Sentry error. */
export function isDenial(state) {
  return state === 'denied' || state === 'restricted'
}

/** The event's properties: a denial carries expected: true. */
export function permissionStateProps({ kind, state }) {
  return isDenial(state) ? { kind, state, expected: true } : { kind, state }
}

/**
 * Remembers the last state of each kind for this launch and sends a change.
 * `check(reason)`: 'launch', 'meeting_start' and 'request' always read; 'focus'
 * reads only FOCUS_GAP_MS after the last read, so repeated focus changes cost
 * nothing. Returns how many events went.
 */
export function createPermissionWatcher({ platform, api, emit, now = Date.now, focusGapMs = FOCUS_GAP_MS }) {
  const last = new Map()
  let lastReadAt = -Infinity
  return {
    check(reason) {
      try {
        const t = now()
        if (reason === 'focus' && t - lastReadAt < focusGapMs) return 0
        lastReadAt = t
        let sent = 0
        for (const p of permissionSnapshot(platform, api)) {
          if (last.get(p.kind) === p.state) continue
          last.set(p.kind, p.state)
          try { emit(permissionStateProps(p)) } catch { /* never into the caller */ }
          sent++
        }
        return sent
      } catch {
        return 0
      }
    },
  }
}
