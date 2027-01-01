// The holiday sale (Evin, 2026-12-24): dates, prices, the checkout link, and who
// is asked. Pure functions, no platform input: the same on macOS and Windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOLIDAY_SALE_PLANS, holidaySaleOn, holidaySaleRelevant, saleCheckoutUrl, saleCodesComplete, salePrice,
} from '../holidaySale.mjs';
import { lifetimeSaleOn } from '../lifetimeSale.mjs';
import { CHECKOUT_URLS } from '../../config/urls.ts';
import { parseCheckoutUrl, tagCheckoutUrl, viaWebsiteCheckout } from '../funnel/checkoutLinks.mjs';
import { withUpgradeLink } from '../planChangeCopy.mjs';

const at = (...d) => new Date(...d).getTime();
const CODES = { max: 'TESTMAX1', ultra: 'TESTULTRA1', unlimited: 'TESTUNL1' };

test('Christmas until the end of 30 December, New Year until the end of 10 January, local time', () => {
  assert.equal(holidaySaleOn(at(2026, 11, 23, 23, 59)), null);
  assert.equal(holidaySaleOn(at(2026, 11, 24)), 'christmas');
  assert.equal(holidaySaleOn(at(2026, 11, 30, 23, 59, 59)), 'christmas');
  assert.equal(holidaySaleOn(at(2026, 11, 31)), 'newyear');
  assert.equal(holidaySaleOn(at(2027, 0, 10, 23, 59, 59)), 'newyear');
  assert.equal(holidaySaleOn(at(2027, 0, 11)), null);
  assert.equal(holidaySaleOn(at(2027, 11, 25)), null, 'not again next year');
});

test('the Pro Yearly and Lifetime labels change season on the same day as the card', () => {
  for (let day = 24; day <= 41; day++) {
    const noon = new Date(2026, 11, day, 12);
    assert.equal(lifetimeSaleOn(noon), holidaySaleOn(noon.getTime()), noon.toDateString());
  }
});

test('the prices are the percentages Evin approved, exact to the cent, on the monthly plans above $20', () => {
  assert.deepEqual(HOLIDAY_SALE_PLANS.map((p) => [p.id, p.pct, p.was, p.now]), [
    ['max', 25, 25, 18.75], ['ultra', 30, 35, 24.5], ['unlimited', 35, 45, 29.25],
  ]);
  for (const p of HOLIDAY_SALE_PLANS) assert.equal(Math.round(p.was * (100 - p.pct)), Math.round(p.now * 100), p.id);
  assert.deepEqual([25, 18.75, 24.5].map(salePrice), ['$25', '$18.75', '$24.50']);
});

test('the link carries the code and hides the code box, on the same product, whatever is added after', () => {
  const link = saleCheckoutUrl(CHECKOUT_URLS.apiUnlimited, CODES.unlimited);
  const sent = tagCheckoutUrl(
    withUpgradeLink(link, { ok: true, token: 'tok', email: 'a@b.com' }),
    { installId: '3f0c8a52-6f0e-4d0c-9c7a-1b2c3d4e5f60', surface: 'holiday_sale' },
  );
  assert.equal(sent.product, 'api_unlimited');
  const u = new URL(new URL(viaWebsiteCheckout(sent.url)).searchParams.get('to'));
  assert.equal(u.origin + u.pathname, CHECKOUT_URLS.apiUnlimited);
  assert.equal(u.searchParams.get('discountCode'), CODES.unlimited);
  assert.equal(u.searchParams.get('showDiscounts'), 'false');
  assert.equal(u.searchParams.get('metadata_natively_upgrade'), 'tok');
  assert.equal(u.searchParams.get('metadata_surface'), 'holiday_sale');
});

test('the card\'s three plans are the monthly products', () => {
  assert.deepEqual(
    [CHECKOUT_URLS.apiMax, CHECKOUT_URLS.apiUltra, CHECKOUT_URLS.apiUnlimited].map((u) => parseCheckoutUrl(u).product),
    ['api_max', 'api_ultra', 'api_unlimited'],
  );
});

test('no usable code, no link and no card', () => {
  for (const bad of [undefined, null, '', 'ab', 'has space', 'x&showDiscounts=true', 'lower1']) {
    assert.equal(saleCheckoutUrl(CHECKOUT_URLS.apiMax, bad), null, String(bad));
    assert.equal(saleCodesComplete({ ...CODES, ultra: bad }), false, String(bad));
  }
  assert.equal(saleCodesComplete(CODES), true);
  assert.equal(saleCodesComplete({}), false);
  assert.equal(saleCodesComplete(undefined), false);
});

test('who can take it: no key, or a key on a monthly plan, a pack or lapsed; not yearly, not unknown', () => {
  const user = (over) => ({ holidaySaleAvailable: true, hasNativelyKey: true, apiBilling: null, ...over });
  assert.equal(holidaySaleRelevant(user({ hasNativelyKey: false })), true);
  for (const b of ['monthly', 'pack', 'none']) assert.equal(holidaySaleRelevant(user({ apiBilling: b })), true, b);
  for (const b of ['yearly', null, undefined]) assert.equal(holidaySaleRelevant(user({ apiBilling: b })), false, String(b));
  assert.equal(holidaySaleRelevant(user({ hasNativelyKey: false, holidaySaleAvailable: false })), false, 'no codes in this build');
  assert.equal(holidaySaleRelevant(undefined), false);
});
