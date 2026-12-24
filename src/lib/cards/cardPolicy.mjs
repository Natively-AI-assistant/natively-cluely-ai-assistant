// src/lib/cards/cardPolicy.mjs
//
// Every rule for when an onboarding or promotional card may show, as pure
// functions over a plain ledger object (toaster policy,
// docs/superpowers/specs/2026-09-26-toaster-policy-design.md §2–§4, §8).
//
// The ledger lives in the main process (electron/services/cards/CardLedger.ts)
// and the launcher's scheduler reads it; both apply these functions, so the
// rules cannot drift between them. No platform branches, no I/O.

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Onboarding cards may show from day 1 and do not spend the promo budget.
 * Promotional cards share the budget; lower priority numbers win.
 * Survey cards ask, they do not sell: they neither spend nor wait for the promo
 * budget, day one or the onboarding gap. Each keeps its own spacing (`gapMs`
 * after every showing) and stops after `maxShows`.
 * Sale cards are dated: they wait only for their own "Not now".
 */
export const CARDS = Object.freeze({
  plans: Object.freeze({ cls: 'onboarding', priority: null }),
  browser_extension: Object.freeze({ cls: 'onboarding', priority: null, followUpAfterActedMs: 7 * DAY_MS }),
  trial_promo: Object.freeze({ cls: 'onboarding', priority: null }),
  natively_api_new: Object.freeze({ cls: 'onboarding', priority: null }),
  // The full setup & demo film (src/components/onboarding/DemoVideoToaster.tsx).
  demo_video: Object.freeze({ cls: 'onboarding', priority: null }),
  // The holiday sale (2026-12-24, src/lib/holidaySale.mjs). It lasts days, so it is
  // shown as soon as the app allows (Evin): no day one, no promo budget, no gap after a
  // server notice. Its showing does spend the budget, so no other promo follows it for
  // 72 hours. Two ids: "Not now" at Christmas (a 7-day wait) or a checkout opened then
  // and not paid must not use up the New Year one.
  xmas_sale: Object.freeze({ cls: 'sale', priority: null }),
  newyear_sale: Object.freeze({ cls: 'sale', priority: null }),
  max_ultra: Object.freeze({ cls: 'promo', priority: 1, actedRetiresUntilCycleEnd: true }),
  natively_api_existing: Object.freeze({ cls: 'promo', priority: 2 }),
  profile_ad: Object.freeze({ cls: 'promo', priority: 3 }),
  jd_ad: Object.freeze({ cls: 'promo', priority: 4 }),
  review_prompt: Object.freeze({ cls: 'promo', priority: 5 }),
  support: Object.freeze({ cls: 'promo', priority: 6 }),
  // "What's stopping you?" after a checkout that was not paid (2026-12-04,
  // src/lib/cards/purchaseReason.mjs): once per 14 days, 3 times at most.
  purchase_reason: Object.freeze({ cls: 'survey', priority: null, gapMs: 14 * DAY_MS, maxShows: 3 }),
  // "Where did you find us?" in an install's first days (2026-12-06,
  // src/lib/cards/foundUs.mjs): 2 days after "Not now", 2 times at most.
  found_us: Object.freeze({ cls: 'survey', priority: null, gapMs: 2 * DAY_MS, maxShows: 2 }),
  // The Auto Answer offer after a purchase (paid) or the own-keys choice (free)
  // (2026-12-13, electron/services/autoAnswerOffer.ts). Answers something the
  // user just did, so it waits for neither day one nor the promo budget: 3 days
  // after "Not now", 3 times at most. Two ids, so retiring one keeps the other.
  auto_answer_paid: Object.freeze({ cls: 'survey', priority: null, gapMs: 3 * DAY_MS, maxShows: 3 }),
  auto_answer_free: Object.freeze({ cls: 'survey', priority: null, gapMs: 3 * DAY_MS, maxShows: 3 }),
  // A message from the server (2026-12-20, src/lib/notices/). Skips the promo budget and
  // day one; keeps the single slot, the card spacing and the no-meeting rule (the
  // scheduler's); is separated from promo cards by SERVER_PROMO_SEPARATION_MS both ways.
  // Per-campaign limits (max shows, gaps, retirement) are the notice client's, per device,
  // so later / never / acted change nothing here.
  server_notice: Object.freeze({ cls: 'server', priority: null }),
});

