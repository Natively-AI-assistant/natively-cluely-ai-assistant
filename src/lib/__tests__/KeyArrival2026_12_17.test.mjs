// "Paid? Your key is in your email." after a checkout (2026-12-17): who gets
// the card, when, what happens to what they paste, and in every language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEY_ARRIVAL_MIN_AWAY_MS, keyIsComing, savePastedKey } from '../keyArrival.mjs';
import { blockedCheckout, createCheckoutReturn, MIN_AWAY_MS } from '../checkoutRegion.mjs';
import { CHECKOUT_PRODUCT_BY_DODO_ID, tellLauncherCheckoutOpened } from '../funnel/checkoutLinks.mjs';
import { savedKeyKinds } from '../../../electron/services/savedNativelyKey.ts';
import { KEY_ARRIVAL_EN, KEY_ARRIVAL_ES, KEY_ARRIVAL_PT, KEY_ARRIVAL_JA, KEY_ARRIVAL_RU, KEY_ARRIVAL_ZH } from '../../i18n.keyArrival.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const none = { plan: false, pack: false, premium: false, mark: 'a' }, planKey = { ...none, plan: true }, packKey = { ...none, pack: true }, both = { ...none, plan: true, pack: true };
const coming = (product, saved, before = saved) => keyIsComing({ product }, before, saved);

test('every product: a first key of its kind is coming, whatever other kind is saved', () => {
  for (const product of [...Object.values(CHECKOUT_PRODUCT_BY_DODO_ID), null]) {
    assert.equal(coming(product, none), true, String(product));
    const own = /^pro_|_once$/.test(product || ''), pack = /^pack_/.test(product || '');
    assert.equal(coming(product, planKey), own || pack, `${product} with a plan key`);
    assert.equal(coming(product, packKey), own || (!pack && product !== null), `${product} with a pack key`);
    assert.equal(coming(product, both), own, `${product} with both`);
    assert.equal(coming(product, null), true, `${product}: nothing known`);
  }
  assert.equal(keyIsComing(null, none, none), false);
});

test('a key or licence added since the checkout opened: nothing left to paste', () => {
  for (const product of Object.values(CHECKOUT_PRODUCT_BY_DODO_ID)) assert.equal(coming(product, { ...none, mark: 'b' }, none), false, product);
  assert.equal(coming('pro_lifetime', { ...none, premium: true }, none), false);
  // Pro was on already, from a plan: says nothing about the licence just bought.
  assert.equal(coming('pro_lifetime', { ...planKey, premium: true }), true);
  // Pro coming on is not a plan's key.
  assert.equal(coming('api_pro', { ...none, premium: true }, none), true);
});

test('what the main process answers: kinds, never a key; a trial placeholder is no key; a slow server does not hold the card', async () => {
  const usage = { natively_sk_plan: { plan: 'pro', billing_period: 'monthly' }, natively_sk_pack: { plan: 'pack_light', billing_period: 'pack' } };
  const familyOf = (u) => (!u?.plan ? null : u.billing_period === 'pack' ? 'pack' : 'subscription');
  const kinds = (o) => savedKeyKinds({ isPlaceholderKey: (k) => k === '__trial__', fetchUsage: async (k) => usage[k] ?? { ok: false, status: 401 }, familyOf, premium: false, ...o });
  const seen = async (o) => { const { mark, ...k } = await kinds(o); assert.match(mark, /^[0-9a-f]{12}$/); return k; };
  const no = { plan: false, pack: false, premium: false };
  assert.deepEqual(await seen({}), no);
  assert.deepEqual(await seen({ mainKey: '__trial__' }), no);
  assert.deepEqual(await seen({ mainKey: 'natively_sk_plan' }), { ...no, plan: true });
  assert.deepEqual(await seen({ mainKey: 'natively_sk_pack' }), { ...no, pack: true }, 'a pack can be the saved key');
  assert.deepEqual(await seen({ mainKey: 'natively_sk_plan', packKey: 'natively_sk_pack', premium: true }), { plan: true, pack: true, premium: true });
  assert.deepEqual(await seen({ mainKey: 'natively_sk_refused' }), no);
  assert.deepEqual(await seen({ mainKey: 'natively_sk_plan', fetchUsage: async () => { throw new Error('offline'); } }), no);
  assert.deepEqual(await seen({ mainKey: 'natively_sk_plan', fetchUsage: () => new Promise(() => {}), answerWithinMs: 5 }), no);
  const mark = async (o) => (await kinds(o)).mark;
  assert.equal(await mark({ mainKey: '__trial__' }), await mark({}), 'a trial that ends is not a key added');
  assert.notEqual(await mark({ mainKey: 'natively_sk_plan' }), await mark({}));
  assert.notEqual(await mark({ mainKey: 'natively_sk_plan', packKey: 'natively_sk_pack' }), await mark({ mainKey: 'natively_sk_plan' }));
});

