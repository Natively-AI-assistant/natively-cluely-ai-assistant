// "Any idea why our checkout gets slow on Friday evenings?" in a technical interview (2026-12-20).
//
// The candidate has never seen their checkout. The answer said "Friday evening is peak booking time, so I'd check lock
// contention on seat holds": their busy hour as a fact, and seat holds carried over from the candidate's own service
// (3 of 3 recordings, 21 of 24 replays). With one line under the question: 0 of 24, and all 24 open by saying the
// system has not been seen. The same for what the asker would get in their own case ("How much more would we harvest
// with bokashi?" from an association the talk never studied). NATIVELY_ASKERS_OWN_SIDE=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { askersOwnKind, askersOwnNote, ASKERS_OWN_CAUSE_NOTE, ASKERS_OWN_FORECAST_NOTE } = require(path.join(DIST, 'context-intelligence/generation/askersOwnSide.js'));
const note = (question, modeId = 'technical-interview', heard = true) => askersOwnNote({ question, heard, modeId });

describe('the cause of something of theirs', () => {
  test('the recorded question', () => {
    assert.equal(note('Any idea why our checkout gets slow on Friday evenings?'), ASKERS_OWN_CAUSE_NOTE);
    assert.match(ASKERS_OWN_CAUSE_NOTE, /which the user has not seen and nothing above describes\. Say that first/);
    assert.match(ASKERS_OWN_CAUSE_NOTE, /No sentence says what the speaker's traffic, busy hours, data or results are/);
  });
  test('other ways of asking', () => {
    for (const q of ['Why does our nightly import keep failing?', 'Why is our churn so high in the second month?', 'Do you know what is causing our queue to back up?', 'How come our deploys take forty minutes?', 'What do you think is behind our drop in sign-ups?'])
      assert.equal(askersOwnKind(q), 'cause', q);
  });
});

describe('what they would get', () => {
  test('the recorded question', () => {
    assert.equal(note('Our association in Salinas farms about three hundred and forty hectares. How much more would we harvest with bokashi?', 'seminar'), ASKERS_OWN_FORECAST_NOTE);
    assert.match(ASKERS_OWN_FORECAST_NOTE, /never a forecast for theirs/);
  });
  test('other ways of asking', () => {
    for (const q of ['How much would we save with your approach?', 'How many more tonnes could we expect on our soils?']) assert.equal(askersOwnKind(q), 'forecast', q);
  });
});

describe('left alone', () => {
  test('questions about the user', () => {
    for (const q of ['Why should we hire you?', 'Why do you want to join our team?', 'Why did you leave your last job?', 'How much notice do you have to give?', 'What would you do in our first month?', 'Why do you think caching helped?', 'How many services do you run?'])
      assert.equal(note(q), '', q);
  });
  test('not a question', () => {
    assert.equal(note('I have no idea why our checkout gets slow on Friday evenings.'), '');
  });
  test('other modes, a typed question, the switch', () => {
    const q = 'Any idea why our checkout gets slow on Friday evenings?';
    for (const modeId of ['general', 'sales', 'recruiting', 'team-meet', 'call-center', 'lecture', undefined]) assert.equal(askersOwnNote({ question: q, heard: true, modeId }), '', String(modeId));
    for (const modeId of ['looking-for-work', 'technical-interview', 'seminar']) assert.equal(note(q, modeId), ASKERS_OWN_CAUSE_NOTE, modeId);
    assert.equal(note(q, 'technical-interview', false), '');
    process.env.NATIVELY_ASKERS_OWN_SIDE = '0';
    try { assert.equal(note(q), ''); } finally { delete process.env.NATIVELY_ASKERS_OWN_SIDE; }
  });
});
