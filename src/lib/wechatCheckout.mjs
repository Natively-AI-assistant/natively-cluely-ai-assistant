/**
 * WeChat Pay / Alipay checkout (2026-12-16).
 *
 * Dodo offers WeChat Pay and Alipay for ONE-TIME payments only. A buyer in
 * mainland China without an international card opens a monthly checkout and
 * finds nothing they can pay with (29 of 66 Chinese buyers never paid). So for
 * a buyer who looks like they are in mainland China, each monthly plan also
 * offers a one-time month (and Pro Yearly a one-time year), next to the normal
 * subscription, never instead of it: card payers there keep auto-renew.
 *
 * Who counts: the computer's time zone is a mainland China zone, OR one of the
 * system languages is Simplified Chinese. Both are read the same way on macOS
 * and Windows (Intl and navigator.languages), and a VPN changes neither, which
 * matters: about 4 in 10 Chinese buyers we could trace reached us through a
 * VPN in Japan, Singapore, Hong Kong, Taiwan or Australia. A wrong guess costs
 * nothing: that buyer sees one more link.
 *
 * Third signal (Evin, 2026-12-16): the internet address is in China
 * (src/lib/ipCountry.mjs, asked only when the first two say no). It only adds
 * the link; the override 'off' still wins.
 *
 * Pure apart from detectWeChatBuyer() and resolveWeChatBuyer(), which read
 * the environment.
 */

/** Mainland China IANA zones, current and legacy aliases. */
export const MAINLAND_CHINA_TIME_ZONES = Object.freeze([
  'Asia/Shanghai', 'Asia/Urumqi', 'Asia/Chongqing', 'Asia/Chungking', 'Asia/Harbin', 'Asia/Kashgar', 'PRC',
]);

/** zh, zh-CN, zh-Hans, zh-Hans-CN; not zh-TW, zh-HK or zh-Hant. */
const SIMPLIFIED_CHINESE = /^zh(-hans)?(-cn)?$/i;

/**
 * @param {{ timeZone?: string | null, languages?: ReadonlyArray<string> | null, override?: string | null, ipCountry?: string | null }} env
 * @returns {boolean}
 */
export function looksLikeMainlandChina({ timeZone = null, languages = null, override = null, ipCountry = null } = {}) {
  if (override === 'on') return true;
  if (override === 'off') return false;
  if (ipCountry === 'CN') return true;
  if (typeof timeZone === 'string' && MAINLAND_CHINA_TIME_ZONES.includes(timeZone)) return true;
  if (Array.isArray(languages)) {
    for (const lang of languages) {
      if (typeof lang === 'string' && SIMPLIFIED_CHINESE.test(lang.trim().replace(/_/g, '-'))) return true;
    }
  }
  return false;
}

/** localStorage key that forces the links on or off ('on' | 'off'), for support and testing. */
export const WECHAT_OVERRIDE_KEY = 'natively.wechatCheckout';

/** Reads this computer's time zone and languages. Never throws. */
export function detectWeChatBuyer() {
  let timeZone = null;
  let languages = null;
  let override = null;
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { /* no Intl zone */ }
  try {
    if (typeof navigator !== 'undefined') {
      languages = Array.isArray(navigator.languages) && navigator.languages.length
        ? [...navigator.languages]
        : (navigator.language ? [navigator.language] : null);
    }
  } catch { /* no navigator */ }
  override = readWeChatOverride();
  return looksLikeMainlandChina({ timeZone, languages, override });
}

/** The stored 'on' / 'off' override, or null. Never throws. */
export function readWeChatOverride() {
  try { return typeof localStorage !== 'undefined' ? localStorage.getItem(WECHAT_OVERRIDE_KEY) : null; } catch { return null; }
}

/**
 * The full answer: time zone and language first; only when they say no (and
 * the override is not 'off') is the internet address asked. getIpCountry
 * resolves to a two-letter country or null and may reject; a failure is a no.
 * @param {() => Promise<string | null | undefined> | string | null | undefined} getIpCountry
 * @returns {Promise<boolean>}
 */
export async function resolveWeChatBuyer(getIpCountry) {
  if (detectWeChatBuyer()) return true;
  if (readWeChatOverride() === 'off') return false;
  try {
    const ipCountry = typeof getIpCountry === 'function' ? await getIpCountry() : null;
    return looksLikeMainlandChina({ ipCountry: ipCountry ?? null });
  } catch {
    return false;
  }
}

/** The words under a plan's button. One place, so every surface says the same. */
export function oneTimeLinkLabel(span) {
  return span === 'year'
    ? 'Pay once with WeChat Pay or Alipay: 1 year, no auto-renew'
    : 'Pay once with WeChat Pay or Alipay: 30 days, no auto-renew';
}