export const OUTCOMES = Object.freeze(['shown', 'acted', 'later', 'never', 'interrupted']);

/**
 * Wait after the 1st and 2nd "not now". A card shows at most three times, so
 * the 3rd "not now" retires it (the user's chosen rule: "each promo shows at
 * most 3 times ever").
 */
export const STRIKE_GAPS_MS = Object.freeze([7 * DAY_MS, 21 * DAY_MS]);
export const MAX_STRIKES = 3;

/** At most one promotional card per rolling 72 hours. */
export const PROMO_BUDGET_MS = 3 * DAY_MS;

/** No promotional card in the first 24 hours after the first launch. */
export const DAY_ONE_MS = DAY_MS;

/**
 * Onboarding cards come at least 24 hours apart, across launches (2026-11-09):
 * a restart must not bring the next one straight after the last.
 */
export const ONBOARDING_GAP_MS = DAY_MS;

/** A server notice and a promotional card never show within 24 hours of each other. */
export const SERVER_PROMO_SEPARATION_MS = DAY_MS;

const DEFAULT_ENTRY = Object.freeze({
  shows: 0,
  strikes: 0,
  nextEligibleAt: null,
  retired: false,
  retiredReason: null,
  retiredUntil: null,
  lastShownAt: null,
  followUpPending: false,
});

/** @returns {import('./cardPolicy.d.mts').Ledger} */
export function emptyLedger(now) {
  return { version: 1, firstLaunchAt: now, launchCount: 0, lastPromoShownAt: null, lastServerNoticeShownAt: null, imported: {}, cards: {} };
}

/** A card's record, with defaults for a card never seen. */
export function entryOf(ledger, id) {
  return { ...DEFAULT_ENTRY, ...(ledger?.cards?.[id] ?? {}) };
}

function assertCard(id) {
  if (!Object.prototype.hasOwnProperty.call(CARDS, id)) throw new Error(`unknown card: ${id}`);
}

function withEntry(ledger, id, entry) {
  return { ...ledger, cards: { ...ledger.cards, [id]: entry } };
}

/**
 * Apply what happened to a card. Returns a NEW ledger; the input is untouched.
 *
 * - shown: counts the showing; a promotional or sale card also spends the budget; a
 *   survey waits `gapMs` for the next and retires at `maxShows`.
 * - acted: retires the card, except the browser extension (one follow-up
 *   after 7 days) and Max/Ultra (retired until `meta.until`, the cycle end).
 * - later: a strike; wait 7 days, then 21; the 3rd strike retires. A "later"
 *   on the extension's follow-up retires it. A survey's strike never shortens
 *   its own gap.
 * - never: retires at once.
 * - interrupted (app quit or crashed while open): nothing changes.
 * - server notice: only `shown` changes anything (counts, and stamps
 *   lastServerNoticeShownAt for the 24 h separation from promo cards).
 */
export function applyOutcome(ledger, id, outcome, now, meta = {}) {
  assertCard(id);
  if (!OUTCOMES.includes(outcome)) throw new Error(`unknown outcome: ${outcome}`);
  const card = CARDS[id];
  const e = entryOf(ledger, id);

  // A server notice's own limits live in the notice client: only a showing is recorded.
  if (card.cls === 'server') {
    if (outcome !== 'shown') return ledger;
    return { ...withEntry(ledger, id, { ...e, shows: e.shows + 1, lastShownAt: now }), lastServerNoticeShownAt: now };
  }

  switch (outcome) {
    case 'interrupted':
      return ledger;

    case 'shown': {
      if (card.cls === 'survey') {
        const shows = e.shows + 1;
        const entry = { ...e, shows, lastShownAt: now, nextEligibleAt: now + card.gapMs };
        return withEntry(ledger, id, shows >= card.maxShows ? { ...entry, retired: true, retiredReason: 'shows' } : entry);
      }
      const next = withEntry(ledger, id, { ...e, shows: e.shows + 1, lastShownAt: now });
      return card.cls === 'promo' || card.cls === 'sale' ? { ...next, lastPromoShownAt: now } : next;
    }

    case 'never':
      return withEntry(ledger, id, { ...e, retired: true, retiredReason: 'never' });

    case 'acted': {
      if (card.followUpAfterActedMs && !e.followUpPending) {
        return withEntry(ledger, id, { ...e, followUpPending: true, nextEligibleAt: now + card.followUpAfterActedMs });
      }
      if (card.actedRetiresUntilCycleEnd && typeof meta.until === 'number') {
        return withEntry(ledger, id, { ...e, retiredUntil: meta.until });
      }
      return withEntry(ledger, id, { ...e, retired: true, retiredReason: 'acted', followUpPending: false });
    }

    case 'later': {
      if (e.followUpPending) {
        return withEntry(ledger, id, { ...e, retired: true, retiredReason: 'acted', followUpPending: false });
      }
      const strikes = e.strikes + 1;
      if (card.cls === 'survey') {
        const wait = now + card.gapMs;
        return withEntry(ledger, id, { ...e, strikes, nextEligibleAt: isNum(e.nextEligibleAt) ? Math.max(e.nextEligibleAt, wait) : wait });
      }
      if (strikes >= MAX_STRIKES) {
        return withEntry(ledger, id, { ...e, strikes, retired: true, retiredReason: 'strikes' });
      }
      return withEntry(ledger, id, { ...e, strikes, nextEligibleAt: now + STRIKE_GAPS_MS[strikes - 1] });
    }

    default:
      return ledger;
  }
}

