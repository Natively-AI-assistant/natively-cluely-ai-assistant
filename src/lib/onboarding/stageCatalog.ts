/**
 * Stage catalog — every card the launcher's orchestrator can show (toaster
 * policy, docs/superpowers/specs/2026-09-26-toaster-policy-design.md).
 *
 * Order matters: stages are evaluated front-to-back and the first eligible
 * wins (single-slot invariant), so the promotional stages' order IS their
 * priority. A stage that names a `card` also obeys the card ledger (strikes,
 * retirement, day one, the 72 h budget, onboarding cards 24 h apart), and
 * every visible stage shares one full-window card per launch;
 * those rules live in the orchestrator and src/lib/cards/cardPolicy.mjs. The
 * predicates here only say whether a card is relevant to this user at all.
 *
 * Card stages decide by customPredicate, never skipWhen: an auto-skip is
 * persisted, and a card that becomes relevant later (a key removed, a plan
 * changed) must be able to come back.
 */

import type { Ctx, StageConfig, ToasterId, UserState, Triggers } from './orchestrator';
import { entryOf } from '../cards/cardPolicy.mjs';
import { purchaseReasonEligible } from '../cards/purchaseReason.mjs';
import { foundUsEligible, earliestSchedulerTime } from '../cards/foundUs.mjs';
import { holidaySaleOn, holidaySaleRelevant, type HolidaySale } from '../holidaySale.mjs';

/**
 * Engagement policy for the review prompt, mirrored from the review ledger
 * (electron/services/ReviewPromptLogic.ts, and its backend twin in
 * natively-api/reviews.js). Restated here because this module is renderer-side
 * and cannot import from electron/ — the ReviewPromptLogic header already
 * documents that this trio must be kept in sync.
 *
 * WHY THIS IS A PREDICATE AND NOT `triggers`. The ledger's rule is
 * "N sessions OR M minutes" — either one qualifies. The orchestrator ANDs every
 * trigger it is given, so expressing this as requiresStartupCount +
 * requiresTotalUsageMs silently changed the policy to "N sessions AND M
 * minutes", a strictly harder gate. That is what shipped: the catalog demanded
 * 6 startups AND 45 minutes while the ledger asked for 3 OR 30, so the ledger's
 * thresholds were dead in production and tuning them moved nothing.
 */
export const REVIEW_PROMPT_MIN_SESSIONS = 3;
export const REVIEW_PROMPT_MIN_USAGE_MS = 30 * 60 * 1000;

/**
 * Real app launches: the card ledger's main-process count once it has loaded
 * (the orchestrator's own startupCount also counts renderer reloads).
 */
export function launchesOf(ctx: Ctx): number {
  return ctx.userState?.cardLedger?.launchCount ?? ctx.startupCount;
}

/** True once the user is engaged enough to be asked — sessions OR usage. */
export function reviewEngagementMet(ctx: Ctx): boolean {
  return launchesOf(ctx) >= REVIEW_PROMPT_MIN_SESSIONS
    || ctx.totalUsageMs >= REVIEW_PROMPT_MIN_USAGE_MS;
}

/**
 * When the review card asks (the owner, 2026-12-06): right after a meeting
 * ends, once the user has had a few real meetings. A rating given just after
 * the product was used is about the product; one asked at launch is about the
 * interruption. The engagement floor above still holds (it is the ledgers'
 * shared rule, ReviewPromptPolicyParity), and five saved meetings clears it in
 * practice.
 */
export const REVIEW_PROMPT_MIN_MEETINGS = 5;

/** A meeting ended this launch and the user has had enough of them. */
export function reviewAfterMeetingMet(ctx: Ctx): boolean {
  return ctx.meetingEndedThisLaunch === true
    && (ctx.userState?.savedMeetingCount ?? 0) >= REVIEW_PROMPT_MIN_MEETINGS;
}

/** Support asks only engaged users: 10 AI questions or 10 launches. */
export const SUPPORT_MIN_TURNS = 10;
export const SUPPORT_MIN_LAUNCHES = 10;

/** Max/Ultra is offered to Pro users who have used this much of a quota. */
export const MAX_ULTRA_QUOTA_PCT = 80;

const home = (ms: number): Triggers => ({
  requiresHomepageMounted: true,
  requiresHomepageDuration: ms,
  requiresForeground: true,
  requiresMeetingInactive: true,
});

const hasNoKeys = (s: UserState) => !s.hasNativelyKey && !s.hasOwnAiKey;

/** No promotional card during a free trial, none for Max/Ultra subscribers. */
const promoAudience = (s: UserState) => !s.hasTrialToken && s.planTier !== 'max' && s.planTier !== 'ultra' && s.planTier !== 'unlimited';

