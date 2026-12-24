// src/lib/cards/cardInputs.mjs
//
// What the card scheduler knows about the user, mapped from the launcher's IPC
// reads (toaster policy Phase 2). App.tsx fetches the sources and pushes the
// resulting patch into the orchestrator's user state whenever one of them can
// have changed (credentials, licence, trial, profile, extension). A missing
// source leaves its fields out of the patch: nothing is guessed.

/** get-stored-credentials flags that mean an AI route of the user's own. */
const OWN_AI_FLAGS = [
  'hasGeminiKey', 'hasGroqKey', 'hasOpenaiKey', 'hasClaudeKey', 'hasDeepseekKey',
  'hasNvidiaNimKey', 'hasOpenrouterKey', 'hasFluxionKey', 'hasAgentRouterKey', 'hasNinerouterKey', 'hasLitellmBaseURL',
  'hasOpencodeKey',
];

function tierOf(plan) {
  const p = String(plan ?? '').toLowerCase();
  return p === 'pro' || p === 'max' || p === 'ultra' || p === 'unlimited' ? p : 'other';
}

/**
 * The paying user's tier. The plan the Natively API reports with the usage is
 * the fresh one: the stored licence plan is never rewritten after an upgrade.
 */
function planTierOf(licence, usage) {
  if (!licence?.isPremium) return 'free';
  if (usage?.ok && typeof usage.plan === 'string' && usage.plan) return tierOf(usage.plan);
  return tierOf(licence.plan);
}

/** The fullest METERED Natively meter this cycle, 0–100 (unmetered meters never count). */
export function quotaPercent(usage) {
  const q = usage?.ok ? usage.quota : undefined;
  if (!q) return 0;
  const meters = [q.ai, q.voice, q.research, q.knowledge?.embedding, q.knowledge?.reranker];
  let max = 0;
  for (const m of meters) {
    if (!m || typeof m.used !== 'number' || typeof m.limit !== 'number' || m.limit <= 0) continue;
    max = Math.max(max, Math.round((m.used / m.limit) * 100));
  }
  return max;
}

/**
 * How the Natively key in use is paid for: 'monthly', 'yearly' or 'pack', 'none'
 * once the server has refused the key (lapsed, cancelled), null when not known. A
 * server that predates billing_period only sold monthly.
 */
function apiBillingOf(usage) {
  if (usage?.ok) return usage.billing_period === 'yearly' || usage.billing_period === 'pack' ? usage.billing_period : 'monthly';
  return usage?.status === 401 || usage?.status === 403 ? 'none' : null;
}

/** When the current Natively quota cycle ends (ms), or undefined. */
export function quotaCycleEnd(usage) {
  const t = Date.parse(usage?.quota?.resets_at ?? '');
  return Number.isFinite(t) ? t : undefined;
}

/**
 * @param {{ creds?: object, licence?: object, profile?: object, trialLocal?: object,
 *           extension?: object, usage?: object, lastCheckout?: object | null,
 *           funnelEnabled?: boolean }} sources
 * @returns {Partial<import('../onboarding/orchestrator').UserState>}
 */
export function cardInputsFromSources({ creds, licence, profile, trialLocal, extension, usage, lastCheckout, funnelEnabled } = {}) {
  const patch = {};
  if (creds) {
    patch.hasNativelyKey = !!creds.hasNativelyKey;
    // Main answers with the Trial ended rule (trialPolicy.hasOwnAiKey), which
    // also counts custom and cURL providers; the flags are the fallback.
    patch.hasOwnAiKey = typeof creds.hasOwnAiKey === 'boolean'
      ? creds.hasOwnAiKey
      : OWN_AI_FLAGS.some((f) => !!creds[f]);
  }
  if (licence) {
    patch.isPremium = !!licence.isPremium;
    patch.planTier = planTierOf(licence, usage);
  }
  // No Natively key: no plan of ours. With one, only its own answer counts.
  if (usage) {
    patch.apiBilling = apiBillingOf(usage);
    patch.apiPlan = usage.ok && typeof usage.plan === 'string' && usage.plan ? tierOf(usage.plan) : null;
  } else if (creds && !creds.hasNativelyKey) {
    patch.apiBilling = null;
    patch.apiPlan = null;
  }
  if (profile) {
    patch.hasProfile = !!profile.hasProfile;
    patch.hasJD = !!(profile.jdFactsReady || profile.jd_structured_extraction_complete);
  }
  if (trialLocal) {
    patch.trialClaimed = !!(trialLocal.trialClaimed || trialLocal.hasToken);
    patch.hasTrialToken = !!trialLocal.hasToken && !trialLocal.expired;
  }
  if (extension) {
    patch.extensionConnected = !!extension.extensionConnected;
  }
  if (usage) {
    patch.nativelyQuotaPct = quotaPercent(usage);
    patch.nativelyQuotaResetsAt = quotaCycleEnd(usage) ?? null;
  }
  // null is an answer (no checkout yet); undefined is a source that did not answer.
  // The purchase question needs to know the plan: pass the last checkout on only
  // when the licence and the credentials answered in the same read, or planTier
  // stays at its default 'free' and the card could ask someone who has paid.
  if (lastCheckout !== undefined && licence && creds) patch.lastCheckout = lastCheckout;
  // Only main's own boolean counts; an older main or a failed read says nothing.
  if (typeof funnelEnabled === 'boolean') patch.usageStatsOn = funnelEnabled;
  return patch;
}
