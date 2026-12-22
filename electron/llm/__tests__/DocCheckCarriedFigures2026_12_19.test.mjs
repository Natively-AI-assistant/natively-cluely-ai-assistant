// A correct figure is not an invention because the notes print it another way (2026-12-19).
//
// The document check flagged every number with a unit that the notes do not contain letter for letter, and every
// capitalised word followed by a number, and then had the answer rewritten. In a team meeting "How long after the move
// does the old lease run?" was answered "18 days after the 12 April move" and shown as "a little over two weeks".
// Over 12,504 recorded turns the check asked for 303 rewrites on these two grounds and 3 of them were about an
// invention (a "95%" level the notes never give); 262 no longer fire and those 3 still do.
//
// These tests pin both sides: what is carried by the notes or the question, and what still has to be flagged.
// NATIVELY_DOC_CHECK_CARRIED_FIGURES=0 and NATIVELY_DOC_CHECK_PLAIN_WORD_FIGURE=0 turn the two rules off.
// Text only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/DocCheckCarriedFigures2026_12_19.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const dg = require(path.join(DIST, 'llm/documentGroundedPrompt.js'));

const without = (name, fn) => { const before = process.env[name]; process.env[name] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };
const check = (answer, block, question = '') => dg.detectUnsupportedDocumentAnswer({ answer, retrievedBlock: block, question });
const flagged = (answer, block, question = '') => { const r = check(answer, block, question); return r.unsupported ? r.unsupportedTokens : []; };

const MOVE = [
  '# Warehouse move, my notes',
  '- Move date: 12 April 2027.',
  '- Racking install: finishes 2 April. Owner Jarek.',
  '- Stock transfer: 3 lorries a day for 4 days, starting 6 April. Owner Anouk.',
  '- Budget: 60,000. Committed so far: 48,500.',
  '- Open issue 1: fire certificate for the new site not yet issued. Inspection booked 30 March.',
  '- Old site lease ends 30 April 2027.',
].join('\n');

describe('a figure worked out from figures the answer quotes', () => {
  test('the days between two dates the answer quotes from the notes', () => {
    const a = 'The old lease runs until 30 April 2027, which is **18 days** after the 12 April move.';
    assert.deepEqual(flagged(a, MOVE, 'How long after the move does the old lease run?'), []);
    assert.deepEqual(without('NATIVELY_DOC_CHECK_CARRIED_FIGURES', () => flagged(a, MOVE)), ['18d']);
  });
  test('a wrong count of days is still flagged', () => {
    for (const n of [17, 19, 16, 28]) assert.deepEqual(flagged(`The old lease runs until 30 April 2027, which is ${n} days after the 12 April move.`, MOVE), [`${n}d`]);
  });
  test('the days are not carried when the answer does not quote both dates', () => {
    assert.deepEqual(flagged('The old lease runs for 18 days after we move.', MOVE), ['18d']);
    assert.deepEqual(flagged('The lease ends 30 April, so 18 days after the 14 April handover.', MOVE), ['18d']);
  });
  test('a difference between two quoted figures that carry the unit', () => {
    const notes = '- Stock in this week: 1,840 kg. Last week: 1,510 kg.';
    assert.deepEqual(flagged('1,840 kg came in this week, up from 1,510 kg last week, a jump of about 330 kg.', notes), []);
    assert.deepEqual(flagged('1,840 kg came in this week, up from 1,510 kg last week, a jump of about 350 kg.', notes), ['350kg']);
    assert.deepEqual(flagged('Stock is up about 330 kg on the week before.', notes), ['330kg']);
  });
  test('a percentage change between two quoted figures that stand on one line of the notes', () => {
    const notes = '- Slide 5: median time to first review went from 4.1 hours to 5.3 hours after the move.\n- Slide 6: time to merge 21 hours before, 21.5 after.';
    const a = 'Median time to first review went from 4.1 hours to 5.3 hours, so about 1.2 hours slower, roughly a 29% increase.';
    assert.deepEqual(flagged(a, notes), []);
    assert.deepEqual(flagged(a.replace('29%', '35%'), notes), ['35%']);
    assert.deepEqual(flagged(a.replace('1.2 hours', '2.2 hours'), notes), ['2.2h']);
    // 21.5 against 4.1 is on two lines of the notes: no percentage is read out of that pair.
    assert.deepEqual(flagged('First review took 4.1 hours and merge 21.5 hours, about 424% longer.', notes), ['424%']);
  });
  test('a product with a count the question gives', () => {
    const notes = '- Outage credit: one day of the plan price for each full 24 hours offline after the first 48 hours.';
    const q = 'My internet was down for four full days. Do I get anything back?';
    const a = 'The credit is one day of your plan price for each full 24 hours offline after the first 48 hours. Four full days is 96 hours, so that leaves two days of credit.';
    assert.deepEqual(flagged(a, notes, q), []);
    assert.deepEqual(flagged(a.replace('96 hours', '90 hours'), notes, q), ['90h']);
    // The 24 hours it was multiplied from has to be quoted in the answer.
    assert.deepEqual(flagged('Four full days is 96 hours, so that leaves two days of credit.', notes, q), ['96h']);
  });
  test('the rest of a quoted percentage, and a difference in points', () => {
    assert.deepEqual(flagged('The 95% interval excludes zero, so it is significant at the 5% level.', '- 95% interval: 1.2 to 7.0.'), []);
    assert.deepEqual(flagged('Price is up 10% and quantity down 4%, so revenue comes out about 6% higher.', '- Class example: price +10%, quantity -4%.'), []);
    assert.deepEqual(flagged('Price is up 10% and quantity down 4%, so revenue comes out about 9% higher.', '- Class example: price +10%, quantity -4%.'), ['9%']);
  });
});