/**
 * The holiday sale card for one season: only while that season's sale runs, by
 * this computer's clock. It shows as soon as it can (Evin, 2026-12-24): the
 * ledger's `sale` class skips day one and the 72 h promo budget, and it may pass
 * this launch's one card. The slot, the 60 s spacing, the home screen and the
 * no-meeting rule still hold. On the Welcome launch it follows the card after
 * permissions (Plans), so a new user meets the plans before a price cut on them.
 */
const holidaySaleStage = (id: 'xmas_sale' | 'newyear_sale', sale: HolidaySale, order: number): StageConfig => ({
  id,
  order,
  card: id,
  triggers: home(4_000),
  customPredicate: (ctx) =>
    holidaySaleOn(ctx.now) === sale && promoAudience(ctx.userState) && holidaySaleRelevant(ctx.userState)
    && (ctx.welcomeLaunch !== true || (ctx.launchShown ?? []).some((shown) => shown !== 'permissions')),
  bypassesLaunchCap: () => true,
});

export const STAGE_ORDER: ToasterId[] = [
  'permissions',
  'auto_answer_paid',
  'auto_answer_free',
  'server_notice',
  'xmas_sale',
  'newyear_sale',
  'plans',
  'demo_video',
  'natively_api_new',
  'browser_extension',
  'found_us',
  'profile_intelligence',
  'modes_manager',
  'max_ultra',
  'natively_api_existing',
  'profile_ad',
  'jd_ad',
  'review_prompt',
  'support',
  'purchase_reason',
];

