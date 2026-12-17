// 2026-12-16. The country of this computer's internet address, as Cloudflare
// sees it, for two things only: offering the one-time WeChat Pay / Alipay plans
// (src/lib/wechatCheckout.mjs) to someone in mainland China whose time zone and
// language do not say so, and (2026-12-17) asking a buyer in Russia, Belarus
// or Ukraine whether the payment failed (src/lib/checkoutRegion.mjs).
//
// heynatively.com/geo (the website's functions/geo.js) answers
// {"country":"CN"} from Cloudflare's own lookup: nothing is stored there and
// nothing is sent but the request itself. Runs in the main process (the
// renderer's content security policy does not allow heynatively.com). For the
// plans it is asked once a session: a country found is kept until the app
// quits; a failure is not kept, so the next look at the plans tries again. For
// a checkout it is asked afresh each time.
//
// A VPN changes the answer (about 4 in 10 Chinese buyers we could trace came
// through Japan, Singapore, Hong Kong, Taiwan or Australia), so this only ever
// ADDS the link or the question; it never hides a plan. No platform branches:
// the same fetch on macOS and Windows.

export const IP_COUNTRY_URL = 'https://heynatively.com/geo';
export const IP_COUNTRY_TIMEOUT_MS = 2500;

const COUNTRY = /^[A-Z]{2}$/;

/** The two-letter country in a /geo answer, or null for anything else. XX is Cloudflare's "not known". */
export function parseIpCountry(body) {
  const c = body && typeof body === 'object' ? body.country : null;
  return typeof c === 'string' && COUNTRY.test(c) && c !== 'XX' ? c : null;
}

/**
 * A whole /geo answer, or null when it is not one: the country, and the
 * countries the payment provider does not accept. That list comes from the
 * server so an installed copy stops asking once a country is accepted; null
 * when the answer carries none.
 *
 * @returns {{ country: string | null, noCheckout: string[] | null } | null}
 */
export function parseGeo(body) {
  if (!body || typeof body !== 'object' || !('country' in body)) return null;
  const list = body.noCheckout;
  return {
    country: parseIpCountry(body),
    noCheckout: Array.isArray(list) ? list.filter((c) => typeof c === 'string' && COUNTRY.test(c)) : null,
  };
}

/** One /geo request, read by `parse`. Never throws: offline, slow, a bad answer or a missing fetch all give null. */
async function askGeo(parse, { fetchImpl, url = IP_COUNTRY_URL, timeoutMs = IP_COUNTRY_TIMEOUT_MS } = {}) {
  const f = fetchImpl ?? globalThis.fetch;
  if (typeof f !== 'function') return null;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await f(url, { signal: ctrl?.signal, headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (!res || !res.ok) return null;
    return parse(await res.json());
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Where this computer is right now. Never a remembered answer: a VPN may have gone on or off since. */
export const fetchCheckoutGeo = (opts) => askGeo(parseGeo, opts);

/**
 * A lookup that asks once and remembers the country it got. Never throws:
 * offline, slow, a bad answer or a missing fetch all give null.
 */
export function createIpCountryLookup(opts = {}) {
  let known = null;
  let inFlight = null;

  return async function lookup() {
    if (known) return known;
    if (!inFlight) {
      inFlight = askGeo(parseIpCountry, opts).then((c) => {
        if (c) known = c;
        return c;
      }).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };
}
