// The notepad stores Markdown, with the escapes its writer needs: "foo\_bar", "R&amp;D",
// "C\+\+", "&nbsp;" for an empty line. Until 2026-12-24 Copy, files, Notion, MCP and the
// local API gave those out as they are, "C++, Java, C++" reached the notes AI without its
// plus signs, and one pasted link was given to it as two or three, the extra ones broken.
// Pure functions; no platform branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const dist = (rel) => pathToFileURL(path.resolve(root, 'dist-electron/electron', rel)).href;
const { cleanUserNotes, extractNoteLinks, formatUserNotesBlock, userNoteHeadings } = await import(dist('services/meeting/meetingNotesContext.js'));
const { buildNotesDocument } = await import(dist('services/outputs/notesDocument.js'));

const STORED = [
    '# R&amp;D plan',
    'knows C\\+\\+, Java, C\\+\\+; ++SSO++ first',
    '&nbsp;',
    '- foo\\_bar 61% -&gt; 48%',
    '- 1\\. sign  \n    by Friday',
    'see [https://e.com/a\\_b?x=1&amp;y=2](https://e.com/a_b?x=1&y=2)',
].join('\n\n');

test('the notes AI reads the words as typed', () => {
    const block = formatUserNotesBlock(cleanUserNotes(STORED));
    for (const words of ['# R&D plan', 'knows C++, Java, C++; SSO first', '- foo_bar 61% -> 48%', '- 1. sign\n    by Friday']) {
        assert.ok(block.includes(words), `${JSON.stringify(words)} in\n${block}`);
    }
    assert.doesNotMatch(block, /&nbsp;|\\|&amp;/);
    assert.deepEqual(userNoteHeadings(STORED), ['R&D plan']);
});

test('notes saved before the plus signs were escaped keep them too', () => {
    assert.equal(cleanUserNotes('C++, Java, C++'), 'C++, Java, C++');
    assert.equal(cleanUserNotes('from C++11 to C++14, ++i; ++j'), 'from C++11 to C++14, ++i; ++j');
    assert.equal(cleanUserNotes('++underlined words++ and th++e plan++s'), 'underlined words and the plans');
});

test('a pasted link is one link', () => {
    assert.deepEqual(extractNoteLinks(cleanUserNotes(STORED)), ['https://e.com/a_b?x=1&y=2']);
    assert.deepEqual(extractNoteLinks('(https://a.example/x), https://b.example/y. [doc](https://c.example/[z])'), ['https://a.example/x', 'https://b.example/y', 'https://c.example/[z]']);
    assert.equal(formatUserNotesBlock(cleanUserNotes(STORED)).includes('a_b?x=1&amp;'), false);
});

test('files, connected apps, MCP and the local API give the notes as typed', () => {
    const { userNotes } = buildNotesDocument({ id: 'm1', title: 'Sync', date: '2026-12-24T10:00:00Z', userNotes: STORED });
    for (const words of ['# R&D plan', 'C++, Java, C++; SSO first', 'foo_bar 61% -> 48%', '1. sign']) assert.ok(userNotes.includes(words), `${words} in\n${userNotes}`);
    assert.doesNotMatch(userNotes, /&nbsp;|&amp;|&gt;|\\/);
    assert.equal('userNotes' in buildNotesDocument({ id: 'm1', title: 'Sync', userNotes: '&nbsp;\n\n&nbsp;' }), false, 'only empty lines: no notes');
});
