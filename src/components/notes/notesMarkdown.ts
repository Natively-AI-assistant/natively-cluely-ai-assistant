/*
  How the notepad's page becomes Markdown and comes back (2026-12-24), on Tiptap's own
  reader and writer. Kept out of NotesEditor.tsx so a test can write and read a page
  without a DOM: every word the user typed has to come back.

  The reader drops what the page has no block for. A line that starts with four spaces is
  code in Markdown, so after Stop or Resume those lines were gone from the page, and the
  next key saved the notes without them. The same went for a table typed with Shift+Enter.
  Here those rules are off and such a line is a line of text.
*/
import type { AnyExtension, JSONContent, MarkdownParseHelpers, MarkdownParseResult, MarkdownToken } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { Marked, Tokenizer } from 'marked';
import { SIGN_AFTER_WORD, decodeNoteEntities, underlineAt, withoutEscapes } from '../../lib/notesText.mjs';

/** Stands for a backslash while the page is written: the writer would escape a real one. No text holds it. */
const ESCAPE = '\uFDD0';
/**
 * Stands in front of a line while the page is read, so that no block starts there. More than
 * one: under a list item the reader looks at such a line once more without as many characters
 * as the item stands further in.
 */
const TEXT = ESCAPE.repeat(9);
/** Stands for a line break while a checkbox is read. A space to every rule, so an address ends at it. */
const BREAK = '\v';

const off = () => undefined;

type Reader = NonNullable<ConstructorParameters<typeof MarkdownManager>[0]>['marked'];

/** A reader of its own: the package's is shared, and every editor made adds its rules to it once more. */
function notesReader(): Reader {
    const reader = new Marked({
        tokenizer: {
            code: off, fences: off, codespan: off, table: off, def: off, lheading: off,
            // Markdown takes no bold that ends in a sign right before a letter ("**Owner:**Priya").
            // The user's own stars are stored escaped, so here such a pair is always a mark.
            emStrong(src, masked, before) {
                const mark = Tokenizer.prototype.emStrong.call(this, src, masked, before);
                const pair = mark ? null : /^(\*{1,2})((?:\\.|[^*\\\n])+)\1(?!\*)/.exec(src);
                if (!pair) return mark;
                return { type: pair[1] === '*' ? 'em' : 'strong', raw: pair[0], text: pair[2], tokens: this.lexer.inlineTokens(pair[2]) };
            },
            // An address not made a link yet is stored with the escapes of plain text
            // ("foo\_bar"), which this rule would read as part of it.
            url(src) {
                const stored = /^(?:[^\\\s]|\\[_*~+])*/.exec(src)![0];
                const link = Tokenizer.prototype.url.call(this, withoutEscapes(stored));
                if (!link) return undefined;
                let end = 0;
                for (let i = 0; i < link.raw.length; i++) end += stored[end] === '\\' ? 2 : 1;
                return { ...link, raw: stored.slice(0, end), href: decodeNoteEntities(link.href) };
            },
        },
        extensions: [{
            name: 'br',
            level: 'inline',
            start: (src) => src.indexOf(BREAK),
            tokenizer: (src) => (src.startsWith(BREAK) ? { type: 'br', raw: BREAK } : undefined),
        }],
    });
    return reader as unknown as Reader; // the package brings an older marked with the same calls
}

const underline = {
    name: 'underline',
    level: 'inline',
    start: (src: string) => src.indexOf('++'),
    tokenize: (src: string, before: { raw?: string }[], lexer: { inlineTokens(text: string): unknown[] }) => {
        const words = underlineAt(src, 0, before.at(-1)?.raw?.at(-1));
        return words === null ? undefined : { type: 'underline', raw: `++${words}++`, text: words, tokens: lexer.inlineTokens(words) };
    },
};

/** A numbered list's items made as a bullet list's are. */
function numberedList(token: MarkdownToken, helpers: MarkdownParseHelpers): MarkdownParseResult {
    if (token.type !== 'list' || !token.ordered) return [];
    return helpers.createNode('orderedList', { start: Number(token.start) || 1 }, helpers.parseChildren(token.items ?? []));
}

type ReadItem = (token: MarkdownToken, helpers: MarkdownParseHelpers) => MarkdownParseResult;

/**
 * A list item with every line in it read, and a line of its own first, as the page needs it.
 * The kit leaves an item's text as raw Markdown when a line comes after the list inside it,
 * and gives none to an item that starts with a list (Enter at the end of a bullet that has
 * bullets under it). The editor cannot hold either, and the next save wrote the list damaged.
 */
