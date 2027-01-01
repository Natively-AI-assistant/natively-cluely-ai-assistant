// The notepad stores its page as Markdown and reads it back after Stop and on Resume.
// Until 2026-12-24 that lost words: a line starting with four spaces was gone, "C++, Java,
// C++" lost its plus signs, "Dr. Lee agreed" came back as "1. Lee agreed", and the next key
// saved the notes that way. Written and read here with the page's own set-up, without a DOM.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { getSchema } from '@tiptap/core';
import { NotesMarkdown, notesExtensions } from '../notesMarkdown.ts';
import { notesSweepLines } from '../notesEditorModel.ts';
import { notesAsText, readableNotes, underlineAt } from '../../../lib/notesText.mjs';

const extensions = notesExtensions();
const notes = new NotesMarkdown(extensions);
const schema = getSchema(extensions);

const text = (words, ...marks) => ({ type: 'text', text: words, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...inside) => ({ type: 'paragraph', ...(inside.length ? { content: inside.map((x) => (typeof x === 'string' ? text(x) : x)) } : {}) });
const list = (type, item) => (...items) => ({ type, content: items.map((x) => ({ type: item, content: typeof x === 'string' ? [p(x)] : [].concat(x) })) });
const bullets = list('bulletList', 'listItem');
const numbers = list('orderedList', 'listItem');
const boxes = list('taskList', 'taskItem');
const br = { type: 'hardBreak' };
const page = (...content) => schema.nodeFromJSON({ type: 'doc', content }).toJSON();
/** The page as one line: blocks, their words, and which of them are marked. */
const shown = (n) => {
    if (n.type === 'text') return n.marks?.length ? `<${n.marks.map((m) => m.type).sort().join(' ')}>${n.text}</>` : n.text;
    if (n.type === 'hardBreak') return '⏎';
    const inside = (n.content ?? []).map(shown);
    return n.type === 'paragraph' ? `¶${inside.join('')}` : `${n.type}${n.attrs?.level ?? n.attrs?.checked ?? ''}(${inside.join(' ')})`;
};
const readBack = (doc) => notes.parse(notes.serialize(doc));

describe('what was typed comes back', () => {
    const SAME = {
        'a line that starts with four spaces': page(p('Agenda'), p('    Budget 40k'), p('\tHiring'), p('done')),
        'names and abbreviations': page(p('Dr. Lee agreed'), p('Mr. Smith is out'), p('No. 5'), p('J. Doe called'), p('vs. Acme'), p('M. Curie'), p('P. Curie')),
        'a name under a numbered list': page(numbers('one', 'two'), p('Dr. Lee agreed')),
        'plus signs twice in a line': page(p('knows C++ but prefers modern C++'), p('C++, Java, C++'), p('++i; ++j; i++')),
        'underlined words': page(p('see ', text('C++ basics', 'underline'), ' and C++'), p('th', text('e plan', 'underline'), 's'), p('1+', text('2', 'underline'), '+3')),
        'a table typed with Shift+Enter': page(p('| a | b |', br, '| --- | --- |', br, '| 1 | 2 |')),
        'code signs, a reference, a title line': page(p('```js'), p('use `npm test`'), p('[1]: https://x.example "note"'.replace('https://', '')), p('Title', br, '===', br, 'x')),
        'spaces a line starts with after Shift+Enter': page(p('Agenda', br, '  - budget', br, '    40k', br, ' x'), bullets([p('a', br, '  b')], 'c'), numbers([p('a', br, '   b')]), boxes([p('a', br, '  b', br, ' c')], 'd')),
        'a list under a line that ends in two spaces': page(bullets([p('a  '), bullets('b')]), numbers([p('a  '), numbers('b')])),
        'a line break in a checkbox': page(boxes([p('Send deck', br, 'to Priya', br, 'by Friday')], 'Next')),
        'bold that ends in a sign': page(p('the ', text('big:', 'bold'), 'item'), p(text('予算：', 'bold'), '40万円'), p(text('note:', 'italic'), 'x')),
        'signs typed inside a bullet': page(bullets('a', '- b', '# c', '2. d', '---', '+ e'), numbers('- f', '3) g')),
        'lists in lists': page(bullets([p('a'), bullets('b', 'c')], 'd'), numbers([p('a'), numbers('b'), bullets('c')], 'd')),
        'lists under each other': page(bullets('a'), boxes('b'), numbers('c'), boxes('d'), bullets('e')),
        'underlined words in a sentence without spaces': page(p('予算は', text('40万円', 'underline'), 'です'), p('会议在', text('10:30', 'underline'), '开始'), p('예산은', text('40만원', 'underline'), '입니다'), p('来週の', text('（火）', 'underline'), 'まで')),
        'an underline from the middle of a word on': page(p('Priya', text("'s plan", 'underline'), ' and USD', text('40k', 'underline')), p('C++, C', text('99', 'underline'), ' and C++')),
        'empty items': page(numbers('a', [p()]), bullets('b', [p()]), boxes('c', [p()])),
        'entities and slashes': page(p('R&D: 61% -> 48% & <x> &amp;'), p('C:\\temp\\_x and \\[x\\]'), p('foo_bar __init__ *star* ~5 to ~10')),
        'empty lines': page(p('a'), p(), p(), p('b')),
        'an empty line between a heading and a checkbox': page({ type: 'heading', attrs: { level: 2 }, content: [text('To do')] }, p(), boxes('a')),
    };
    for (const [name, doc] of Object.entries(SAME)) test(name, () => assert.equal(shown(readBack(doc)), shown(doc)));

    // Read back twice and more: the first time gave a page the editor could not hold, the second a damaged list.
    const kept = (doc, times = 3) => {
        for (let i = 0; i < times; i++) {
            doc = readBack(doc);
            schema.nodeFromJSON(doc).check();
        }
        return shown(doc);
    };
    const LISTS = {
        'an empty bullet with the bullets that were under the one before': page(bullets('Budget', [p(), bullets('40k', 'Q3')], 'Hiring')),
        'the same in a numbered list': page(numbers('Budget', [p(), numbers('40k', 'Q3')], 'Hiring')),
        'bullets under an empty number': page(numbers('Budget', [p(), bullets('40k', 'Q3')], 'Hiring')),
        'an empty bullet two lists in': page(bullets([p('Budget'), bullets([p(), bullets('40k')], 'Q3')], 'Hiring')),
        'the first bullet emptied, the one under it kept': page(bullets([p(), bullets('40k')])),
        'a line broken in a bullet under another': page(bullets([p(text('Budget', 'bold')), bullets([p('40k', br, 'or less')], 'Q3')], 'Hiring')),
        'a line broken twice in a number under a bullet': page(bullets([p('Budget ', text('Q3', 'italic')), numbers([p('40k', br, br, 'or less')], 'Q3')], 'Hiring')),
    };
    for (const [name, doc] of Object.entries(LISTS)) test(name, () => assert.equal(kept(doc), shown(doc)));

    test('a bullet that only holds a line break leaves the list around it as it is', () => {
        const back = kept(page(bullets([p('Budget'), bullets([p(br)], 'Q3')], 'Hiring')));
        assert.match(back, /^doc\(bulletList\(listItem\(¶Budget bulletList\(listItem\(¶.*\) listItem\(¶Q3\)\)\) listItem\(¶Hiring\)\)\)$/);
    });

    test('a line under a line break stays there, whatever sign it starts with', () => {
        const LINES = ['#4512 is open', '# x', '## x', '### x', '####### x', '#', '---', '--------', '- x', '-', '+ x', '* x', '2. x', '2) x', '10. x', '> x', '===', '```', '| a |', '[x] y', ''];
        for (const said of LINES) {
            const words = () => p('Invoice', br, ...(said ? [said] : []), br, 'end');
            for (const block of [words(), bullets([words()], 'b'), numbers([words()], 'b'), numbers(...Array(9).fill('a'), [words()], 'b'), numbers([p('a'), bullets([words()], 'b')], 'c'), boxes([words()], 'b')]) {
                if (!said && block.type === 'taskList') continue; // an empty line ends a checkbox
                const once = readBack(page(block, p('after')));
                assert.equal(shown(once), shown(page(block, p('after'))), said);
                assert.equal(shown(readBack(once)), shown(once), `${said}: saved twice`);
            }
        }
    });

    test('in a list inside a list, saving again and again adds no spaces to such a line', () => {
        for (const inner of [bullets, numbers]) for (const outer of [bullets, numbers]) for (const spaces of ['', ' ', '   ', '     ']) {
            const doc = page(outer([p('a'), inner([p('b', br, `${spaces}next`)])]));
            let stored = notes.serialize(doc);
            for (let i = 0; i < 4; i++) stored = notes.serialize(schema.nodeFromJSON(notes.parse(stored)).toJSON());
            assert.match(shown(notes.parse(stored)), new RegExp(`b⏎ {0,${spaces.length}}next`), JSON.stringify(stored));
        }
    });

    test('a long run of spaces is read at once', () => {
        for (const page of [`a${' '.repeat(50_000)}b`, `- ${' '.repeat(50_000)}b`, `a  \n${' '.repeat(50_000)}b`]) {
            const from = performance.now();
            assert.match(shown(notes.parse(page)), /b/);
            const took = performance.now() - from; // was 2.4 s, is about 1 ms
            assert.ok(took < 800, `${took.toFixed(0)} ms`);
        }
    });

    test('notes saved until 3.3.3 read as they were typed', () => {
        const SAVED = {
            '1. Invoice  \n#4512 is open\n2. second': numbers([p('Invoice', br, '#4512 is open')], 'second'),
            '1. - foo\n2. # bar\n3. ---\n4. 2. baz': numbers('- foo', '# bar', '---', '2. baz'),
            '- 3. \n- + \n- 2) x': bullets('3. ', '+ ', '2) x'),
            '予算は++40万円++です': p('予算は', text('40万円', 'underline'), 'です'),
        };
        for (const [saved, typed] of Object.entries(SAVED)) assert.equal(shown(notes.parse(saved)).replace(/ (?=\))/g, ''), shown(page(typed)).replace(/ (?=\))/g, ''), saved);
        assert.equal(shown(notes.parse('1. a\n   - b\n   - c\n2. d')), 'doc(orderedList(listItem(¶a bulletList(listItem(¶b) listItem(¶c))) listItem(¶d)))', 'a list in a list is still one');
    });

    test('an address keeps its underscores, and the words after it stay outside', () => {
        const back = readBack(page(p('see https://e.com/foo_bar?x=1&y=2 now'), p('https://e.com/a_b[c](d)')));
        const link = back.content[0].content.find((n) => n.marks);
        assert.deepEqual([link.text, link.marks[0].attrs.href], ['https://e.com/foo_bar?x=1&y=2', 'https://e.com/foo_bar?x=1&y=2']);
        assert.equal(shown(back).replace(/<\/?link>|<\/>/g, ''), 'doc(¶see https://e.com/foo_bar?x=1&y=2 now ¶https://e.com/a_b[c](d))');
    });

    test('a numbered line further in than the ones below it keeps them all', () => {
        assert.equal(shown(notes.parse(' 1. one\n\n1. two\n2. three')), 'doc(orderedList(listItem(¶one) listItem(¶two) listItem(¶three)))');
    });

    test('lines under a checkbox keep their first letter, whatever space they start with', () => {
        for (const space of ['\t', ' ', '\u00a0', '    ']) {
            assert.match(shown(notes.parse(`- [ ] a\n\n${space}Budget\n\n${space}More`)), /Budget.*More/, JSON.stringify(space));
        }
    });
});