/**
 * Give a retired card a clean slate: un-retire it, clear its strikes and waiting
 * period. Its show count and last-shown time are kept, so promotional spacing
 * still applies. For campaigns that deliberately bring a card back (the 2026-09-29
 * free-trial reset); never for a user's own "never ask again" on an ordinary card.
 * Returns a NEW ledger; the input is untouched.
 */
export function reopenCard(ledger, id) {
  assertCard(id);
  return withEntry(ledger, id, {
    ...entryOf(ledger, id),
    strikes: 0,
    nextEligibleAt: null,
    retired: false,
    retiredReason: null,
    retiredUntil: null,
    followUpPending: false,
  });
}

/** Not retired, not retired-until-later, and past any waiting period. */
export function isCardAvailable(ledger, id, now) {
  const e = entryOf(ledger, id);
  if (e.retired) return false;
  if (typeof e.retiredUntil === 'number' && now < e.retiredUntil) return false;
  if (typeof e.nextEligibleAt === 'number' && now < e.nextEligibleAt) return false;
  return true;
}

/**
 * One promotional card per rolling 72 hours. A clock set backwards (now
 * before the last showing) only delays: the budget reopens 72 hours after the
 * stored time.
 */
export function promoBudgetOpen(ledger, now) {
  const last = ledger?.lastPromoShownAt;
  if (typeof last !== 'number') return true;
  return now >= last + PROMO_BUDGET_MS;
}

/** When an onboarding-class card last showed (ms), or null when none has. */
export function lastOnboardingShownAt(ledger) {
  let last = null;
  for (const [id, card] of Object.entries(CARDS)) {
    if (card.cls !== 'onboarding') continue;
    const t = ledger?.cards?.[id]?.lastShownAt;
    if (isNum(t) && (last === null || t > last)) last = t;
  }
  return last;
}

/** True once 24 hours have passed since the first launch. */
export function dayOneOver(ledger, now) {
  return now >= ledger.firstLaunchAt + DAY_ONE_MS;
}

/**
 * Milliseconds until the ledger allows this card (0 = now), or null when it
 * never will (retired, or not a card). Promotional cards also wait for day one
 * and the promo budget; onboarding cards for 24 hours after the last onboarding
 * card; survey and sale cards only for their own wait. Promotional cards also wait 24
 * hours after a server notice; a server notice waits only 24 hours after a
 * promotional card. The scheduler turns this into its next deadline and adds the
 * per-launch cap, which the ledger cannot know.
 */
export function msUntilCardAllowed(ledger, id, now) {
  if (!Object.prototype.hasOwnProperty.call(CARDS, id)) return null;
  const e = entryOf(ledger, id);
  if (e.retired) return null;
  let at = now;
  if (isNum(e.nextEligibleAt)) at = Math.max(at, e.nextEligibleAt);
  if (isNum(e.retiredUntil)) at = Math.max(at, e.retiredUntil);
  if (CARDS[id].cls === 'promo') {
    at = Math.max(at, ledger.firstLaunchAt + DAY_ONE_MS);
    if (isNum(ledger.lastPromoShownAt)) at = Math.max(at, ledger.lastPromoShownAt + PROMO_BUDGET_MS);
    at = Math.max(at, serverSeparationEndsAt(ledger) ?? at);
  } else if (CARDS[id].cls === 'server') {
    // Not day one, not the 72 h budget: only the 24 h after a promo card.
    if (isNum(ledger.lastPromoShownAt)) at = Math.max(at, ledger.lastPromoShownAt + SERVER_PROMO_SEPARATION_MS);
  } else if (CARDS[id].cls === 'onboarding') {
    const lastOnboarding = lastOnboardingShownAt(ledger);
    if (lastOnboarding !== null) at = Math.max(at, lastOnboarding + ONBOARDING_GAP_MS);
  }
  return at - now;
}

