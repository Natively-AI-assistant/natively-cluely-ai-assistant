/**
 * Centralised checkout & external URL constants.
 *
 * Change URLs here once — all files that import from this module
 * will pick up the update automatically.
 */

export const CHECKOUT_URLS = {
    /**
     * The Natively API Pro tier (monthly), the same product as `apiPro`.
     * NOT the standalone Pro licence: that is pdt_0NcM4QBwy0CDcPV9CXaNP (yearly)
     * and pdt_0NbHo6EnXlNPqNcZ14OTi (lifetime), in NativelyProSettings.tsx.
     * Nothing reads this key (2026-11-07); kept so an import cannot break.
     */
    pro: 'https://checkout.dodopayments.com/buy/pdt_0NcM6Aw0IWdspbsgUeCLA',
    /** Natively Pro licence, yearly (own AI keys); the Unlock Pro plans page */
    proYearly: 'https://checkout.dodopayments.com/buy/pdt_0NcM4QBwy0CDcPV9CXaNP',
    /** Natively Pro licence, lifetime (own AI keys) */
    proLifetime: 'https://checkout.dodopayments.com/buy/pdt_0NbHo6EnXlNPqNcZ14OTi',
    /** Natively API — Standard tier, monthly ($8) */
    apiStandard: 'https://checkout.dodopayments.com/buy/pdt_0NbFixGmD8CSeawb5qvVl',
    /** Natively API — Pro tier, monthly ($15) */
    apiPro: 'https://checkout.dodopayments.com/buy/pdt_0NcM6Aw0IWdspbsgUeCLA',
    /** Natively API — Max tier, monthly ($25) */
    apiMax: 'https://checkout.dodopayments.com/buy/pdt_0NcM7JElX4Af6LNVFS1Yf',
    /** Natively API — Ultra tier, monthly ($35) */
    apiUltra: 'https://checkout.dodopayments.com/buy/pdt_0NcM7rC2kAb69TFKsZnUU',
    // Yearly: 10x monthly, billed once a year. The allowance still refills monthly.
    /** Natively API — Standard tier, yearly ($80). No Natively Pro. */
    apiStandardYearly: 'https://checkout.dodopayments.com/buy/pdt_0NrMWrUcsLyeGzOKbTBvg',
    /** Natively API — Pro tier, yearly ($150) */
    apiProYearly: 'https://checkout.dodopayments.com/buy/pdt_0NrMWybuENVytnwJcQqPi',
    /** Natively API — Max tier, yearly ($250) */
    apiMaxYearly: 'https://checkout.dodopayments.com/buy/pdt_0NrMWz1alVbZKPXvGjxz2',
    /** Natively API — Ultra tier, yearly ($350) */
    apiUltraYearly: 'https://checkout.dodopayments.com/buy/pdt_0NrMWzLKdFcSU6HozUl55',
    // Unlimited (2026-12-04): fair use 80 meeting hours a month, 8 in any 24 h.
    /** Natively API — Unlimited tier, monthly ($45) */
    apiUnlimited: 'https://checkout.dodopayments.com/buy/pdt_0NtIl4rC1vZobRVHwTyl2',
    /** Natively API — Unlimited tier, yearly ($450) */
    apiUnlimitedYearly: 'https://checkout.dodopayments.com/buy/pdt_0NtIl4uSV1Y2lelM73ie2',
    // Pro packs: one-time. Natively Pro + the API until the hours or the days
    // run out, whichever comes first. Another pack adds hours. Never renews.
    /** Light pack — $5, 2 hours of meetings within 2 days */
    packLight: 'https://checkout.dodopayments.com/buy/pdt_0NrMWztmLVYzyt4L9SQJd',
    /** Heavy pack — $10, 5 hours of meetings within 5 days */
    packHeavy: 'https://checkout.dodopayments.com/buy/pdt_0NrMX0EGK6xaJYhsWRIla',
    // One-time (2026-12-16): the monthly tier paid once for 30 days, and Pro
    // Yearly paid once for a year. Never renew. Shown only to buyers who look
    // like they are in mainland China (src/lib/wechatCheckout.mjs), because
    // Dodo offers WeChat Pay and Alipay for one-time payments only.
    /** Natively API Standard, 1 month one-time ($8) */
    apiStandardOnce: 'https://checkout.dodopayments.com/buy/pdt_0NuAq09jluspVCetnRaVf',
    /** Natively API Pro, 1 month one-time ($15) */
    apiProOnce: 'https://checkout.dodopayments.com/buy/pdt_0NuAq7KBY4h3FcuSoCZAn',
    /** Natively API Max, 1 month one-time ($25) */
    apiMaxOnce: 'https://checkout.dodopayments.com/buy/pdt_0NuAq7MhxcJpiKte0hDfa',
    /** Natively API Ultra, 1 month one-time ($35) */
    apiUltraOnce: 'https://checkout.dodopayments.com/buy/pdt_0NuAq7PWRLOFBXuPoeDhg',
    /** Natively API Unlimited, 1 month one-time ($45) */
    apiUnlimitedOnce: 'https://checkout.dodopayments.com/buy/pdt_0NuAq7SIiS6ZiIzVDKRCX',
    /** Natively Pro (own keys), 1 year one-time (same price as Pro Yearly) */
    proYearOnce: 'https://checkout.dodopayments.com/buy/pdt_0NuAq7WeQ23g6fQiZrndo',
} as const;

/** The one-time month for each monthly API tier (WeChat Pay / Alipay buyers). */
export const ONE_TIME_URLS: Readonly<Record<string, string>> = {
    standard: CHECKOUT_URLS.apiStandardOnce,
    pro: CHECKOUT_URLS.apiProOnce,
    max: CHECKOUT_URLS.apiMaxOnce,
    ultra: CHECKOUT_URLS.apiUltraOnce,
    unlimited: CHECKOUT_URLS.apiUnlimitedOnce,
};

/** The website's pricing page, every plan side by side. */
export const PRICING_PAGE_URL = 'https://heynatively.com/pricing';
