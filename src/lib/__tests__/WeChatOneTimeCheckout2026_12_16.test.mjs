// WeChat Pay / Alipay one-time checkout links (2026-12-16).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { looksLikeMainlandChina, oneTimeLinkLabel, MAINLAND_CHINA_TIME_ZONES, resolveWeChatBuyer, detectWeChatBuyer } from '../wechatCheckout.mjs';
import { createIpCountryLookup, parseIpCountry, IP_COUNTRY_URL } from '../ipCountry.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(here, '..', '..', rel), 'utf8');

test('a mainland China time zone counts, whatever the language (a VPN does not change the clock)', () => {
  assert.equal(looksLikeMainlandChina({ timeZone: 'Asia/Shanghai', languages: ['en-US'] }), true);
  assert.equal(looksLikeMainlandChina({ timeZone: 'Asia/Urumqi', languages: [] }), true);
  assert.equal(looksLikeMainlandChina({ timeZone: 'PRC' }), true);
  assert.ok(MAINLAND_CHINA_TIME_ZONES.includes('Asia/Shanghai'));
});

test('a Simplified Chinese system language counts, anywhere in the list', () => {
  for (const l of ['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN', 'zh_CN', 'ZH-cn']) {
    assert.equal(looksLikeMainlandChina({ timeZone: 'America/New_York', languages: [l] }), true, l);
  }
  assert.equal(looksLikeMainlandChina({ timeZone: 'Europe/London', languages: ['en-GB', 'zh-CN'] }), true);
});

test('Hong Kong, Taiwan, Singapore and Traditional Chinese do not count', () => {
  assert.equal(looksLikeMainlandChina({ timeZone: 'Asia/Hong_Kong', languages: ['zh-HK'] }), false);
  assert.equal(looksLikeMainlandChina({ timeZone: 'Asia/Taipei', languages: ['zh-TW', 'zh-Hant'] }), false);
  assert.equal(looksLikeMainlandChina({ timeZone: 'Asia/Singapore', languages: ['en-SG'] }), false);
  assert.equal(looksLikeMainlandChina({ timeZone: 'America/Los_Angeles', languages: ['en-US'] }), false);
  assert.equal(looksLikeMainlandChina({}), false);
  assert.equal(looksLikeMainlandChina(), false);
});

test('the override forces it either way', () => {
  assert.equal(looksLikeMainlandChina({ timeZone: 'America/New_York', languages: ['en-US'], override: 'on' }), true);
  assert.equal(looksLikeMainlandChina({ timeZone: 'Asia/Shanghai', languages: ['zh-CN'], override: 'off' }), false);
});

test('one wording for the link', () => {
  assert.match(oneTimeLinkLabel('month'), /WeChat Pay: 30 days, no auto-renew/);
  // Checkout opened with country=CN on 2026-12-17 offers WeChat but not Alipay
  // (Dodo has AlipayHK, for Hong Kong only), so the label must not promise it.
  assert.doesNotMatch(oneTimeLinkLabel('month'), /Alipay/);
  assert.doesNotMatch(oneTimeLinkLabel('year'), /Alipay/);
  assert.match(oneTimeLinkLabel('year'), /1 year, no auto-renew/);
});

test('every one-time link is a Dodo buy link for one of the six products', () => {
  const urls = read('config/urls.ts');
  const want = {
    apiStandardOnce: 'pdt_0NuAq09jluspVCetnRaVf',
    apiProOnce: 'pdt_0NuAq7KBY4h3FcuSoCZAn',
    apiMaxOnce: 'pdt_0NuAq7MhxcJpiKte0hDfa',
    apiUltraOnce: 'pdt_0NuAq7PWRLOFBXuPoeDhg',
    apiUnlimitedOnce: 'pdt_0NuAq7SIiS6ZiIzVDKRCX',
    proYearOnce: 'pdt_0NuAq7WeQ23g6fQiZrndo',
  };
  for (const [k, id] of Object.entries(want)) {
    assert.match(urls, new RegExp(`${k}: 'https://checkout\\.dodopayments\\.com/buy/${id}'`), k);
  }
});

test('the one-time link sits beside the subscription button, never instead of it', () => {
  const api = read('components/settings/NativelyApiSettings.tsx');
  assert.match(api, /useWeChatBuyer\(\)/);
  assert.match(api, /ONE_TIME_URLS\[plan\.planKey\]/);
  // Monthly view only: there is no one-time version of a yearly API plan.
  assert.match(api, /wechatBuyer && !yearly/);
  const pro = read('components/settings/NativelyProSettings.tsx');
  assert.match(pro, /CHECKOUT_URLS\.proYearOnce/);
  const unlock = read('components/upgrade/UnlockProPlans.tsx');
  assert.match(unlock, /onceUrl/);
});

