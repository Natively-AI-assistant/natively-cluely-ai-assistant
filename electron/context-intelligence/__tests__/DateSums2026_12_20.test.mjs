// A deadline the notes give as a date and a number of days (2026-12-20).
//
// "Sanitary licence: inspection booked for Thursday 29 April; the result comes within 5 working days." Asked whether
// the licence is through, the answer left the result at "early May": the date was worked out in 6 of 24 replays, and
// in 23 of 24 with the sum given beside today's date. Only a line with exactly one date and one such period counts.
// NATIVELY_DATE_SUMS=0 turns it off. Date arithmetic only: the same on macOS and Windows.
// Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { dateSums, withDateSums } = require(path.join(dist, 'context-intelligence/generation/dateSums.js'));
const { composePrompt } = require(path.join(dist, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(dist, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(dist, 'context-intelligence/policies/mode-policy-registry.js'));
const NOW = new Date(2027, 2, 11, 10, 0, 0);
const sums = (line) => dateSums(NOW, line);
const off = (fn) => { process.env.NATIVELY_DATE_SUMS = '0'; try { return fn(); } finally { delete process.env.NATIVELY_DATE_SUMS; } };
const LICENCE = '- Sanitary licence: inspection booked for Thursday 29 April; the result comes within 5 working days.';
const SUM = '5 working days after Thursday 29 April 2027 is Thursday 6 May 2027, counting Monday to Friday';

describe('worked out', () => {
  test('working days, Monday to Friday, across a weekend', () => {
    assert.deepEqual(sums(LICENCE), [SUM]);
    assert.deepEqual(sums('- Hearing on Wednesday 12 May; reply within ten working days.'), ['10 working days after Wednesday 12 May 2027 is Wednesday 26 May 2027, counting Monday to Friday']);
    assert.deepEqual(sums('- Sent Friday 5 March 2027, arrives within 1 business day.'), ['1 working day after Friday 5 March 2027 is Monday 8 March 2027, counting Monday to Friday']);
  });
  test('Monday to Saturday when the line says so', () => {
    assert.deepEqual(sums('- Parcel sent Friday 5 March 2027: delivery within 2 working days, Monday to Saturday.'), ['2 working days after Friday 5 March 2027 is Monday 8 March 2027, counting Monday to Saturday']);
  });
  test('plain days', () => {
    assert.deepEqual(sums('- Offer made on 17 March 2027; answer within 7 days.'), ['7 days after Wednesday 17 March 2027 is Wednesday 24 March 2027']);
    assert.deepEqual(sums('- Order placed on 3 March 2027, payment due 14 days later.'), ['14 days after Wednesday 3 March 2027 is Wednesday 17 March 2027']);
    assert.deepEqual(sums('- Invoice dated March 3, 2027: pay within thirty days.'), ['30 days after Wednesday 3 March 2027 is Friday 2 April 2027']);
  });
  test('"after" an event the line names before', () => {
    assert.deepEqual(sums('- Hall booking was confirmed on 8 March 2027. Deposit of NOK 6,000 is due 14 days after confirmation.'), ['14 days after Monday 8 March 2027 is Monday 22 March 2027']);
    assert.deepEqual(sums('- Inspection on Thursday 29 April 2027; the result comes 5 working days after the inspection.'), [SUM]);
  });
  test('the year from the weekday: 29 April is a Thursday in 2027, a Saturday in 2028', () => {
    assert.deepEqual(sums('- Inspection booked for Saturday 29 April; result within 3 days.'), ['3 days after Saturday 29 April 2028 is Tuesday 2 May 2028']);
  });
});

describe('left alone', () => {
  test('the count starts at another event', () => {
    for (const line of ['- Lost parcels: claim within 30 days of the sending date. Sent Monday 1 March 2027.', '- Order placed on 3 March 2027. Invoice is due 14 days after delivery.', '- Order placed on 3 March 2027. Invoice is due 14 days after sign-off.',
      '- Reply within 10 working days of the hearing on Wednesday 12 May.', '- Notice must be given within 5 days before Friday 30 April 2027.']) assert.deepEqual(sums(line), [], line);
  });
  test('a start date and a length: whether the first day counts depends on the work', () => {
    assert.deepEqual(sums('- Start Monday 10 May 2027, twelve working days (Monday to Friday).'), []);
    assert.deepEqual(sums('- Deck oven: delivered Tuesday 27 April. Installation takes 3 working days (Monday to Friday), starting the working day after delivery.'), []);
  });
  test('no date, two dates, a date whose year cannot be told, a wrong weekday', () => {
    for (const line of ['- The result comes within 5 working days.', '- Visits on 3 June 2027 and 10 June 2027; report within 5 days.', '- Offer made 17 March; answer within 7 days.', '- Inspection on Friday 29 April 2027; result within 5 days.'])
      assert.deepEqual(sums(line), [], line);
  });
  test('the date stands in another sentence and the event is not named', () => {
    assert.deepEqual(sums('- Warranty claims within 30 days. Next review on Friday 5 March 2027.'), []);
    assert.deepEqual(sums('- Order placed on 3 March 2027. Payment is due 14 days later.'), []);
  });
  test('two periods on one line, a period past 120 days, a spoken line of the meeting', () => {
    assert.deepEqual(sums('- Signed 3 March 2027: deposit within 7 days, balance within 30 days.'), []);
    assert.deepEqual(sums('- Signed 3 March 2027: review within 365 days.'), []);
    assert.deepEqual(sums('[INTERVIEWER]: The inspection is on Thursday 29 April 2027 and we hear within 5 working days.'), []);
    assert.deepEqual(sums('Assistant: The inspection is on Thursday 29 April 2027 and the result comes within 5 working days.'), []);
  });
  test('at most three, none twice, off', () => {
    const many = ['- A sent on 1 March 2027, reply within 3 days.', '- B sent on 2 March 2027, reply within 3 days.', '- C sent on 3 March 2027, reply within 3 days.', '- D sent on 4 March 2027, reply within 3 days.', '- A sent on 1 March 2027, reply within 3 days.'].join('\n');
    assert.equal(sums(many).length, 3);
    assert.deepEqual(off(() => sums(LICENCE)), []);
  });
});

describe('beside today\'s date', () => {
  test('joined onto the remark that is already there, or opening one', () => {
    assert.equal(withDateSums(' (Worked out in code: 8 March 2027 was 3 days ago.)', NOW, LICENCE), ` (Worked out in code: 8 March 2027 was 3 days ago. ${SUM}.)`);
    assert.equal(withDateSums('', NOW, LICENCE), ` (Worked out in code: ${SUM}.)`);
    assert.equal(withDateSums(' (Worked out in code: 8 March 2027 was 3 days ago.)', NOW, '- No dates here.'), ' (Worked out in code: 8 March 2027 was 3 days ago.)');
  });
  test('in the composed prompt, every mode: once, in the Today block, the only difference against off', () => {
    for (const modeId of ['general', 'call-center', 'sales', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) {
      const compose = () => composePrompt({
        decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: 'Is the sanitary licence through yet?' }),
        policy: MODE_POLICIES[modeId], heardQuestion: true, conversationSummary: '[INTERVIEWER]: Is the sanitary licence through yet?', now: NOW,
        evidence: [{ evidenceId: 'e1', sourceType: 'REFERENCE_FILE', sourceId: 'notes', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', documentTitle: 'opening-plan.txt', content: `# Opening plan\n${LICENCE}`,
          acceptedFor: ['DOCUMENT_FACT'], authorityFor: [], finalScore: 0.9, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: {} }],
      }).user;
      const on = compose(); const without = off(compose);
      assert.equal(on.split(SUM).length, 2, modeId);
      const today = on.slice(on.indexOf('# Today'), on.indexOf('# Question'));
      assert.ok(today.includes(`(Worked out in code: ${SUM}.)`), `${modeId}: ${today}`);
      assert.equal(on.replace(` (Worked out in code: ${SUM}.)`, ''), without, modeId);
    }
  });
});
