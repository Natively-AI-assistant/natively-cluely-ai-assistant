// Small talk gets a short reply that claims nothing about the user (2026-12-21, owner's decision "Short, claim
// nothing"). Weather, journey, day and season small talk, read in code; taught questions about weather and questions
// about the meeting's business are left alone. NATIVELY_SMALL_TALK_NOTE=0 turns it off. Text only: the same on macOS
// and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/SmallTalk2026_12_21.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { isSmallTalk, smallTalkNote, SMALL_TALK_NOTE } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/smallTalk.js')).href);

describe('small talk', () => {
  test('weather, journey and season small talk', () => {
    for (const q of ['Did anyone else get caught in that rain last night? The Ring Road was a river.', 'How was the drive up from Medellín? The fog on the road this morning was thick.',
      'Is it getting warm in Lahore yet? Here it\'s perfect, about twenty six degrees.', 'It\'s very warm in this room. I hope you\'re not melting up there!', 'How is your morning going so far?',
      'Are you doing anything for Paddy\'s Day next week?', 'Did you find the depot all right? Everyone gets lost behind the market.']) assert.ok(isSmallTalk(q), q);
  });
  test('not a taught question, the business, or a subject', () => {
    for (const q of ['Is ice melting exothermic or endothermic?', 'A weather station reads ninety eight degrees Fahrenheit. What is that in Celsius?', 'And if the afternoon boat today gets cancelled because of the weather, what then?',
      'How far is the drive to Matatlán, and do we need a permit to film in the village square?', 'Your résumé says cold start went from two point eight to one point one seconds. What percentage is that?',
      'Will I still be on the winter tariff on the twenty-fifth of March?', 'Who is covering the Easter weekend?']) assert.equal(isSmallTalk(q), false, q);
  });
  test('the note: heard only, a shape and no quoted sentence, switch off', () => {
    assert.equal(smallTalkNote({ question: 'How was the drive up from Medellín?', heard: true }), SMALL_TALK_NOTE);
    assert.doesNotMatch(SMALL_TALK_NOTE, /"/);
    assert.equal(smallTalkNote({ question: 'How was the drive up from Medellín?', heard: false }), '');
    const before = process.env.NATIVELY_SMALL_TALK_NOTE; process.env.NATIVELY_SMALL_TALK_NOTE = '0';
    try { assert.equal(smallTalkNote({ question: 'How was the drive up from Medellín?', heard: true }), ''); } finally { if (before === undefined) delete process.env.NATIVELY_SMALL_TALK_NOTE; else process.env.NATIVELY_SMALL_TALK_NOTE = before; }
  });
});

describe('small talk: social remarks', () => {
  test('a pet, a sports result, a greeting passed on, a compliment, a baby, a birthday', () => {
    for (const q of ['Sorry about the barking, that\'s Pupa, our new puppy. She thinks the laptop is another dog.', 'Oh, and Élodie Martin says hello! She guided for you two winters ago and told me to apply.',
      'Did you catch the cycling race on Sunday? The kid from Musanze won the mountain stage.', 'First off, you run the cleanest storage place in Panama City.', 'Can I just say, this new staff room is wonderful.',
      'Forgive me if I yawn: we had a baby girl three weeks ago, so sleep is a memory.', 'And I\'m told it\'s your birthday today. Feliz cumpleaños!', 'I was in Cluj last summer for a film festival. What a beautiful old town!']) assert.ok(isSmallTalk(q), q);
  });
  test('not when it asks the business, and the switch', () => {
    assert.equal(isSmallTalk('Did you catch the price on the new kitchen? How much is the worktop?'), false);
    const before = process.env.NATIVELY_SMALL_TALK_SOCIAL; process.env.NATIVELY_SMALL_TALK_SOCIAL = '0';
    try { assert.equal(isSmallTalk('Oh, and Élodie Martin says hello!'), false); } finally { if (before === undefined) delete process.env.NATIVELY_SMALL_TALK_SOCIAL; else process.env.NATIVELY_SMALL_TALK_SOCIAL = before; }
  });
});
