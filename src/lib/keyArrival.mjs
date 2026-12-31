/**
 * "Paid? Your key is in your email." after a checkout (2026-12-17).
 *
 * The app said nothing to a buyer coming back from paying: the email with the
 * key, and the box it goes into, were named only in Settings › Plans & Billing.
 * 28 of 713 first-time buyers never used the key they had paid for.
 *
 * Pure, and the same on macOS and Windows. The card: src/components/KeyArrivalPrompt.tsx.
 */

/**
 * Away for less than this and they can hardly have paid: 810 of 816 buyers
 * took longer from opening the checkout to the payment (20 Nov to 16 Dec 2026).
 */
export const KEY_ARRIVAL_MIN_AWAY_MS = 20_000;

/**
 * Is there a key to paste from this purchase? The server keeps one key per kind
 * (natively-api lib/planChange.js, keyFamily): a plan lands on the buyer's plan
 * key, a pack on their pack key, and the first of either kind comes with a new
 * key. A Pro licence and a one-time month always bring their own. A kind the
 * server could not name counts as not saved: asking once too often is the
 * smaller mistake.
 * @param {{ product?: string | null } | null | undefined} checkout
 * @param {import('../types/savedKeyKinds').SavedKeyKinds | null} before as the checkout opened
 * @param {import('../types/savedKeyKinds').SavedKeyKinds | null} now
 */
export function keyIsComing(checkout, before, now) {
  if (!checkout) return false;
  const product = checkout.product || '';
  // Pasted in Plans & Billing since the checkout opened: the card may have waited for a meeting to end.
  if (before && now && before.mark !== now.mark) return false;
  if (/^pro_/.test(product)) return !(before && now && !before.premium && now.premium);
  if (/_once$/.test(product)) return true;
  if (/^pack_/.test(product)) return !now?.pack;
  if (/^api_/.test(product)) return !now?.plan;
  return !now?.plan && !now?.pack;
}

/** The scenes of the email's key cards (natively-api lib/emailArt.js), by product; the rest get Max's, as there. */
const KEY_CARDS = [
  [/^api_standard/, 'standard', 'Standard'], [/^api_pro/, 'pro', 'Pro'], [/^api_max/, 'max', 'Max'],
  [/^api_ultra/, 'ultra', 'Ultra'], [/^api_unlimited/, 'unlimited', 'Unlimited'],
  [/^pack_light/, 'pack-light', 'Light pack'], [/^pack_heavy/, 'pack-heavy', 'Heavy pack'],
  [/^pro_lifetime/, 'unlimited', 'Pro Lifetime'], [/^pro_year/, 'pro', 'Pro Yearly'],
];

/**
 * How the key card of this purchase looks in the email.
 * @param {string | null | undefined} product
 */
export function keyCardOf(product) {
  const [, scene, name] = KEY_CARDS.find(([re]) => re.test(product || '')) ?? [null, 'max', null];
  return { scene, name, night: scene === 'ultra' || scene === 'unlimited' };
}

const KEY_ASKED = 'natively:key-asked';

/** "I have a key" on the Trial ended card: the key card opens without a checkout. */
export function askForKey(target = window) {
  target.dispatchEvent(new Event(KEY_ASKED));
}

/**
 * @param {() => void} heard
 * @returns {() => void} stops listening
 */
export function onKeyAsked(heard, target = window) {
  target.addEventListener(KEY_ASKED, heard);
  return () => target.removeEventListener(KEY_ASKED, heard);
}

/**
 * Save what was pasted: a Natively API key, or a Pro licence (anything else),
 * the same two doors as the key box in Plans & Billing. `natively_sk_` anywhere
 * in it counts: the main process takes the key out of quotes and mail marks.
 * @param {string} pasted
 * @param {{
 *   setNativelyApiKey?: (key: string) => Promise<{ success: boolean, error?: string, proPending?: boolean }>,
 *   licenseActivate?: (key: string) => Promise<{ success: boolean, error?: string }>,
 * } | null | undefined} api
 * @returns {Promise<{ ok: boolean, proPending: boolean, error: string | null }>}
 */
export async function savePastedKey(pasted, api) {
  const key = String(pasted || '').trim();
  const no = (error) => ({ ok: false, proPending: false, error: error || null });
  if (!key) return no(null);
  try {
    const r = /natively_sk_/i.test(key) ? await api?.setNativelyApiKey?.(key) : await api?.licenseActivate?.(key);
    return r?.success ? { ok: true, proPending: !!r.proPending, error: null } : no(r?.error);
  } catch (e) {
    return no(e?.message);
  }
}
