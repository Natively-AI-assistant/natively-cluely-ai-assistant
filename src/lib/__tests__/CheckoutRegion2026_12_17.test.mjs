// "Did the payment fail?" after a checkout opened from Russia, Belarus or Ukraine (2026-12-17).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  RUSSIA_TIME_ZONES, BELARUS_TIME_ZONES, UKRAINE_TIME_ZONES, KYIV_CLOCK_ELSEWHERE, CHECKOUT_HELP_EMAIL, MIN_AWAY_MS,
  blockedCheckout, blockedCheckoutHere, createCheckoutReturn, checkoutHelpLang, checkoutHelpWords,
} from '../checkoutRegion.mjs';
import { fetchCheckoutGeo, parseGeo, parseIpCountry } from '../ipCountry.mjs';
import { tellLauncherCheckoutOpened } from '../funnel/checkoutLinks.mjs';
import { withUpgradeLink } from '../planChangeCopy.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
const sure = (country) => ({ country, sure: true });
const unsure = (country) => ({ country, sure: false });

test('the internet address names the country, whatever the clock says', () => {
  for (const c of ['RU', 'BY', 'UA']) {
    for (const timeZone of [null, 'Europe/London', 'Europe/Moscow', 'Europe/Minsk', 'Europe/Kyiv', 'Asia/Almaty']) {
      assert.deepEqual(blockedCheckout({ timeZone, ipCountry: c }), sure(c), `${timeZone} + ${c}`);
    }
  }
});

test('the clock alone asks, and never names a country', () => {
  for (const [zones, c] of [[RUSSIA_TIME_ZONES, 'RU'], [BELARUS_TIME_ZONES, 'BY'], [UKRAINE_TIME_ZONES, 'UA']]) {
    for (const timeZone of zones) {
      assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone }), timeZone);
      for (const ipCountry of [null, 'NL', 'KZ', 'PL', 'RO']) assert.deepEqual(blockedCheckout({ timeZone, ipCountry }), unsure(c), `${timeZone} + ${ipCountry}`);
    }
  }
  assert.equal(new Set(RUSSIA_TIME_ZONES).size, 27);
  for (const lang of ['en', 'ru', 'uk']) for (const c of ['RU', 'BY', 'UA']) {
    assert.doesNotMatch(checkoutHelpWords(lang, unsure(c)).body, /Russia|Belarus|Ukraine|Росси|Беларус|Украин|Росі|Білорус|Україн/);
  }
});

test('anywhere else is nobody', () => {
  for (const ipCountry of ['KZ', 'GE', 'US', 'CN', 'PL', 'ru', '', null]) assert.equal(blockedCheckout({ ipCountry }), null, String(ipCountry));
  for (const timeZone of ['Asia/Almaty', 'Asia/Tbilisi', 'Europe/Istanbul', 'Europe/Helsinki', 'Europe/Simferopol', null]) assert.equal(blockedCheckout({ timeZone }), null, String(timeZone));
  assert.equal(blockedCheckout({ timeZone: 'Asia/Almaty', languages: ['ru'] }), null, 'the language is never read');
  assert.equal(blockedCheckout(), null);
  // Windows reads Helsinki, Tallinn, Riga, Vilnius and Sofia as Kyiv when its region is set elsewhere.
  for (const timeZone of UKRAINE_TIME_ZONES) for (const ipCountry of KYIV_CLOCK_ELSEWHERE) assert.equal(blockedCheckout({ timeZone, ipCountry }), null, ipCountry);
});

test('a country the server no longer lists is not asked about, in an installed copy too', () => {
  const noCheckout = ['RU', 'BY'];
  assert.equal(blockedCheckout({ timeZone: 'Europe/Kyiv', ipCountry: 'UA', noCheckout }), null);
  assert.equal(blockedCheckout({ timeZone: 'Europe/Kyiv', ipCountry: 'NL', noCheckout }), null);
  assert.equal(blockedCheckout({ timeZone: 'Europe/Moscow', ipCountry: 'UA', noCheckout }), null, 'the address decides between the three');
  assert.deepEqual(blockedCheckout({ ipCountry: 'RU', noCheckout }), sure('RU'));
  assert.equal(blockedCheckout({ timeZone: 'Europe/Moscow', ipCountry: 'RU', noCheckout: [] }), null);
  assert.deepEqual(blockedCheckout({ ipCountry: 'UA', noCheckout: null }), sure('UA'), 'no list: the built-in one');
  assert.equal(blockedCheckout({ ipCountry: 'IR', noCheckout: ['IR'] }), null, 'and it cannot add a country this has no words for');
});