export const STAGES: StageConfig[] = [
  // ── Essential ─────────────────────────────────────────────────
  // Permissions — first launch, then only when a required permission needs
  // attention (src/lib/permissionAttentionPolicy.mjs) and the user has not put
  // it off (src/lib/permissionsCardPolicy.mjs, applied where App.tsx pushes
  // permissionsNeedAttention).
  {
    id: 'permissions',
    order: 1,
    onceEver: false, // comes back while a required permission needs attention
    triggers: home(2_000),
    skipWhen: (s) =>
      // Skip if fully resolved
      (s.permsShown && !s.permissionsNeedAttention),
    reEligibility: (s) => s.permissionsNeedAttention,
    reopensWhenReEligible: true,
    // A meeting that could not start for a missing permission: this card is
    // the way out, even after this launch's one card.
    bypassesLaunchCap: (s) => s.permissionsRecoveryRequested,
  },

  // ── The Auto Answer offer (2026-12-13) ─────────────────────────
  // Right after a Natively API key or Pro licence (paid: turn on, sharing
  // ticked) or the own-keys choice (free: sharing is the way in). Main decides
  // which card waits (electron/services/autoAnswerOffer.ts); it answers what
  // the user just did, so it may pass this launch's one card. Never during a
  // meeting.
  {
    id: 'auto_answer_paid',
    order: 1.2,
    card: 'auto_answer_paid',
    triggers: home(2_500),
    customPredicate: (ctx) => ctx.userState.autoAnswerOffer === 'paid' && !ctx.meetingActive,
    bypassesLaunchCap: (s) => s.autoAnswerOffer === 'paid',
  },
  {
    id: 'auto_answer_free',
    order: 1.4,
    card: 'auto_answer_free',
    triggers: home(2_500),
    customPredicate: (ctx) => ctx.userState.autoAnswerOffer === 'free' && !ctx.meetingActive,
    bypassesLaunchCap: (s) => s.autoAnswerOffer === 'free',
  },

  // ── A message from the server (2026-12-20) ─────────────────────
  // The notice client (src/lib/notices/) decides which campaign waits and sets
  // `serverNotice`; it is not onboarding or a promo, so it skips day one and the
  // 72 h promo budget (the ledger's `server` class) and may pass this launch's
  // one card. The slot, the 60 s spacing and the no-meeting rule still apply, and
  // it is kept 24 h from promo cards both ways (cardPolicy.mjs). Per-campaign
  // limits live in the notice client. Never on the Welcome launch: the first run
  // belongs to Welcome → permissions → Plans (ctx.welcomeLaunch is latched for the
  // launch, renderer reloads included).
  {
    id: 'server_notice',
    order: 1.6,
    card: 'server_notice',
    triggers: home(4_000),
    customPredicate: (ctx) => ctx.userState.serverNotice !== null && !ctx.meetingActive && ctx.welcomeLaunch !== true,
    bypassesLaunchCap: (s) => s.serverNotice !== null,
  },

  // ── The holiday sale (2026-12-24, src/lib/holidaySale.mjs) ─────
  // Before every other offer, and past the card limits: it ends within days.
  holidaySaleStage('xmas_sale', 'christmas', 1.7),
  holidaySaleStage('newyear_sale', 'newyear', 1.8),

  // ── Onboarding (day 1 allowed, one per launch) ────────────────
  // Natively Plans: the first card after getting started (welcome → tour →
  // permissions), for anyone not on a plan, a trial or a Natively key. Same
  // 6 s deadline as the cards after it, so `order` decides between them.
  {
    id: 'plans',
    order: 2,
    card: 'plans',
    triggers: home(6_000),
    requiresStages: ['permissions'],
    customPredicate: ({ userState: s }) => s.premiumInBuild && promoAudience(s) && !s.isPremium && !s.hasNativelyKey,
  },

  // The full setup & demo film, for everyone, right after Plans: watching
  // the setup is the most useful thing a new install can do after choosing
  // how to pay. Help, not a sale, so no promo audience: trial users and
  // subscribers see it too. Opening the film from the Welcome screen or
  // Setup & Help retires it (src/lib/demoVideo.ts), as does watching it here.
  {
    id: 'demo_video',
    order: 3,
    card: 'demo_video',
    triggers: home(6_000),
    requiresStages: ['permissions'],
    customPredicate: () => true,
  },

  // There is no free-trial card: the trial starts by itself when a meeting
  // starts with no AI (src/lib/trial/autoTrial.mjs), and the overlay says so.
  // The card reached about one new install in twelve; half of them started
  // their first meeting with nothing set up.
  //
  // Natively API "Skip the setup": for someone with no way to get an answer
  // once the trial is not an option. `trialClaimed` is set by every way a trial
  // can end up used; the ledger test keeps installs that turned the old trial
  // card down for good, before it was removed.
  {
    id: 'natively_api_new',
    order: 4,
    card: 'natively_api_new',
    triggers: home(6_000),
    requiresStages: ['permissions'],
    customPredicate: ({ userState: s }) =>
      s.adsAvailable && hasNoKeys(s) && !s.isPremium && !s.hasTrialToken
      && (s.trialClaimed || (!!s.cardLedger && entryOf(s.cardLedger, 'trial_promo').retired)),
  },

  // Browser extension: until it is connected (read live). It waits as long as
  // the API offer above: an earlier deadline would show it first and spend the
  // launch's one onboarding card before `order` could rank them.
  {
    id: 'browser_extension',
    order: 5,
    card: 'browser_extension',
    triggers: home(6_000),
    requiresStages: ['permissions'],
    customPredicate: ({ userState: s }) => s.extensionSupported && !s.extensionConnected,
  },

  // "Where did you find us?" (2026-12-06): one tap, in an install's first 7
  // days, only while Usage statistics can send the answer
  // (src/lib/cards/foundUs.mjs). After every onboarding card, so on a later
  // launch it never takes their slot. On the Welcome launch it may pass the
  // card limit right after Plans, and only then (Welcome → permissions →
  // Plans → this): the first launch is when the answer is freshest. Someone
  // who got another card instead of Plans is asked on a later launch. A survey card,
  // so it neither waits for nor spends the onboarding gap or promo budget.
  {
    id: 'found_us',
    order: 5.5,
    card: 'found_us',
    triggers: home(6_000),
    requiresStages: ['permissions'],
    customPredicate: (ctx) =>
      foundUsEligible({ ...ctx.userState, meetingActive: ctx.meetingActive }, ctx.now, earliestSchedulerTime(ctx)),
    bypassesLaunchCap: (_s, ctx) =>
      ctx.welcomeLaunch === true && ctx.launchShown?.length === 2
      && ctx.launchShown[0] === 'permissions' && ctx.launchShown[1] === 'plans',
  },

  // ── Gate-only markers (no UI; kept for their persisted completion) ──
  {
    id: 'profile_intelligence',
    order: 6,
    onceEver: true,
    isGateOnly: true, // UI is the Launcher's header icon popover, not this stage
    triggers: home(4_000),
    requiresStages: ['browser_extension'],
    skipWhen: (s) =>
      s.hasProfile ||
      s.isPremium ||
      s.seenProfileOnboarding,
  },
  {
    id: 'modes_manager',
    order: 7,
    onceEver: true,
    isGateOnly: true, // UI is the Launcher's header icon popover, not this stage
    triggers: home(4_000),
    requiresStages: ['profile_intelligence'],
    skipWhen: (s) =>
      s.seenModesOnboarding ||
      s.activeModeSet,
  },

  // ── Promotional (1 per 72 h, from 24 h after first launch; order = priority) ──
  {
    id: 'max_ultra',
    order: 10,
    card: 'max_ultra',
    triggers: home(10_000),
    customPredicate: ({ userState: s }) =>
      s.adsAvailable && promoAudience(s) && s.planTier === 'pro' && s.nativelyQuotaPct >= MAX_ULTRA_QUOTA_PCT,
  },
  {
    id: 'natively_api_existing',
    order: 11,
    card: 'natively_api_existing',
    triggers: home(10_000),
    customPredicate: ({ userState: s }) =>
      s.adsAvailable && promoAudience(s) && s.hasOwnAiKey && !s.hasNativelyKey && !s.isPremium,
  },
  {
    id: 'profile_ad',
    order: 12,
    card: 'profile_ad',
    triggers: home(10_000),
    customPredicate: ({ userState: s }) => s.adsAvailable && promoAudience(s) && !s.isPremium && !s.hasProfile,
  },
  {
    id: 'jd_ad',
    order: 13,
    card: 'jd_ad',
    triggers: home(10_000),
    customPredicate: ({ userState: s }) => s.adsAvailable && promoAudience(s) && !s.isPremium && s.hasProfile && !s.hasJD,
  },
  {
    id: 'review_prompt',
    order: 14,
    card: 'review_prompt',
    triggers: home(10_000),
    // Engagement is a predicate, not `triggers`: the orchestrator ANDs triggers
    // and the policy is "sessions OR usage" (see reviewEngagementMet). On top
    // of it the card waits for a meeting to end, after five saved meetings.
    customPredicate: (ctx) =>
      promoAudience(ctx.userState) && reviewEngagementMet(ctx) && reviewAfterMeetingMet(ctx),
    // Most launches have already shown their one card by the time a meeting
    // ends, so the after-meeting moment may pass this launch's card limit. The
    // ledger (strikes, retirement, day one, the 72 h promo budget) still holds.
    bypassesLaunchCap: (_s, ctx) => ctx.meetingEndedThisLaunch === true,
  },
  {
    id: 'support',
    order: 15,
    card: 'support',
    triggers: home(10_000),
    customPredicate: (ctx) =>
      promoAudience(ctx.userState) && !ctx.userState.isPremium
      && (ctx.turnCount >= SUPPORT_MIN_TURNS || launchesOf(ctx) >= SUPPORT_MIN_LAUNCHES),
  },

  // ── Survey (its own spacing: 14 days apart, 3 times at most; no promo budget) ──
  // "What's stopping you?": 2 hours after a checkout this install opened
  // without a paid plan, while it still has none (src/lib/cards/purchaseReason.mjs).
  // After the promos, so a promo that is due goes first; it does not spend or
  // wait for their budget. The meeting is on the context, not the user state.
  {
    id: 'purchase_reason',
    order: 16,
    card: 'purchase_reason',
    triggers: home(10_000),
    customPredicate: (ctx) => purchaseReasonEligible({ ...ctx.userState, meetingActive: ctx.meetingActive }, Date.now()),
  },
];

