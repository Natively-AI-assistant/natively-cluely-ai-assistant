// Settings › Overlay › "Text size" (issue #673): the row, the demo overlay
// under it, the overlay itself, and the hop between windows. Behaviour is
// covered by src/lib/__tests__/overlayTextSize2026_12_24.test.mjs and
// tests/overlay/text-size-resize.check.mjs; this file pins the wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const rowBlock = () => {
  const src = read('src/components/settings/OverlaySettings.tsx');
  const start = src.indexOf('const OverlayTextSizeRow');
  const end = src.indexOf('const StylePicker', start);
  assert.ok(start > 0 && end > start, 'OverlayTextSizeRow found');
  return { src, block: src.slice(start, end) };
};

test('the row sits right above the demo overlay, on the overlay page only', () => {
  const { src, block } = rowBlock();
  assert.match(src, /<OverlayTextSizeRow \/>\s*<Preview /);
  assert.equal((src.match(/<OverlayTextSizeRow \/>/g) || []).length, 1);
  assert.match(block, /role="radiogroup"/);
  assert.match(block, /OVERLAY_TEXT_SIZES\.map/);
});

test('every string in the row is translated, and the table has no leftover rows', async () => {
  const { block } = rowBlock();
  const used = [...new Set([...block.matchAll(/\bt\('([^']+)'\)/g)].map((m) => m[1]))];
  assert.equal(used.length, 2, used.join(' | '));
  const table = await import(pathToFileURL(path.join(ROOT, 'src/i18n.overlayTextSize.ts')).href);
  assert.deepEqual([...table.OVERLAY_TEXT_SIZE_EN].sort(), [...used].sort());
  const i18n = read('src/i18n.tables.ts');
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) {
    const column = table[`OVERLAY_TEXT_SIZE_${lang}`];
    for (const s of used) {
      assert.ok(column[s] && column[s] !== s, `${lang} missing: ${s}`);
      assert.equal(column[s].includes('{n}'), s.includes('{n}'), `${lang} keeps the number: ${s}`);
    }
    assert.match(i18n, new RegExp(`\\.\\.\\.OVERLAY_TEXT_SIZE_${lang},`));
  }
});

test('the overlay and the demo set the same variable on their root', () => {
  assert.match(read('src/components/NativelyInterface.tsx'), /data-overlay-text-size=\{overlayTextSize\}\s*style=\{overlayTextSizeStyle\(overlayTextSize\)\}/);
  assert.match(read('src/components/settings/OverlayMockup.tsx'), /\.\.\.overlayTextSizeStyle\(textSize\)/);
});

test('no reading text in the overlay is left at a fixed size', () => {
  const code = read('src/components/NativelyInterface.tsx').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.deepEqual(code.match(/text-\[1[3-9](?:\.\d+)?px\]/g), null);
  assert.doesNotMatch(code, /fontSize: '1[13]px'/);
  assert.match(read('src/lib/codeTheme.ts'), /fontSize: 'calc\(13px \* var\(--ov-text, 1\)\)'/);
  assert.match(read('src/components/ui/RollingTranscript.tsx'), /text-ov-13/);
  assert.match(read('src/overlayLavenderTheme.css'), /hero-bubble \{\s*--hlg-pill-h: 34px;\s*--hlg-label-size: calc\(13px \* var\(--ov-text, 1\)\);/);
});

test('every scaled size is its old size where nothing sets the variable', () => {
  const config = read('tailwind.config.js');
  for (const px of ['10', '13', '14', '15']) {
    assert.ok(config.includes(`'ov-${px}': 'calc(${px}px * var(--ov-text, 1))'`), px);
  }
  for (const file of ['src/index.css', 'src/overlayLavenderTheme.css', 'tailwind.config.js', 'src/lib/codeTheme.ts', 'src/components/NativelyInterface.tsx']) {
    assert.doesNotMatch(read(file), /var\(--ov-text\)/, `${file} reads --ov-text without a fallback`);
  }
});

test('the button row keeps its size: it decides the resting width', () => {
  const src = read('src/components/NativelyInterface.tsx');
  assert.match(src, /const chipClass = `flex items-center gap-1\.5 px-3 py-1\.5 rounded-full text-\[11px\]/);
  assert.match(read('src/components/settings/OverlayMockup.tsx'), /rounded-full text-\[11px\] font-medium border shrink-0/);
});

test('main passes a pick to every window, numbers only', () => {
  assert.match(read('electron/ipcHandlers.ts'), /safeOn\('overlay-text-size:set', \(_event, size: unknown\) => \{\s*if \(typeof size !== 'number' \|\| !Number\.isFinite\(size\)\) return;[\s\S]{0,200}win\.webContents\.send\('overlay-text-size:changed', size\)/);
  const preload = read('electron/preload.ts');
  assert.match(preload, /ipcRenderer\.send\('overlay-text-size:set', size\)/);
  assert.match(preload, /ipcRenderer\.on\('overlay-text-size:changed', handler\)/);
});

test('the notes and failures written into the chat grow with it too', () => {
  const notice = read('src/components/ui/DirectAssistNotice.tsx');
  assert.deepEqual(notice.match(/text-\[[\d.]+px\]/g), null);
  assert.ok((notice.match(/text-\[length:calc\([\d.]+px\*var\(--ov-text,1\)\)\]/g) ?? []).length >= 8);
});

test('what has to follow a size picked in a meeting listens to it', () => {
  // Behaviour: npm run test:overlay:text-size-pick. This guards the wiring.
  const transcript = read('src/components/ui/RollingTranscript.tsx');
  assert.match(transcript, /\[text, showTranscriptText, textSize\]/);
  assert.doesNotMatch(transcript, /text-ov-13[^"]*transition-all/, 'an animated font size is measured before it is wide');
  const overlay = read('src/components/NativelyInterface.tsx');
  assert.match(overlay, /\[stealthTapActive, inputValue, overlayTextSize\]/);
});
