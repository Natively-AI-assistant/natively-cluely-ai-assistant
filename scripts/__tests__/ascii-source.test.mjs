// A program text with one character beyond Latin-1 is kept by V8 at two bytes for every character, for as long as the
// program runs: main.js took 20 MB more for 15,000 characters, most of them dashes in comments (2026-12-29).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { asciiSource, asciiSourceIfSmaller, withoutComments } = createRequire(import.meta.url)(path.join(root, 'scripts/ascii-source.cjs'));
const plain = (text) => !/[^\x00-\x7f]/.test(text);
const run = (code) => vm.runInNewContext(`(() => { ${code} })()`);

test('every kind of place says the same in plain letters', () => {
  const places = {
    string: `return "naïve — 😀 'x'"`,
    'string after a backslash': 'return "a\\—b"',
    template: 'return `naïve — ${"in ö side"} 😀`',
    'template after a backslash': 'return `a\\—b \\\\—c`',
    'raw template': 'return String.raw`(?:résumé|履歴書\\s+)\\b — \\\\—` + String.raw`x${"é" + 1}ü` + String.raw`\\— \\\\é \\s`',
    'pattern': 'return ["é—x", "—", "\\\\", "u2014"].map((t) => /[é—]+x?|\\—/.exec(t)?.[0] ?? null).join("|")',
    'pattern in unicode mode': 'return "a😀b—".replace(/[😀—]/gu, "#")',
    name: 'const größe = 3, π = 4; return größe + π',
    'after a comment': '/* — 😀 */ // naïve \n return 1 // —\n',
  };
  for (const [name, code] of Object.entries(places)) {
    const out = asciiSource(`(() => { ${code} })()`);
    assert.ok(plain(out), `${name}: ${out}`);
    assert.equal(vm.runInNewContext(out), run(code), name);
  }
});

test('lines stay where they are, so that a stack trace still names the right one', () => {
  const code = '// a — b\nconst x = `one —\ntwo`;\n\n/* é\n */ throw new Error(x);';
  assert.equal(asciiSource(code).split('\n').length, code.split('\n').length);
});

test('a page of an ES module is read as one', () => {
  assert.equal(asciiSource('import a from "./a.js"; export const b = import.meta.url + `—`;', { module: true }), 'import a from "./a.js"; export const b = import.meta.url + `\\u2014`;');
});

test('what it cannot say the same way is refused, not guessed', () => {
  assert.throws(() => asciiSource('const t = (s) => s.raw[0]; t`—`'), /tagged/i);
  assert.throws(() => asciiSource('const a\u2003= 1'), /U\+2003/);
});

test('a text is changed only where that makes it smaller in memory', () => {
  assert.equal(asciiSourceIfSmaller('const plain = 1'), null, 'nothing to do');
  assert.equal(asciiSourceIfSmaller('const latin = `é`'), null, 'one byte each already');
  const table = `const t = \`${'履歴書'.repeat(50)}\``;
  assert.equal(asciiSourceIfSmaller(table), null, 'a translation table would grow');
  assert.ok(plain(asciiSourceIfSmaller(`// —\n${'plain();'.repeat(20)}`)));
});

// 2 MB of main.js were comments, held in memory as long as the app runs.
test('comments go, and no piece of code moves by a line or a column', () => {
  const code = 'a(); // gone\n  // gone too\n/* one\n   two */\nb(/* kept: code follows */ 1);\n/* kept,\n*/ c();\nd();  /* gone */ // gone\n';
  assert.equal(withoutComments(code), 'a();\n\n\n\nb(/* kept: code follows */ 1);\n/* kept,\n*/ c();\nd();\n');
});

test('what somebody needs stays: licences, the names of the files, the way to the source map', () => {
  const code = '/*! MIT */\n// Copyright (c) Somebody\n/** @license BSD */\n// electron/WindowHelper.ts\n// node_modules/zod/v4/core/index.js\nf();\n//# sourceMappingURL=main.js.map\n';
  assert.equal(withoutComments(code), code);
});

test('text that only looks like a comment is text', () => {
  const code = 'x("// no", \'/* no */\', `// no\n/* no */`, /\\/\\/ no/, "https://example.org");\n';
  assert.equal(withoutComments(code), code);
});

for (const file of ['main.js', 'preload.js']) {
  const built = path.join(root, 'dist-electron/electron', file);
  test(`the built ${file} is plain and carries no comments`, { skip: !fs.existsSync(built) && 'not built' }, () => {
    const text = fs.readFileSync(built, 'utf8');
    assert.equal((text.match(/[^\x00-\x7f]/g) ?? []).length, 0);
    assert.equal(withoutComments(text).length, text.length);
  });
}

test('a library is in main.js once, not a second time for a require()', { skip: !fs.existsSync(path.join(root, 'dist-electron/electron/main.js')) && 'not built' }, () => {
  const copies = new Set(fs.readFileSync(path.join(root, 'dist-electron/electron/main.js'), 'utf8').match(/^\/\/ \S*node_modules\/@google\/genai\/\S+/gm));
  assert.equal(copies.size, 1, [...copies].join(' '));
});

test('the page files are written the same way, a translation table is left alone', async () => {
  const { asciiChunks } = await import('../lib/ascii-chunks.mjs');
  const table = `export const t=\`${'履歴書'.repeat(50)}\``;
  const bundle = {
    'a.js': { type: 'chunk', code: `import"./b.js";export const a=/[—]/;${'f();'.repeat(20)}` },
    'b.js': { type: 'chunk', code: table },
    'c.css': { type: 'asset', source: '.a::before{content:"—"}' },
  };
  const plugin = asciiChunks();
  assert.equal(plugin.apply, 'build', 'the dev server is left alone');
  plugin.generateBundle.handler({}, bundle);
  assert.ok(plain(bundle['a.js'].code));
  assert.equal(bundle['b.js'].code, table);
  assert.equal(bundle['c.css'].source, '.a::before{content:"—"}');
  const said = [];
  plugin.generateBundle.handler.call({ warn: (m) => said.push(m) }, {}, { 'd.js': { type: 'chunk', fileName: 'd.js', code: `t\`—\`;${'f();'.repeat(20)}` } });
  assert.match(said.join(), /d\.js.*tagged/, 'said, and never a reason to fail the build');
});

const assets = path.join(root, 'dist/assets');
test('no built page file is held at two bytes for a few characters', { skip: !fs.existsSync(assets) && 'not built' }, () => {
  const wide = fs.readdirSync(assets).filter((f) => f.endsWith('.js') && asciiSourceIfSmaller(fs.readFileSync(path.join(assets, f), 'utf8'), { module: true }) !== null);
  assert.deepEqual(wide, []);
});
