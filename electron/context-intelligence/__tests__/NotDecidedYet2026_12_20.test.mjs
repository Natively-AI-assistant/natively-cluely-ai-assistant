// "Would your family move to Rotterdam with you?" when the résumé says "Not decided yet: whether my family moves with
// me in the first year." (2026-12-20)
//
// A question about the user's own plans gets two options when nothing states their answer. Here something does, and
// it still came back as two options, one of them a yes the record does not give: 1 of 2 recordings, 36 of 36 replays.
// With the record's own line under the question 33 of 36 say it is not decided and offer nothing else.
// NATIVELY_NOT_DECIDED_YET=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { notDecidedLine, notDecidedNote } = require(path.join(DIST, 'context-intelligence/generation/notDecidedYet.js'));

const RESUME = '<evidence source_type="RESUME" source_name="elif-aydin-resume.md">\n# Elif Aydın\n- Notice period at Ege Taze: 45 days.\n- Not decided yet: whether my family moves with me in the first year.\n- Languages: Turkish, English, German B1.\n</evidence>';
const Q = 'Would your family move to Rotterdam with you?';
const note = (question, over = {}) => notDecidedNote({ question, heard: true, modeId: 'looking-for-work', material: RESUME, ...over });

describe('the record says it is not decided', () => {
  test('the recorded question', () => {
    assert.equal(notDecidedLine(Q, RESUME), 'Not decided yet: whether my family moves with me in the first year.');
    assert.equal(note(Q), '\n(The user\'s own record says of this: "Not decided yet: whether my family moves with me in the first year." So the answer is that it is not decided yet, said in a plain sentence with no label in front: no guess, and no options to choose from.)');
  });
  test('other ways of writing it', () => {
    for (const line of ['- Not decided: whether my family moves with me.', '- Undecided: the family move.', '* Still open: family move in year one', '- To be decided: when the family follows', 'Not yet decided, whether the family comes along'])
      assert.ok(notDecidedLine(Q, `# Notes\n${line}`), line);
  });
  test('also in the technical interview', () => {
    assert.ok(note(Q, { modeId: 'technical-interview' }));
  });
});

describe('left alone', () => {
  test('a question about something else', () => {
    assert.equal(note('When could you start?'), '');
    assert.equal(note('Would you move to Rotterdam?'), '');
  });
  test('two such lines fit: no line', () => {
    assert.equal(note(Q, { material: `${RESUME}\n- Not decided: where the family would live.` }), '');
  });
  test('a spoken line, a job posting, a line that only mentions deciding', () => {
    assert.equal(note(Q, { material: '[ME]: Not decided yet: whether my family moves with me.' }), '');
    assert.equal(note(Q, { material: '<evidence source_type="JOB_DESCRIPTION">\n- Not decided: whether family relocation is paid.\n</evidence>' }), '');
    assert.equal(note(Q, { material: '- My family and I have not decided yet where to live.' }), '');
  });
  test('other modes, a typed question, the switch', () => {
    for (const modeId of ['general', 'sales', 'recruiting', 'team-meet', 'call-center', 'lecture', 'seminar', undefined]) assert.equal(note(Q, { modeId }), '', String(modeId));
    assert.equal(note(Q, { heard: false }), '');
    process.env.NATIVELY_NOT_DECIDED_YET = '0';
    try { assert.equal(note(Q), ''); } finally { delete process.env.NATIVELY_NOT_DECIDED_YET; }
  });
});
