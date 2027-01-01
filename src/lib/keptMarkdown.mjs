// A Markdown text is taken apart once (2026-12-28). ReactMarkdown parses its
// text again on every render. For the overview of a meeting's notes that was
// 27 to 43 ms of the main thread each time the page opened, and again whenever
// anything on the page changed.
//
// A remark plugin for ONE list of plugins: put it last in a list that is a
// module constant, so that the same text always means the same tree there.
// What comes after the parser (remark-rehype) reads the tree and builds a new
// one, so the kept tree stays as it was.

export const KEPT_TEXTS = 8;
/** @type {Map<string, any>} */
const kept = new Map();

/** @this {any} */
export function keepParsed() {
  const parse = this.parser;
  this.parser = (/** @type {string} */ text, /** @type {any} */ file) => {
    const tree = kept.get(text) ?? parse(text, file);
    kept.delete(text); // to the end: least recently used first
    kept.set(text, tree);
    if (kept.size > KEPT_TEXTS) kept.delete(/** @type {string} */ (kept.keys().next().value));
    return tree;
  };
}
