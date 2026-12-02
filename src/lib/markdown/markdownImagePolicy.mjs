// Which images a Markdown answer may load (audit 2026-12-02).
//
// Every ReactMarkdown in the app draws model text: AI answers in the overlay,
// the meeting chats, the meeting page, the notepad. react-markdown turns
// ![x](https://host/p?d=…) into a real <img>, and the renderer's CSP allows
// img-src https:, so Chromium fetched it the moment the answer rendered, with
// no click. A prompt injection in a transcript, screen or uploaded document
// could make the model put résumé or transcript text in that URL.
//
// No AI answer needs a remote image. Only images already inside the page are
// drawn: data:image/… (but not SVG, which can carry its own links and fetches)
// and blob: URLs. Everything else is shown as its alt text, never as a link to
// the URL the model chose.
/** @param {unknown} src @returns {boolean} */
export function isInlineMarkdownImageSrc(src) {
    if (typeof src !== 'string') return false;
    const s = src.trim().toLowerCase();
    if (s.startsWith('blob:')) return true;
    if (!s.startsWith('data:image/')) return false;
    return !s.startsWith('data:image/svg');
}

// The text a refused image leaves behind: its alt text, else nothing.
/** @param {unknown} alt @returns {string} */
export function refusedMarkdownImageText(alt) {
    return typeof alt === 'string' ? alt.trim() : '';
}
