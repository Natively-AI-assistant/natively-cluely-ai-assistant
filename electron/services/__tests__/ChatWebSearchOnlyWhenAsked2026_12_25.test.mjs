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
  'Search for a target in a rotated sorted array',
  'Search for a value in a binary search tree',
  'Look up a key in a hash map',
  'Look up tables in SQL',
  'look it up in the hash map',
  'What is a web search index?',
  'What does the web server do on the web page load?',
  'How would you build a stock price tracker?',
  'Write a function that returns yesterday\'s date',
  'busca un elemento en un arreglo',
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
  'Without web search, what is a mutex?',
  'Explain CQRS, no need to look it up online',
  'Is web search enabled?',
  'search this meeting for when they mentioned Redis',
  'can you search my notes for the Kafka part',
  'search the transcript for the budget',
  'please search the document for the renewal date',
  'busca en mis notas la parte de Kafka',
  'Check the internet connection',
];

// What people do on the web, or a product named "search": told, not asked for.
const WHAT_PEOPLE_DO = [
  'Estimate the number of Google searches per day',
  'What would you improve about Google search?',
  'How would you test Google search?',
  'Tell me what happens when you do a Google search',
  'Most people check online before they visit a store. How would you design the funnel?',
  'Users google it and land on our page. How do I improve conversion?',
  'Shoppers google it first, then come to the store. What does this mean for our pricing?',
  'If the customer says they will look online, what is a good comeback?',
  'They could google it, so why should they pay us?',
  'The candidate said he would look it up online. Is that a bad sign?',
  "If I don't know an answer, can I say I would look it up?",
  'How do you handle a buyer who checks online for a better price?',
  'Rewrite this sentence: we are searching online for new partners',
  'Do people still browse the web on desktop?',
  'Checking online banking balance fails with error 500, how would you debug it?',
  'What is your experience with web search?',
  'Is there anything you wrote on the web about design?',
  'Do people go on the internet and check prices first?',
  'What is it you like on the web about design?',
  'How would you handle an employee who complains about the company on the internet?',
  'When we get an unknown ID, we look it up in Redis first. Is that a cache-aside pattern?',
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
  // The request may stand anywhere, without punctuation, in the words people type.
  ['who is the ceo of acme search the web', 'who is the ceo of acme'],
  ['who is the ceo of acme please look it up', 'who is the ceo of acme'],
  ['who is the ceo of acme can you look it up', 'who is the ceo of acme'],
  ['what is acmes revenue look it up online', 'what is acmes revenue'],
  ["i don't know this company, can you search it on the internet?", "i don't know this company ?"],
  ['could you check what acme does on the internet', 'could you check what acme does'],
  ['acme corp web search', 'acme corp'],
  ['acme funding search web', 'acme funding'],
  ['Notion pricing, web search please', 'Notion pricing'],
  ['Notion pricing (web search)', 'Notion pricing'],
  ['web search notion pricing', 'notion pricing'],
  ['with web search: notion pricing', 'notion pricing'],
  ['Based on a web search, what does Notion cost?', 'what does Notion cost?'],
  ['compare notion and coda using web search', 'compare notion and coda'],
  ['i need a web search on acme', 'acme'],
  ['perform a web search for acme', 'acme'],
  ['do a search on the internet for acme', 'acme'],
  ['Are there any reviews of Acme on the web?', 'Are there any reviews of Acme ?'],
  ['What do people say about working at Acme on the internet?', 'What do people say about working at Acme ?'],
  ['give me information about Acme on the internet', 'give me information about Acme'],
  ['Find Acme on the internet and tell me the CEO', 'Find Acme and tell me the CEO'],
  ['can u search the web for acme', 'acme'],
  ['pls look up acme', 'acme'],
  ['Would you search for Acme', 'Acme'],
  ['Can you quickly look up Acme', 'Acme'],
  ['Who are they? Look them up please.', 'Who are they'],
  ['Buscar el salario medio de un ingeniero en Madrid', 'el salario medio de un ingeniero en Madrid'],
  ['Me buscas información de Acme en internet', 'Me buscas información de Acme'],
  ['Necesito que busques en internet Acme', 'Acme'],
  ['Dame información de Acme en internet', 'Dame información de Acme'],
  ['Qué información hay en internet de Acme', 'Qué información hay de Acme'],
  ['cuanto cuesta notion buscalo en internet', 'cuanto cuesta notion'],
  ['Write a cover letter for Acme. Search the web for their values', 'Write a cover letter for Acme their values'],
  // What the web holds about somebody.
  ["Is there anything on the web about Acme's layoffs?", "Is there anything about Acme's layoffs?"],
  ["What's on the internet about this company?", "What's about this company?"],
  ['Show me articles on the web about Acme', 'Show me articles about Acme'],
  ['Are there any complaints on the internet about Acme?', 'Are there any complaints about Acme?'],
  ['What are the top results on the web for "Acme lawsuit"?', 'What are the top results for "Acme lawsuit"?'],
  ['go on the internet and check when acme was founded', 'when acme was founded'],
  ['¿Qué hay en internet sobre Acme?', 'Qué hay sobre Acme?'],
  ['¿Qué se dice en internet de Acme?', 'Qué se dice de Acme?'],
  ['¿Puedes mirar en internet si Acme sigue contratando?', 'si Acme sigue contratando?'],
  // Beside a "how", a "why", a thing to make, a table.
  ['Explain what Acme does using web search', 'Explain what Acme does'],
  ['Why did Tesla fall? web search', 'Why did Tesla fall?'],
  ['How many employees does Stripe have? Web search please', 'How many employees does Stripe have?'],
  ["Build a table of Acme's competitors using web search", "Build a table of Acme's competitors"],
  ['Write a summary of AI agents based on web search', 'Write a summary of AI agents'],
  ['Table of the top 5 vendors for CRM on the web', 'Table of the top 5 vendors for CRM'],
  ['What are the visa rules for Brazil? Google it.', 'What are the visa rules for Brazil'],
  ['tell me about the Acme layoffs, use google search', 'tell me about the Acme layoffs'],
  ['Explain the new EU AI Act by searching the web', 'Explain the new EU AI Act'],
  ['Which phones support satellite messaging, search online', 'Which phones support satellite messaging'],
  ['I want you to look it up online: who runs Acme', 'who runs Acme'],
];

