// Phone-only output mode (#878).
//
// Keeps desktop windows hidden so live answers stream exclusively to the
// paired phone. It starts with the first phone that connects: before that the
// answers would be on no screen at all. From then on it holds while Phone
// Mirror runs, whatever the client count, so a phone that locks or loses the
// Wi-Fi never flashes an overlay window on the desktop.
//
// Pure and platform-independent: no Electron imports, same on macOS and Windows.

export interface PhoneOnlyOutputInput {
  enabled: boolean;
  running: boolean;
  /** A phone has connected with the current link, also when it dropped off since. */
  phoneSeen: boolean;
}

export function isPhoneOnlyOutputActive(input: PhoneOnlyOutputInput): boolean {
  return input.enabled === true && input.running === true && input.phoneSeen === true;
}

export interface OverlayShowRequestInput {
  phoneOnlyActive: boolean;
  fromOverlay: boolean;
  inactive?: boolean;
}

/**
 * Automatic overlay expands (What to Answer, Auto Answer, screenshot attach,
 * phone chips, phone chat, warnings) all request `show-window` with
 * `inactive: true` (or omitted). Only explicit Toggle Visibility / Phone Show
 * requests `inactive: false`. Suppress automatic overlay popups while
 * Phone-only output is active so the desktop stays completely hidden.
 */
export function shouldSuppressOverlayShowRequest(opts: OverlayShowRequestInput): boolean {
  return opts.phoneOnlyActive && opts.fromOverlay && opts.inactive !== false;
}
