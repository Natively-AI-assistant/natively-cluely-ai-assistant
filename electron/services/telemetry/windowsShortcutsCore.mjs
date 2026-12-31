// Window trouble and refused shortcuts, as diagnostic events (2026-12-17, plan
// C3). Support could not tell whether the overlay was hidden, off every screen,
// click-through, frozen or crashed, or whether a shortcut had ever worked.
//
// Everything here decides whether an event goes and what it says; the sending
// is in settingsWindowsShortcuts.ts. The calls come from window code that runs
// many times a minute (show, hide, click-through), so each one is a comparison
// or a Map lookup, never throws, and sends only on a real change:
//
//   overlay_visibility  { shown }       the overlay was shown or hidden (routine)
//   click_through       { on }          click-through turned on or off (routine)
//   renderer_unresponsive { window }    once per window until it answers again (20 a launch)
//   renderer_responsive { window, ms }  it answered again, after ms (20 a launch)
//   renderer_gone       { window, reason, exit_code }  once per crash
//   displays_changed    { count, primary_scale }  one per burst of display
//                                       changes, only when one of the two moved (20 a launch)
//   overlay_offscreen   { recovered }   the visible overlay is off every screen
//                                       (false), then back on one (true)
//   shortcuts_registered { total, failed }  once per launch, first pass
//   shortcut_refused    { action, accelerator, cause, caught_by }  per newly
//                                       refused shortcut, expected
//
// `window` is the window's `?window=` name from a fixed list. No title, display
// name, display id or path is ever read into an event.
//
// Pure: no electron. The clock, timers and platform are arguments.

/** The windows that load the app with a `?window=` name (WindowHelper, the *WindowHelper files, src/main.tsx). */
export const RENDERER_WINDOWS = Object.freeze(['launcher', 'overlay', 'settings', 'model-selector', 'cropper', 'notes', 'overlay-pill', 'overlay-toggle'])
/** What `window` can say: a name above, 'capture' (the hidden audio capture page Windows falls back to), 'other', 'unknown' (no address). */
export const RENDERER_WINDOW_VALUES = Object.freeze([...RENDERER_WINDOWS, 'capture', 'other', 'unknown'])

/** Electron's RenderProcessGoneDetails.reason, on both systems. */
export const RENDERER_GONE_REASONS = Object.freeze(['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction'])
const CRASH_REASONS = new Set(['abnormal-exit', 'crashed', 'oom', 'launch-failed', 'integrity-failure'])

/**
 * The window a renderer belongs to, from its address. Only the `?window=` name
 * is read, and only a name from the list survives.
 * @param {unknown} url @returns {string}
 */
export function rendererWindowName(url) {
  if (typeof url !== 'string' || url === '') return 'unknown'
  let u
  try { u = new URL(url) } catch { return 'other' }
  const w = u.searchParams.get('window')
  if (w) return RENDERER_WINDOWS.includes(w) ? w : 'other'
  if (/\/capture\.html$/i.test(u.pathname)) return 'capture'
  return 'other'
}

/** A renderer that died by a fault, not by a clean exit or a kill. @param {unknown} reason */
export function isCrashReason(reason) {
  return typeof reason === 'string' && CRASH_REASONS.has(reason)
}

/**
 * `renderer_gone`'s properties: the window name, Electron's reason and the exit
 * code (nothing else from the details), and how far the page had come.
 * @param {string} window @param {unknown} details
 * @param {{ lived_sec?: number, loaded?: boolean, run_sec?: number }} [life]
 */
export function rendererGoneProps(window, details, life) {
  const d = details && typeof details === 'object' ? /** @type {{ reason?: unknown, exitCode?: unknown }} */ (details) : {}
  const reason = typeof d.reason === 'string' && RENDERER_GONE_REASONS.includes(d.reason) ? d.reason : 'unknown'
  /** @type {Record<string, unknown>} */
  const out = { window: RENDERER_WINDOW_VALUES.includes(window) ? window : 'other', reason }
  if (typeof d.exitCode === 'number' && Number.isInteger(d.exitCode)) out.exit_code = d.exitCode
  if (typeof life?.lived_sec === 'number') out.lived_sec = life.lived_sec
  if (typeof life?.loaded === 'boolean') out.loaded = life.loaded
  if (typeof life?.run_sec === 'number') out.run_sec = life.run_sec
  return out
}