// Nothing but the request: there is nothing to search for.
const ONLY_THE_REQUEST = ['look this up please', 'Can you look it up?', 'Can you search the web for me', 'yes, search the web', '¿Lo puedes buscar en internet?', 'use web search'];

// News, prices, weather: these search by themselves outside a meeting, also
// when "you" is only the one who is asked.
const CURRENT = [
  'What laws has Colorado passed this year?',
  'What new features has Spotify launched this month?',
  'Build a list of the latest Android phones',
  'Write a short post about AI agents this year',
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
  // "you" is anybody, or the assistant.
  'Could you compare the latest iPhone with the latest Pixel?',
  'Could you describe the latest changes in React?',
  'Could you help me understand the latest Fed decision?',
  "Could you write a summary of today's news about Nvidia?",
  'Would you help me find the latest Node LTS version?',
  "Could you translate today's headlines?",
  "Could you quickly tell me today's weather in Berlin?",
  'Could you please also check the latest price of Notion?',
  'How do you install the latest version of Node?',
  "What's the latest version of Kafka and how do you upgrade to it?",
  'What is the latest version of Python you can use on Windows 7?',
  'How much do you pay for the newest MacBook Pro?',
  'How do you pronounce the name of the newest iPhone?',
  'What changed in the latest Next.js and how do you migrate?',
  'What do you get with the latest ChatGPT plan?',
  'What are the visa rules this year if you come from India?',
  'How much tax do you pay in Germany in 2026?',
  'What salary can you expect as a staff engineer in Berlin in 2026?',
  "What's the news today, and what do you make of it?",
  "What's happening with Tesla this week? Are you up to date?",
  'Are you aware of the latest OpenAI release?',
  'Did you know about the latest Boeing news?',
  'Which phone would you buy this year?',
  'Which laptop would you recommend this year?',
  'What stocks would you buy right now?',
  "What's the best laptop to buy right now?",
  'Can you still get the latest Windows 10 updates?',
  'Do you need a visa for Japan in 2026?',
  'Do you still need a visa for the UK this year?',
  "Do you think Nvidia's stock price will rise?",
  'Do you know if Apple announced anything today?',
  'Do you know who won the match yesterday?',
  "Do you know today's exchange rate?",
  'Did you see the news about Acme today?',
  'Is the stock market open today? thank you',
  "Thanks! And what's the weather today? You are great.",
  'Give me the latest news you have on OpenAI',
  'Tell me the latest you know about OpenAI',
  'Show me the latest news you can find about Stripe',
  "What's the latest news you found about Stripe?",
  "I need today's exchange rate, can you help?",
  "I need today's exchange rate, could you help?",
  "hi how are you, what's the weather in paris today",
  "Hey, how are you? What's the latest version of React?",
  'Hello, hope you are well. What are the latest news about Stripe?',
  "My interview is with Stripe tomorrow, what's the latest news about them? Can you help me prepare?",
  'What is the weather today in your opinion',
  'Who is the CEO of your competitor right now?',
  '¿Cuál es la última versión de React que te gusta?',
  '¿Me das las últimas noticias de Tesla?',
  '¿Podrías decirme las últimas noticias de Tesla?',
  '¿Podrías darme el tipo de cambio?',
  'Te pido las últimas noticias de Tesla',
  '¿Tú sabes el precio del dólar hoy?',
  '¿Te enteraste de las noticias de hoy sobre Tesla?',
  '¿Cómo estás? ¿Qué tiempo hace hoy en Madrid?',
  'Hola, ¿cómo estás? Dame las últimas noticias de Tesla',
  '¿Cuál es la última película de Almodóvar?',
  '¿Cuál es su última película?',
  'Almodóvar y su última película',
  'What is Apple and its latest iPhone?',
  'Tesla y su último modelo',
  'la empresa Tesla y su último modelo',
  'Qual è il suo ultimo film?',
  'implement the latest OpenAI API in Python',
  'build with the latest Next.js version',
  'Design trends this year',
  'design trends 2026',
  'Implementing the latest version of Kafka',
];