const listItem = (read: ReadItem): ReadItem => (token, helpers) => {
    const item = read({ ...token, tokens: token.tokens?.map((t) => (t.type === 'text' ? { ...t, type: 'paragraph' } : t)) }, helpers) as JSONContent;
    return item.content?.[0]?.type === 'paragraph' ? item : { ...item, content: [{ type: 'paragraph' }, ...(item.content ?? [])] };
};

/**
 * The kit's extensions, three of them read another way: the underline by the rule every
 * reader of the notes shares, a list item as above, and a numbered list by Markdown's own
 * rule. The kit's rule takes letters for a number too: "Dr. Lee agreed" came back as
 * "1. Lee agreed".
 */
const NotesKit = StarterKit.extend({
    addExtensions() {
        return (this.parent?.() ?? []).map((extension: AnyExtension) => {
            if (extension.name === 'underline') return extension.extend({ markdownTokenizer: underline });
            if (extension.name === 'orderedList') return extension.extend({ markdownTokenizer: null, parseMarkdown: numberedList });
            if (extension.name === 'listItem') return extension.extend({ parseMarkdown: listItem(extension.config.parseMarkdown as ReadItem) });
            return extension;
        });
    },
});

/** A checkbox whose line was broken with Shift+Enter. */
const BROKEN_CHECKBOX = /^[ \t]*[-+*] \[[ xX]\] (?:.* {2}\n(?![ \t]*(?:$|[-+*] \[[ xX]\] ))[ \t]*)+/gm;
/** An empty checkbox: under a list of bullets the reader takes it for one more, with the words "[ ]". */
const EMPTY_CHECKBOX = /^([ \t]*[-+*] \[[ xX]\])[ \t]*$/gm;
/** A checkbox and the lines under it that are empty or start with a space of any kind. */
const CHECKBOX_AND_INDENTED = /^[ \t]*[-+*] \[[ xX]\] .*(?:\n(?:[^\S\n].*)?$)+/gm;

/**
 * The text as the kit's reader of checkboxes needs it. It ends the checkbox at a line
 * break, and takes two characters off every indented line below, letters too.
 */
function checkboxesReadable(markdown: string): string {
    return markdown
        .replace(EMPTY_CHECKBOX, `$1 ${ESCAPE}`)
        .replace(BROKEN_CHECKBOX, (lines) => lines.replace(/ {2}\n[ \t]*/g, BREAK))
        .replace(CHECKBOX_AND_INDENTED, (lines) => lines.replace(/\n[^\S\n]+/g, (indent) => indent.replaceAll('\t', '    ').padEnd(3)));
}

/**
 * Lines broken with Shift+Enter, the first of them not further in: the spaces that the
 * others start with are the user's, and the reader takes them into the line break. In a
 * list inside a list they are the writer's, so the lines end where such a list starts.
 */
