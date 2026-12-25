// Settings says email, chat, banking and sign-in pages are never captured by
// themselves, and coding pages are. Both, on real addresses.
// Run: node --test src/__tests__/private-pages.test.mjs  (after build:test)
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml } from './fake-html.mjs';

const { smartCapture } = await import('../../dist-test/capture/smart-capture.js');
const { gatherPageSignals } = await import('../../dist-test/capture/page-signals.js');

const EDITOR = '<div class="monaco-editor"><div class="view-lines"><div class="view-line">def solve(a):</div><div class="view-line">    return a</div></div></div>';
const visit = (url, html, options = {}) => {
  const document = parseHtml(`<body>${html}</body>`, { title: options.title ?? '', url });
  return smartCapture({ document, host: new URL(url).hostname, url, title: options.title ?? '', contextId: 'c', capturedAt: 0, captureMode: 'auto', autoEligibleOnly: true, fullPageMode: options.fullPage === true });
};

describe('with "Full page context" on, private pages are still left out', () => {
  for (const url of [
    'https://mail.google.com/mail/u/0/',
    'https://outlook.cloud.microsoft/mail/',
    'https://www.icloud.com/mail/',
    'https://webmail.example.org/?_task=mail',
    'https://teams.cloud.microsoft/v2/',
    'https://messages.google.com/web/conversations/3',
    'https://www.linkedin.com/messaging/thread/2',
    'https://x.com/messages/12-34',
    'https://netbanking.hdfcbank.com/netbanking/entry',
    'https://bank.barclays.co.uk/olb/balances/',
    'https://meine.deutsche-bank.de/trxm/db/',
    'https://online.citi.com/US/ag/dashboard',
    'https://vault.bitwarden.com/#/vault',
    'https://leetcode.com/accounts/login/?next=/problems/two-sum/',
  ]) {
    test(url, () => {
      const r = visit(url, '<h1>Yours</h1><p>Balance 1,42,110.00</p>', { fullPage: true });
      assert.equal(r.blocked, true);
      assert.equal(r.dom, '');
      assert.equal(r.safeMetadata, undefined, 'nor is it described to a classifier');
    });
  }

  for (const url of ['https://www.linkedin.com/jobs/view/123', 'https://x.com/nasa', 'https://www.icloud.com/pages/', 'https://dropbox.com/messages-guide', 'https://en.wikipedia.org/wiki/Bank']) {
    test(`${url} is an ordinary page`, () => {
      const r = visit(url, '<h1>Text</h1><p>Some words of an ordinary page.</p>', { fullPage: true });
      assert.equal(r.blocked, false);
      assert.match(r.dom, /ordinary page/);
    });
  }
});

describe('a coding task about cards, payments or expiry is a coding page', () => {
  for (const [title, url, text] of [
    ['Time Cache - LeetCode', 'https://leetcode.com/problems/time-cache/', 'Design a cache whose entries have an expiry time. Example 1: get(1)'],
    ['Validate Credit Card Number | Codewars', 'https://www.codewars.com/kata/5418a1dd6d8216e18a0012b2/train/python', 'Check a credit card number with the Luhn formula. Constraints: n is a whole number'],
    ['Payment Processing | HackerRank', 'https://www.hackerrank.com/challenges/payment-processing/problem', 'Example 1: two payments'],
    ['Sign In Log | GeeksforGeeks', 'https://www.geeksforgeeks.org/problems/login-attempts/1', 'Example 1: three attempts'],
  ]) {
    test(url, () => {
      const r = visit(url, `<p>${text}</p>${EDITOR}`, { title });
      assert.equal(r.blocked, false, r.candidate.reasons.join('; '));
      assert.equal(r.candidate.autoPolicy, 'auto', r.candidate.reasons.join('; '));
      assert.match(r.dom, /def solve\(a\):\n    return a/);
    });
  }

  test('the same words on any other page still block it', () => {
    assert.equal(visit('https://shop.example.com/step-3', '<p>Card number, expiry, CVV</p>', { fullPage: true }).blocked, true);
    assert.equal(visit('https://leetcode.com/subscribe/', '<p>Card number, expiry, CVV</p>', { fullPage: true }).blocked, true);
  });
});

test('an input is a card field by its name, not by a word that holds "card"', () => {
  const has = (attributes) => {
    const input = { getAttribute: (name) => attributes[name] ?? null };
    return gatherPageSignals({ querySelector: () => null, querySelectorAll: () => [input] }, '', '').hasCardInput;
  };
  for (const name of ['cardNumber', 'card_number', 'creditcard', 'cc-card', 'newCardHolder', 'discard-old-card']) assert.equal(has({ name }), true, name);
  for (const id of ['discard-changes', 'flashcard-search', 'wildcard', 'post_card']) assert.equal(has({ id }), false, id);
});
