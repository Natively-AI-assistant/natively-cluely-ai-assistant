// Built pages: script-src lists each inline script's sha256 and no
// 'unsafe-inline' (audit 2026-12-02). Dev keeps index.html as written because
// @vitejs/plugin-react injects an inline refresh preamble there.
//
// Pure string work; same output on macOS and Windows. When dist/index.html
// exists (after `vite build`), the emitted page is checked as well.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashInlineScriptsIntoCsp, inlineScriptHashes, cspInlineScriptHashes } from '../lib/csp-inline-script-hashes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
const scriptSrcOf = (html) => html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)[1].split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src'));

const PAGE = `<head><meta http-equiv="Content-Security-Policy"
    content="default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com; style-src 'self' 'unsafe-inline';">
<script>\n  boot();\n</script><script type="module" src="./assets/x.js"></script><script></script></head>`;

test('unsafe-inline leaves script-src and the inline script\'s hash takes its place', () => {
    const out = hashInlineScriptsIntoCsp(PAGE);
    const s = scriptSrcOf(out);
    assert.ok(!s.includes("'unsafe-inline'"), s);
    assert.ok(s.includes(sha('\n  boot();\n')), s);
    assert.ok(s.includes("https://www.googletagmanager.com") && s.includes("'self'"));
    assert.match(out, /style-src 'self' 'unsafe-inline'/, 'style-src is untouched');
});

test('scripts with src, and empty inline scripts, get no hash', () => {
    assert.deepEqual(inlineScriptHashes(PAGE), [sha('\n  boot();\n')]);
});

test('a CRLF page hashes what the browser hashes (LF-normalised)', () => {
    const crlf = PAGE.replace(/\n/g, '\r\n');
    assert.deepEqual(inlineScriptHashes(crlf), [sha('\n  boot();\n')]);
});

test('a page without a CSP meta fails the build instead of shipping unprotected', () => {
    assert.throws(() => hashInlineScriptsIntoCsp('<head><script>x()</script></head>'), /no Content-Security-Policy/);
});

test('the plugin runs at build only, after every other HTML transform', () => {
    const p = cspInlineScriptHashes();
    assert.equal(p.apply, 'build');
    assert.equal(p.transformIndexHtml.order, 'post');
    const cfg = fs.readFileSync(path.join(ROOT, 'vite.config.mts'), 'utf8');
    assert.match(cfg, /plugins: \[react\(\), cspInlineScriptHashes\(\)(?:, asciiChunks\(\))?\]/);
});

test('source index.html: no remote font stylesheet, no Google font hosts in the CSP', () => {
    const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(!/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(src));
    const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
    for (const w of ['Regular', 'Medium', 'SemiBold', 'Bold']) {
        assert.match(css, new RegExp(`font-family: 'Inter';\\n  src: url\\('\\./font/Inter-4\\.1/web/Inter-${w}\\.woff2'\\)`));
        assert.ok(fs.existsSync(path.join(ROOT, `src/font/Inter-4.1/web/Inter-${w}.woff2`)));
    }
});

const built = path.join(ROOT, 'dist/index.html');
test('built dist/index.html (when present): every inline script is hashed, none run by unsafe-inline', { skip: !fs.existsSync(built) }, () => {
    const html = fs.readFileSync(built, 'utf8');
    const s = scriptSrcOf(html);
    assert.ok(!s.includes("'unsafe-inline'"), s);
    const hashes = inlineScriptHashes(html);
    assert.ok(hashes.length >= 1);
    for (const h of hashes) assert.ok(s.includes(h), `missing ${h}`);
});
