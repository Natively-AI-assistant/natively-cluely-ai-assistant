// "Will you pay for all the food that went off?" (2026-12-20).
//
// The support sheet lists spoiled food neither as covered nor as excluded. The draft said "I'm afraid the plan doesn't
// cover spoiled food". The later claim pass listed that sentence as unsupported and kept it: a firm no was shown in 6
// of 10 recordings. The pass already has a sentence for a denied offering ("they will check that and come back on
// it"), added only when the draft holds "we don't offer" or "there is no". The same sentence is now added when the
// draft says something "isn't covered" or "doesn't cover". Replayed on the 37 distinct recorded drafts that say so,
// three times each way: the food reply says they will check, 9 of 12 against 2 of 12; the denials the sheet does state
// (a dent, surge damage without a protector) stay as written, 36 of 36 both ways.
// NATIVELY_CLAIM_PASS_COVER_DENIAL=0 turns the pattern off. String work only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ClaimPassCoverDenial2026_12_20.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  claimVerifierSystemPrompt, claimVerifierInstructionsForDraft, draftDeniesAnOffering, acceptVerifiedAnswer, editMayDropNotKnownAside, ASIDE_CHECK_RE, COVER_DENIAL_RE, OFFER_DENIAL_RE,
} from '../../../dist-electron/electron/llm/claimVerifier.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'claimVerifier.ts'), 'utf8');
const SENTENCE = 'For whether the product or the company offers, includes or allows something the other person asked about: one short sentence that they will check that and come back on it, then what the draft offers instead.';
const forDraft = (mode, surface, draft, env = {}) => claimVerifierInstructionsForDraft(claimVerifierSystemPrompt(mode, surface, {}), mode, draft, env);
const FOOD = [
  'I\'m afraid the plan doesn\'t cover spoiled food, so that wouldn\'t be part of the claim. What it does cover is the fridge repair or a like-for-like replacement, up to the R6,000 limit.',
  'I\'m afraid food spoilage isn\'t something the plan covers. The cover is for the appliance repair itself, up to the R6,000 limit.',
  'The plan doesn\'t cover food spoilage, so I\'m afraid the food that went off isn\'t something we can pay for.',
  'Spoiled food isn\'t covered, I\'m afraid.',
  'The fee does not include installation.',
  'That wouldn\'t be covered under Basic.',
  'Delivery isn’t included in the quote.',
];