/**
 * Is a window's rectangle off every display? It counts as on a screen when one
 * display's bounds show at least `min` by `min` pixels of it (or all of it, when
 * it is smaller). Input it cannot read says false: never claim what is not seen.
 * @param {unknown} bounds {x, y, width, height}
 * @param {unknown} displays [{ bounds: {x, y, width, height} }]
 * @param {number} [min]
 */
export function offEveryDisplay(bounds, displays, min = 16) {
  const rect = (r) => (r && typeof r === 'object' && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(r[k])) ? r : null)
  const b = rect(bounds)
  if (!b || b.width <= 0 || b.height <= 0 || !Array.isArray(displays) || displays.length === 0) return false
  const needW = Math.min(min, b.width)
  const needH = Math.min(min, b.height)
  for (const d of displays) {
    const r = rect(d && d.bounds)
    if (!r) return false
    const w = Math.min(b.x + b.width, r.x + r.width) - Math.max(b.x, r.x)
    const h = Math.min(b.y + b.height, r.y + r.height) - Math.max(b.y, r.y)
    if (w >= needW && h >= needH) return false
  }
  return true
}

/**
 * @param {object} deps
 * @param {(name: string, properties: Record<string, unknown>) => void} deps.emit
 * @param {() => number} deps.now
 * @param {(fn: () => void, ms: number) => unknown} deps.setTimer an unref'd timer
 * @param {(t: unknown) => void} deps.clearTimer
 * @param {() => ({ count: number, primaryScale: number } | null)} [deps.readDisplays] asked once a burst has settled
 * @param {() => void} [deps.afterDisplays] runs once a burst has settled (the off-screen check)
 * @param {number} [deps.displayGroupMs] how long the displays must be quiet before they are read
 * @param {number} [deps.offscreenCap] overlay_offscreen events at most per launch
 * @param {number} [deps.signalCap] displays_changed, renderer_unresponsive and renderer_responsive: each at most this many per launch
 */
