// The holiday sale (Evin, 2026-12-24): up to 35% off the FIRST month of the
// monthly plans above $20. One offer, two dressings, shown as a launcher card
// (src/components/onboarding/HolidaySaleToaster.tsx):
//
//   Christmas sale   24 – 30 December 2026
//   New Year sale    31 December 2026 – 10 January 2027
//
// The discount is a Dodo code per plan (percentage, first cycle only, restricted
// to that product, one use per customer) carried by the checkout link itself, so
// nobody types anything. The link also hides the checkout's code box: Dodo
// stacks codes, and this sale is not combined with any other (INSIDER20).
//
// The codes are not in this repository, which is public: they come from premium/
// (src/premium/index.tsx HOLIDAY_SALE_CODES). Without them no card is scheduled.
//
// Fixed dates on purpose, like lifetimeSale.mjs, so the sale does not come back
// by itself next year. Day boundaries are the user's local midnight; the Dodo
// codes end at 12:00 UTC on 11 January, when 10 January is over everywhere.
// No platform input: the same on macOS and Windows.

const CHRISTMAS_FROM = new Date(2026, 11, 24).getTime();
const NEW_YEAR_FROM = new Date(2026, 11, 31).getTime();
const SALE_ENDS = new Date(2027, 0, 11).getTime();

/** What Dodo charges: `was` less `pct` percent, exact to the cent. */
export const HOLIDAY_SALE_PLANS = Object.freeze([
  Object.freeze({ id: 'max', name: 'Max', pct: 25, was: 25, now: 18.75 }),
  Object.freeze({ id: 'ultra', name: 'Ultra', pct: 30, was: 35, now: 24.5 }),
  Object.freeze({ id: 'unlimited', name: 'Unlimited', pct: 35, was: 45, now: 29.25 }),
]);

/** "$25", "$18.75", "$24.50": cents only when there are some. */
export function salePrice(usd) {
  return `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`;
}

/** @param {number} now ms since epoch */
export function holidaySaleOn(now) {
  if (now < CHRISTMAS_FROM) return null;
  if (now < NEW_YEAR_FROM) return 'christmas';
  if (now < SALE_ENDS) return 'newyear';
  return null;
}

const CODE = /^[A-Z0-9]{3,32}$/;

/** Every plan on the card has a usable code, so no price is shown that checkout would not charge. */
export function saleCodesComplete(codes) {
  return HOLIDAY_SALE_PLANS.every((p) => typeof codes?.[p.id] === 'string' && CODE.test(codes[p.id]));
}

/**
 * The plan's Dodo link with its code applied and the code box hidden (Dodo's
 * `discountCode` + `showDiscounts=false`: applied, and the buyer cannot remove,
 * replace or add to it). Null without a usable code.
 *
 * @param {string} buyUrl the plan's ordinary checkout link
 * @param {unknown} code
 */
export function saleCheckoutUrl(buyUrl, code) {
  if (typeof code !== 'string' || !CODE.test(code)) return null;
  const u = new URL(buyUrl);
  u.searchParams.set('discountCode', code);
  u.searchParams.set('showDiscounts', 'false');
  return u.toString();
}

/**
 * Whether this person can take the offer at all. Subscribers of the plans on
 * sale have nothing to gain, and a card never interrupts a free trial (the other
 * promotional cards' rule, applied by the stage). A yearly plan cannot change
 * before its year is up, and a Natively key whose plan is not known yet might be
 * one, so both wait. A lapsed key ('none'), a monthly Standard or Pro and a pack
 * can all buy: a monthly purchase lands on the key they already have. The plan is
 * read from the key itself: a Max key whose Pro part is not active on this
 * computer has no plan tier here, and was offered 25% off Max.
 *
 * @param {{ hasNativelyKey?: boolean, apiBilling?: string | null, apiPlan?: string | null, holidaySaleAvailable?: boolean }} user
 */
export function holidaySaleRelevant(user) {
  if (user?.holidaySaleAvailable !== true) return false;
  if (!user.hasNativelyKey) return true;
  if (HOLIDAY_SALE_PLANS.some((p) => p.id === user.apiPlan)) return false;
  return user.apiBilling === 'monthly' || user.apiBilling === 'pack' || user.apiBilling === 'none';
}
