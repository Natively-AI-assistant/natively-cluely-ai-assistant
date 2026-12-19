// An amount of money is not a product name (2026-12-20).
//
// The document check reads a capitalised word followed by a number as a model or product name ("Gemma 3"). "DKK
// 20,580", "Rs 50.4 lakh" and "EUR 9,000 left" have that shape and are sums worked out from the notes' own prices, so
// the notes do not hold the number. In 1,090 recorded turns the check sent 63 answers to a rewrite; 55 of them only
// for such an amount, and none named a product. Three of the rewrites dropped a correct total: asked what a seven-day
// stretch pays, "seven 12-hour days is 84 hours at DKK 245, so DKK 20,580" became "I haven't got the seven-day total
// worked out in front of me, so I'll confirm the exact figure". With these rules 15 of the 63 still go to a rewrite.
//
// NATIVELY_DOC_CHECK_MONEY_NAME=0 and NATIVELY_DOC_CHECK_MORE_WORKING=0 turn the two parts off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { detectUnsupportedDocumentAnswer } = await import(pathToFileURL(path.join(dist, 'llm/documentGroundedPrompt.js')).href);

const withEnv = (env, fn) => { const before = {}; for (const k of Object.keys(env)) { before[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } try { return fn(); } finally { for (const k of Object.keys(env)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; } } };
const ON = { NATIVELY_DOC_CHECK_MONEY_NAME: undefined, NATIVELY_DOC_CHECK_MORE_WORKING: undefined };
const check = (answer, block, question = '') => detectUnsupportedDocumentAnswer({ answer, retrievedBlock: block, question });

const ROLE = ['# Wind turbine technician, role notes', '- Rota: 7 days on, 7 days off. 12-hour days, 06:00 to 18:00.', '- Pay: DKK 245 an hour, the same rate at weekends. Public holidays at double time.', '- Height allowance: DKK 400 for each day spent climbing.'].join('\n');
const STRETCH_Q = 'So what would I earn for one of those seven-day stretches, before tax?';
const STRETCH_A = 'On the hourly rate, seven 12-hour days is 84 hours at DKK 245, so **DKK 20,580** before tax. On top of that is the height allowance of **DKK 400** for each day you\'re climbing.';
const SHEET = ['# Price sheet', '- MR-30 roaster: USD 31,000, delivery and installation included.', '- Afterburner: USD 6,500 each.', '- Discount: up to 5% on two machines or more.', '- Deposit: 40% with the order.'].join('\n');

describe('a currency amount is not a name', () => {
  test('the recorded pay answer is left alone; with both switches off it goes to a rewrite as before', () => {
    assert.equal(withEnv(ON, () => check(STRETCH_A, ROLE, STRETCH_Q)).unsupported, false);
    const off = withEnv({ NATIVELY_DOC_CHECK_MONEY_NAME: '0', NATIVELY_DOC_CHECK_MORE_WORKING: '0' }, () => check(STRETCH_A, ROLE, STRETCH_Q));
    assert.equal(off.unsupported, true);
    assert.deepEqual(off.unsupportedTokens, ['84h']);
  });
  test('sums worked out from the notes\' prices, in the currencies the recordings used', () => withEnv(ON, () => {
    for (const [answer, block] of [
      ['Seven days at 12 hours is 84 hours, and 84 hours at DKK 245 is DKK 20,580 before tax.', ROLE],
      ['Two MR-30s with afterburners comes to USD 75,000 before discount, and with 5% off the total is USD 71,250.', SHEET],
      ['On that order at USD 71,250, the deposit is 40%, so USD 28,500 with the order and the remaining USD 42,750 before the machines ship.', SHEET],
      ['With the order you would pay 30%, which on Rs 50.4 lakh works out to about Rs 15.12 lakh.', '- Payment: 30% with the order, 60% on delivery, 10% after commissioning.'],
      ['The drainage tray is quoted at EUR 2,300, so we would have about EUR 9,000 left out of the EUR 11,300.', '- Budget: EUR 48,000. Spent so far: EUR 36,700.\n- Drainage tray quoted at EUR 2,300.'],
      ['From August to the end of March is eight months, so that comes to CLP 279,200.', '- Plans: Urbano CLP 34,900 a month.'],
      ['The 120 drip kits came to KES 4,560,000 in total, at KES 38,000 per farm.', '- 120 kits installed. Kit cost: KES 38,000 per farm.'],
    ]) assert.equal(check(answer, block).unsupported, false, answer);
  }));
  test('the switch for the name part', () => {
    const a = 'The drainage tray is quoted at EUR 2,300, so we would have about EUR 9,000 left.';
    const b = '- Budget: EUR 48,000. Spent so far: EUR 36,700.\n- Drainage tray quoted at EUR 2,300.';
    assert.equal(withEnv(ON, () => check(a, b)).unsupported, false);
    const off = withEnv({ NATIVELY_DOC_CHECK_MONEY_NAME: '0' }, () => check(a, b));
    assert.equal(off.reason, 'unsupported_named_entity');
    assert.deepEqual(off.unsupportedTokens, ['eur 9']);
  });
  test('the plural of a name the notes hold is that name; another model number is not', () => withEnv(ON, () => {
    assert.equal(check('Two MR-30s would cover that volume.', SHEET).unsupported, false);
    assert.equal(check('Two MR-40s would cover that volume.', SHEET).unsupported, true);
    assert.equal(withEnv({ NATIVELY_DOC_CHECK_MONEY_NAME: '0' }, () => check('Two MR-30s would cover that volume.', SHEET)).unsupported, true);
  }));
  test('a product or model name the notes lack is still flagged', () => withEnv(ON, () => {
    for (const [answer, block] of [
      ['It runs on Gemma 3 with a 12 GB card.', '- The assistant runs on a local model with a 12 GB card.'],
      ['We would ship the MR-60 for that volume.', SHEET],
      ['That is the Falcon 9 schedule.', '- Launch schedule: Tuesday.'],
      ['It is built on GPT-4 under the hood.', '- Built on an in-house model.'],
    ]) { const r = check(answer, block); assert.equal(r.unsupported, true, answer); assert.equal(r.reason, 'unsupported_named_entity', answer); }
  }));
});

describe('more of the answer\'s own working is read', () => {
  test('"12-hour days": the unit after a hyphen is that number\'s unit, so 7 x 12 hours carries 84 hours', () => {
    const a = 'Seven 12-hour days is 84 hours on the rota.';
    assert.equal(withEnv(ON, () => check(a, ROLE, STRETCH_Q)).unsupported, false);
    assert.equal(withEnv({ NATIVELY_DOC_CHECK_MORE_WORKING: '0' }, () => check(a, ROLE, STRETCH_Q)).unsupported, true);
  });
  test('an altered product is still flagged', () => withEnv(ON, () => {
    const r = check('Seven 12-hour days is 86 hours on the rota.', ROLE, STRETCH_Q);
    assert.equal(r.unsupported, true);
    assert.deepEqual(r.unsupportedTokens, ['86h']);
  }));
  const TRIAL = '- Measles first dose on time by 10 months: 71% with reminders, 63% with usual care (slide 7).\n- Fully immunised at 12 months: 84.1% against 76.5%.';
  test('the relative change between two percentages the notes give together', () => {
    const a = 'Measles first dose on time was 71% with reminders against 63% with usual care. That is 8 points, roughly 13% higher in relative terms.';
    assert.equal(withEnv(ON, () => check(a, TRIAL)).unsupported, false);
    assert.equal(withEnv({ NATIVELY_DOC_CHECK_MORE_WORKING: '0' }, () => check(a, TRIAL)).unsupported, true);
  });
  test('a wrong relative change, and one between figures the notes do not give together, are still flagged', () => withEnv(ON, () => {
    assert.equal(check('It was 71% against 63%, roughly 20% higher in relative terms.', TRIAL).unsupported, true);
    assert.equal(check('It was 71% against 76.5%, and 84.1% is about 18% higher than 71%.', TRIAL).unsupported, true);
  }));
  test('one quoted figure as a share of another on the same line of the notes', () => {
    const b = '- Budget: EUR 48,000. Spent so far: EUR 36,700 (this includes the lighting rig hire).';
    const a = 'We have spent EUR 36,700 of the EUR 48,000 budget, so about 76% of it.';
    assert.equal(withEnv(ON, () => check(a, b)).unsupported, false);
    assert.equal(withEnv({ NATIVELY_DOC_CHECK_MORE_WORKING: '0' }, () => check(a, b)).unsupported, true);
    assert.equal(withEnv(ON, () => check('We have spent EUR 36,700 of the EUR 48,000 budget, so about 80% of it.', b)).unsupported, true);
  });
  test('a percentage nothing in the answer works out is still flagged', () => withEnv(ON, () => {
    const r = check('The trial reports that at a 95% confidence level.', TRIAL);
    assert.equal(r.unsupported, true);
    assert.deepEqual(r.unsupportedTokens, ['95%']);
  }));
});