test('the launcher hears the product and nothing else, and can ask for the kinds', () => {
  const sent = [];
  const win = () => ({ isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } });
  assert.equal(tellLauncherCheckoutOpened('https://checkout.dodopayments.com/buy/pdt_0NcM6Aw0IWdspbsgUeCLA?email=x@example.com', win), true);
  assert.deepEqual(sent, [['checkout-opened', { product: 'api_pro' }]]);
  const pre = read('electron/preload.ts');
  assert.match(pre, /const subscription = \(_: any, checkout: OpenedCheckout\) => callback\(checkout\);\s*ipcRenderer\.on\('checkout-opened', subscription\)/);
  assert.match(pre, /getSavedKeyKinds: [^\n]+ipcRenderer\.invoke\('saved-key-kinds'\)/);
  const h = read('electron/ipcHandlers.ts');
  const body = h.slice(h.indexOf("safeHandle('saved-key-kinds'"), h.indexOf("safeHandle('get-natively-pack-key'"));
  assert.match(body, /isPlaceholderKey: \(key\) => key === TRIAL_SENTINEL_KEY/);
  assert.match(body, /mainKey: cm\.getMainNativelyApiKey\(\),\s*packKey: cm\.getNativelyPackApiKey\(\)/);
});

/** The two cards, as the launcher runs them: one window, one clock. */
function launcher({ country = 'GB', product = 'api_pro', saved = none } = {}) {
  let now = 0;
  const shown = [], world = { busy: false, saved };
  const region = (geo) => blockedCheckout({ timeZone: 'Europe/London', ipCountry: geo?.country ?? null });
  const card = (name, decide, minAwayMs) => createCheckoutReturn({ askGeo: async () => ({ country }), decide, show: () => shown.push(name), canShow: () => !world.busy, minAwayMs, now: () => now });
  const cards = [card('region', region), card('key', async (geo) => (!region(geo) && keyIsComing({ product }, saved, world.saved) ? true : null), KEY_ARRIVAL_MIN_AWAY_MS)];
  return {
    shown, world, cards,
    open: () => cards.forEach((c) => c.opened(true)),
    back: async (ms) => { now += ms; await Promise.all(cards.map((c) => c.returned())); },
    leave: () => cards.forEach((c) => c.left()),
  };
}

test('shown once, after they were away long enough to have paid', async () => {
  assert.ok(KEY_ARRIVAL_MIN_AWAY_MS > MIN_AWAY_MS);
  const l = launcher();
  l.open();
  await l.back(12_000);
  assert.deepEqual(l.shown, [], 'back after 12 s: they can hardly have paid');
  l.leave();
  await l.back(60_000);
  l.leave();
  await l.back(60_000);
  assert.deepEqual(l.shown, ['key']);
});

test('where the checkout is refused, the region question is asked and not this one', async () => {
  for (const country of ['RU', 'BY', 'UA']) {
    const l = launcher({ country });
    l.open();
    await l.back(60_000);
    assert.deepEqual(l.shown, ['region'], country);
  }
});

test('nothing for a plan bought onto a saved plan key; held back during a meeting; not shown once the key is in', async () => {
  const upgrade = launcher({ product: 'api_max', saved: planKey });
  upgrade.open();
  await upgrade.back(60_000);
  assert.deepEqual(upgrade.shown, []);

  const firstPack = launcher({ product: 'pack_light', saved: { ...planKey, premium: true } });
  firstPack.open();
  await firstPack.back(60_000);
  assert.deepEqual(firstPack.shown, ['key'], 'a pack comes with a key of its own');

  const busy = launcher();
  busy.open();
  busy.world.busy = true;
  await busy.back(60_000);
  assert.deepEqual(busy.shown, []);
  busy.world.busy = false;
  busy.leave();
  await busy.back(60_000);
  assert.deepEqual(busy.shown, ['key']);

  const added = launcher();
  added.open();
  added.world.busy = true;
  await added.back(60_000);
  added.world.busy = false;
  added.world.saved = { ...planKey, mark: 'b' };
  added.leave();
  await added.back(60_000);
  assert.deepEqual(added.shown, [], 'pasted in Plans & Billing while the card waited');
});

test('what they paste: an API key or a licence goes through the right door, and a failure says why', async () => {
  const calls = [];
  const api = (r) => ({ setNativelyApiKey: async (k) => { calls.push(['key', k]); return r; }, licenseActivate: async (k) => { calls.push(['licence', k]); return r; } });
  assert.deepEqual(await savePastedKey('  natively_sk_abc \n', api({ success: true, proPending: true })), { ok: true, proPending: true, error: null });
  assert.deepEqual(await savePastedKey('> "natively_sk_abc"', api({ success: true })), { ok: true, proPending: false, error: null });
  assert.deepEqual(await savePastedKey('1234-ABCD', api({ success: false, error: 'Expired.' })), { ok: false, proPending: false, error: 'Expired.' });
  assert.deepEqual(calls, [['key', 'natively_sk_abc'], ['key', '> "natively_sk_abc"'], ['licence', '1234-ABCD']]);
  assert.deepEqual(await savePastedKey('x', { licenseActivate: async () => { throw new Error('offline'); } }), { ok: false, proPending: false, error: 'offline' });
  for (const [k, a] of [['', api({ success: true })], ['x', null], ['x', {}]]) assert.equal((await savePastedKey(k, a)).ok, false);
});

