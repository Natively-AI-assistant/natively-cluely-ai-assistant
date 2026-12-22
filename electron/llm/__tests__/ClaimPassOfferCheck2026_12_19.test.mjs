// An offering the draft denied is answered with "I'll check", not dropped (2026-12-19).
//
// Sales, typed: "what do i say if she asks for a free trial" was drafted as "We don't have a free trial to offer, but
// what I can do is put the annual figure in writing". The sheet says nothing about a trial, so the later claim pass
// removed the denial, and the shown reply offered the written quote without a word on the trial. Rule 4 of the pass
// had no shape for a removed "we don't offer that". It gains one sentence, and only when the draft itself holds such
// a sentence, in Sales and Call Center: every other pass reads the text it read before.
// String work only: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ClaimPassOfferCheck2026_12_19.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  claimVerifierSystemPrompt, claimVerifierInstructionsForDraft, draftDeniesAnOffering, acceptVerifiedAnswer, OFFER_DENIAL_RE, OWN_RECORD_MODES,
} from '../../../dist-electron/electron/llm/claimVerifier.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = fs.readFileSync(path.join(HERE, '..', '..', 'IntelligenceEngine.ts'), 'utf8');
const IPC = fs.readFileSync(path.join(HERE, '..', '..', 'ipcHandlers.ts'), 'utf8');
const TRIAL = 'We don\'t have a free trial to offer, but what I can do is put the annual figure in writing so you can see the full cost before you commit.';
const forDraft = (mode, surface, draft, env = {}) => claimVerifierInstructionsForDraft(claimVerifierSystemPrompt(mode, surface, {}), mode, draft, env);
const SENTENCE = 'For whether the product or the company offers, includes or allows something the other person asked about: one short sentence that they will check that and come back on it, then what the draft offers instead.';

describe('which drafts get the extra sentence', () => {
  test('a denial of an offering, in Sales and Call Center', () => {
    for (const d of [TRIAL, 'We don\'t run a free trial, but the annual rate brings it to 9 a head.', 'There\'s no minimum term on the contract itself.', 'There isn\'t a lower bundle I can quote you.', 'We do not offer phone support at weekends.']) {
      assert.equal(draftDeniesAnOffering('sales', d, {}), true, d);
      assert.equal(draftDeniesAnOffering('call-center', d, {}), true, d);
    }
  });
  test('not a draft without one', () => {
    // A refusal is not a trigger: with the sentence the pass replaced "I can't go to eight a head" by "I'll check".
    for (const d of ['I can\'t do 20 percent off, but here\'s what I can offer.', 'I can\'t go to eight a head, I\'m afraid.', 'Chain is 10 a head. [[GIST]] there is no discount', 'Chain is 10 per staff member a month, and annual billing takes 10% off.', 'I don\'t have the trial length in front of me, so let me check that.', 'Yes, you did. When he asked how fast you deliver, you said two working days.', '', undefined]) {
      assert.equal(draftDeniesAnOffering('sales', d, {}), false, String(d));
    }
  });
  test('not the other modes', () => {
    for (const m of ['general', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) assert.equal(draftDeniesAnOffering(m, TRIAL, {}), false, m);
  });
  test('NATIVELY_CLAIM_PASS_OFFER_CHECK=0 turns it off', () => {
    assert.equal(draftDeniesAnOffering('sales', TRIAL, { NATIVELY_CLAIM_PASS_OFFER_CHECK: '0' }), false);
  });
  test('"I don\'t have it in front of me" is not a denial of an offering', () => {
    assert.equal(OFFER_DENIAL_RE.test('I don\'t have the fastest speed in front of me'), false);
  });
});

describe('the instructions', () => {
  test('the sentence is in rule 4 only for such a draft', () => {
    for (const surface of ['typed', 'spoken']) {
      const withIt = forDraft('sales', surface, TRIAL);
      const plain = forDraft('sales', surface, 'Chain is 10 per staff member a month.');
      assert.equal(withIt.includes(SENTENCE), true, surface);
      assert.equal(plain.includes(SENTENCE), false, surface);
      assert.equal(withIt.replace(' ' + SENTENCE, ''), plain, surface);
      assert.equal(plain, claimVerifierSystemPrompt('sales', surface, {}), surface);
      assert.match(withIt, /4\. If removing the listed phrases leaves what was asked without an answer[^\n]*For whether the product or the company offers/);
    }
  });
  test('with or without a loaded file: the sentence arrives in Sales and Call Center on both surfaces', () => {
    for (const mode of ['sales', 'call-center']) for (const surface of ['typed', 'spoken']) for (const noDocuments of [true, false]) {
      const plain = claimVerifierSystemPrompt(mode, surface, { noDocuments });
      const withIt = claimVerifierInstructionsForDraft(plain, mode, TRIAL, {});
      assert.equal(withIt.includes(SENTENCE), true, mode + ' ' + surface + ' ' + noDocuments);
      assert.equal(withIt.replace(' ' + SENTENCE, ''), plain, mode + ' ' + surface + ' ' + noDocuments);
    }
  });
  test('nothing about what gets listed changes', () => {
    const withIt = forDraft('sales', 'typed', TRIAL);
    const plain = claimVerifierSystemPrompt('sales', 'typed', {});
    const upTo = (s) => s.slice(0, s.indexOf('Step 2, after a line containing only'));
    assert.equal(upTo(withIt), upTo(plain));
  });
  test('the other modes read the same text with or without the draft', () => {
    for (const m of ['general', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) for (const surface of ['typed', 'spoken']) {
      assert.equal(forDraft(m, surface, TRIAL), claimVerifierSystemPrompt(m, surface, {}), `${m} ${surface}`);
    }
  });
});

describe('the app passes the draft and ships the edit', () => {
  test('both call sites hand the draft to the instructions', () => {
    assert.match(ENGINE, /cv\.claimVerifierInstructionsForDraft\(cv\.claimVerifierSystemPrompt\(opts\.modeId, 'spoken', \{ noDocuments \}\), opts\.modeId, opts\.answer\)/);
    assert.match(IPC, /cv\.claimVerifierInstructionsForDraft\(cv\.claimVerifierSystemPrompt\(cvMode, 'typed', \{ noDocuments: cv\.materialHasNoDocuments\(composed\.user\) \}\), cvMode, finalText\)/);
  });
  test('the switch leaves the instructions as they were', () => {
    assert.equal(forDraft('sales', 'typed', TRIAL, { NATIVELY_CLAIM_PASS_OFFER_CHECK: '0' }), claimVerifierSystemPrompt('sales', 'typed', {}));
  });
  test('the deferral rail runs only for the speaker\'s own record, so Sales and Call Center keep the sentence', () => {
    assert.match(ENGINE, /question: cv\.OWN_RECORD_MODES\.has\(opts\.modeId\) \? opts\.question : undefined/);
    assert.equal(OWN_RECORD_MODES.has('sales'), false);
    assert.equal(OWN_RECORD_MODES.has('call-center'), false);
    const edited = 'UNSUPPORTED: We don\'t have a free trial to offer [past]\nCONFLICT: none\n---\nI\'ll check on a free trial and come back to you, but what I can do is put the annual figure in writing so you can see the full cost before you commit.';
    const r = acceptVerifiedAnswer({ original: TRIAL, edited, material: '- Chain: 10 per staff member a month.' });
    assert.equal(r.accepted, true);
    assert.match(r.text, /^I'll check on a free trial and come back to you/);
  });
});
