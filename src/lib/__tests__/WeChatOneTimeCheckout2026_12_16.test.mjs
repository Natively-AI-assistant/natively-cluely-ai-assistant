// WeChat Pay / Alipay one-time checkout links (2026-12-16).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { looksLikeMainlandChina, oneTimeLinkLabel, MAINLAND_CHINA_TIME_ZONES } from '../wechatCheckout.mjs';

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
  assert.match(oneTimeLinkLabel('month'), /WeChat Pay or Alipay: 30 days, no auto-renew/);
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
  assert.match(api, /detectWeChatBuyer\(\)/);
  assert.match(api, /ONE_TIME_URLS\[plan\.planKey\]/);
  // Monthly view only: there is no one-time version of a yearly API plan.
  assert.match(api, /wechatBuyer && !yearly/);
  const pro = read('components/settings/NativelyProSettings.tsx');
  assert.match(pro, /CHECKOUT_URLS\.proYearOnce/);
  const unlock = read('components/upgrade/UnlockProPlans.tsx');
  assert.match(unlock, /onceUrl/);
});
