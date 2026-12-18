export type BlockedCheckoutCountry = 'RU' | 'BY' | 'UA';
export type CheckoutHelpLang = 'ru' | 'uk' | 'en';
/** `sure`: the internet address is there, so the country may be named. */
export interface BlockedCheckout { country: BlockedCheckoutCountry; sure: boolean }
export const RUSSIA_TIME_ZONES: ReadonlyArray<string>;
export const BELARUS_TIME_ZONES: ReadonlyArray<string>;
export const UKRAINE_TIME_ZONES: ReadonlyArray<string>;
export const BLOCKED_COUNTRIES: ReadonlyArray<string>;
export const KYIV_CLOCK_ELSEWHERE: ReadonlyArray<string>;
export const CHECKOUT_REGION_OVERRIDE_KEY: string;
export const CHECKOUT_HELP_EMAIL: string;
export const MIN_AWAY_MS: number;
export function blockedCheckout(env?: {
  timeZone?: string | null;
  ipCountry?: string | null;
  noCheckout?: ReadonlyArray<string> | null;
  override?: string | null;
}): BlockedCheckout | null;
export function blockedCheckoutHere(
  geo: { country: string | null; noCheckout: ReadonlyArray<string> | null } | null | undefined,
): BlockedCheckout | null;
export function createCheckoutReturn<G, S = BlockedCheckout>(deps: {
  askGeo: () => Promise<G | null>;
  decide: (geo: G | null) => S | null | Promise<S | null>;
  show: (what: S) => void;
  canShow?: () => boolean;
  minAwayMs?: number;
  now?: () => number;
}): { opened(alreadyAway?: boolean): void; left(): void; returned(): Promise<void> };
export function checkoutHelpLang(
  uiLang: string | null | undefined,
  languages: ReadonlyArray<string> | null | undefined,
  country: BlockedCheckoutCountry,
): CheckoutHelpLang;
export function checkoutHelpWords(lang: CheckoutHelpLang, from: BlockedCheckout): {
  title: string; body: string; email: string; copy: string; copied: string; worked: string; close: string; subject: string;
};