test('the override forces a country or switches it off', () => {
  assert.deepEqual(blockedCheckout({ timeZone: 'America/New_York', override: 'BY' }), sure('BY'));
  assert.equal(blockedCheckout({ timeZone: 'Europe/Moscow', ipCountry: 'RU', override: 'off' }), null);
  assert.deepEqual(blockedCheckoutHere({ country: 'UA', noCheckout: null }), sure('UA'));
});

test('/geo: XX and T1 are no country, and the answer is never a remembered one', async () => {
  for (const country of ['XX', 'T1', 'cn', null, 5]) assert.equal(parseIpCountry({ country }), null, String(country));
  assert.deepEqual(parseGeo({ country: 'XX' }), { country: null, noCheckout: null });
  assert.deepEqual(parseGeo({ country: 'UA', noCheckout: ['RU', 'BY', 7, 'x'] }), { country: 'UA', noCheckout: ['RU', 'BY'] });
  for (const bad of [null, 'UA', {}, 5]) assert.equal(parseGeo(bad), null);
  const answers = ['FI', 'UA'];
  const fetchImpl = async () => ({ ok: true, json: async () => ({ country: answers.shift() }) });
  assert.equal((await fetchCheckoutGeo({ fetchImpl })).country, 'FI');
  assert.equal((await fetchCheckoutGeo({ fetchImpl })).country, 'UA', 'the VPN went off in between');
  assert.equal(await fetchCheckoutGeo({ fetchImpl: async () => { throw new Error('offline'); } }), null);
  assert.equal(await fetchCheckoutGeo({ fetchImpl: async () => ({ ok: false }) }), null);
});

/** A window whose clock the test moves. `geos` are the /geo answers in order, the last one repeated. */
const visit = (geos, extra = {}) => {
  let t = 0; let asked = 0; const shown = [];
  const trip = createCheckoutReturn({
    askGeo: async () => { const g = geos[Math.min(asked, geos.length - 1)]; asked++; if (g instanceof Error) throw g; return g; },
    decide: (geo) => blockedCheckout({ timeZone: extra.timeZone, ipCountry: geo?.country }),
    show: (from) => shown.push(from), now: () => t, ...(extra.canShow ? { canShow: extra.canShow } : {}),
  });
  const away = async (ms = MIN_AWAY_MS) => { trip.left(); t += ms; await trip.returned(); };
  return { trip, shown, away, asked: () => asked, wait: (ms) => { t += ms; } };
};
const RU = { country: 'RU' };

test('shown on coming back from a checkout, not before leaving', async () => {
  const v = visit([RU]);
  await v.trip.returned(); await v.away();
  assert.deepEqual(v.shown, [], 'no checkout opened');
  v.trip.opened(); await v.trip.returned();
  assert.deepEqual(v.shown, [], 'the browser has not taken over yet');
  await v.away();
  assert.deepEqual(v.shown, [sure('RU')]);
});

test('the browser taking the focus before the checkout is heard still counts as leaving', async () => {
  const v = visit([{ country: 'BY' }]);
  v.trip.left(); v.trip.opened(true); v.wait(MIN_AWAY_MS); await v.trip.returned();
  assert.deepEqual(v.shown, [sure('BY')]);
});

test('a quick look back does not use the question up', async () => {
  const v = visit([RU]);
  v.trip.opened(); await v.away(2000);
  assert.deepEqual(v.shown, []);
  await v.away(60_000);
  assert.deepEqual(v.shown, [sure('RU')]);
});

test('once for each checkout opened, also when two events report one return', async () => {
  const v = visit([RU]);
  v.trip.opened(); v.trip.left(); v.wait(MIN_AWAY_MS); await Promise.all([v.trip.returned(), v.trip.returned()]);
  await v.away();
  assert.equal(v.shown.length, 1);
  v.trip.opened(); await v.away();
  assert.equal(v.shown.length, 2, 'a second try that fails is asked about again');
});

test('a failed lookup is asked again on the return; a known "not there" is not', async () => {
  const late = visit([null, { country: 'UA' }], { timeZone: 'Europe/Kyiv' });
  late.trip.opened(); await late.away();
  assert.deepEqual(late.shown, [sure('UA')]);
  assert.equal(late.asked(), 2);
  const threw = visit([new Error('offline')], { timeZone: 'Europe/Kyiv' });
  threw.trip.opened(); await threw.away();
  assert.deepEqual(threw.shown, [unsure('UA')], 'still no address: asked, no country named');
  const kz = visit([{ country: 'KZ' }]);
  kz.trip.opened(); await kz.away(); await kz.away();
  assert.deepEqual(kz.shown, []);
  assert.equal(kz.asked(), 1);
});

