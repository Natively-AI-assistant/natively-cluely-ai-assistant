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
    'https://online.usbank.com/Auth/dashboard',
    'https://www.dkb.de/banking',
    'https://app.mercury.com/dashboard',
    'https://www.firstnational.bank/accounts',
    'https://jobs.citi.com/login',
    'https://karriere.commerzbank.de/login',
    'https://www.ing.de/hilfe/',
    'https://www.hsbc.co.uk/mortgages',
    'https://www.revolut.com/app/jobs/42',
    'https://banking.dkb.de/karriere-sparen',
    // A state bank is on an authority's address, and "Volkswagenbank" ends like "gene bank".
    'https://internetbanking.caixa.gov.br/sinbc/#!nb/home',
    'https://ebanking.indiapost.gov.in/corp/Finacle',
    'https://www.volkswagenbank.de/de/konto.html',
    // Real banks whose name ends in one of the short words that are none by themselves (2026-12-26).
    'https://www.eastwestbank.com/accounts', 'https://www.suedwestbank.de/konto', 'https://www.midwestbank.com/accounts', 'https://www.lakeviewbank.com/accounts',
    'https://www.dkb.de/antrag/stellen',
    'https://www.santander.com/solicitud/empleo',
    'https://simple-bank.example.com/accounts',
    'https://my-bank-login.example.com/',
    'https://www.bankwest.com.au/personal/accounts', 'https://trader.degiro.nl/trader/#/portfolio', 'https://app.scalable.capital/broker/',
    'https://www.vr.de/konto', 'https://www.landsbankinn.is/konto', 'https://app.trading212.com/', 'https://banking.careers-union.example/konto',
    // Large banks whose address does not say "bank", and every Sparkasse (2026-12-25).
    'https://www.sparkasse-koelnbonn.de/de/home/onlinebanking/finanzstatus.html',
    'https://www.berliner-sparkasse.de/de/home/onlinebanking/finanzstatus.html',
    'https://www.sskm.de/de/home/onlinebanking/finanzstatus.html',
    'https://george.sparkasse.at/overview',
    'https://kunde.comdirect.de/itx/persoenlicherbereich/anzeigen',
    'https://www.abnamro.nl/mijn-abnamro/mijn-overzicht/',
    'https://particulares.bancosantander.es/nhb/posicion-global',
    'https://web.bbva.es/index.html',
    'https://www.caisse-epargne.fr/espace-client/compte',
    'https://particuliers.sg.fr/restitution/cns_listePrestation.html',
    'https://www.intesasanpaolo.com/it/persone-e-famiglie/area-clienti/home',
    'https://www.postfinance.ch/ap/ba/ob/html/finance/home',
    'https://secure.halifax-online.co.uk/personal/a/account_overview_personal/',
    'https://internetpf5.itau.com.br/router-app/router',
    'https://www.ipko.pl/ipko3/home',
    'https://accweb.mouv.desjardins.com/sommaire',
    'https://kite.zerodha.com/holdings',
    'https://www.ubs.com/de/home/konten',
    'https://www.revolut.com/blogs-of-mine',
    'https://www.fastmail.com/mail/Inbox',
    'https://mail.example.org/inbox/archives-2026',
    'https://www.x.com/messages/12-34',
    'https://passwords.google.com/',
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

  for (const url of ['https://www.linkedin.com/jobs/view/123', 'https://x.com/nasa', 'https://www.icloud.com/pages/', 'https://dropbox.com/messages-guide', 'https://en.wikipedia.org/wiki/Bank',
    // A bank's job postings and developer pages, banks of another kind, demos, the archives of mailing lists.
    'https://www.revolut.com/careers/position/software-engineer-1234/', 'https://n26.com/en/careers/positions/4567', 'https://www.coinbase.com/careers/positions/5432/', 'https://jobs.citi.com/job/new-york/java-developer/287/123', 'https://careers.usbank.com/global/en/job/123/Software-Engineer', 'https://docs.kraken.com/api/docs/guides/spot-rest-intro',
    // Shops, towns, charities and standards with "bank" in the name were left out without a word (2026-12-25).
    'https://www.powerbank-shop.de/anker-20000', 'https://www.gartenbank.de/teak', 'https://www.burbank.com/', 'https://www.eyebank.org/', 'https://www.milkbank.org/',
    'https://standards.openbanking.org.uk/api-specifications/', 'https://openbanking.atlassian.net/wiki/spaces/DZ/overview', 'https://bank-holidays.org.uk/',
    'https://www.riverbankcomputing.com/static/Docs/PyQt6/', 'https://left-bank.com/menu', 'https://www.sitzbank-shop.de/leder',
    'https://www.53.com/content/fifth-third/en/careers.html', 'https://www.sc.com/en/global-careers/', 'https://seb.se/karriar', 'https://www.bankinter.com/trabaja-con-nosotros',
    'https://apis.developer.nedbank.co.za/', 'https://tech.groww.in/how-we-scale',
    // The same in the language of the bank (2026-12-25).
    'https://karriere.commerzbank.de/stellenangebote/softwareentwickler-1', 'https://www.commerzbank.de/karriere/stelle/1', 'https://www.ing.de/ueber-uns/karriere/', 'https://www.dkb.de/karriere/softwareentwickler', 'https://www.dkb.de/ueber-uns/karriere',
    'https://group.bnpparibas/emploi-carriere/offre-emploi/ingenieur', 'https://recrutement.boursobank.com/offre/1', 'https://www.kutxabank.es/empleo/oferta-1', 'https://empleo.openbank.es/oferta/1', 'https://vagas.nubank.com.br/1', 'https://carreiras.citi.com/vaga/1',
    'https://www.sparkasse-koelnbonn.de/de/home/ihre-sparkasse/karriere.html', 'https://karriere.sparkasse-bremen.de/stellen/1', 'https://www.ubs.com/global/en/careers.html', 'https://www.postfinance.ch/en/about-us/careers.html', 'https://jobs.ubs.com/job/1',
    'https://github.com/acme/online-banking', 'https://github.com/acme/sparkasse-client', 'https://zerodha.com/varsity/chapter/1', 'https://www.bbva.com/es/innovacion/1',
    'https://www.sparkasse.de/ueber-uns/karriere.html', 'https://www.kotak.com/en/about-us/careers.html', 'https://www.ing.nl/de-ing/werken-bij', 'https://mercury.com/blog/how-we-build', 'https://api.mercury.com/docs', 'https://www.coinbase.com/blog/how-we-scale',
    'https://question-bank.collegeboard.org/', 'https://www.phrasebank.manchester.ac.uk/', 'https://www.ukbiobank.ac.uk/', 'https://www.nationalevacaturebank.nl/vacature/1', 'https://datenbank.example.de/kurs',
    'https://data.worldbank.org/indicator/NY.GDP.MKTP.CD', 'https://databank.worldbank.org/source/world-development-indicators', 'https://www.ibquestionbank.com/q/12', 'https://www.jobbank.gc.ca/jobposting/1', 'https://simple-bank.vercel.app/', 'https://mail.python.org/archives/list/python-dev@python.org/thread/ABC/', 'https://mail.openjdk.org/pipermail/jdk-dev/2026-January/1.html']) {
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
