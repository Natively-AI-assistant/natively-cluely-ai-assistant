// The shared FTS tokenizer, and the numeral equivalence it adds.
//
// A-03 regression. "How fast did Natively reach ten thousand users?" retrieved
// NOTHING from a résumé reading "scaled Natively to 10k users in the first 90
// days", because the lexical arm contributed exactly zero and the vector score
// alone could not clear the combined-score floor. Measured:
//
//   query "…ten thousand users?"  ->  résumé fts 0.000
//   query "…10k users?"           ->  résumé fts 0.152
//
// This file also guards the thing the two old copies could not: they carried a
// comment saying "keep in lock-step", had already drifted in wording, and a
// functional drift would have silently mis-fused FTS and vector scores.

import { test, describe } from 'node:test';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

// WINDOWS (2026-08-29): `await import()` needs a file:// URL, not a bare
// absolute path. On POSIX `import('/Users/…')` happens to resolve; on Windows
// `import('C:\\…')` throws ERR_UNSUPPORTED_ESM_URL_SCHEME, and because these
// imports run at MODULE LOAD the whole file fails before a single test runs —
// which is why this file showed up as one opaque file-level ✖ in the Windows
// leg rather than as a failing assertion. `pathToFileURL` is the fix.
const { wordsOf, numeralTokens } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/services/modes/lexicalTokens.js')).href);

describe('numeral equivalence', () => {
  const has = (text, tok) => wordsOf(text).includes(tok);

  test('spelled-out and compact forms produce the SAME token', () => {
    assert.ok(has('ten thousand users', '10000'), 'ten thousand -> 10000');
    assert.ok(has('scaled Natively to 10k users', '10000'), '10k -> 10000');
  });

  test('the A-03 pair actually shares a lexical token', () => {
    const q = new Set(wordsOf('How fast did Natively reach ten thousand users?'));
    const chunk = wordsOf('Built PriceX; scaled Natively to 10k users in the first 90 days.');
    const shared = chunk.filter((w) => q.has(w));
    assert.ok(shared.includes('10000'),
      `the quantity must match across phrasings; shared = ${JSON.stringify(shared)}`);
  });

  test('comma grouping does not split one quantity into two tokens', () => {
    // The tokenizer turns punctuation into spaces, so "1,250,000" would otherwise
    // become "250" and "000" — two tokens that are not the number.
    assert.ok(has('1,250,000 transactions', '1250000'));
    assert.ok(has('5.1 million transactions per day', '5100000'));
  });

  test('scale words compose', () => {
    assert.deepEqual(numeralTokens('two hundred fifty').includes('250'), true);
    assert.deepEqual(numeralTokens('three million').includes('3000000'), true);
    assert.deepEqual(numeralTokens('nineteen').includes('19'), true);
  });

  test('expansion is ADDITIVE — original tokens survive', () => {
    const toks = wordsOf('scaled to 10k users');
    assert.ok(toks.includes('10k'), 'the original token must still be there');
    assert.ok(toks.includes('users'));
    assert.ok(toks.includes('10000'));
  });

  test('text with no quantity is unchanged, and pays nothing', () => {
    const toks = wordsOf('Built a WebRTC pipeline for developer tooling');
    assert.ok(!toks.some((t) => /^\d+$/.test(t)), `no numeric tokens expected, got ${JSON.stringify(toks)}`);
  });

  test('the base transformation chain is preserved', () => {
    // These are the properties the two replaced copies had, and hybrid score
    // fusion depends on query and chunk being tokenized identically.
    assert.deepEqual(wordsOf("Green's function"), ['green', 'function']);
    assert.deepEqual(wordsOf("don't"), ['dont']);
    assert.deepEqual(wordsOf('a an the of'), ['the'], 'tokens of 1-2 chars are dropped');
    // Hyphenated words now emit the compound AND its parts. That is the deep-test
    // D2 fix: the keep-set preserves hyphens, so `TECH-SMALL-CANARY-524` was ONE
    // opaque token and "what is the small technical canary?" shared zero tokens
    // with the line answering it — fts exactly 0.0000, unrecoverable by any
    // threshold. Underscored identifiers never had the problem because `_` splits.
    //
    // Asserted as a PROPERTY rather than a literal array: the compound must
    // survive (so retrieval by the full identifier keeps working — the parts are
    // additive, never replacements) and each part must also be present. A literal
    // list would break again the next time the tokenizer gains a form.
    const hyphenTokens = wordsOf('Mixed-Case Hyphen-Word');
    for (const expected of ['mixed-case', 'hyphen-word']) {
      assert.ok(hyphenTokens.includes(expected), `compound token ${expected} must survive`);
    }
    for (const part of ['mixed', 'case', 'hyphen', 'word']) {
      assert.ok(hyphenTokens.includes(part), `hyphen sub-token ${part} must be emitted`);
    }
  });

  test('a bare year is not mangled', () => {
    // "Graduated 2017" must keep 2017 as a token — it is already canonical.
    assert.ok(wordsOf('Graduated 2017').includes('2017'));
  });
});

// 2026-12-25: every question over files without a search index splits all of their text, on the main
// process. Plain English text takes shorter ways now; its words have to be those of the plain rule.
describe('a text and its words', () => {
  test('are the same in every script, with and without the shorter ways', () => {
    const plain = (text, short) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase()
      .replace(/['’]s\b/g, '').replace(/['’]/g, '').replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ').split(/\s+/)
      .flatMap((word) => word.split(/(日本語)/)) // a word of its own, whatever stands beside it
      .filter((word) => word.length > 2 || (short && /\d/.test(word)));
    const pieces = ['Budget', "Green's", 'don’t', 'a-b', 'TECH-SMALL-524', '--', 'WORKER_SIZE', '[Page 12]', '3.4.1', '$1,200', 'q3', 'C++', 'ten thousand', '.', ',', '\n', '\t', '…', '\u00a0', 'café', 'o\u0301', 'ﬁn', 'Straße', 'İ', 'Привет', '日本語', 'हिन्दी', '한국어', '𠮷', '½', '👍'];
    let seed = 5;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let i = 0; i < 20_000; i++) {
      const from = i % 2 ? pieces : pieces.slice(0, 17); // the first 17 are plain ASCII
      const text = Array.from({ length: 1 + Math.floor(next() * 8) }, () => from[Math.floor(next() * from.length)] + (next() < 0.7 ? ' ' : '')).join('');
      for (const shortNumerics of [false, true]) {
        const wanted = plain(text, shortNumerics);
        const words = wordsOf(text, { shortNumerics });
        assert.deepEqual(words.slice(0, wanted.length), wanted, JSON.stringify(text)); // parts of compounds and numerals follow
      }
    }
  });

  test('"constructor" is a word, not a number', () => {
    // Looked up in an object it was one, and took the number before it along.
    assert.deepEqual(numeralTokens('two hundred constructor calls'), ['200']);
    assert.ok(wordsOf('two hundred constructor calls').includes('200'));
  });
});