test('a meeting holds it for a later return', async () => {
  let meeting = true;
  const v = visit([RU], { canShow: () => !meeting });
  v.trip.opened(); await v.away();
  assert.deepEqual(v.shown, []);
  meeting = false; await v.away();
  assert.deepEqual(v.shown, [sure('RU')]);
});

test('the words: a question, the reason, and the support address', () => {
  assert.equal(CHECKOUT_HELP_EMAIL, 'support@heynatively.com');
  const body = (lang, from) => checkoutHelpWords(lang, from).body;
  assert.equal(checkoutHelpWords('en', sure('RU')).title, 'Did the payment fail?');
  assert.equal(body('en', sure('RU')), "It may be because you're paying from Russia. You can contact support directly to purchase.");
  assert.equal(body('en', sure('BY')), "It may be because you're paying from Belarus. You can contact support directly to purchase.");
  assert.equal(body('en', sure('UA')), "It may be because you're paying from Ukraine. You can contact support directly to purchase.");
  assert.equal(body('en', unsure('RU')), "It may be because of the country you're paying from. You can contact support directly to purchase.");
  assert.equal(checkoutHelpWords('ru', sure('RU')).title, 'Оплата не прошла?');
  assert.equal(body('ru', sure('RU')), 'Возможно, причина в том, что вы платите из России. Чтобы купить лицензию, напишите напрямую в поддержку.');
  assert.match(body('ru', sure('BY')), /платите из Беларуси\./);
  assert.match(body('ru', sure('UA')), /платите из Украины\./);
  assert.equal(body('ru', unsure('RU')), 'Возможно, причина в стране, из которой вы платите. Чтобы купить лицензию, напишите напрямую в поддержку.');
  assert.equal(checkoutHelpWords('uk', sure('UA')).title, 'Оплата не пройшла?');
  assert.equal(body('uk', sure('UA')), 'Можливо, причина в тому, що ви платите з України. Щоб купити ліцензію, напишіть безпосередньо в підтримку.');
  assert.equal(body('uk', unsure('UA')), 'Можливо, причина в країні, з якої ви платите. Щоб купити ліцензію, напишіть безпосередньо в підтримку.');
  for (const lang of ['en', 'ru', 'uk']) for (const c of ['RU', 'BY', 'UA']) for (const from of [sure(c), unsure(c)]) {
    const w = checkoutHelpWords(lang, from);
    assert.deepEqual(Object.keys(w).sort(), ['body', 'close', 'copied', 'copy', 'email', 'subject', 'title', 'worked']);
    assert.doesNotMatch(Object.values(w).join(' '), /undefined/);
  }
});

test('the language: what the computer reads, and never Russian by guess in Ukraine', () => {
  for (const c of ['RU', 'BY']) {
    assert.equal(checkoutHelpLang('ru', ['en-US'], c), 'ru');
    assert.equal(checkoutHelpLang('en', ['en-US', 'ru-RU'], c), 'ru');
    assert.equal(checkoutHelpLang('en', ['en-GB', 'rn', 'bem', 'uk-UA'], c), 'en');
  }
  assert.equal(checkoutHelpLang('en', ['en-US', 'ru', 'uk-UA'], 'UA'), 'uk');
  assert.equal(checkoutHelpLang('ru', ['uk'], 'UA'), 'uk');
  assert.equal(checkoutHelpLang('ru', ['ru-UA'], 'UA'), 'ru');
  assert.equal(checkoutHelpLang('en', ['en-US', 'ru-RU'], 'UA'), 'en');
  assert.equal(checkoutHelpLang('en', null, 'UA'), 'en');
});

