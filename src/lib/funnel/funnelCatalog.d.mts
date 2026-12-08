export type FunnelRule = 'int' | 'bool' | readonly string[];

export const ENTITLEMENTS: readonly ['none', 'byok', 'trial', 'trial_expired', 'api', 'pro', 'api_pro'];
export type FunnelEntitlement = (typeof ENTITLEMENTS)[number];

export const CHECKOUT_PRODUCTS: readonly [
  'api_standard', 'api_pro', 'api_max', 'api_ultra', 'pro_lifetime', 'pro_yearly',
];
export type CheckoutProduct = (typeof CHECKOUT_PRODUCTS)[number];

export const SURFACES: readonly string[];
export type FunnelSurface =
  | 'trial_card' | 'trial_promo' | 'api_promo' | 'api_settings' | 'pro_settings'
  | 'quota_banner' | 'profile_intelligence' | 'modes_settings'
  | 'max_ultra_toaster' | 'jd_toaster' | 'profile_toaster' | 'other';

export const ANSWER_FAILURE_CAUSES: readonly string[];

export const CARD_IDS: readonly string[];

export const PLAN_ATTENTION_CARDS: readonly [
  'standard', 'pro', 'max', 'ultra', 'unlimited',
  'pack_light', 'pack_heavy', 'pro_yearly', 'pro_lifetime',
];
export type PlanAttentionCard = (typeof PLAN_ATTENTION_CARDS)[number];

export const PURCHASE_REASONS: readonly [
  'too_expensive', 'not_sure_it_works', 'still_trying', 'using_own_keys',
  'payment_failed', 'wrong_plan', 'bought_already', 'other',
];
export type PurchaseReason = (typeof PURCHASE_REASONS)[number];

export const FOUND_US_SOURCES: readonly [
  'google', 'chatgpt', 'claude', 'perplexity', 'gemini', 'reddit',
  'youtube', 'x', 'github', 'instagram', 'friend', 'other',
];

export const MEETING_SURFACES: readonly ['overlay', 'notepad'];
export const AUTO_ANSWER_MODES: readonly ['none', 'custom', 'general', 'looking_for_work', 'sales', 'recruiting', 'team_meet', 'lecture', 'technical_interview', 'seminar', 'call_center'];
export const AUTO_ANSWER_MODELS: readonly ['none', 'int8', 'q4', 'other'];
export const NOTE_RECIPE_IDS: readonly string[];
export const NOTEPAD_ACTIONS: readonly string[];
export const CARD_OUTCOMES: readonly string[];

export const FUNNEL_CATALOG: Readonly<Record<string, Readonly<Record<string, FunnelRule>>>>;
export const FUNNEL_EVENT_NAMES: readonly string[];
export const FUNNEL_INT_MAX: number;

export type FunnelProps = Record<string, string | number | boolean>;

export function checkFunnelProps(
  eventType: string,
  props: unknown,
): { ok: true; props: FunnelProps } | { ok: false; error: string };

export const CONNECT_CODES: readonly string[];
export const CONNECT_VERDICTS: readonly ['reachable', 'stale_store', 'interception', 'clock', 'proxy', 'dns', 'blocked', 'offline'];
export const CONNECT_INTERCEPTORS: readonly string[];