describe('a figure the notes or the question state in another form', () => {
  test('the unit stands a few words after the number in the notes', () => {
    assert.deepEqual(flagged('A standard parcel counts as lost after 10 days without a scan.', '- Standard parcels: lost after 10 working days without a scan.'), []);
    assert.deepEqual(flagged('Time to merge was 21 hours before and 21.5 hours after.', '- Time to merge: 21 hours before, 21.5 after.'), []);
    assert.deepEqual(flagged('We are at 180 milliseconds at the median.', '- Median latency in testing: 180 ms (old system 420 ms).'), []);
  });
  test('"2.4m" in the on-screen label is the notes\' 2.4 million', () => {
    const a = "The client's budget is $2.4 million and our cost plan came in at $2.52 million.\n\n[[GIST]] $120,000 over the $2.4m budget";
    assert.deepEqual(flagged(a, '- Budget from the client: $2.4 million. Our last cost plan: $2.52 million, so $120,000 over.'), []);
    assert.deepEqual(flagged(a.replace('$2.4m budget', '$3.4m budget'), '- Budget from the client: $2.4 million. Our last cost plan: $2.52 million.'), ['3.4m']);
  });
  test('a decimal comma is a decimal point', () => {
    assert.deepEqual(flagged('Hay una comisión de 1,4% por cada pago con tarjeta.', '- Card fee: 1.4% plus 0.25 per payment.'), []);
  });
  test('the question gave the number', () => {
    assert.deepEqual(flagged('With 15 months left it would be 150, capped at 120.', '- Early exit: 10 per remaining month, capped at 120.', 'And if I had fifteen months left?'), []);
    assert.deepEqual(flagged('At 38 days with the shelves unopened you are fine.', '- Unopened items: returns up to day 45.', "It's been thirty eight days and the shelves are unopened."), []);
  });
  test('a rate does not lend its unit to the number before it', () => {
    const sheet = '- Team: 12 per staff member a month, minimum 3 staff.\n- Solo: 19 a month, one calendar.\n- Chain: 10 per staff member a month, for 20 staff or more.';
    assert.deepEqual(flagged('There is a 12 month minimum term.', sheet), ['12mo']);
    assert.deepEqual(flagged('The minimum is 3 months.', sheet), ['3mo']);
    assert.deepEqual(flagged('You would be tied in for 19 months.', sheet), ['19mo']);
    const move = '- Stock transfer: 3 lorries a day for 4 days, starting 6 April.\n- Forklift licences: 2 of 9 drivers still to renew.';
    assert.deepEqual(flagged('The transfer takes 3 days.', move), ['3d']);
    assert.deepEqual(flagged('The licences take 9 days to renew.', move), ['9d']);
    assert.deepEqual(flagged('The transfer runs for 4 days.', move), []);
  });
  test('a range, a hyphenated unit and a unit left out of the second figure', () => {
    assert.deepEqual(flagged('We use about 38 kg in a quiet month.', '- We use about 38 to 42 kg a month. In December about 55 kg.'), []);
    assert.deepEqual(flagged('They worked 32 hours a week.', '- Pilot: 46 people on a 32-hour week at the same pay.'), []);
    assert.deepEqual(flagged('They worked 46 hours a week.', '- Pilot: 46 people on a 32-hour week at the same pay.'), ['46h']);
    assert.deepEqual(flagged('The deposit is 2 months.', '- Lease 24 months, deposit 2 weeks rent.'), ['2mo']);
    assert.deepEqual(flagged('They worked 32 hours a week.', '- Hours: 32 a week instead of 40, same pay.'), []);
    assert.deepEqual(flagged('They worked 40 hours a week.', '- Hours: 32 a week instead of 40, same pay.'), ['40h']);
  });
  test('a number the notes give with another unit is still flagged', () => {
    assert.deepEqual(flagged('It needs 96 GB of memory.', '- Training ran for 96 steps on one GPU.'), ['96gb']);
    assert.deepEqual(flagged('Delivery takes 30 days.', '- Inspection booked 30 March.'), ['30d']);
    assert.deepEqual(flagged('It takes 12 days to install.', '- Move date: 12 April 2027.'), ['12d']);
  });
  test('a figure the notes do not have at all is still flagged', () => {
    assert.deepEqual(flagged('The 95% interval runs from 7% to 15%.', '- Fuel saving 11%, interval 7% to 15%, clustered by corridor.'), ['95%']);
    assert.deepEqual(flagged('Setup takes 14 days and support answers within 4 hours.', '- Setup: 5 working days. Support hours 9 to 5.'), ['14d', '4h']);
  });
  test('one carried figure does not excuse another', () => {
    assert.deepEqual(flagged('The lease runs to 30 April, 18 days after the 12 April move, and the move itself takes 9 days.', MOVE), ['9d']);
  });
});

