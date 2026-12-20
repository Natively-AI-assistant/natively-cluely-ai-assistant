// Typed "did i tell her how long he'll be under anaesthetic" after the user had said "How long he is under, I will ask
// the vet." came back as "Yes, you covered it" (2026-12-20). And "did i tell them monday is the travel day" came back
// as "Yes. When Joaquín asked ..." in a meeting of five where nothing says who asked: everyone on the other side
// arrives as one voice. Two sentences at the end of the note that lists what the user said aloud. Replayed: a yes on
// "I will check" 4 of 48 without, 0 of 96 with; a named speaker 32 of 32 without, 0 of 32 with; a true yes stayed a
// yes in 40 of 40. The first wording of the second sentence still let "the lecturer answered it himself" through (7 of 8
// replays of a lecture); with the roles named outright, 1 of 12. NATIVELY_SAID_ALOUD_ONLY_CHECK=0 and NATIVELY_SAID_ALOUD_NO_SPEAKER=0 turn them off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { saidAloudNote, SAID_ALOUD_AS_YOU, SAID_ALOUD_ONLY_CHECK, SAID_ALOUD_NO_SPEAKER } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const CONV = ['[INTERVIEWER]: What time do I bring him in, and how long will he be under the anaesthetic?', '[ME]: Bring him at half past eight. How long he is under, I will ask the vet.'].join('\n');
const note = (over = {}) => saidAloudNote({ typedByUser: true, heard: false, question: "did i tell her how long he'll be under anaesthetic", ownSpeech: CONV, conversation: CONV, ...over });
const without = (name, fn) => { process.env[name] = '0'; try { return fn(); } finally { delete process.env[name]; } };

describe('the note that lists what the user said aloud', () => {
  test('ends on the three sentences, in this order', () => {
    const n = note();
    assert.ok(n.includes('How long he is under, I will ask the vet.'), n);
    assert.ok(n.endsWith(`${(SAID_ALOUD_AS_YOU + SAID_ALOUD_ONLY_CHECK + SAID_ALOUD_NO_SPEAKER).trim()})`), n.slice(-500));
  });
  test('what each sentence says', () => {
    assert.match(SAID_ALOUD_ONLY_CHECK, /said only that they would check, ask or find out/);
    assert.match(SAID_ALOUD_ONLY_CHECK, /is then no, with what they did say/);
    assert.match(SAID_ALOUD_NO_SPEAKER, /not labelled by speaker/);
    assert.match(SAID_ALOUD_NO_SPEAKER, /never say who asked a question/);
    assert.match(SAID_ALOUD_NO_SPEAKER, /A question that opens with someone's name was put to that person, not to the user/);
    assert.match(SAID_ALOUD_NO_SPEAKER, /"someone else answered", never a named person and never "the lecturer", "the interviewer" or another role/);
  });
  test('each switch takes out its own sentence only', () => {
    const a = without('NATIVELY_SAID_ALOUD_ONLY_CHECK', note);
    assert.ok(!a.includes(SAID_ALOUD_ONLY_CHECK.trim()) && a.includes(SAID_ALOUD_NO_SPEAKER.trim()) && a.includes(SAID_ALOUD_AS_YOU.trim()));
    const b = without('NATIVELY_SAID_ALOUD_NO_SPEAKER', note);
    assert.ok(b.includes(SAID_ALOUD_ONLY_CHECK.trim()) && !b.includes(SAID_ALOUD_NO_SPEAKER.trim()));
  });
  test('with a suggestion in the conversation the sentences follow the suggestion line', () => {
    const n = note({ conversation: `${CONV}\nQuestion heard in the meeting: How long will he be under?\nAssistant: About an hour.` });
    assert.ok(n.includes('An Assistant line is a suggestion, which may not have been said.' + SAID_ALOUD_AS_YOU + SAID_ALOUD_ONLY_CHECK + SAID_ALOUD_NO_SPEAKER + ')'), n.slice(-600));
  });
  test('a heard question, or a typed one about something else, gets no note', () => {
    assert.equal(note({ heard: true, typedByUser: false }), '');
    assert.equal(note({ question: 'what does the plan cost over a year' }), '');
  });
});