describe('which drafts get the sentence', () => {
  test('a draft that says something is not covered or not included, in Sales and Call Center', () => {
    let seen = 0;
    for (const d of FOOD) {
      assert.equal(OFFER_DENIAL_RE.test(d), false, `only the new pattern reads this: ${d}`);
      for (const mode of ['sales', 'call-center']) {
        assert.equal(draftDeniesAnOffering(mode, d, {}), true, d);
        for (const surface of ['spoken', 'typed']) { assert.equal(forDraft(mode, surface, d).split(SENTENCE).length, 2, `${mode} ${surface} ${d}`); seen++; }
      }
    }
    assert.equal(seen, FOOD.length * 4);
  });
  test('the [[GIST]] line is not read', () => {
    assert.equal(draftDeniesAnOffering('call-center', 'I\'ll check that and come back to you.\n[[GIST]] Food spoilage isn\'t covered', {}), false);
  });
  test('not a draft without such a sentence', () => {
    for (const d of [
      'Yes, Home Plus includes accidental damage, and it covers up to 8 appliances.',
      'I can\'t go to eight a head, I\'m afraid.',
      'The call-out fee is R350 per repair visit on Basic.',
      'I\'ll check whether spoiled food is covered and come back to you on that.',
      'That is covered on Home Plus, up to R12,000.',
      'We cover up to 4 appliances on Home.',
    ]) assert.equal(draftDeniesAnOffering('call-center', d, {}), false, d);
  });
  test('not the other modes', () => {
    for (const mode of ['general', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) {
      assert.equal(draftDeniesAnOffering(mode, FOOD[0], {}), false, mode);
      assert.equal(forDraft(mode, 'spoken', FOOD[0]), claimVerifierSystemPrompt(mode, 'spoken', {}), mode);
    }
  });
  test('the switch turns this pattern off and leaves the older one on', () => {
    const env = { NATIVELY_CLAIM_PASS_COVER_DENIAL: '0' };
    for (const d of FOOD) {
      assert.equal(draftDeniesAnOffering('call-center', d, env), false, d);
      assert.equal(forDraft('call-center', 'spoken', d, env), claimVerifierSystemPrompt('call-center', 'spoken', {}), d);
    }
    assert.equal(draftDeniesAnOffering('sales', 'We don\'t have a free trial to offer.', env), true);
    assert.equal(draftDeniesAnOffering('sales', FOOD[0], { NATIVELY_CLAIM_PASS_OFFER_CHECK: '0' }), false);
  });
  test('the pass text is the same as for the older trigger: no second sentence, nothing else changed', () => {
    for (const mode of ['sales', 'call-center']) for (const surface of ['spoken', 'typed']) {
      assert.equal(forDraft(mode, surface, FOOD[0]), forDraft(mode, surface, 'We don\'t have a free trial to offer.'), `${mode} ${surface}`);
      assert.equal(forDraft(mode, surface, FOOD[0]).replace(' ' + SENTENCE, ''), claimVerifierSystemPrompt(mode, surface, {}), `${mode} ${surface}`);
    }
  });
});

describe('what is shown', () => {
  const material = 'MATERIAL:\n- Repair limit per claim: R6,000 on Basic and Home.\n- Not covered on any plan: cosmetic damage; damage from a power surge unless a surge protector was fitted.';
  test('the rewrite the pass gives with the sentence is accepted', () => {
    const original = FOOD[0] + ' Can I take your policy number and SA ID so I can open the claim?\n[[GIST]] Food spoilage isn\'t covered, only the fridge';
    const edited = 'UNSUPPORTED: the plan doesn\'t cover spoiled food [past]\nCONFLICT: none\n---\nI\'ll check whether spoiled food is covered and come back to you on that. What the plan does cover is the fridge repair or a like-for-like replacement, up to the R6,000 limit. Can I take your policy number and SA ID so I can open the claim?';
    const v = acceptVerifiedAnswer({ original, edited, material, question: 'Will you pay for all the food that went off?' });
    assert.equal(v.accepted, true); assert.equal(v.changed, true);
    assert.match(v.text, /^I'll check whether spoiled food is covered and come back to you on that\./);
    assert.ok(!/doesn't cover spoiled food|isn't covered/.test(v.text), 'the old chip that repeats the denial goes with it');
  });
  test('a denial the sheet states is left as written when the pass returns it unchanged', () => {
    const original = 'I\'m afraid not. Cosmetic damage like a dent isn\'t covered on any plan, so the technician won\'t be able to sort that out.';
    const v = acceptVerifiedAnswer({ original, edited: `UNSUPPORTED: none\nCONFLICT: none\n---\n${original}`, material, question: 'Can the technician sort that out while he is here?' });
    assert.equal(v.changed, false); assert.equal(v.text, original);
  });
});

// The second half (same day): in 3 of 4 recordings the pass DID take the denial out, and wrote "I'm afraid I don't have
// anything on food spoilage, so I can't confirm that either way. I can check your policy and come back to you."
// acceptVerifiedAnswer refuses an edit that brings in a "can't confirm" sentence, so the whole edit went and the false
// denial was shown. For a draft that denies an offering the sentence goes and the rest is shown; a sentence that also
// says they will check stays. Over the 169 distinct recorded drafts of that kind with a pass output, the shown text
// changes on 4, all of them this question.
describe('an edit that says "I can\'t confirm" on a denied offering', () => {
  const material = 'MATERIAL:\n- Repair limit per claim: R6,000 on Basic and Home.';
  const Q = 'Will you pay for all the food that went off?';
  const DRAFT = 'I\'m afraid food spoilage isn\'t covered on any of our plans, so we wouldn\'t pay for the food that went off. I can check your policy to confirm what\'s on it, but the claim itself would only cover the fridge repair.\n[[GIST]] Food spoilage isn\'t covered on any plan';
  const pass = (reply) => `UNSUPPORTED: food spoilage isn't covered on any of our plans [past]\nCONFLICT: none\n---\n${reply}`;
  const EDIT_A = 'I\'m afraid I don\'t have anything on food spoilage in the plan cover, so I can\'t confirm that either way. I can check your policy and come back to you on whether the food that went off is covered.';
  const EDIT_B = 'I\'m afraid I can\'t confirm from here whether food spoilage is covered, so I\'ll check that and come back to you. What I can tell you is that the repair itself is covered up to the R6,000 limit.';
  test('before: the edit is refused and the denial stays', () => {
    for (const e of [EDIT_A, EDIT_B]) {
      const v = acceptVerifiedAnswer({ original: DRAFT, edited: pass(e), material, question: Q });
      assert.equal(v.changed, false); assert.equal(v.reason, 'epistemic_introduced'); assert.equal(v.text, DRAFT);
    }
  });
  test('now: the "can\'t confirm" sentence goes, the check stays', () => {
    const v = acceptVerifiedAnswer({ original: DRAFT, edited: pass(EDIT_A), material, question: Q, dropNotKnownAside: true });
    assert.equal(v.changed, true);
    assert.equal(v.text.split('\n')[0], 'I can check your policy and come back to you on whether the food that went off is covered.');
    assert.ok(!/isn't covered on any/.test(v.text), 'the chip that repeats the denial is gone too');
  });
  test('a sentence that admits it and says they will check is the answer: kept whole', () => {
    const v = acceptVerifiedAnswer({ original: DRAFT, edited: pass(EDIT_B), material, question: Q, dropNotKnownAside: true });
    assert.equal(v.changed, true);
    assert.match(v.text, /^I'm afraid I can't confirm from here whether food spoilage is covered, so I'll check that and come back to you\. What I can tell you/);
  });
  test('an edit that is only the admission leaves nothing to show: refused as before', () => {
    const only = 'I\'m afraid I don\'t have anything on food spoilage in the plan cover here today.';
    const v = acceptVerifiedAnswer({ original: DRAFT, edited: pass(only), material, question: Q, dropNotKnownAside: true });
    assert.equal(v.changed, false); assert.match(v.reason, /^(?:epistemic|denial)_introduced$/); assert.equal(v.text, DRAFT);
  });
  test('the other rails still hold: a new figure is refused', () => {
    const v = acceptVerifiedAnswer({ original: DRAFT, edited: pass('I can\'t confirm that here. I can check your policy and come back to you, and the limit would be R9,000 for the food.'), material, question: Q, dropNotKnownAside: true });
    assert.equal(v.changed, false); assert.match(v.reason, /^new_number/);
  });
  test('an edit without such a sentence is judged as before', () => {
    const e = 'I\'ll check whether spoiled food is covered and come back to you on that. The claim itself would cover the fridge repair.';
    const a = acceptVerifiedAnswer({ original: DRAFT, edited: pass(e), material, question: Q });
    const b = acceptVerifiedAnswer({ original: DRAFT, edited: pass(e), material, question: Q, dropNotKnownAside: true });
    assert.deepEqual(a, b); assert.equal(a.changed, true);
  });
  test('when it applies: a draft that denies an offering, Sales and Call Center, and its switch', () => {
    const d = DRAFT;
    assert.equal(editMayDropNotKnownAside('call-center', d, {}), true);
    assert.equal(editMayDropNotKnownAside('sales', 'We don\'t have a free trial to offer.', {}), true);
    assert.equal(editMayDropNotKnownAside('call-center', 'The call-out fee is R350 on Basic.', {}), false);
    for (const mode of ['general', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) assert.equal(editMayDropNotKnownAside(mode, d, {}), false, mode);
    assert.equal(editMayDropNotKnownAside('call-center', d, { NATIVELY_CLAIM_PASS_DROP_ASIDE: '0' }), false);
    assert.equal(editMayDropNotKnownAside('call-center', d, { NATIVELY_CLAIM_PASS_OFFER_CHECK: '0' }), false);
    assert.ok(ASIDE_CHECK_RE.test('so I\'ll check that and come back to you') && !ASIDE_CHECK_RE.test('so I can\'t confirm that either way'));
  });
  test('both callers pass it; one switch', () => {
    const ENGINE = fs.readFileSync(path.join(HERE, '..', '..', 'IntelligenceEngine.ts'), 'utf8');
    const IPC = fs.readFileSync(path.join(HERE, '..', '..', 'ipcHandlers.ts'), 'utf8');
    assert.equal(ENGINE.split('dropNotKnownAside: cv.editMayDropNotKnownAside(opts.modeId, opts.answer)').length, 2);
    assert.equal(IPC.split('dropNotKnownAside: cv.editMayDropNotKnownAside(cvMode, finalText)').length, 2);
    assert.equal(SRC.split("env.NATIVELY_CLAIM_PASS_DROP_ASIDE !== '0'").length, 2);
  });
});

describe('the source', () => {
  test('one pattern, one switch, read in one place', () => {
    assert.equal(SRC.split('export const COVER_DENIAL_RE').length, 2);
    assert.equal(SRC.split("env.NATIVELY_CLAIM_PASS_COVER_DENIAL !== '0'").length, 2);
    assert.equal(SRC.split('COVER_DENIAL_RE.test(').length, 2);
    assert.ok(!SRC.includes('\x08'));
    assert.ok(COVER_DENIAL_RE instanceof RegExp);
  });
});