/** When promo cards may show again after a server notice (ms), or null when none has shown. */
function serverSeparationEndsAt(ledger) {
  const t = ledger?.lastServerNoticeShownAt;
  return isNum(t) ? t + SERVER_PROMO_SEPARATION_MS : null;
}

/**
 * The promotional card to show now, or null: past day one, budget open, 24 hours
 * clear of the last server notice, and
 * the highest-priority available card among the eligible candidates.
 */
export function pickPromotional(candidateIds, ledger, now) {
  if (!dayOneOver(ledger, now) || !promoBudgetOpen(ledger, now)) return null;
  const clearAt = serverSeparationEndsAt(ledger);
  if (clearAt !== null && now < clearAt) return null;
  const promos = candidateIds
    .filter((id) => CARDS[id]?.cls === 'promo' && isCardAvailable(ledger, id, now))
    .sort((a, b) => CARDS[a].priority - CARDS[b].priority);
  return promos[0] ?? null;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const AD_CAMPAIGN_CARDS = Object.freeze({
  natively_api: ['natively_api_new', 'natively_api_existing'],
  profile: ['profile_ad'],
  jd: ['jd_ad'],
  max_ultra_upgrade: ['max_ultra'],
});

/**
 * Seed the ledger from what users already did before it existed, so nobody is
 * asked again. Never overwrites a card the ledger already knows (any show or
 * strike, or retired); ignores fields of the wrong type.
 *
 * legacy: { firstSeenAt?, startupCount?, reviewed?, reviewNever?, donated?,
 *           donationShows?, donationLastShownAt?, dismissedAds?: string[],
 *           trialClaimed?, stageShows?: { [cardId]: { count, lastShownAt } } }
 */
export function migrateLegacy(ledger, legacy, now) {
  if (!legacy || typeof legacy !== 'object') return ledger;
  let l = ledger;
  const untouched = (id) => {
    const e = entryOf(l, id);
    return !e.retired && e.shows === 0 && e.strikes === 0;
  };
  const retire = (id) => {
    if (untouched(id)) l = withEntry(l, id, { ...entryOf(l, id), retired: true, retiredReason: 'migrated' });
  };
  const strike = (id, count, lastShownAt) => {
    if (!isNum(count) || count < 1 || !isNum(lastShownAt) || !untouched(id)) return;
    const strikes = Math.min(count, MAX_STRIKES - 1);
    l = withEntry(l, id, { ...entryOf(l, id), strikes, lastShownAt, nextEligibleAt: lastShownAt + STRIKE_GAPS_MS[strikes - 1] });
  };

  if (legacy.reviewed === true || legacy.reviewNever === true) retire('review_prompt');
  if (legacy.donated === true) retire('support');
  if (legacy.trialClaimed === true) retire('trial_promo');
  if (Array.isArray(legacy.dismissedAds)) {
    for (const ad of legacy.dismissedAds) for (const id of AD_CAMPAIGN_CARDS[ad] ?? []) retire(id);
  }

  if (legacy.stageShows && typeof legacy.stageShows === 'object') {
    for (const [id, v] of Object.entries(legacy.stageShows)) {
      if (Object.prototype.hasOwnProperty.call(CARDS, id) && v && typeof v === 'object') strike(id, v.count, v.lastShownAt);
    }
  }
  strike('support', legacy.donationShows, legacy.donationLastShownAt);

  if (isNum(legacy.firstSeenAt) && legacy.firstSeenAt < l.firstLaunchAt) l = { ...l, firstLaunchAt: legacy.firstSeenAt };
  if (isNum(legacy.startupCount) && legacy.startupCount > l.launchCount) l = { ...l, launchCount: legacy.startupCount };
  return l;
}