test('4,000 generated pages: no letter is lost, and saving again and again settles', () => {
    let seed = 20261224;
    const random = () => { // mulberry32
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (from) => from[Math.floor(random() * from.length)];
    const WORDS = ['C++', '++i', 'i++', 'a+b', '+', '++', 'budget', '40k', 'foo_bar', '__init__', '*star*', '**', '`npm`', '```', 'R&D', '<div>', '-> x', '&amp;', 'C:\\temp', '\\', '[x]', '[a](b)', 'https://e.com/a_b?x=1&y=2', 'www.e.com', 'me@e.com', '~~no~~', '| a | b |', '| --- | --- |', '---', '===', '#1', '# h', '- d', '1. one', '2) two', 'Dr. Lee', '> q', '日本語', 'Привет', 'émile', '~', '[1]: note', '&nbsp;', '_x', '\u00a0', 'end.'];
    const words = () => Array.from({ length: 1 + Math.floor(random() * 5) }, (_, i) => (i && random() < 0.8 ? ' ' : '') + pick(WORDS)).join('');
    const line = () => (random() < 0.1 ? p() : p(...Array.from({ length: 1 + Math.floor(random() * 3) }, (_, i) => {
        if (i && random() < 0.25) return br;
        const said = (random() < 0.08 ? pick(['    ', '\t', ' ']) : '') + words();
        return random() < 0.3 ? text(said, pick(['bold', 'italic', 'underline', 'strike'])) : text(said);
    })));
    const block = () => {
        const r = random();
        if (r < 0.65) return line();
        if (r < 0.75) return { type: 'heading', attrs: { level: 1 + Math.floor(random() * 3) }, content: [text(words())] };
        return pick([bullets, numbers, boxes])(...Array.from({ length: 1 + Math.floor(random() * 3) }, () => [line()]));
    };
    const letters = (n) => (n.type === 'text' ? n.text.replace(/[^\p{L}]+/gu, '') : (n.content ?? []).map(letters).join(''));
    for (let i = 0; i < 4000; i++) {
        const doc = page(...Array.from({ length: 1 + Math.floor(random() * 4) }, block));
        let stored = notes.serialize(doc);
        const wanted = letters(doc);
        const back = letters(notes.parse(stored));
        let k = 0; // an empty ticked box may come back as the words "[x]": more letters, never fewer
        for (const letter of back) if (letter === wanted[k]) k++;
        assert.equal(k, wanted.length, `lost from ${JSON.stringify(stored)}\nread ${back}`);
        let saves = 0;
        for (let next; (next = notes.serialize(schema.nodeFromJSON(notes.parse(stored)).toJSON())) !== stored; stored = next) {
            assert.ok(++saves < 6, `never settles: ${JSON.stringify(next)}`);
        }
    }
});

describe('the notes outside the editor', () => {
    test('an underline is words between plus signs; the user\'s own plus signs are not', () => {
        assert.equal(underlineAt('++SSO++ first', 0), 'SSO');
        assert.equal(underlineAt('++C\\+\\+ basics++', 0), 'C\\+\\+ basics');
        assert.equal(underlineAt('C++ but modern C++', 1), null);
        for (const own of ['C++, Java, C++', 'C++11 and C++14', 'C++/Go or c++', 'C++: a; C++: b']) assert.equal(underlineAt(own, 1), null, own);
        assert.equal(underlineAt('予算は++40万円++です', 3), '40万円');
        assert.equal(underlineAt("Priya++'s plan++", 5), "'s plan");
        assert.equal(underlineAt('++open', 0), null);
        assert.equal(underlineAt('++a\nb++', 0), null);
    });

    test('copied: as typed, without the editor\'s escapes', () => {
        const stored = notes.serialize(page({ type: 'heading', attrs: { level: 1 }, content: [text('R&D plan')] }, p('foo_bar, C++, C++ and ', text('SSO', 'underline')), p(), p(), p('C:\\temp')));
        assert.match(stored, /R&amp;D[^]*foo\\_bar[^]*\\\+/, 'the stored text has escapes');
        assert.equal(notesAsText(stored), '# R&D plan\n\nfoo_bar, C++, C++ and SSO\n\n\n\n\n\nC:\\temp');
    });

    test('the meeting page: no plus signs and no stars around marked words', () => {
        assert.equal(readableNotes('++SSO++ and C++, C++'), 'SSO and C++, C++');
        assert.equal(readableNotes('予算は++40万円++です'), '予算は40万円です');
        assert.equal(readableNotes('**予算：**40万円, the **big:**item'), '**予算**：40万円, the **big**:item');
        assert.equal(readableNotes('**Owner:** Priya, \\*\\*x:\\*\\*y'), '**Owner:** Priya, \\*\\*x:\\*\\*y');
    });

    test('the lines swept down the page while the notes are written read as typed', () => {
        const lines = notesSweepLines('# R&amp;D\n\n&nbsp;\n\n- foo\\_bar ++now++\n- [ ] see [https://e.com/a\\_b](https://e.com/a_b)');
        assert.deepEqual(lines.map((l) => [l.kind, l.text]), [['heading', 'R&D'], ['bullet', 'foo_bar now'], ['task', 'see https://e.com/a_b']]);
    });
});
