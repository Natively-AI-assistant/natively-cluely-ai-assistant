// Windows click-no-activate policy for the meeting overlay window family.
//
// macOS gets "clicks never steal focus" from the native side: the overlay,
// pill, toggle and the overlay-anchored popovers are NSPanels with
// becomesKeyOnlyIfNeeded (+ _setPreventsActivation via applyStealthToWindow),
// so clicking a button never activates Natively and the user's meeting app
// keeps frontmost/key status.
//
// Windows has no panel concept. The equivalent is the WS_EX_NOACTIVATE
// extended style, which Electron applies via BrowserWindow.setFocusable(false):
// the window still receives every mouse event (buttons, hover, wheel,
// app-region drags all work — button-downs only with the native click delivery
// below), but a click no longer activates the HWND — the foreground app (Zoom,
// browser, IDE) keeps focus and never fires blur.
//
// The window stays non-activating PERMANENTLY — it is never focused. This is a
// stricter, simpler policy than an earlier "focus only while typing" attempt:
// focusing to type is exactly what stole focus (the meeting app blurred the
// instant the caret landed). Typing without focus is instead handled the same
// way as macOS — a native keystroke hook (WH_KEYBOARD_LL, see
// native-module/src/keyboard_hook_windows.rs) siphons keys and the renderer
// injects the characters, so the window never has to become foreground. This
// module's only job is the no-activate mouse policy; keyboard input lives in
// StealthKeyboardManager.
//
// Pure module by design: no electron import, platform injectable — both
// platform branches are unit-testable from either OS (see
// __tests__/windowsFocusPolicy.test.mjs).

/** Structural subset of BrowserWindow this policy needs. */
export interface NoActivateWindowLike {
  isDestroyed(): boolean;
  setFocusable(focusable: boolean): void;
  on(event: 'blur' | 'hide', listener: () => void): unknown;
}

/** Platforms whose windows activate (steal focus) on click by default. */
export function isClickActivatingPlatform(platform: NodeJS.Platform): boolean {
  return platform === 'win32';
}

// Whether the native WH_KEYBOARD_LL stealth typing hook is available. The
// no-activate policy makes the overlay UNFOCUSABLE, so it is only safe to apply
// when there is a hook to type through — otherwise the overlay input would be
// dead (never focused, no keystroke capture). If the hook is missing (a release
// shipped without a rebuilt native binary, an unsupported CPU arch, or EDR
// blocking the hook) we skip the policy and let the window stay focusable — the
// pre-hook behaviour: typing works but a click blurs the meeting app. Functional
// with a blur beats a dead input.
//
// Injected (not imported) so this module stays pure and unit-testable without
// electron. main.ts registers the real provider at startup; the default keeps
// the historical "apply on win32" behaviour so tests and any un-wired path are
// unaffected.
let hookAvailabilityProvider: () => boolean = () => true;

/** Register how the policy learns whether the native stealth hook is available. */
export function setStealthHookAvailabilityProvider(fn: () => boolean): void {
  hookAvailabilityProvider = fn;
}

// setFocusable(false) makes Chromium answer WM_MOUSEACTIVATE with
// MA_NOACTIVATEANDEAT, which DISCARDS the button-down. Windows only asks when
// none of our windows is the thread's active window — after the launcher's
// Start hid the launcher, a notepad meeting is exactly that — and then hover
// works but nothing can be clicked (2026-11-02, the notes window). The native
// side subclasses the window to answer MA_NOACTIVATE instead: still never
// activated, click delivered (native-module/src/no_activate_window.rs).
// Injected like the hook provider; the default does nothing. Returns whether the
// window's clicks are now delivered.
let clickDelivery: (win: NoActivateWindowLike) => boolean = () => false;

/** Register how a no-activate window is made to deliver its clicks (main.ts). */
export function setNoActivateClickDelivery(fn: (win: NoActivateWindowLike) => boolean): void {
  clickDelivery = fn;
}

