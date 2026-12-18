/**
 * "Did the payment fail?" after a checkout opened from Russia, Belarus or
 * Ukraine (2026-12-17).
 *
 * Dodo does not take any of them as a billing country, so a buyer there is
 * stopped at checkout's first step with no explanation. When one of them
 * opens a checkout and comes back to Natively, one popup asks whether the
 * payment failed and gives the support address. Nothing is added beside the
 * plans.
 *
 * Who, and what it says:
 *   - The internet address is in one of the three (src/lib/ipCountry.mjs, asked
 *     afresh as the checkout opens): asked, and the country is named.
 *   - Only the computer's clock says so (a VPN, or no address known): asked,
 *     and no country is named. Moscow time is also set in Belarus and Ukraine,
 *     and a clock stays behind when its owner moves.
 *   - The language is NEVER read for this: Russian is spoken in Kazakhstan,
 *     Georgia and many other places where payment works.
 *
 * Some buyers there do pay, so it is a question with an easy way out, never
 * asked again after "No, it worked", and no buy button changes.
 *
 * The same on macOS and Windows. Pure apart from the two functions that read
 * the environment.
 */

/** Every RU zone in the IANA zone.tab, plus the old alias. */
export const RUSSIA_TIME_ZONES = Object.freeze([
  'Europe/Kaliningrad', 'Europe/Moscow', 'Europe/Kirov', 'Europe/Volgograd', 'Europe/Astrakhan', 'Europe/Saratov',
  'Europe/Ulyanovsk', 'Europe/Samara', 'Asia/Yekaterinburg', 'Asia/Omsk', 'Asia/Novosibirsk', 'Asia/Barnaul',
  'Asia/Tomsk', 'Asia/Novokuznetsk', 'Asia/Krasnoyarsk', 'Asia/Irkutsk', 'Asia/Chita', 'Asia/Yakutsk',
  'Asia/Khandyga', 'Asia/Vladivostok', 'Asia/Ust-Nera', 'Asia/Magadan', 'Asia/Sakhalin', 'Asia/Srednekolymsk',
  'Asia/Kamchatka', 'Asia/Anadyr', 'W-SU',
]);
export const BELARUS_TIME_ZONES = Object.freeze(['Europe/Minsk']);
/** Crimea (Europe/Simferopol) is in none of these lists on purpose: it is a separately sanctioned region. */
export const UKRAINE_TIME_ZONES = Object.freeze(['Europe/Kyiv', 'Europe/Kiev', 'Europe/Uzhgorod', 'Europe/Zaporozhye']);

/**
 * The countries this can ask about. /geo says which of them are still not
 * accepted (the website's functions/geo.js, noCheckout); this whole list is
 * used when it does not answer.
 */
export const BLOCKED_COUNTRIES = Object.freeze(['RU', 'BY', 'UA']);

/**
 * Windows has one clock setting for Kyiv, Helsinki, Riga, Sofia, Tallinn and
 * Vilnius ("FLE Standard Time"), and it reads as Europe/Kiev when the Windows
 * region is none of theirs (CLDR windowsZones.xml). So a Kyiv clock with an
 * address in one of these is someone there, where payment works.
 */
export const KYIV_CLOCK_ELSEWHERE = Object.freeze(['FI', 'AX', 'EE', 'LV', 'LT', 'BG']);

/** localStorage key: 'off' after "No, it worked"; 'RU', 'BY' or 'UA' forces that country (support and testing). */
export const CHECKOUT_REGION_OVERRIDE_KEY = 'natively.checkoutRegion';

/** The inbox customers already write to. */
export const CHECKOUT_HELP_EMAIL = 'support@heynatively.com';

/** Away for less than this is a look back at the plans, not a checkout that failed. */
export const MIN_AWAY_MS = 8000;

/**
 * @typedef {{ country: 'RU' | 'BY' | 'UA', sure: boolean }} BlockedCheckout
 *   `sure`: the internet address is there, so the country may be named.
 */

const clockCountry = (timeZone) => (
  RUSSIA_TIME_ZONES.includes(timeZone) ? 'RU'
    : BELARUS_TIME_ZONES.includes(timeZone) ? 'BY'
      : UKRAINE_TIME_ZONES.includes(timeZone) ? 'UA' : null
);

/**
 * @param {{ timeZone?: string | null, ipCountry?: string | null, noCheckout?: ReadonlyArray<string> | null, override?: string | null }} env
 * @returns {BlockedCheckout | null}
 */
export function blockedCheckout({ timeZone = null, ipCountry = null, noCheckout = null, override = null } = {}) {
  if (override === 'off') return null;
  if (BLOCKED_COUNTRIES.includes(override)) return { country: override, sure: true };
  const blocked = noCheckout ? BLOCKED_COUNTRIES.filter((c) => noCheckout.includes(c)) : BLOCKED_COUNTRIES;
  if (blocked.includes(ipCountry)) return { country: ipCountry, sure: true };
  // In one of the three, but accepted by now: the clock has nothing to add.
  if (BLOCKED_COUNTRIES.includes(ipCountry)) return null;
  const clock = clockCountry(timeZone);
  if (!clock || !blocked.includes(clock)) return null;
  if (clock === 'UA' && KYIV_CLOCK_ELSEWHERE.includes(ipCountry)) return null;
  return { country: clock, sure: false };
}

