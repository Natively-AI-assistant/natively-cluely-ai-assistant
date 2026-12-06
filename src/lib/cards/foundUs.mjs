// src/lib/cards/foundUs.mjs
//
// "Where did you find us?" (2026-12-06): asked once in the launcher of a new
// install, on the first launch right after the Plans card. One tap from fixed
// sources (FOUND_US_SOURCES in src/lib/funnel/funnelCatalog.mjs), or "Not
// now", or "Don't ask again". The card is
// src/components/onboarding/FoundUsToaster.tsx, its stage is in
// src/lib/onboarding/stageCatalog.ts, and its spacing (2 days after "Not now",
// 2 showings at most) is the card ledger's (cardPolicy.mjs, class 'survey').
//
// Asked only while the answer can be sent: `usageStatsOn` is the main
// process's own verdict (FunnelTelemetry.isEnabled: the Usage statistics
// switch, and a packaged build), so an install with statistics off is never
// asked a question whose answer would be dropped. No platform branches, no I/O.

/** An install is asked only in its first days; installs older than this never are. */
export const FOUND_US_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** The sources, in the catalogue's order, with their labels. "Elsewhere" stays last. */
export const FOUND_US_ANSWERS = Object.freeze([
  Object.freeze({ source: 'google', label: 'Google' }),
  Object.freeze({ source: 'chatgpt', label: 'ChatGPT' }),
  Object.freeze({ source: 'claude', label: 'Claude' }),
  Object.freeze({ source: 'perplexity', label: 'Perplexity' }),
  Object.freeze({ source: 'gemini', label: 'Gemini' }),
  Object.freeze({ source: 'reddit', label: 'Reddit' }),
  Object.freeze({ source: 'youtube', label: 'YouTube' }),
  Object.freeze({ source: 'x', label: 'X (Twitter)' }),
  Object.freeze({ source: 'github', label: 'GitHub' }),
  Object.freeze({ source: 'instagram', label: 'Instagram' }),
  Object.freeze({ source: 'friend', label: 'A friend' }),
  Object.freeze({ source: 'other', label: 'Elsewhere' }),
]);

/** The card-ledger outcome each way of closing the card records. */
export const FOUND_US_CARD_OUTCOME = Object.freeze({
  answered: 'acted',
  dismissed: 'later',
  never: 'never',
});

/** Anything before 2020 is not a time this app wrote (counters share the maps). */
const EPOCH_FLOOR_MS = Date.UTC(2020, 0, 1);

/**
 * The earliest time the launcher's own card scheduler wrote down (a stage
 * completed or shown), or null. It lives in the renderer's storage, apart from
 * the card ledger's file, so an install whose ledger file was rebuilt (corrupt,
 * or locked on Windows: CardLedger starts a fresh one dated now) still shows
 * its real age here.
 *
 * @param {{ completed?: Record<string, unknown>, lastShownTimes?: Record<string, unknown> }} ctx
 */
export function earliestSchedulerTime(ctx) {
  let min = null;
  for (const map of [ctx?.completed, ctx?.lastShownTimes]) {
    if (!map || typeof map !== 'object') continue;
    for (const v of Object.values(map)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= EPOCH_FLOOR_MS && (min === null || v < min)) min = v;
    }
  }
  return min;
}

/**
 * Ask now? Usage statistics can send the answer, the install is in its first
 * 7 days, and no meeting is running. Its age is from the earlier of the card
 * ledger's first launch and the scheduler's own earliest record (`seenAt`),
 * so a rebuilt ledger never makes an old install look new.
 *
 * @param {Partial<import('../onboarding/orchestrator').UserState> & { meetingActive?: boolean }} s
 * @param {number} now
 * @param {number | null} [seenAt]
 */
export function foundUsEligible(s, now, seenAt = null) {
  if (s?.usageStatsOn !== true) return false;
  const ledgerFirst = s.cardLedger?.firstLaunchAt;
  if (typeof ledgerFirst !== 'number' || !Number.isFinite(ledgerFirst)) return false;
  const first = typeof seenAt === 'number' && Number.isFinite(seenAt) ? Math.min(ledgerFirst, seenAt) : ledgerFirst;
  if (now - first >= FOUND_US_WINDOW_MS) return false;
  if (s.meetingActive) return false;
  return true;
}

/**
 * The answers in the order one showing lists them: every source but
 * "Elsewhere" shuffled, so no source wins for being first, and
 * "Elsewhere" last. `random` returns [0, 1) like Math.random.
 *
 * @param {() => number} [random]
 */
export function foundUsOrder(random = Math.random) {
  const list = FOUND_US_ANSWERS.filter((a) => a.source !== 'other');
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return [...list, FOUND_US_ANSWERS[FOUND_US_ANSWERS.length - 1]];
}

/**
 * The found_us event for one tap. An answer carries its source; "Not now"
 * (dismissed) and "Don't ask again" (never) carry none.
 *
 * @param {'answered' | 'dismissed' | 'never'} outcome
 * @param {string} [source]
 */
export function foundUsProps(outcome, source) {
  const props = {};
  if (outcome === 'answered' && typeof source === 'string') props.source = source;
  props.outcome = outcome;
  return props;
}