// "we", "always" and "to" beside "search the web" do not mean that somebody else searches.
const ASKED_WITH_WE_OR_ALWAYS = [
  ["Can we search the web for Acme's revenue", "Acme's revenue"],
  ['Should we google it? Who acquired Slack', 'Who acquired Slack'],
  ['Always search the web before you answer: who acquired Slack', 'before you answer: who acquired Slack'],
  ['What does Acme earn? Make sure to search online', 'What does Acme earn?'],
  ['Try to search online for the revenue of Acme', 'the revenue of Acme'],
  ["I'd like to search online for the revenue of Acme", 'the revenue of Acme'],
  ['You need to search online for the revenue of Acme', 'the revenue of Acme'],
  ["What does Acme do? Don't forget to google it", 'What does Acme do?'],
  // On the web, with a word that asks for something there.
  ['Find reviews of Acme on the web', 'Find reviews of Acme'],
  ['How many employees does Stripe have? On the web', 'How many employees does Stripe have?'],
  ["Based on the web, what are Acme's values?", "what are Acme's values?"],
  ["What do people on the internet say about Acme's culture?", "What do people say about Acme's culture?"],
  ['The key competitors of Acme on the internet', 'The key competitors of Acme'],
  ['Crea una tabla de servicios de nube en internet', 'Crea una tabla de servicios de nube'],
];
const ONLY_MENTIONED = [
  'Our customers compare prices on the internet. How would you win them?', 'Have you sold anything on the internet before?', 'What is your experience with marketing on the web?',
  'We publish our price list on the web. Is that a mistake?', 'Which of our competitors advertise on the internet?', 'What do you think about privacy on the internet?',
  'Tell me about a time you found a wrong fact on the internet', 'How do you handle bad reviews on the internet?', 'My son spends five hours a day on the internet, what can I do?',
  'Is it legal to record calls and put them on the internet?', 'Our shop is not on the web yet. What would you do first?', 'Write a paragraph about bullying on the internet',
  'Which channels work better for us, the ones on the web or the shops?', 'Summarise what we said about selling on the web', 'What did the client say about their presence on the internet?',
  'Vendemos seguros en internet. ¿Cómo captarías clientes?', '¿Qué opinas de la privacidad en internet?', 'Escribe un párrafo sobre el acoso en internet', '¿Tienes experiencia vendiendo en internet?',
  'Based on the web analytics data, what is the bounce rate?', 'The bug only happens on the web, not on iOS. Where do I start?', 'Is it safe to store tokens on the web?',
];

describe('a typed question searches only when it asks to', () => {
  test('"can we search", "always search", "make sure to search" ask for it as well', () => {
    assert.deepEqual(ASKED_WITH_WE_OR_ALWAYS.map(([q]) => [q, inMeeting(q).kind, inMeeting(q).query]), ASKED_WITH_WE_OR_ALWAYS.map(([q, query]) => [q, 'explicit', query]));
  });

  test('a question that only mentions the internet does not wait for a search', () => {
    assert.deepEqual(others(ONLY_MENTIONED, inMeeting, 'none'), []);
  });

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
    assert.deepEqual(others(WHAT_PEOPLE_DO, inMeeting, 'none'), []);
    assert.deepEqual(others(WHAT_PEOPLE_DO, outside, 'none'), []);
  });

  test('a request still searches in a live meeting, for the words asked about', () => {
    assert.deepEqual(ASKED.map(([q]) => [q, inMeeting(q).kind, inMeeting(q).query]), ASKED.map(([q, query]) => [q, 'explicit', query]));
  });

  test('a message that is only the request starts no search for its own words', () => {
    assert.deepEqual(ONLY_THE_REQUEST.map((q) => [q, inMeeting(q).query]), ONLY_THE_REQUEST.map((q) => [q, '']));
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
    // Nothing here may read the text again from every position.
    for (const paste of [`x${'\n'.repeat(100_000)}x`, 'now, and then '.repeat(20_000), `find ${'online x '.repeat(20_000)}`,
      'please can you '.repeat(20_000), `${'i need you to '.repeat(20_000)}x`, 'do a quick web '.repeat(20_000), 'without the use '.repeat(20_000),
      `how do ${'write a new very old '.repeat(15_000)}`, `${' '.repeat(100_000)}search`, 'en la web '.repeat(20_000)]) outside(paste);
    assert.ok(performance.now() - start < 2000, `${Math.round(performance.now() - start)} ms`);
  });
});