test('the launcher is told about a checkout link and nothing else', () => {
  const sent = [];
  const win = (destroyed = false) => ({ isDestroyed: () => destroyed, webContents: { send: (c) => sent.push(c) } });
  const urls = [...read('src/config/urls.ts').matchAll(/'(https:\/\/checkout\.dodopayments\.com\/buy\/[^']+)'/g)].map((m) => m[1]);
  assert.ok(urls.length >= 18, String(urls.length));
  for (const u of urls) {
    assert.equal(tellLauncherCheckoutOpened(u, () => win()), true, u);
    // The link a saved key really opens, from the function that signs it.
    const signed = withUpgradeLink(u, { ok: true, token: 'a.b-c_d', email: 'x@example.com' });
    assert.notEqual(signed, u);
    assert.equal(tellLauncherCheckoutOpened(signed, () => win()), true, signed);
  }
  assert.deepEqual(new Set(sent), new Set(['checkout-opened']));
  sent.length = 0;
  for (const u of ['https://heynatively.com/pricing', 'mailto:x@example.com', '', null]) assert.equal(tellLauncherCheckoutOpened(u, () => win()), false);
  assert.equal(tellLauncherCheckoutOpened(urls[0], () => null), false);
  assert.equal(tellLauncherCheckoutOpened(urls[0], () => win(true)), false);
  assert.equal(tellLauncherCheckoutOpened(urls[0], () => { throw new Error('no window yet'); }), false);
  assert.deepEqual(sent, []);
});

test('both ways a link leaves the app tell it, once the link has opened; the address is asked afresh', () => {
  const ipc = read('electron/ipcHandlers.ts');
  const h = ipc.slice(ipc.indexOf("safeHandle('open-external'"), ipc.indexOf("safeHandle('open-external'") + 4200);
  assert.ok(h.indexOf('await shell.openExternal(tagged.url)') < h.indexOf('tellLauncherCheckoutOpened(url,'));
  // window.open from a card (the upgrade cards in premium/src) lands in the window-open handler.
  const main = read('electron/main.ts');
  const out = main.slice(main.indexOf('function sendLinkOutside('), main.indexOf('function sendLinkOutside(') + 1600);
  assert.match(out, /if \(!opened\)[^\n]*\n\s*else tellLauncherCheckoutOpened\(url,/);
  assert.match(ipc, /safeHandle\('checkout-geo', async \(\) => \{\s*const devUrl = devGeoUrl\(\);\s*return fetchCheckoutGeo\(devUrl \? \{ url: devUrl \} : \{\}\);/);
  const preload = read('electron/preload.ts');
  assert.match(preload, /ipcRenderer\.on\('checkout-opened', subscription\)/);
  assert.match(preload, /ipcRenderer\.invoke\('checkout-geo'\)/);
});

test('the popup: one card at a time, no remembered picture, the keyboard, and "No, it worked"', () => {
  const p = read('src/components/CheckoutHelpPrompt.tsx');
  const h = read('src/hooks/useCheckoutReturn.ts');
  assert.match(p, /slot: 'checkout_help',\s*decide: blockedCheckoutHere/);
  assert.match(h, /claimExternalCard\(slot, \{ force: true \}\)/);
  // Over the card it was bought from (the guide and the trial card stay up), never over a meeting or a newer card.
  assert.match(h, /return !meeting && \(card === null \|\| card === soldFrom\)/);
  assert.match(h, /soldFrom = cardOnScreen\(\);\s*t\.opened\(/);
  assert.equal(h.match(/releaseExternalCard\(slot\)/g).length, 2, 'when it closes, and if the window goes');
  assert.match(p, /setCopied\(false\);\s*closed\(\);/);
  assert.match(p, /keepPictures=\{false\}/);
  assert.match(h, /focusBefore\.current\?\.blur\(\);\s*latest\.current\.show\(what\)/);
  assert.match(p, /onOpened=\{\(\) => cardRef\.current\?\.focus/);
  assert.match(p, /const worked = \(\) => \{\s*try \{ localStorage\.setItem\(CHECKOUT_REGION_OVERRIDE_KEY, 'off'\)/);
  assert.match(p, /onClick=\{worked\}/);
  assert.match(p, /stopImmediatePropagation\(\);\s*setOpen\(false\);[\s\S]{0,80}addEventListener\('keydown', onKey, true\)/);
});

test('mounted once, at the launcher root; nothing is added beside the plans', () => {
  const app = read('src/App.tsx');
  assert.equal(app.match(/<CheckoutHelpPrompt \/>/g)?.length, 1);
  assert.match(app, /\(isLauncherWindow \|\| isDefault\) && <CheckoutHelpPrompt \/>/);
  for (const f of ['settings/NativelyApiSettings', 'settings/NativelyProSettings', 'upgrade/UnlockProPlans', 'trial/FreeTrialModal']) {
    assert.doesNotMatch(read(`src/components/${f}.tsx`), /checkoutRegion|CheckoutHelp/, f);
  }
});