/**
 * This computer's answer for one /geo answer (null when there was none).
 * @param {{ country: string | null, noCheckout: ReadonlyArray<string> | null } | null | undefined} geo
 * @returns {BlockedCheckout | null}
 */
export function blockedCheckoutHere(geo) {
  let timeZone = null;
  let override = null;
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { /* no Intl zone */ }
  try { override = typeof localStorage !== 'undefined' ? localStorage.getItem(CHECKOUT_REGION_OVERRIDE_KEY) : null; } catch { /* blocked storage */ }
  return blockedCheckout({ timeZone, ipCountry: geo?.country ?? null, noCheckout: geo?.noCheckout ?? null, override });
}

/**
 * Left for the checkout, then came back: the moment to ask. Feed it what
 * happens to the window; it calls `show` at most once for each checkout opened.
 *
 * `askGeo` runs as the checkout opens, so the answer is there when they return,
 * and again on the return if it gave none (null). `canShow` false (a meeting is
 * running, another card is up) keeps the question for a later return.
 *
 * @template G, S
 * @param {{
 *   askGeo: () => Promise<G | null>,
 *   decide: (geo: G | null) => S | null | Promise<S | null>,
 *   show: (what: S) => void,
 *   canShow?: () => boolean,
 *   minAwayMs?: number,
 *   now?: () => number,
 * }} deps
 */
export function createCheckoutReturn({ askGeo, decide, show, canShow = () => true, minAwayMs = MIN_AWAY_MS, now = Date.now }) {
  const ask = () => Promise.resolve().then(askGeo).catch(() => null);
  let trip = null; // { geo } for the last checkout opened, until it has been asked about
  let leftAt = null;
  return {
    /** A checkout opened. `alreadyAway`: the browser took the focus before this was heard. */
    opened(alreadyAway = false) {
      trip = { geo: ask() };
      leftAt = alreadyAway ? now() : null;
    },
    left() {
      if (trip && leftAt === null) leftAt = now();
    },
    async returned() {
      if (!trip || leftAt === null) return;
      const away = now() - leftAt;
      leftAt = null;
      if (away < minAwayMs) return;
      const asking = trip;
      const from = await decide((await asking.geo) ?? (await ask()));
      // Another checkout, or another return, got here first.
      if (trip !== asking) return;
      if (from && !canShow()) return;
      trip = null;
      if (from) show(from);
    },
  };
}

/**
 * Russia and Belarus: Russian when the app is in Russian or the computer lists
 * Russian or Belarusian, else English. Ukraine: Ukrainian when the computer
 * lists it, Russian only when the app itself is in Russian, else English.
 * @param {string | null | undefined} uiLang
 * @param {ReadonlyArray<string> | null | undefined} languages
 * @param {'RU' | 'BY' | 'UA'} country
 * @returns {'ru' | 'uk' | 'en'}
 */
export function checkoutHelpLang(uiLang, languages, country) {
  const list = Array.isArray(languages) ? languages : [];
  const is = (re) => (l) => typeof l === 'string' && re.test(l.trim());
  const russian = is(/^(ru|be)([-_]|$)/i);
  if (country === 'UA') {
    if (list.some(is(/^uk([-_]|$)/i))) return 'uk';
    return russian(uiLang) ? 'ru' : 'en';
  }
  return russian(uiLang) || list.some(russian) ? 'ru' : 'en';
}

const REASON = {
  en: { RU: "you're paying from Russia", BY: "you're paying from Belarus", UA: "you're paying from Ukraine", unsure: "of the country you're paying from" },
  ru: { RU: 'в том, что вы платите из России', BY: 'в том, что вы платите из Беларуси', UA: 'в том, что вы платите из Украины', unsure: 'в стране, из которой вы платите' },
  uk: { RU: 'в тому, що ви платите з Росії', BY: 'в тому, що ви платите з Білорусі', UA: 'в тому, що ви платите з України', unsure: 'в країні, з якої ви платите' },
};

/**
 * The popup's words. "Paying from", not "you are from": only where the
 * computer is can be told, and the country is named only when the internet
 * address says it.
 * @param {'ru' | 'uk' | 'en'} lang
 * @param {BlockedCheckout} from
 */
export function checkoutHelpWords(lang, { country, sure }) {
  const reason = REASON[lang][sure ? country : 'unsure'];
  if (lang === 'uk') {
    return {
      title: 'Оплата не пройшла?',
      body: `Можливо, причина ${reason}. Щоб купити ліцензію, напишіть безпосередньо в підтримку.`,
      email: 'Написати в підтримку',
      copy: 'Скопіювати адресу',
      copied: 'Адресу скопійовано',
      worked: 'Ні, все пройшло',
      close: 'Закрити',
      subject: 'Хочу купити Natively',
    };
  }
  if (lang === 'ru') {
    return {
      title: 'Оплата не прошла?',
      body: `Возможно, причина ${reason}. Чтобы купить лицензию, напишите напрямую в поддержку.`,
      email: 'Написать в поддержку',
      copy: 'Скопировать адрес',
      copied: 'Адрес скопирован',
      worked: 'Нет, всё прошло',
      close: 'Закрыть',
      subject: 'Хочу купить Natively',
    };
  }
  return {
    title: 'Did the payment fail?',
    body: `It may be because ${reason}. You can contact support directly to purchase.`,
    email: 'Email support',
    copy: 'Copy address',
    copied: 'Address copied',
    worked: 'No, it worked',
    close: 'Close',
    subject: 'I want to buy Natively',
  };
}
