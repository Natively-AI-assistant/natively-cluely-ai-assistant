// The answer's first word is not what the next question refers to (2026-12-17).
//
// Read back from 1,420 recorded requests of scripted meetings, 212 carried "(referring to: ...)" and most of the ones
// taken from the previous answer named that answer's first word:
//   "Is the venue fully paid?"  ->  "Not yet. We've paid the deposit ..."
//   "And the AV, is that locked in? (referring to: Not, named in the previous answer)"
// and the same for Last, Species, Onboarding, Sage; "on Saturday 19 June" gave "(referring to: Saturday)".
// The first word of a sentence is capitalised whatever it is, so that capital is no sign of a name. extractEntities has
// had that rule since 2026-09-24; previousAnswerReferent now has it too. A real name is still taken: after an opener
// ("Yes, Tomas is booked"), as a two-word name ("Atlas Search"), when the conversation capitalises it mid-sentence,
// or when the answer introduces it ("Ledgerline, a Go service").
// String work only: no platform branch, the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ReferentNotASentenceOpener2026_12_17.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = (rel) => pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence', rel)).href;
const { advance, resolveReference, appendTurn, previousAnswerReferent } = await import(dist('question/conversation-state.js'));

const scope = { userId: 'local', sessionId: 'm:referent-opener' };
function chain(...pairs) {
  let s = null;
  for (const [q, a] of pairs) {
    s = advance(s, { scope, question: q, at: 0 });
    if (a) s = { ...s, turns: appendTurn(s.turns, q, a), previousAnswerSummary: a.slice(0, 280) };
  }
  return s;
}

// [previous question, the answer the app gave, the next question, the word that was wrongly named]
const CAPTURED = [
  ['Is the venue fully paid?', "Not yet. We've paid the **$18,000 deposit** back on 20 January, and the **$27,000 balance** is due on 25 February.", 'And the AV, is that locked in?', 'Not'],
  ['What did it make last year?', "Last year's fete took **$6,800** and cost $1,900, so it cleared about **$4,900**.", 'Do you have enough volunteers for it?', 'Last'],
  ['When is the fete this year?', 'The summer fete is on **Saturday 19 June**. Last year\'s took $6,800 and cost $1,900.', 'What did it make last year?', 'Saturday'],
  ['Does the species of tree matter?', "Species wasn't a variable I tested. The study records that **71% of the trees** are **London plane**.", 'Do people actually feel cooler on those streets?', 'Species'],
  ['Which colour did you go for in the end?', "Sage green, in a matte finish. That's what I ordered on 20 February.", 'Will you be around when they come?', 'Sage'],
  ['How long until all four clinics are live?', 'Onboarding runs two to three weeks per clinic, so the total depends on how we sequence them.', 'Can we try it first?', 'Onboarding'],
  ['How many participants dropped out?', 'Eleven of the 240 dropped out before the second session.', 'Is there missing data?', 'Eleven'],
];

describe('a word that only opens the previous answer is not the referent', () => {
  for (const [pq, pa, q, word] of CAPTURED) {
    test(`"${pa.slice(0, 28)}..." does not make "${word}" the referent`, () => {
      const s = chain([pq, pa]);
      assert.notEqual(previousAnswerReferent(s), word);
      const r = resolveReference(q, s);
      assert.ok(!new RegExp(`referring to: ${word}\\b`).test(r.resolved), r.resolved);
      assert.ok(!r.resolved.includes('named in the previous answer'), r.resolved);
    });
  }

  // Heard and typed questions often have no question mark: the question ran on into the answer under it, and the answer's
  // first word counted as written mid-sentence (2026-12-24).
  test('nor when the question before it has no question mark', () => {
    for (const [pq, pa, q, word] of CAPTURED) {
      const s = chain([pq.replace('?', ''), pa]);
      assert.equal(previousAnswerReferent(s), undefined, word);
      assert.ok(!resolveReference(q, s).resolved.includes('named in the previous answer'), word);
    }
    assert.equal(previousAnswerReferent(chain(['tell me about Kafka', 'A log.'], ['is it fast', 'Kafka handles it.'])), 'Kafka', 'a name the conversation uses still counts');
  });

  test('a weekday, a month or a number word in the middle of the sentence is not the referent either', () => {
    assert.equal(previousAnswerReferent(chain(['When is it?', 'It is on Saturday 19 June.'])), undefined);
    assert.equal(previousAnswerReferent(chain(['How many came?', 'About Twenty, give or take.'])), undefined);
  });
});

describe('a real name in the previous answer is still the referent', () => {
  test('after an opener: "Yes, Tomas is booked"', () => {
    assert.equal(previousAnswerReferent(chain(['Is the electrician sorted?', 'Yes, Tomas is booked for the 15th and 16th of March.'])), 'Tomas');
  });

  test('a two-word name that opens the sentence: "Valmere City Council funded it"', () => {
    assert.equal(previousAnswerReferent(chain(['Who paid for this, and did they influence it?', 'Valmere City Council funded it, through a grant.'])), 'Valmere City');
  });

  test('a name in the middle of the sentence: "The second is Atlas Search"', () => {
    const s = chain(['Okay. What about the second one on your resume?', 'The second is Atlas Search, a Python relevance pipeline.']);
    assert.equal(previousAnswerReferent(s), 'Atlas Search');
    assert.match(resolveReference('And how did you test it?', s).resolved, /referring to: Atlas Search, named in the previous answer/);
  });

  test('a one-word name that opens the sentence counts when the conversation capitalises it mid-sentence', () => {
    const alone = chain(['Which plan would you put us on?', "Plus, given what you're trying to fix."]);
    assert.equal(previousAnswerReferent(alone), undefined);
    const known = chain(['What does it cost?', 'Standard is $89 a chair, and Plus is $129 with the waiting list.'], ['Which plan would you put us on?', "Plus, given what you're trying to fix."]);
    assert.equal(previousAnswerReferent(known), 'Plus');
  });

  test('a one-word name that the answer introduces: "Ledgerline, a Go service", "Atlas is a Python pipeline"', () => {
    assert.equal(previousAnswerReferent(chain(['Tell me about a project you are proud of.', 'Ledgerline, a Go reconciliation service I led at Brightpay.'])), 'Ledgerline');
    assert.equal(previousAnswerReferent(chain(['Okay. What about the second one?', 'Atlas is a Python relevance pipeline.'])), 'Atlas');
  });

  test('the same shape on an ordinary word the conversation also writes in lowercase is not a name', () => {
    const s = chain(['And how long does the onboarding take in total?', 'Onboarding is a two to three week job per clinic.']);
    assert.equal(previousAnswerReferent(s), undefined);
  });

  test('an acronym or an identifier that opens the sentence keeps its own signal', () => {
    assert.equal(previousAnswerReferent(chain(['Which one did you use there?', 'AWS ECS, with Docker images built in CI.'])), 'AWS ECS');
    assert.equal(previousAnswerReferent(chain(['Which one did you use there?', 'PostgreSQL, on a single instance.'])), 'PostgreSQL');
  });
});
