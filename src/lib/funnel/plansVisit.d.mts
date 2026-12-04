export const PLANS_SECTIONS: readonly ['api_plans', 'packs', 'pro', 'bottom'];
export type PlansSection = (typeof PLANS_SECTIONS)[number];
export const PLANS_VISIT_SECONDS_MAX: number;
export const PLAN_CARDS: readonly ['standard', 'pro', 'max', 'ultra', 'unlimited'];
export const PLAN_REST_MS: number;
export const PLAN_CONSIDERED_MS: number;
export function cardNameOf(el: Element | null | undefined): string | null;
export function isCheckoutUrl(url: string): boolean;

export type PlansVisitProps = {
  from: 'sidebar' | 'link';
  seconds: number;
  saw_api_plans: boolean;
  saw_packs: boolean;
  saw_pro: boolean;
  saw_bottom: boolean;
  plan_cards: number;
  saw_max_ultra: boolean;
  saw_unlimited: boolean;
  rail_scrolled: boolean;
  cycle_switched: boolean;
  checkouts: number;
  refund_opened: boolean;
  cycle?: 'monthly' | 'yearly';
  /** Whole seconds a mouse or pen rested on each card, only cards with 1 s or more. */
  consider_standard_s?: number;
  consider_pro_s?: number;
  consider_max_s?: number;
  consider_ultra_s?: number;
  consider_unlimited_s?: number;
  consider_pack_light_s?: number;
  consider_pack_heavy_s?: number;
  consider_pro_yearly_s?: number;
  consider_pro_lifetime_s?: number;
  considered: number;
  top_card: 'standard' | 'pro' | 'max' | 'ultra' | 'unlimited' | 'pack_light' | 'pack_heavy' | 'pro_yearly' | 'pro_lifetime' | 'none';
  cycle_flips: number;
};

export interface PlansVisitTracker {
  start(from: 'sidebar' | 'link', opts?: { visible?: boolean }): void;
  readonly active: boolean;
  onStart(fn: () => void): () => void;
  seen(section: string): void;
  card(id: string): void;
  railScrolled(): void;
  cycle(value: string): void;
  cycleSwitched(value: string): void;
  opened(url: string): void;
  refundOpened(): void;
  pointerOn(card: string): void;
  pointerOff(card: string): void;
  visibility(visible: boolean): void;
  end(): PlansVisitProps | null;
}

export function createPlansVisitTracker(deps?: {
  now?: () => number;
  send?: (props: PlansVisitProps) => void;
}): PlansVisitTracker;

export const plansVisit: PlansVisitTracker;
