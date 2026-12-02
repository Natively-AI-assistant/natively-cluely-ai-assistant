// Built pages carry no 'unsafe-inline' in script-src (audit 2026-12-02).
//
// index.html's CSP allowed 'unsafe-inline' scripts in windows that hold the
// full window.electronAPI bridge, so any injected inline script (a future
// unsanitised HTML render of model output, say) would run. The page has one
// inline script of its own, the synchronous theme bootstrap, which must stay
// inline to paint the right theme before React loads.
//
// At build time this replaces 'unsafe-inline' in script-src with the sha256 of
// each inline <script> in the final HTML, so exactly those run. Dev keeps
// 'unsafe-inline': @vitejs/plugin-react injects its own inline refresh
// preamble there. Pure string work, no platform branch.
import { createHash } from 'node:crypto';

const INLINE_SCRIPT = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
const CSP_META = /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/i;

export function inlineScriptHashes(html) {
    const out = [];
    for (const m of html.matchAll(INLINE_SCRIPT)) {
        // The HTML parser turns CRLF and lone CR into LF before the browser
        // hashes a script, so hash what it will see. (.gitattributes keeps
        // index.html LF, but an editor saving CRLF must not break the page.)
        const body = m[1].replace(/\r\n?/g, '\n');
        if (!body.trim()) continue;
        out.push(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
    }
    return out;
}

export function hashInlineScriptsIntoCsp(html) {
    const meta = html.match(CSP_META);
    if (!meta) throw new Error('[csp] index.html has no Content-Security-Policy meta tag');
    const hashes = inlineScriptHashes(html);
    const policy = meta[2]
        .split(';')
        .map((d) => {
            const parts = d.trim().split(/\s+/).filter(Boolean);
            if (parts[0] !== 'script-src') return d.trim();
            const kept = parts.slice(1).filter((s) => s !== "'unsafe-inline'");
            return ['script-src', ...kept, ...hashes].join(' ');
        })
        .filter(Boolean)
        .join('; ') + ';';
    const scriptSrc = policy.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src')) ?? '';
    if (/'unsafe-inline'/.test(scriptSrc)) throw new Error('[csp] script-src still allows unsafe-inline');
    return html.replace(CSP_META, (_m, a, _b, c) => `${a}${policy}${c}`);
}

/** Vite plugin: build only, after every other HTML transform. */
export function cspInlineScriptHashes() {
    return {
        name: 'natively-csp-inline-script-hashes',
        apply: 'build',
        transformIndexHtml: { order: 'post', handler: (html) => hashInlineScriptsIntoCsp(html) },
    };
}
