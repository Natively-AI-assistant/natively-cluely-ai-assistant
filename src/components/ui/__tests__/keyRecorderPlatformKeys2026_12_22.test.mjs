// 2026-12-22: while a shortcut was being recorded, Windows showed the Mac
// symbols (⌃ + ⇧) and only the saved shortcut read Ctrl, Shift. The recorder now
// shows its keys through getPlatformShortcut, which gives the same labels as the
// saved shortcut on Windows. What it SAVES is unchanged: the symbols are the tokens
// keysToAccelerator reads, on both platforms.
//
// The real KeyRecorder and the real platformUtils are bundled once and evaluated
// again per platform (platformUtils reads window.electronAPI.platform at load).
// React's hooks are a small stand-in so key presses can be driven without a DOM.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

let code;
before(async () => {
  const stubs = {
    name: 'stubs',
    setup(b) {
      b.onResolve({ filter: /^react$/ }, () => ({ path: 'hooks', namespace: 'stub' }));
      b.onResolve({ filter: /\/i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
      b.onLoad({ filter: /^hooks$/, namespace: 'stub' }, () => ({
        loader: 'js',
        contents: `let i = 0; const slots = [];
          export const useState = (init) => { const n = i++; if (!(n in slots)) slots[n] = init; return [slots[n], (v) => { slots[n] = v; }]; };
          export const useRef = (v) => ({ current: v }); export const useEffect = () => {};
          export const draw = (C, props) => { i = 0; return C(props); };
          export default {};`,
      }));
      b.onLoad({ filter: /^i18n$/, namespace: 'stub' }, () => ({ loader: 'js', contents: 'export const useT = () => (s) => s;' }));
      b.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'stub' }));
      b.onLoad({ filter: /^icons$/, namespace: 'stub' }, () => ({ loader: 'js', contents: 'export const X = 0, Check = 0;' }));
    },
  };
  const out = await build({
    stdin: { contents: `export { KeyRecorder } from './src/components/ui/KeyRecorder'; export { draw } from 'react';`, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', jsx: 'automatic', external: ['react/jsx-runtime'], plugins: [stubs],
  });
  code = out.outputFiles[0].text;
});

const text = (n) => (Array.isArray(n) ? n.map(text).join('') : n && typeof n === 'object' ? text(n.props?.children) : typeof n === 'string' ? n : '');
const find = (n, prop) => (Array.isArray(n) ? n.map((c) => find(c, prop)).find(Boolean)
  : n && typeof n === 'object' ? (n.props?.[prop] ? n : find(n.props?.children, prop)) : undefined);

/** An armed recorder on the given platform: press() types, shown() reads the field. */
function recorder(platform) {
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', 'window', code)(mod, mod.exports, require, { electronAPI: { platform } });
  const { KeyRecorder, draw } = mod.exports;
  const saved = [];
  const render = () => draw(KeyRecorder, { currentKeys: [], onSave: (keys) => saved.push(keys) });
  find(render(), 'onClick').props.onClick();
  return {
    saved,
    shown: () => text(find(render(), 'onKeyDown')),
    press: (key, code2, mods = {}) => find(render(), 'onKeyDown').props.onKeyDown({
      key, code: code2, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods, preventDefault() {}, stopPropagation() {},
    }),
  };
}

const HELD = { ctrlKey: true, altKey: true, shiftKey: true };
for (const [platform, held] of [['win32', 'Ctrl + Alt + Shift'], ['linux', 'Ctrl + Alt + Shift'], ['darwin', '⌃ + ⌥ + ⇧']]) {
  test(`${platform}: held modifiers read as ${held} while recording`, () => {
    const r = recorder(platform);
    assert.equal(r.shown(), 'Press keys...');
    r.press('Shift', 'ShiftLeft', HELD);
    assert.equal(r.shown(), held);
    assert.deepEqual(r.saved, [], 'modifiers alone save nothing');
  });

  test(`${platform}: the saved keys keep the symbols the accelerator is built from`, () => {
    const r = recorder(platform);
    r.press('K', 'KeyK', HELD);
    assert.deepEqual(r.saved, [['⌃', '⌥', '⇧', 'K']]);
  });
}

test('darwin: Command still reads ⌘', () => {
  const r = recorder('darwin');
  r.press('Meta', 'MetaLeft', { metaKey: true });
  assert.equal(r.shown(), '⌘');
});
