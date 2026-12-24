// Two searches over the user's documents ran on the main process and froze the
// whole app: at the end of every meeting (0.3 s with one 70-page file, 2 s with a
// 400-page one, 10 s with thirty files) and on every upload (0.3 s to 4.8 s).
// Both are a lot faster now, and must keep giving exactly the answers they gave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const { ModeContextRetriever } = require(path.join(root, 'dist-electron/electron/services/ModeContextRetriever.js'));
const { verifyCards } = require(path.join(root, 'dist-electron/electron/services/knowledge/OkfVerifier.js'));

let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const oneOf = (list) => list[Math.floor(rnd() * list.length)];
const SYLLABLES = 'ka re mo ti lu sen dor vi pa cho ne ra shi bel gu to fen mar li os'.split(' ');
const word = () => Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => oneOf(SYLLABLES)).join('');
const VOCABULARY = Array.from({ length: 6000 }, word);
// A few words are said all the time and most are rare, as in real text.
const said = () => VOCABULARY[Math.floor(VOCABULARY.length * rnd() ** 3)];
const sentence = () => { const w = Array.from({ length: 14 }, said).join(' '); return `${w[0].toUpperCase()}${w.slice(1)}.`; };
const pages = (n) => Array.from({ length: n }, (_, i) => `[Page ${i + 1}]\n${1 + Math.floor(i / 9)}.${1 + (i % 9)} ${sentence()}\n${Array.from({ length: 25 }, sentence).join(' ')}`).join('\n');
const typo = (w) => { const i = Math.floor(rnd() * w.length); return oneOf([w.slice(0, i) + w.slice(i + 1), `${w.slice(0, i)}x${w.slice(i)}`, `${w.slice(0, i)}x${w.slice(i + 1)}`]); };

const { oneEditApart, levenshteinBounded } = ModeContextRetriever.__test__;
const mode = { id: 'm', name: 'Docs', templateType: 'general', customContext: '', isActive: true, createdAt: '' };
const fileOf = (content) => ({ id: 'f', modeId: 'm', fileName: 'f.pdf', content, createdAt: '' });

test('one typo apart means what the full edit distance says', () => {
  const pair = (a, b) => assert.equal(oneEditApart(a, b), levenshteinBounded(a, b, 1) === 1, `${a} / ${b}`);
  for (const [a, b] of [['thesis', 'theisis'], ['thesis', 'thesis'], ['', ''], ['', 'a'], ['ab', 'ba'], ['aaaa', 'aaa'], ['naive', 'naïve'], ['会議', '会议'], ['abcd', 'abxde']]) { pair(a, b); pair(b, a); }
  for (let i = 0; i < 40_000; i++) { const a = word(); pair(a, oneOf([word(), typo(a), typo(typo(a)), a])); }
});

test('a piece is scored as before: whole words count 1, a typo of one counts half', () => {
  const score = (query, text) => new ModeContextRetriever().retrieve(mode, [fileOf(text)], { query, transcript: '', tokenBudget: 1200 }).snippets[0]?.score;
  // Four words asked, four said: sqrt(4 * 4) = 4.
  assert.equal(score('alpha bravo charlie delta', 'alpha bravo charlie delta'), 1);
  assert.equal(score('alpha bravo charlie delta', 'alpha bravo charlie detla'), 0.75, 'two letters swapped is two edits');
  assert.equal(score('alpha bravo charlie delta', 'alpha bravo charlie dellta'), 0.875);
  assert.equal(score('alpha bravo charlie delta', 'alpha bravo charlie dellta dellta alpha'), 0.875, 'a word said twice counts once');
  assert.equal(score('alpha bravo charlie cat', 'alpha bravo charlie cut'), 0.75, 'short words have no typos');
});

test('a whole transcript as the question costs about what a short question does', () => {
  const retriever = new ModeContextRetriever();
  const file = fileOf(pages(120));
  const transcript = Array.from({ length: 60 }, sentence).join(' ');
  const time = (said) => { const start = performance.now(); retriever.retrieve(mode, [file], { query: 'meeting summary', transcript: said, tokenBudget: 1200 }); return performance.now() - start; };
  time(''); time(transcript); // warm
  const best = (said) => Math.min(...[0, 1, 2].map(() => time(said)));
  const [short, long] = [best(''), best(transcript)];
  assert.ok(long < short * 5 + 20, `short ${short.toFixed(0)} ms, long ${long.toFixed(0)} ms`); // was more than 20 times
});

test('the cards of an upload are checked against the document without reading it again for each', () => {
  const content = pages(60);
  const card = (i, body, confidence = 'high') => ({ id: `c${i}`, type: 'concept', conceptId: `k${i}`, slug: `k${i}`, sourcePages: [1], sourceQuotes: [{ text: 'q' }], body, confidence });
  const own = (from) => content.split(/\s+/).slice(from, from + 60).join(' ');
  const cards = [
    ...Array.from({ length: 200 }, (_, i) => card(i, own(i * 20))),
    card('part', own(0).split(' ').map((w, i) => (i % 2 ? 'zzqq' + w : w)).join(' ')),
    card('invented', 'Wholly fabricated statement quoting nothing whatsoever above.'),
    card('smuggled', `${own(40)}. Wholly fabricated statement quoting nothing whatsoever above.`),
    card('inside', own(80).split(' ').map((w) => (w.length > 5 ? w.slice(1) : w)).join(' ')),
  ];
  const real = { lower: String.prototype.toLowerCase, includes: String.prototype.includes };
  let lowered = 0; let searched = 0; let result;
  String.prototype.toLowerCase = function () { if (this.length === content.length) lowered++; return real.lower.call(this); };
  String.prototype.includes = function (...args) { if (this.length === content.length) searched++; return real.includes.apply(this, args); };
  try { result = verifyCards(cards, content); } finally { String.prototype.toLowerCase = real.lower; String.prototype.includes = real.includes; }
  assert.ok(lowered <= 2, `the document was lower-cased ${lowered} times`); // was twice a card
  assert.ok(searched < 200, `and searched from the top ${searched} times`); // was once a word

  assert.deepEqual(result.rejected.map((r) => r.card.id), ['cinvented', 'csmuggled']);
  const accepted = new Map(result.accepted.map((c) => [c.id, c.confidence]));
  assert.equal(accepted.get('c7'), 'high');
  assert.equal(accepted.get('cpart'), 'medium', 'half of it is not in the document');
  assert.equal(accepted.get('cinside'), 'high', 'a part of a longer word is in the document');
});