describe('an ordinary word before a figure is not a product name', () => {
  const NOTES = '- Cutover: Saturday 20 March 2027, 48 hour rollback window.\n- Payout: 5 to 10 working days after approval.\n- Business plan: 99.9% uptime. Enterprise: 99.95%.\n- Model in the pilot: Gemma 3 12B.';
  test('a sentence that opens with a plain word and a figure', () => {
    for (const a of ['The 95% interval runs from 3% to 13%.', 'With 24 stylists you would be on Chain.', 'About 2,160 visits a week.', 'At 120 people you are on Business.', 'Typically 12% to 18% fewer kilometres.']) {
      assert.equal(check(a, NOTES).reason === 'unsupported_named_entity', false, a);
    }
  });
  test('a word the notes use themselves, before a number the notes hold', () => {
    assert.equal(check('Cutover 20 March is still the plan.', NOTES).unsupported, false);
    assert.equal(check('Payout 5 to 10 working days after approval.', NOTES).unsupported, false);
    assert.deepEqual(without('NATIVELY_DOC_CHECK_PLAIN_WORD_FIGURE', () => flagged('Payout 5 to 10 working days after approval.', NOTES)), ['payout 5']);
  });
  test('a name the notes do not have is still flagged', () => {
    assert.deepEqual(flagged('Zentra 3 powers the tool.', NOTES), ['zentra 3']);
    assert.deepEqual(flagged('It runs on GPT-4 in the pilot.', NOTES), ['gpt-4']);
    assert.deepEqual(flagged('It runs on NetSuite.', NOTES), ['netsuite']);
    assert.deepEqual(flagged('The pilot used Llama 3.', NOTES), ['llama 3']);
  });
  test('a word from the notes before a number they do not hold is still flagged', () => {
    assert.deepEqual(flagged('Cutover 27 March is the new plan.', NOTES), ['cutover 27']);
  });
  test('a name the notes do have stays fine', () => {
    assert.equal(check('The pilot used Gemma 3 12B.', NOTES).unsupported, false);
  });
});

describe('the whole validator', () => {
  test('the lease answer ships, and with the rule off it is sent to a rewrite', () => {
    const args = { question: 'How long after the move does the old lease run?', answer: 'The old lease runs until 30 April 2027, which is **18 days** after the 12 April move.', retrievedBlock: MOVE };
    assert.notEqual(dg.validateDocumentGroundedAnswer(args).reason, 'unsupported_numeric_value');
    assert.equal(without('NATIVELY_DOC_CHECK_CARRIED_FIGURES', () => dg.validateDocumentGroundedAnswer(args).reason), 'unsupported_numeric_value');
  });
});
