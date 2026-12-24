// Typed coding and personal questions started a web search and waited for it,
// up to 8 seconds, also in a live meeting: "Search in Rotated Sorted Array",
// "Design a web search engine", "Tell me about your latest project". A search
// needs a request for one, and the web knows nothing about the person asked.
//
// Run with: npm run build:electron && node --test electron/services/__tests__/ChatWebSearchOnlyWhenAsked2026_12_25.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ws = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/webSearch/chatWebSearch.js')).href);

const NOW = new Date('2026-12-25T12:00:00Z');
const inMeeting = (message) => ws.detectWebSearchIntent(message, { allowCurrentFacts: false, now: NOW });
const outside = (message) => ws.detectWebSearchIntent(message, { allowCurrentFacts: true, now: NOW });

/** The questions of `list` that get something else than `kind`, all at once. */
const others = (list, ask, kind) => list.map((q) => `${ask(q).kind}: ${q}`).filter((line) => !line.startsWith(`${kind}:`));

const CODING = [
  'Search in Rotated Sorted Array',
  'Search in Rotated Sorted Array II, in Python',
  'Search a 2D Matrix',
  'Search Insert Position',
  'Search Suggestions System: return the top 3 products',
  'Search in a Binary Search Tree',
  'Search the sorted array for the target',
  'Can you search the rotated array in log time?',
  'Search engine architecture',
  'search autocomplete system design',
  'search bar with debounce in React',
  'Search ranking pipeline for a marketplace',
  'search is slow on our site, how would you debug it?',
  'search and replace in vim',
  'Can you search a 2D matrix in O(log n)?',
  'Given a rotated sorted array, search for the target',
  'Design a web search engine',
  'How would you design a web search autocomplete?',
  'Implement online search with typo tolerance',
  'Design an AI agent that can search the web and summarise the results',
  'Write a crawler to search the web',
  'How does X work on the internet?',
  'How do packets get routed on the internet?',
  'How do you secure an API that is exposed on the internet?',
  'What happens when you type a URL on the web browser?',
  'In a hash map, why is it O(1) when you look it up?',
  'First hash the key, then look it up. Is that O(1)?',
  'Find whether a user is online',
  'Google Maps system design',
  'google interview questions for L5',
  'Design a news feed',
  'Buscar en un array rotado y ordenado',
  'Buscar un elemento en una matriz ordenada',
  'Diseña un buscador en la web',
  '¿Cómo se enrutan los paquetes en internet?',
  '¿Cómo aseguras una API expuesta en internet?',
  'Diseña una plataforma de cursos en línea',
];

const ABOUT_THE_PERSON = [
  'Tell me about your latest project',
  'Can you tell me about your latest project?',
  'What was your latest role?',
  "What's the newest technology you have learned?",
  'What are you hoping to achieve this year?',
  'What brings you here today?',
  'What did you ship this year?',
  'How do you keep up with industry news?',
  'Where do you see yourself in 2027?',
  'Do you have any questions for us today?',
  'Do you have experience with the latest version of React?',
  'Summarise my latest project in three sentences',
  'What did we decide yesterday?',
  'Háblame de tu último proyecto',
  '¿Cuál fue tu último trabajo?',
  'Hábleme de su último empleo',
  '¿Qué has aprendido este año?',
  '¿Qué te trae por aquí hoy?',
  '¿Cómo es el clima laboral que buscas?',
  '¿Cuál es el precio de vuestro producto?',
  'Fale sobre o seu último projeto',
  'Parlami del tuo ultimo progetto',
];

const NOT_THE_WEB = [
  "Don't search the web, just explain CQRS",
  'search this meeting for when they mentioned Redis',
  'can you search my notes for the Kafka part',
  'search the transcript for the budget',
  'please search the document for the renewal date',
  'busca en mis notas la parte de Kafka',
  'Check the internet connection',
];