export function createWindowSignals({ emit, now, setTimer, clearTimer, readDisplays, afterDisplays, displayGroupMs = 2000, offscreenCap = 20, signalCap = 20 }) {
  const send = (name, properties) => { try { emit(name, properties) } catch { /* diagnostics never break a window */ } }
  /** How many of each capped event this launch has sent. */
  const sentCount = new Map()
  /** Send it unless this launch has sent `signalCap` already. True when it went. */
  const sendCapped = (name, properties) => {
    const n = sentCount.get(name) ?? 0
    if (n >= signalCap) return false
    sentCount.set(name, n + 1)
    send(name, properties)
    return true
  }
  const safely = (fn) => { try { fn() } catch { /* never into window code */ } }

  /** @type {boolean | undefined} */ let shown
  /** @type {boolean | undefined} */ let clickThrough
  /** window name → when it stopped answering, and whether that was sent */
  const hung = new Map()
  /** @type {{ count: number, primaryScale: number } | null} */ let displays = null
  let displayTimer = null
  let offscreen = false
  let offscreenSent = 0

  const readNow = () => {
    try {
      const s = readDisplays ? readDisplays() : null
      return s && Number.isFinite(s.count) && Number.isFinite(s.primaryScale) ? { count: s.count, primaryScale: s.primaryScale } : null
    } catch { return null }
  }

  return {
    /** What the overlay is when it is first watched: the baseline, sent never. */
    primeOverlayVisibility(state) {
      safely(() => { if (typeof state === 'boolean') shown = state })
    },
    /** The overlay window was shown (true) or hidden (false). */
    overlayVisibility(next) {
      safely(() => {
        if (typeof next !== 'boolean' || next === shown) return
        shown = next
        send('overlay_visibility', { shown: next })
      })
    },
    /** Click-through is on or off now. */
    clickThrough(on) {
      safely(() => {
        if (typeof on !== 'boolean' || on === clickThrough) return
        clickThrough = on
        send('click_through', { on })
      })
    },
    /** A window stopped answering. Once until it answers again, crashes, reloads or closes. @param {string} window */
    unresponsive(window) {
      safely(() => {
        if (hung.has(window)) return
        hung.set(window, { since: now(), told: sendCapped('renderer_unresponsive', { window }) })
      })
    },
    /** It answers again. Only after an unresponsive notice. @param {string} window */
    responsive(window) {
      safely(() => {
        const hang = hung.get(window)
        if (hang === undefined) return
        hung.delete(window)
        // A recovery from a hang that was never told (past the cap) is not told either.
        if (hang.told) sendCapped('renderer_responsive', { window, ms: Math.max(0, Math.round(now() - hang.since)) })
      })
    },
    /** The window reloaded, closed or was replaced: a hang before it is over without a word. @param {string} window */
    rendererReset(window) {
      safely(() => { hung.delete(window) })
    },
    /**
     * A renderer died: one event for each time it does.
     * @param {string} window @param {unknown} details @param {Parameters<typeof rendererGoneProps>[2]} [life]
     */
    rendererGone(window, details, life) {
      safely(() => {
        hung.delete(window)
        send('renderer_gone', rendererGoneProps(window, details, life))
      })
    },
    /** What the displays are at launch: the baseline, sent never. */
    primeDisplays() {
      safely(() => { displays = readNow() })
    },
    /** A display was added, removed or changed. Read once the burst is over. */
    displaysChanged() {
      safely(() => {
        if (displayTimer !== null) clearTimer(displayTimer)
        displayTimer = setTimer(() => {
          displayTimer = null
          safely(() => {
            const next = readNow()
            if (next && displays && (next.count !== displays.count || next.primaryScale !== displays.primaryScale)) {
              sendCapped('displays_changed', { count: next.count, primary_scale: next.primaryScale })
            }
            if (next) displays = next
          })
          if (afterDisplays) safely(afterDisplays)
        }, displayGroupMs)
      })
    },
    /** Where the visible overlay is now: off every screen or not. */
    overlayPlacement(isOffscreen) {
      safely(() => {
        if (typeof isOffscreen !== 'boolean' || isOffscreen === offscreen) return
        offscreen = isOffscreen
        if (offscreenSent >= offscreenCap) return
        offscreenSent++
        send('overlay_offscreen', { recovered: !isOffscreen })
      })
    },
    /** Stops a waiting display read (tests, quit). */
    dispose() {
      safely(() => { if (displayTimer !== null) clearTimer(displayTimer); displayTimer = null })
    },
  }
}

// ── Shortcuts ────────────────────────────────────────────────────────────────

/** Modifier tokens Electron accepts (acceleratorValidation.ts), lowercased. */
const MODIFIERS = new Set(['command', 'cmd', 'control', 'ctrl', 'commandorcontrol', 'cmdorctrl', 'alt', 'option', 'altgr', 'shift', 'super', 'meta'])
/** Named keys Electron accepts (acceleratorValidation.ts), lowercased. */
const NAMED_KEYS = new Set([
  'plus', 'space', 'tab', 'capslock', 'numlock', 'scrolllock', 'backspace', 'delete', 'insert', 'return', 'enter',
  'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'escape', 'esc', 'printscreen',
  'volumeup', 'volumedown', 'volumemute', 'medianexttrack', 'mediaprevioustrack', 'mediastop', 'mediaplaypause',
  'numdec', 'numadd', 'numsub', 'nummult', 'numdiv',
  ...Array.from({ length: 10 }, (_, i) => `num${i}`),
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
])
const isKey = (t) => (t.length === 1 ? t.charCodeAt(0) > 0x20 && t.charCodeAt(0) < 0x7f : NAMED_KEYS.has(t))

/** The tokens of an accelerator: how many are keys, or null when one is neither a modifier nor a key. */
function keyCount(accelerator) {
  if (typeof accelerator !== 'string' || accelerator.trim() === '') return null
  let keys = 0
  for (const raw of accelerator.trim().split('+')) {
    const t = raw.trim().toLowerCase()
    if (t === '') return null
    if (MODIFIERS.has(t)) continue
    if (!isKey(t)) return null
    keys++
  }
  return keys
}