// Windows currently under the no-activate policy. WeakSet: entries die with
// their window. Membership gates the hover-gate's setFocusable(true) so it
// cannot silently re-arm click-activation on a managed window.
const managed = new WeakSet<object>();

/**
 * For a window that can never be focused by the way it was made (win32 only):
 * its clicks arrive all the same.
 */
export function deliverClicksUnactivated(win: NoActivateWindowLike, platform: NodeJS.Platform = process.platform): boolean {
  if (!isClickActivatingPlatform(platform)) return false;
  try {
    return clickDelivery(win);
  } catch (e) {
    // Clicks still work while a window of ours is the thread's active window;
    // log so a "notes window ignores clicks" report can be traced to this.
    console.warn('[windowsFocusPolicy] click delivery not applied:', (e as Error)?.message ?? e);
    return false;
  }
}

/**
 * Put a window under the no-activate policy (win32 only; no-op elsewhere).
 * Call once, right after construction, while the window is still hidden so
 * WS_EX_NOACTIVATE is in place before the first show. The window is never
 * focused thereafter; a defensive blur/hide handler re-asserts focusable=false
 * in case any other code path (or Electron internals) flips it.
 * Returns true if the policy was applied.
 *
 * `typedInto: false` is for a window nobody types in (the area picker): it does not
 * need the keyboard hook, so it is put under the policy without one as well. Only if
 * its clicks are known to arrive, though: without the native click delivery Windows
 * can throw them away, and a picker that ignores the mouse is worse than a blur.
 */
export function attachNoActivate(
  win: NoActivateWindowLike | null | undefined,
  platform: NodeJS.Platform = process.platform,
  { typedInto = true }: { typedInto?: boolean } = {},
): boolean {
  if (!isClickActivatingPlatform(platform)) return false;
  if (!win || win.isDestroyed()) return false;
  // No stealth hook → keep the window focusable (fall back to focus-to-type
  // with a blur) rather than making an untypeable no-activate window.
  if (!hookAvailabilityProvider() && (typedInto || !deliverClicksUnactivated(win, platform))) return false;
  managed.add(win);
  win.setFocusable(false);
  deliverClicksUnactivated(win, platform);
  // Defensive re-assert: if anything ever flips focusable on (a stray focus(),
  // an Electron internal), losing focus or hiding restores the non-activating
  // state, so the next meeting click can never steal foreground focus.
  const revert = () => {
    if (!win.isDestroyed()) win.setFocusable(false);
  };
  win.on('blur', revert);
  win.on('hide', revert);
  return true;
}

/** True if attachNoActivate() was applied to this window. */
export function isNoActivateManaged(win: object | null | undefined): boolean {
  return !!win && managed.has(win);
}

/** Structural subset of BrowserWindow for restoreFocusableOffTaskbar. */
export interface FocusableTaskbarWindowLike {
  isFocusable(): boolean;
  setFocusable(focusable: boolean): void;
  setSkipTaskbar(skip: boolean): void;
}

/**
 * Make a skipTaskbar window focusable WITHOUT putting it on the taskbar.
 *
 * Electron's NativeWindowViews::SetFocusable(true) calls SetSkipTaskbar(false)
 * — ITaskbarList::AddTab — on Windows. The overlay, pill and toggle are
 * skipTaskbar windows, and the interaction policy used to call
 * setFocusable(true) on every hover whenever the no-activate policy above was
 * not applied (no stealth hook, or a CJK IME at launch): each call put a
 * Natively button on the taskbar, undetectable mode included. An
 * already-focusable window is left alone; otherwise the button is removed again
 * straight after. macOS has no taskbar, so only the first half applies there.
 */
export function restoreFocusableOffTaskbar(
  win: FocusableTaskbarWindowLike,
  platform: NodeJS.Platform = process.platform,
): void {
  if (win.isFocusable()) return;
  win.setFocusable(true);
  if (platform === 'win32') win.setSkipTaskbar(true);
}