const BROKEN_LINES = /^\S(?:.* {2}\n(?![ \t]+(?:[-+*]|\d+[.)]) ))+.*/gm;
const OWN_SPACES = /(?<= {2}\n)(?=[ \t]+\S)/g;
/** A line that starts with "#", is a rule or is empty, after a line break. No block starts there: the page puts an empty line between two. */
const LINE_AFTER_BREAK = /( {2}\n[ \t]*)(?=\\?(?:#|-{3,}[ \t]*$)| {2}$)/gm;
/** A list item that starts with a sign or a number, as notes saved until 3.3.3 have it. A list inside an item starts on its next line. */
const ITEM_STARTS_WITH_SIGN = /^([ \t]*(?:\d+\.|[-+*]) +)(?=(?:#{1,6}|[-+]|-{3,}|\d+[.)])(?:\s|$))/gm;
/** The empty line between a heading and a checkbox, which the reader takes into the heading. */
const EMPTY_AFTER_HEADING = /(?<=^#{1,3} .*\n\n)(?=\n\n[-+*] \[[ xX]\] )/gm;

/** The text with a mark where Markdown would take a line of text for something else. */
function linesReadable(markdown: string): string {
    return markdown
        .replace(BROKEN_LINES, (lines) => lines.replace(OWN_SPACES, TEXT))
        .replace(LINE_AFTER_BREAK, `$1${TEXT}`)
        .replace(ITEM_STARTS_WITH_SIGN, `$1${TEXT}`)
        .replace(EMPTY_AFTER_HEADING, '&nbsp;');
}

/** The page without the marks it was read with. */
function withoutMarks(node: JSONContent): JSONContent {
    if (node.text) return { ...node, text: node.text.replaceAll(ESCAPE, '') };
    return node.content ? { ...node, content: node.content.map(withoutMarks).filter((n) => n.text !== '') } : node;
}

/** Two pairs of plus signs in a line that would be read as an underline: "C++, Java, C++". */
const TWO_PAIRS = /\+\+\S[^]*\+\+/;
/** What starts a heading, a list or a rule, at the start of a list item or after a line break. */
const LINE_SIGN = /^\s*(?:\d+(?=[.)](?:\s|$))|(?=(?:#{1,6}|[-+]|-{3,})(?:\s|$)))/;

const isUnderlined = (n?: JSONContent): boolean => !!n?.marks?.some((mark) => mark.type === 'underline');

/** Underlined words without the sign in front, right after a word: "Priya++, Tom++" reads like "C++, Java, C++". */
function signNotUnderlined(n: JSONContent, i: number, line: JSONContent[]): JSONContent[] {
    const sign = isUnderlined(n) && !isUnderlined(line[i - 1]) && /[A-Za-z]$/.test(line[i - 1]?.text ?? '') ? n.text?.match(SIGN_AFTER_WORD)?.[0] : undefined;
    if (!sign) return [n];
    const plain = { ...n, text: sign, marks: n.marks!.filter((mark) => mark.type !== 'underline') };
    return sign === n.text ? [plain] : [plain, { ...n, text: n.text!.slice(sign.length) }];
}

/**
 * The page with the user's own signs marked where they would be read as Markdown and come
 * back as something else: a plus sign next to underlined words or in TWO_PAIRS, and a
 * dash, "#" or "1." typed inside a bullet or after Shift+Enter.
 */
function withOwnSignsKept(node: JSONContent, startsItem = false): JSONContent {
    let inside = node.content;
    if (!inside) return node;
    if (!inside.some((n) => n.type === 'text')) {
        const item = node.type === 'listItem' || node.type === 'taskItem';
        return { ...node, content: inside.map((n, i) => withOwnSignsKept(n, item && i === 0)) };
    }
    // Between two pieces of text a mark's own signs may follow, so no space is assumed there.
    const text = inside.map((n) => n.text ?? '\n').join('\0');
    const underlined = inside.some(isUnderlined);
    if (underlined) inside = inside.flatMap(signNotUnderlined);
    if ((underlined ? /\+/ : TWO_PAIRS).test(text)) {
        inside = inside.map((n) => (n.text ? { ...n, text: n.text.replaceAll('+', `${ESCAPE}+`) } : n));
    }
    const line = inside;
    inside = line.map((n, i) => {
        const startsLine = i === 0 ? startsItem : line[i - 1].type === 'hardBreak';
        return n.text && startsLine ? { ...n, text: n.text.replace(LINE_SIGN, `$&${ESCAPE}`) } : n;
    });
    return { ...node, content: inside };
}

/** Reads the stored Markdown into the page, and writes the page as the Markdown that is stored. */
export class NotesMarkdown extends MarkdownManager {
    constructor(extensions: AnyExtension[]) {
        super({ extensions, marked: notesReader() });
    }

    parse(markdown: string): JSONContent {
        return withoutMarks(super.parse(checkboxesReadable(linesReadable(markdown))));
    }

    serialize(page: JSONContent): string {
        return super.serialize(withOwnSignsKept(page)).replaceAll(ESCAPE, '\\');
    }
}

/** The page's extensions, for one editor. */
export function notesExtensions(): AnyExtension[] {
    return [
        NotesKit.configure({
            heading: { levels: [1, 2, 3] },
            code: false,
            codeBlock: false,
            blockquote: false,
            link: { openOnClick: false, autolink: true, linkOnPaste: true },
        }),
        TaskList,
        TaskItem.configure({ nested: false }),
        Placeholder.configure({ placeholder: 'Write notes' }),
        // Tiptap's own, but with NotesMarkdown for its reader and writer.
        Markdown.extend({
            onBeforeCreate() {
                const { editor } = this;
                const notes = new NotesMarkdown(editor.extensionManager.baseExtensions);
                this.storage.manager = notes;
                editor.markdown = notes;
                editor.getMarkdown = () => notes.serialize(editor.getJSON());
                const page = notes.parse(String(editor.options.content ?? ''));
                if (page.content?.length) editor.options.content = page;
            },
        }),
    ];
}
