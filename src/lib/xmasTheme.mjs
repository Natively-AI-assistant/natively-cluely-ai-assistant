// The launcher's Christmas theme: when it shows, and whether this computer
// wants it. On by itself from 1 December 2026 to the end of 6 January 2027
// (Evin, 2026-12-23), by the computer's own clock. Fixed dates on purpose, like
// lifetimeSale.mjs, so it does not come back by itself next year.
// docs/superpowers/specs/2026-12-23-christmas-theme-design.md

const FROM = new Date(2026, 11, 1).getTime();
const UNTIL = new Date(2027, 0, 7).getTime();

export const XMAS_PREF_KEY = 'natively_xmas_theme';

/** @param {Date} now */
export function xmasSeasonOn(now) {
  const t = now.getTime();
  return t >= FROM && t < UNTIL;
}

/** Only a stored "off" turns it off: nothing stored, junk or a refused read leave it on. */
export function readXmasPref(storage) {
  try {
    return storage?.getItem(XMAS_PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function writeXmasPref(storage, on) {
  try {
    storage?.setItem(XMAS_PREF_KEY, on ? 'on' : 'off');
  } catch {
    // Storage refused: the choice cannot be kept, so the theme stays as it was.
  }
}