// ─── Quiet window stage ───────────────────────────────────────────
// Inserted dynamically after trial_promo dismisses. Resolves on 3 user turns
// via customPredicate. No React component — pure orchestrator gate.

export const QUIET_WINDOW_STAGE: StageConfig = {
  id: 'quiet_window',
  order: 99, // not used in static ordering
  isGateOnly: true, // No UI — auto-resolves once predicate is satisfied
  // MUST be onceEver like every other gate-only stage (profile_intelligence,
  // modes_manager). Without it, evaluateAndDispatch()'s auto-complete branch
  // re-completes this stage on EVERY pass of its `do { … } while (progressMade
  // && !activeToasterId)` drain loop: completeToaster() records completion, but
  // shouldShowToaster() only suppresses a completed stage when `onceEver` is set
  // (see orchestrator.ts step 2), so without it the stage stays eligible, keeps
  // setting progressMade=true, and the loop spins synchronously forever — each
  // pass calling persist()+notify(), churning unbounded native memory. That
  // pegged the launcher renderer's main thread and grew its RSS to ~9 GB before
  // an exitCode-5 OOM crash (2026-07-19). It resolves exactly once (3 user turns
  // after trial_promo), so once-ever is also the correct semantics.
  onceEver: true,
  triggers: {},
  customPredicate: (ctx: Ctx) => {
    const baseline = ctx.completed['_turnCountAtQuietStart'] ?? 0;
    return ctx.turnCount - baseline >= 3;
  },
};