// Asked for, and the words that reach the search.
const ASKED = [
  ['search for the Kaspersky HTTPS scanning exclusion list', 'the Kaspersky HTTPS scanning exclusion list'],
  ['search the web for Kafka exactly-once semantics', 'Kafka exactly-once semantics'],
  ['can you search the web for the current Node LTS?', 'the current Node LTS?'],
  ['Can you please search online for Datadog pricing', 'Datadog pricing'],
  ['hey, search the web for Acme Robotics reviews', 'Acme Robotics reviews'],
  ["I'd like you to search the web for Acme Robotics", 'Acme Robotics'],
  ['search google for the acme layoffs', 'the acme layoffs'],
  ['search who is the CEO of Datadog', 'who is the CEO of Datadog'],
  ['search acme funding', 'acme funding'],
  ['Search nvidia earnings call highlights', 'nvidia earnings call highlights'],
  ['search the Kafka docs for rebalancing', 'the Kafka docs for rebalancing'],
  ['search this error: ECONNRESET in undici', 'this error: ECONNRESET in undici'],
  ['search google kafka rebalancing protocol', 'kafka rebalancing protocol'],
  ['please search the Kafka docs for rebalancing', 'the Kafka docs for rebalancing'],
  ['look up the population of Lisbon online', 'the population of Lisbon online'],
  ['google the release notes of Electron 43', 'the release notes of Electron 43'],
  ['can you google Priya Raman, CTO of Acme', 'Priya Raman, CTO of Acme'],
  ['find online the docs of the Vercel AI SDK', 'the docs of the Vercel AI SDK'],
  ['check on the internet whether Bun supports Windows', 'whether Bun supports Windows'],
  ['web search: electron 43 breaking changes', 'electron 43 breaking changes'],
  ['Who founded Snowflake? look it up on google', 'Who founded Snowflake'],
  ['What is the CAP theorem? Use a web search.', 'What is the CAP theorem'],
  ['Explain the CAP theorem and search the web for sources', 'Explain the CAP theorem for sources'],
  ['What can you find on the internet about Acme Robotics?', 'What can you find about Acme Robotics?'],
  ['busca en internet la arquitectura de Kafka', 'la arquitectura de Kafka'],
  ['¿Puede buscar en internet el horario del consulado?', 'el horario del consulado?'],
  ['Por favor, busca las novedades de React 20', 'las novedades de React 20'],
  ['¿Quién ganó el mundial? Búscalo', 'Quién ganó el mundial'],
  ['mira en internet si Bun funciona en Windows', 'si Bun funciona en Windows'],
  ['googlea la empresa Acme Robotics', 'la empresa Acme Robotics'],
];

// News, prices, weather: these search by themselves outside a meeting, also
// when "you" is only the one who is asked.
const CURRENT = [
  "What's the latest news about OpenAI?",
  'Can you tell me the latest news about Apple?',
  "Could you give me today's headlines?",
  'What can you tell me about the latest Fed decision?',
  'What do you think about the latest Fed decision?',
  'Have you heard the latest news about Boeing?',
  'Do you have the latest inflation numbers for Spain?',
  'Do you know the exchange rate of the yen?',
  'I need you to check the exchange rate of the euro',
  "What's the weather in Lisbon tomorrow?",
  "Tell me today's weather in Berlin, thank you",
  "What's Nvidia's stock price?",
  'What is the best laptop you can buy right now?',
  'Has OpenAI released a new model this year?',
  "What's the latest iOS release?",
  'Which conferences on databases are there in 2026?',
  '¿Cuál es el precio del bitcoin?',
  '¿Qué clima hace en Bogotá?',
  '¿Puedes decirme las últimas noticias de Tesla?',
  '¿Cuál es tu opinión sobre las últimas noticias de la Fed?',
  '¿Has visto las noticias de hoy sobre Tesla?',
  'Qual é a última versão do React?',
];

describe('a typed question searches only when it asks to', () => {
  test('coding and design questions never search, in a meeting or outside', () => {
    assert.deepEqual(others(CODING, inMeeting, 'none'), []);
    assert.deepEqual(others(CODING, outside, 'none'), []);
  });

  test('a question about the person asked starts no search by itself', () => {
    assert.deepEqual(others(ABOUT_THE_PERSON, outside, 'none'), []);
  });

  test('the user\'s own notes and meeting are not on the web, and "don\'t search" is heard', () => {
    assert.deepEqual(others(NOT_THE_WEB, inMeeting, 'none'), []);
    assert.deepEqual(others(NOT_THE_WEB, outside, 'none'), []);
  });

  test('a request still searches in a live meeting, for the words asked about', () => {
    assert.deepEqual(ASKED.map(([q]) => [q, inMeeting(q).kind, inMeeting(q).query]), ASKED.map(([q, query]) => [q, 'explicit', query]));
  });

  test('news, prices and weather still search by themselves outside a meeting', () => {
    assert.deepEqual(others(CURRENT, outside, 'current'), []);
    assert.deepEqual(others(CURRENT, inMeeting, 'none'), []);
  });
});

describe('one chat turn', () => {
  const turn = { typed: true, skill: false, callerScoped: false, now: NOW };

  test('a coding question in a live meeting asks no provider and adds nothing to the prompt', async () => {
    const asked = [];
    const provider = () => ({ search: async (q) => { asked.push(q); return []; } });
    for (const q of CODING) assert.equal(await ws.startChatWebSearch(q, { ...turn, meetingActive: true }, provider), '', q);
    for (const q of ABOUT_THE_PERSON) assert.equal(await ws.startChatWebSearch(q, { ...turn, meetingActive: false }, provider), '', q);
    assert.deepEqual(asked, []);
  });

  test('a long paste is decided at once', () => {
    const start = performance.now();
    for (const paste of [`x${'\n'.repeat(100_000)}x`, 'now, and then '.repeat(20_000), `find ${'online x '.repeat(20_000)}`]) outside(paste);
    assert.ok(performance.now() - start < 2000, `${Math.round(performance.now() - start)} ms`);
  });
});