// ── Third signal: the internet address (Evin, 2026-12-16) ──────────────────

test('a China internet address adds the link; the override off still wins', () => {
  assert.equal(looksLikeMainlandChina({ timeZone: 'Europe/London', languages: ['en-GB'], ipCountry: 'CN' }), true);
  assert.equal(looksLikeMainlandChina({ timeZone: 'Europe/London', languages: ['en-GB'], ipCountry: 'HK' }), false);
  assert.equal(looksLikeMainlandChina({ ipCountry: 'CN', override: 'off' }), false);
});

test('resolveWeChatBuyer asks the address only when time zone and language say no, and a failure is a no', { skip: detectWeChatBuyer() && 'this machine is set to China, so the address is never asked' }, async () => {
  let asked = 0;
  assert.equal(await resolveWeChatBuyer(async () => { asked++; return 'CN'; }), true);
  assert.equal(await resolveWeChatBuyer(async () => { asked++; return 'US'; }), false);
  assert.equal(await resolveWeChatBuyer(async () => { asked++; throw new Error('offline'); }), false);
  assert.equal(await resolveWeChatBuyer(() => null), false);
  assert.equal(await resolveWeChatBuyer(undefined), false);
  assert.equal(asked, 3);
});

test('parseIpCountry takes only a two-letter country', () => {
  assert.equal(parseIpCountry({ country: 'CN' }), 'CN');
  for (const bad of [{ country: 'cn' }, { country: 'T1' }, { country: 'CHN' }, { country: null }, {}, null, 'CN', 42]) {
    assert.equal(parseIpCountry(bad), null, JSON.stringify(bad));
  }
});

test('the lookup asks heynatively.com/geo once, keeps a country, retries after a failure, never throws', async () => {
  assert.equal(IP_COUNTRY_URL, 'https://heynatively.com/geo');
  const answers = [new Error('offline'), { ok: false }, { ok: true, json: async () => ({ country: 'CN' }) }];
  const urls = [];
  const lookup = createIpCountryLookup({
    fetchImpl: async (url) => { urls.push(url); const a = answers.shift(); if (a instanceof Error) throw a; return a; },
  });
  assert.equal(await lookup(), null);
  assert.equal(await lookup(), null);
  assert.equal(await lookup(), 'CN');
  assert.equal(await lookup(), 'CN');
  assert.equal(urls.length, 3);
  assert.ok(urls.every((u) => u === 'https://heynatively.com/geo'));
});

test('a lookup that hangs gives up after the timeout', async () => {
  const lookup = createIpCountryLookup({
    timeoutMs: 20,
    fetchImpl: (_url, { signal }) => new Promise((_res, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')))),
  });
  assert.equal(await lookup(), null);
});

test('two lookups at once share one request', async () => {
  let calls = 0;
  const lookup = createIpCountryLookup({ fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ country: 'DE' }) }; } });
  const [a, b] = await Promise.all([lookup(), lookup()]);
  assert.deepEqual([a, b, calls], ['DE', 'DE', 1]);
});

test('the main process answers ip-country and the preload exposes it', () => {
  const handlers = readFileSync(path.join(here, '..', '..', '..', 'electron', 'ipcHandlers.ts'), 'utf8');
  assert.match(handlers, /safeHandle\('ip-country', async \(\): Promise<string \| null> => lookupIpCountry\(\)\)/);
  assert.match(handlers, /createIpCountryLookup\(devUrl \? \{ url: devUrl \} : \{\}\)/);
  // The address override is for development builds only.
  assert.match(handlers, /const devGeoUrl = \(\): string \| undefined => \(!app\.isPackaged \? process\.env\.NATIVELY_IP_COUNTRY_URL : undefined\);/);
  const preload = readFileSync(path.join(here, '..', '..', '..', 'electron', 'preload.ts'), 'utf8');
  assert.match(preload, /getIpCountry: \(\): Promise<string \| null> => ipcRenderer\.invoke\('ip-country'\)/);
  const hook = read('hooks/useWeChatBuyer.ts');
  assert.match(hook, /resolveWeChatBuyer\(\(\) => window\.electronAPI\?\.getIpCountry\?\.\(\)/);
});
