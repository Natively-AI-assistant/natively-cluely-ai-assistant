// "Sanne, could you tell Elif how the planning team is set up?" (2026-12-20).
//
// A job interview with two people on the other side. "I am Joost, and Sanne Bakker, one of our senior planners, is
// with me." The user: "Good morning, Joost, good morning, Sanne." The question to Sanne was answered as the user in
// 4 of 4 recordings of two interviews ("Thank you, Sanne, I'd like to hear how the team is set up. I'm used to
// planning 46 refrigerated trucks ..."). None of the earlier signs applies in an interview. Nobody greets themself,
// so a name the user has greeted aloud is someone else's. NATIVELY_NAME_GREETED_BY_USER=0 turns it off.
// String work only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { namedAddresseeNote, userGreeted } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const off = (fn) => { process.env.NATIVELY_NAME_GREETED_BY_USER = '0'; try { return fn(); } finally { delete process.env.NATIVELY_NAME_GREETED_BY_USER; } };

const call = (...lines) => lines.join('\n');
const LFW = ['[INTERVIEWER]: Goedemorgen Elif, can you hear us? I am Joost, and Sanne Bakker, one of our senior planners, is with me.', '[ME]: Yes, clearly. Good morning, Joost, good morning, Sanne.'];
const TI = ['[INTERVIEWER]: Hi Khoa, I am Wen Jie, and Hana from our platform team is with me. Ready to start?', '[ME]: Yes, ready. Hi Wen Jie, hi Hana.'];
const RESUME = 'Elif Kaya\nTransport planner, Ege Taze, Izmir. 46 refrigerated trucks, about 180 export loads a month.';

describe('the user greeted the person', () => {
  test('a greeting or thanks straight before the name', () => {
    for (const line of ['Good morning, Joost, good morning, Sanne.', 'Hi Sanne.', 'hello Sanne, nice to see you', 'Hey Sanne!', 'Thanks, Sanne.', 'Thank you Sanne, that helps.', 'Nice to meet you, Sanne.', 'Yes, ready. Hi Wen Jie, hi Sanne.', 'Good afternoon Sanne', 'Morning, Sanne.'])
      assert.equal(userGreeted('Sanne', `[ME]: ${line}`), true, line);
  });
  test('the user giving that name as their own, or only speaking of the person: not it', () => {
    for (const line of ['Hello, Sanne here.', 'Hi, Sanne speaking.', 'Hello, Sanne from Brielle Fresh.', 'Good morning, Sanne calling about the order.', "Hi, I'm Sanne.", 'Hi, this is Sanne.', 'I spoke to Sanne yesterday.', 'Is Sanne joining us?', 'Thanks for that. Sanne said the same.', 'Hi Sanneke.'])
      assert.equal(userGreeted('Sanne', `[ME]: ${line}`), false, line);
  });
  test('only the user\'s own lines count, and only a plain name', () => {
    assert.equal(userGreeted('Sanne', '[INTERVIEWER]: Good morning, Sanne.'), false);
    assert.equal(userGreeted('Sa.ne', '[ME]: Hi Sa.ne.'), false);
    assert.equal(userGreeted('Sanne', undefined), false);
  });
});

describe('the note at the question', () => {
  test('the two recorded interviews', () => {
    const a = namedAddresseeNote('Sanne, could you tell Elif how the planning team is set up?', true, call(...LFW), '', { modeId: 'looking-for-work', resume: RESUME });
    assert.match(a, /It opens with "Sanne,"\. The user greeted "Sanne" by name, so "Sanne" is not the user\./);
    const b = namedAddresseeNote('Hana, can you tell Khoa what our stack looks like?', true, call(...TI), '', { modeId: 'technical-interview', resume: 'Nguyen Minh Khoa\nBackend engineer, Xe Nhanh.' });
    assert.match(b, /The user greeted "Hana" by name, so "Hana" is not the user\./);
  });
  test('switched off: nothing, as before', () => {
    assert.equal(off(() => namedAddresseeNote('Sanne, could you tell Elif how the planning team is set up?', true, call(...LFW), '', { modeId: 'looking-for-work', resume: RESUME })), '');
  });
  test('the user\'s own question is untouched', () => {
    assert.equal(namedAddresseeNote('Elif, how many trucks do you plan today?', true, call(...LFW), '', { modeId: 'looking-for-work', resume: RESUME }), '');
    assert.equal(namedAddresseeNote('Could you tell us how you plan a week?', true, call(...LFW), '', { modeId: 'looking-for-work', resume: RESUME }), '');
  });
  test('once the user has answered a question put to that name, the greeting proves nothing', () => {
    const conv = call(...LFW, '[INTERVIEWER]: Sanne, where do you see the bottleneck?', '[ME]: For me it is the Friday departures.');
    assert.equal(namedAddresseeNote('Sanne, and the Monday ones?', true, conv, '', { modeId: 'looking-for-work', resume: RESUME }), '');
  });
  test('a typed question gets nothing', () => {
    assert.equal(namedAddresseeNote('Sanne, could you tell Elif how the planning team is set up?', false, call(...LFW), '', { modeId: 'looking-for-work', resume: RESUME }), '');
  });
});