/**
 * The key combination as the app stores it (`CommandOrControl+Shift+H`), only
 * when it is modifiers and exactly one key from Electron's fixed vocabulary.
 * keybinds.json can be edited by hand, so anything else could be words: left out.
 * @param {unknown} accelerator @returns {string | undefined}
 */
export function acceleratorToSend(accelerator) {
  return keyCount(accelerator) === 1 ? /** @type {string} */ (accelerator).trim() : undefined
}

/**
 * Whether anything still fires a shortcut whose system hot key was refused.
 * Windows: the app's own keyboard guard (StealthKeyboardManager, on unless the
 * user turned it off) catches the combinations of its chord table (winChord.ts:
 * Ctrl with a letter, digit, Enter, Space or arrow) and fires the action even
 * when another app holds the hot key, while it runs. macOS: nothing does (the
 * stealth tap leaves the app's own combinations alone). Any other system:
 * 'unknown', never another system's answer.
 * @param {string} platform @param {{ guardEnabled?: boolean, inGuardTable?: boolean }} [about]
 * @returns {'windows_guard' | 'nothing' | 'unknown'}
 */
export function caughtBy(platform, about = {}) {
  switch (platform) {
    case 'win32': return about.guardEnabled === true && about.inGuardTable === true ? 'windows_guard' : 'nothing'
    case 'darwin': return 'nothing'
    default: return 'unknown'
  }
}

/**
 * The outcome of each registration, as events. KeybindManager says when a full
 * registration pass begins and ends, and the verdict of every shortcut it tries
 * (registered, probed or re-registered by the health check).
 *
 *   shortcuts_registered  once per launch, at the end of the first pass: how many
 *                         shortcuts it tried (registered, and probed outside a
 *                         meeting) and how many of them the system refused
 *   shortcut_refused      a shortcut refused that was not refused already with the
 *                         same combination; a success forgets it. At most `cap`
 *                         per launch.
 *
 * @param {{ emit: (name: string, properties: Record<string, unknown>) => void, platform: string, cap?: number }} deps
 */
export function createShortcutReporter({ emit, platform, cap = 30 }) {
  const send = (name, properties) => { try { emit(name, properties) } catch { /* never into shortcut code */ } }
  let firstDone = false
  /** @type {Map<string, boolean> | null} action → registered, during the first pass */
  let first = null
  /** action → the combination already reported refused */
  const refused = new Map()
  let sent = 0

  return {
    beginPass() {
      try { if (!firstDone) first = new Map() } catch { /* never throws */ }
    },
    /**
     * @param {string} action KeybindManager's action id
     * @param {string} accelerator the combination it tried
     * @param {boolean} ok the system gave it
     * @param {{ guardEnabled?: boolean, inGuardTable?: boolean } | (() => { guardEnabled?: boolean, inGuardTable?: boolean })} [about]
     *   for caught_by; a function is asked only when an event goes, so a verdict
     *   already told (the 10 s health check) costs a Map lookup
     */
    verdict(action, accelerator, ok, about) {
      try {
        if (typeof action !== 'string') return
        if (first) first.set(action, ok === true)
        const combo = typeof accelerator === 'string' ? accelerator.trim() : ''
        if (ok === true) { refused.delete(action); return }
        if (refused.get(action) === combo) return
        refused.set(action, combo)
        if (sent >= cap) return
        sent++
        /** @type {Record<string, unknown>} */
        let facts = {}
        try { facts = (typeof about === 'function' ? about() : about) || {} } catch { facts = {} }
        const props = { action, cause: keyCount(accelerator) === null ? 'unusable' : 'refused', caught_by: caughtBy(platform, facts) }
        const shown = acceleratorToSend(accelerator)
        if (shown) props.accelerator = shown
        send('shortcut_refused', props)
      } catch { /* never throws */ }
    },
    endPass() {
      try {
        if (!first) return
        const verdicts = [...first.values()]
        first = null
        firstDone = true
        send('shortcuts_registered', { total: verdicts.length, failed: verdicts.filter((ok) => !ok).length })
      } catch { /* never throws */ }
    },
  }
}
