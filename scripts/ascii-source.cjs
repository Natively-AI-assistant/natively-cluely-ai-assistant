/**
 * A program text written in plain ASCII, the same program.
 *
 * V8 keeps the text of a script as long as the script lives, at one byte per
 * character, or at two for ALL of it when a single character lies beyond
 * Latin-1. main.js has 21.7 million characters and 15,000 of those, most of
 * them dashes in comments: 20 MB of the main process for nothing (2026-12-29).
 * esbuild writes them as \uXXXX in strings only. Comments, patterns and
 * templates keep them, whatever `charset` says.
 *
 * Each place is found with a parser, because the same six letters do not mean
 * the same everywhere: after a backslash, or in String.raw, they would be read
 * as text. A place without an equal spelling is an error; the callers then
 * leave the text as it was.
 */
const { parse } = require('@babel/parser');

const BEYOND_ASCII = /[^\x00-\x7f]/;
const escape = (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`;
const escapeAll = (text) => text.replace(/[^\x00-\x7f]/g, escape);

/** In a string, a template or a pattern: `\—` means `—`, but `\\u2014` would not. */
function escapeLiteral(text) {
  return text.replace(/\\([\s\S])|[^\x00-\x7f]/g, (whole, after) => {
    if (after === undefined) return escape(whole);
    if (!BEYOND_ASCII.test(after)) return whole;
    if (after === '\u2028' || after === '\u2029') throw new Error('a line continued with U+2028');
    return escape(after);
  });
}

/** String.raw`—` is the text itself: `${"\u2014"}` puts the character there without touching the rest. */
function escapeRaw(text) {
  return text.replace(/\\([\s\S])|[^\x00-\x7f]+/g, (whole, after) => {
    if (after === undefined) return `\${"${escapeAll(whole)}"}`;
    return BEYOND_ASCII.test(after) ? `\${"\\\\${escape(after)}"}` : whole;
  });
}

function asciiSource(code, { module = false } = {}) {
  if (!BEYOND_ASCII.test(code)) return code;
  const ast = parse(code, { sourceType: module ? 'module' : 'script', allowReturnOutsideFunction: true, attachComment: false });
  const edits = [];
  const edit = (node, spell) => {
    const text = code.slice(node.start, node.end);
    if (BEYOND_ASCII.test(text)) edits.push([node.start, node.end, spell(text)]);
  };
  for (const comment of ast.comments) edit(comment, escapeAll);

  const isStringRaw = (tag) => tag.type === 'MemberExpression' && !tag.computed && tag.object.name === 'String' && tag.property.name === 'raw';
  const stack = [ast.program];
  while (stack.length > 0) {
    const node = stack.pop();
    switch (node.type) {
      case 'StringLiteral': case 'DirectiveLiteral': case 'RegExpLiteral': case 'TemplateElement':
        edit(node, escapeLiteral);
        continue;
      case 'Identifier': case 'PrivateName':
        edit(node, (text) => {
          if (/[\ud800-\udfff]/.test(text)) throw new Error(`the name ${text}`);
          return escapeAll(text);
        });
        continue;
      case 'TaggedTemplateExpression': {
        const raw = isStringRaw(node.tag);
        for (const part of node.quasi.quasis) {
          edit(part, raw ? escapeRaw : () => { throw new Error(`a tagged template with characters beyond ASCII at ${part.start}`); });
        }
        stack.push(node.tag, ...node.quasi.expressions);
        continue;
      }
    }
    for (const key in node) {
      if (key === 'loc' || key === 'extra' || key === 'errors' || key === 'comments' || key === 'tokens') continue;
      const value = node[key];
      if (Array.isArray(value)) { for (const child of value) if (child && typeof child.type === 'string') stack.push(child); }
      else if (value && typeof value.type === 'string') stack.push(value);
    }
  }

  edits.sort((a, b) => a[0] - b[0]);
  const out = [];
  let at = 0;
  for (const [start, end, text] of edits) {
    if (start < at) continue; // the same place under two names, as in `{ größe }`
    out.push(code.slice(at, start), text);
    at = end;
  }
  out.push(code.slice(at));
  const done = out.join('');
  const left = BEYOND_ASCII.exec(done);
  if (left) throw new Error(`U+${left[0].charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()} outside of any text at ${left.index}`);
  return done;
}

/** The plain text, or null when the text as it is takes no more memory. */
function asciiSourceIfSmaller(code, options) {
  if (!/[^\x00-\xff]/.test(code)) return null;
  const beyond = code.match(/[^\x00-\x7f]/g).length;
  if (code.length + 5 * beyond >= 2 * code.length) return null;
  return asciiSource(code, options);
}

/** Licences, the way to the source map, and the name of the file a piece came from (crash reports are read by it). */
const KEPT_COMMENT = /^\/\*!|@license|@preserve|copyright|^\/\/[#@] source|^\/\/ \S+\.(?:[cm]?[jt]sx?|json)$/i;

/**
 * The same program without the comments nobody needs at run time: main.js had
 * 2 MB of them, kept in memory with the rest of its text (2026-12-29).
 *
 * Only where no code follows on the same line, with the spaces before them and
 * never a line break: every piece of code keeps its line and its column, so the
 * source map and the places in a crash report still fit.
 */
function withoutComments(code) {
  const { comments } = parse(code, { sourceType: 'script', allowReturnOutsideFunction: true, attachComment: false });
  const out = [];
  let at = 0;
  for (let i = comments.length - 1, free = true; i >= 0; i--) {
    // From the back: two comments at the end of one line both have no code after them.
    const { start, end } = comments[i];
    const lineEnd = code.indexOf('\n', end);
    const next = comments[i + 1];
    const stop = next && free && next.start < (lineEnd < 0 ? code.length : lineEnd) ? next.start : lineEnd < 0 ? code.length : lineEnd;
    free = code.slice(end, stop).trim() === '' && !KEPT_COMMENT.test(code.slice(start, end));
    comments[i].goes = free;
  }
  for (const { start, end, goes } of comments) {
    if (!goes) continue;
    let from = start;
    while (from > at && (code[from - 1] === ' ' || code[from - 1] === '\t')) from--;
    out.push(code.slice(at, from), code.slice(start, end).replace(/[^\n]+/g, ''));
    at = end;
  }
  out.push(code.slice(at));
  return out.join('');
}

module.exports = { asciiSource, asciiSourceIfSmaller, withoutComments };
