// Can the user get out of click-through once it is on?
//
// With click-through on, the overlay ignores the mouse and is shown without
// focus, so its exit shortcut (general:toggle-mouse-passthrough) is the only
// way back. Turning click-through on when that shortcut cannot fire strands
// the user until a force quit (issue #845), so main refuses instead.
//
// The shortcut reaches the app in one of two ways:
//   - the OS hot key (globalShortcut) is registered: macOS and Windows;
//   - Windows only: the shortcut guard's low-level keyboard hook is running
//     and swallows the chord before the OS hot key is looked up, so it fires
//     even when another app holds the hot key (StealthKeyboardManager).
//
// Pure, so both platform branches are tested
// (__tests__/ClickThroughExit2026_12_13.test.mjs).

export interface ClickThroughExitState {
  platform: NodeJS.Platform;
  /** The exit shortcut's OS hot key is registered by this app. */
  hotkeyRegistered: boolean;
  /** Windows: the shortcut guard is running and its chord table has the exit shortcut. */
  hookSwallowsChord: boolean;
}

export function clickThroughExitLive(s: ClickThroughExitState): boolean {
  if (s.hotkeyRegistered) return true;
  switch (s.platform) {
    case 'win32':
      return s.hookSwallowsChord;
    case 'darwin':
      // The macOS tap passes only Cmd+A/C/V/X binds; it never fires this one.
      return false;
    default:
      return false;
  }
}
