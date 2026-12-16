// 2026-12-16. The country of this computer's internet address, as Cloudflare
// sees it, for one thing only: offering the one-time WeChat Pay / Alipay plans
// (src/lib/wechatCheckout.mjs) to someone in mainland China whose time zone and
// language do not say so.
//
// heynatively.com/geo (the website's functions/geo.js) answers
// {"country":"CN"} from Cloudflare's own lookup: nothing is stored there and
// nothing is sent but the request itself. Runs in the main process (the
// renderer's content security policy does not allow heynatively.com), once a
// session: a country found is kept until the app quits; a failure is not
// kept, so the next look at the plans tries again.
//
// A VPN changes the answer (about 4 in 10 Chinese buyers we could trace came
// through Japan, Singapore, Hong Kong, Taiwan or Australia), so this only ever
// ADDS the one-time link; it never hides it. No platform branches: the same
// fetch on macOS and Windows.

export const IP_COUNTRY_URL = 'https://heynatively.com/geo';
export const IP_COUNTRY_TIMEOUT_MS = 2500;

const COUNTRY = /^[A-Z]{2}$/;

/** The two-letter country in a /geo answer, or null for anything else. */
export function parseIpCountry(body) {
  const c = body && typeof body === 'object' ? body.country : null;
  return typeof c === 'string' && COUNTRY.test(c) ? c : null;
}

/**
 * A lookup that asks once and remembers the country it got. Never throws:
 * offline, slow, a bad answer or a missing fetch all give null.
 */
export function createIpCountryLookup({ fetchImpl, url = IP_COUNTRY_URL, timeoutMs = IP_COUNTRY_TIMEOUT_MS } = {}) {
  let known = null;
  let inFlight = null;

  async function ask() {
    const f = fetchImpl ?? globalThis.fetch;
    if (typeof f !== 'function') return null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await f(url, { signal: ctrl?.signal, headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res || !res.ok) return null;
      return parseIpCountry(await res.json());
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return async function lookup() {
    if (known) return known;
    if (!inFlight) {
      inFlight = ask().then((c) => {
        if (c) known = c;
        return c;
      }).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };
}
