export type HolidaySale = 'christmas' | 'newyear';
export type HolidaySalePlanId = 'max' | 'ultra' | 'unlimited';
export type HolidaySaleCodes = Partial<Record<HolidaySalePlanId, string>>;

export interface HolidaySalePlan {
  readonly id: HolidaySalePlanId;
  readonly name: string;
  /** Percent off the first month. */
  readonly pct: number;
  /** The regular monthly price, USD. */
  readonly was: number;
  /** The first month, USD. */
  readonly now: number;
}

export const HOLIDAY_SALE_PLANS: readonly HolidaySalePlan[];
export function salePrice(usd: number): string;
export function holidaySaleOn(now: number): HolidaySale | null;
export function saleCodesComplete(codes: HolidaySaleCodes | null | undefined): boolean;
export function saleCheckoutUrl(buyUrl: string, code: unknown): string | null;
export function holidaySaleRelevant(user: {
  hasNativelyKey?: boolean;
  apiBilling?: 'monthly' | 'yearly' | 'pack' | 'none' | null;
  apiPlan?: string | null;
  holidaySaleAvailable?: boolean;
}): boolean;