test('the card: launcher only, no picture kept of a pasted key, and the key is cleared', () => {
  const app = read('src/App.tsx');
  assert.equal(app.match(/<KeyArrivalPrompt \/>/g)?.length, 1);
  assert.match(app, /\(isLauncherWindow \|\| isDefault\) && <KeyArrivalPrompt \/>/);
  const c = read('src/components/KeyArrivalPrompt.tsx');
  assert.match(c, /keepPictures=\{false\}/);
  assert.match(c, /onClosed=\{\(\) => \{ setShown\(false\); setPasted\(''\); closed\(\); \}\}/);
  assert.doesNotMatch(c, /console\.|localStorage/);
  // Once saved, only how it starts and its last four characters are kept, to print on the card.
  assert.match(c, /setPrinted\(\{ head: natively \? 'natively_sk_' : '', tail: [^\n]+\.slice\(-4\) \}\);\s*setPasted\(''\);/);
  // Evin, 2026-12-17: sending the email again stays in Plans & Billing.
  assert.doesNotMatch(c, /KeyResendHelp|Send it again/);
  // The permissions card's frame, so the two read as one family.
  const perm = read('src/components/onboarding/PermissionsToaster.tsx');
  assert.match(perm, /hasGuide \? '600px'/);
  assert.match(perm, /hasGuide \? '440px'/);
  assert.match(c, /width: '600px', maxWidth: '92vw'/);
  assert.match(c, /minHeight: 440/);
});

test('every string has a row in every language, and no row is left over', () => {
  const c = read('src/components/KeyArrivalPrompt.tsx');
  const used = [...new Set([...c.matchAll(/\bt\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*\)/g)].map((m) => m[1] ?? m[2]))].filter((s) => s !== 'Close');
  assert.ok(used.length >= 13, String(used.length));
  assert.deepEqual([...KEY_ARRIVAL_EN].sort(), [...used].sort());
  const dict = read('src/i18n.tables.ts');
  for (const [lang, table] of Object.entries({ RU: KEY_ARRIVAL_RU, ZH: KEY_ARRIVAL_ZH, JA: KEY_ARRIVAL_JA, ES: KEY_ARRIVAL_ES, PT: KEY_ARRIVAL_PT })) {
    for (const s of used) {
      assert.ok(table[s]?.trim() && table[s] !== s, `${lang}: ${s}`);
      if (s.includes('Natively')) assert.ok(table[s].includes('Natively'), `${lang}: "${s}" lost the name`);
    }
    assert.ok(dict.includes(`...KEY_ARRIVAL_${lang},`), lang);
  }
});

test('the card has the scene of the plan they opened, as the key card in the email does', async () => {
  const { keyCardOf } = await import('../keyArrival.mjs');
  const { CHECKOUT_PRODUCT_BY_DODO_ID } = await import('../funnel/checkoutLinks.mjs');
  const css = read('src/components/KeyArrivalPrompt.css');
  for (const product of Object.values(CHECKOUT_PRODUCT_BY_DODO_ID)) {
    const { scene, name } = keyCardOf(product);
    assert.ok(name, `${product} has no card of its own`);
    assert.ok(fs.existsSync(path.join(ROOT, `src/assets/cards/key/${scene}.webp`)), scene);
  }
  // natively-api lib/emailArt.js, CARD_TIERS, LICENCE_CARDS and UNKNOWN_CARD.
  assert.deepEqual(keyCardOf('api_pro_yearly'), { scene: 'pro', name: 'Pro', night: false });
  assert.deepEqual(keyCardOf('api_ultra_once'), { scene: 'ultra', name: 'Ultra', night: true });
  assert.deepEqual(keyCardOf('pack_light'), { scene: 'pack-light', name: 'Light pack', night: false });
  assert.deepEqual(keyCardOf('pro_lifetime'), { scene: 'unlimited', name: 'Pro Lifetime', night: true });
  assert.deepEqual(keyCardOf('pro_year_once'), { scene: 'pro', name: 'Pro Yearly', night: false });
  for (const none of [null, undefined, '', 'something_new']) assert.deepEqual(keyCardOf(none), { scene: 'max', name: null, night: false });
  assert.match(css, /prefers-reduced-motion: reduce/);
});

test('the whole card carries the language, so Windows draws all its Japanese in one font', () => {
  // With lang on the title and the description only, the footer and the buttons
  // were read as English and their kanji drawn in Microsoft YaHei beside Yu
  // Gothic kana (Windows check of issue #860, 2026-12-22).
  const card = read('src/components/KeyArrivalPrompt.tsx');
  const root = card.match(/<div\s+lang=\{lang\}\s+data-key-arrival=\{phase\}/);
  assert.ok(root, 'lang={lang} on the card itself');
  assert.equal(card.match(/lang=\{lang\}/g).length, 1, 'and nowhere else: the rest inherits it');
});
