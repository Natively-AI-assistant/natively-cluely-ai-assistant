// electron/services/modes/retrievalTextMatch.ts
//
// Tiny shared, deterministic text-match primitives for document-grounded
// retrieval. These deliberately stay below the retriever/planner layers: they
// never see source content outside the currently authorized reference file.

/** Returns true only when `a` and `b` differ by exactly one edit. */
export function levenshtein1(a: string, b: string): boolean {
  const left = String(a || '').toLowerCase();
  const right = String(b || '').toLowerCase();
  if (left === right || Math.abs(left.length - right.length) > 1) return false;

  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (left.length > right.length) i++;
    else if (right.length > left.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + ((left.length - i) || (right.length - j)) === 1;
}

/**
 * Exact substring match first; otherwise permit a one-edit match only for
 * meaningful word tokens. This lets a planner connect ordinary grammatical
 * variants ("weighs" → "weight") without fuzzing short acronyms, IDs, or
 * numeric ordinals.
 */
export function includesPlannerTerm(text: string, term: string): boolean {
  const haystack = String(text || '').toLowerCase();
  const needle = String(term || '').toLowerCase();
  if (!needle) return false;
  if (haystack.includes(needle)) return true;
  if (needle.length < 4 || /\d/.test(needle)) return false;
  const words: string[] = haystack.match(/[a-z][a-z-]*/g) || [];
  return words.some((word: string) =>
    word.length >= 4 && ((Math.abs(word.length - needle.length) <= 1 && levenshtein1(word, needle))
      // Common English inflection can change two suffix characters ("weigh" →
      // "weighs", "study" → "studies"). This bounded suffix rule remains
      // token-only and never fuzzes acronyms, IDs, or numeric ordinals.
      || (word.startsWith(needle) && word.length === needle.length + 1 && /s$/.test(word))
      || (needle.endsWith('y') && word === `${needle.slice(0, -1)}ies`)),
  );
}

/** Could `a` and `b` be one edit apart? Such words share their first or their last letter. */
const mayBeOneEditApart = (a: string, b: string): boolean =>
  Math.abs(a.length - b.length) <= 1 && (a[0] === b[0] || a[a.length - 1] === b[b.length - 1]);

/**
 * `includesPlannerTerm(text, term)` for every one of `texts` and `terms`: which
 * texts hold each term. A pasted question brings hundreds of terms and a book
 * hundreds of sections, so the texts are split into words once, and each
 * different word is compared with a term once (2.3 s of the main thread for a
 * page of text over five 200-page files, 2026-12-25).
 */
export function textsHoldingPlannerTerms(texts: readonly string[], terms: readonly string[]): Map<string, boolean[]> {
  const haystacks = texts.map((text) => String(text || '').toLowerCase());
  const textsOf = new Map<string, number[]>();
  haystacks.forEach((haystack, i) => {
    for (const word of haystack.match(/[a-z][a-z-]*/g) || []) {
      const at = textsOf.get(word);
      if (!at) textsOf.set(word, [i]);
      else if (at[at.length - 1] !== i) at.push(i);
    }
  });
  return new Map(terms.map((term) => {
    const needle = term.toLowerCase();
    // A term of letters (and hyphens after the first) can only stand inside one of the words.
    const inWords = /^[a-z][a-z-]*$/.test(needle);
    const held: boolean[] = inWords || !needle ? haystacks.map(() => false) : haystacks.map((haystack) => haystack.includes(needle));
    const fuzzy = needle.length >= 4 && !/\d/.test(needle);
    const plural = needle.endsWith('y') ? `${needle.slice(0, -1)}ies` : '';
    if (inWords || fuzzy) for (const [word, at] of textsOf) {
      if ((inWords && word.length >= needle.length && word.includes(needle))
        || (fuzzy && word.length >= 4 && ((mayBeOneEditApart(word, needle) && levenshtein1(word, needle)) || word === plural))) {
        for (const i of at) held[i] = true;
      }
    }
    return [term, held];
  }));
}
