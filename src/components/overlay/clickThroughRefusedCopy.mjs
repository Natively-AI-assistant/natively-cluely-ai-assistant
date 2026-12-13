// src/components/overlay/clickThroughRefusedCopy.mjs
//
// Why click-through stayed off (issue #845), for the overlay banner and the
// Settings row. Main refuses click-through while its exit shortcut cannot
// fire (clickThroughExitLive), and the likely cause differs by platform:
//
//  - win32: RegisterHotKey is exclusive, so a refusal almost always means
//    another app holds the shortcut (with the shortcut guard off).
//  - darwin: a shortcut another app also registered still registers and still
//    reaches Natively (both apps get the key; checked live 2026-12-14), so
//    "in use by another app" is never the reason here. Say only that the
//    shortcut could not be set up.
//  - anything else: the same neutral wording, which claims no cause.
//
// Every string is a whole t() key. The shortcut's keys sit between
// bannerLead and bannerTail. Pure; the platform is passed in.

/** @param {string} s */
const same = (s) => s;

/**
 * @param {string | undefined} platform  process.platform as preload exposes it
 * @param {(s: string) => string} [t]
 * @returns {{ bannerLead: string, bannerTail: string, settings: string }}
 */
export function clickThroughRefusedCopy(platform, t = same) {
  const bannerLead = t('Click-through stays off: its shortcut');
  if (platform === 'win32') {
    return {
      bannerLead,
      bannerTail: t('is in use by another app, so there would be no way back. Rebind it in Settings.'),
      settings: t('Its shortcut is in use by another app, so there would be no way back. Rebind Toggle Mouse Passthrough under Keybinds first.'),
    };
  }
  return {
    bannerLead,
    bannerTail: t("couldn't be set up, so there would be no way back. Rebind it in Settings."),
    settings: t("Its shortcut couldn't be set up, so there would be no way back. Rebind Toggle Mouse Passthrough under Keybinds first."),
  };
}
