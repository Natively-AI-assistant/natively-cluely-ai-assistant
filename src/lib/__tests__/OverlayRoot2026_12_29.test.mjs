// The meeting overlay has a root of its own (2026-12-29). It mounted App, the launcher with Settings, the managers, the
// meeting page and the notes window: 87 MB for a page that needs 47, from the start of the app until it quits, and a
// second card scheduler that wrote to the storage it shares with the launcher's.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

/** What the bundler takes along with a file: its static imports, and theirs. */
function reach(...entries) {
  const files = new Set(entries.map((f) => path.join(root, f)));
  for (const file of files) {
    if (!/\.(tsx?|mjs|js)$/.test(file)) continue;
    const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const [, spec] of text.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)) {
      if (!/^(\.|@\/)/.test(spec)) continue;
      const base = spec.startsWith('@/') ? path.join(root, 'src', spec.slice(2)) : path.resolve(path.dirname(file), spec);
      const found = ['', '.mts', '.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx'].map((e) => base + e).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
      if (found) files.add(found);
    }
  }
  return [...files].map((f) => path.relative(root, f).split(path.sep).join('/'));
}

test('the overlay takes nothing of the launcher along', () => {
  const files = reach('src/OverlayRoot.tsx', 'src/components/NativelyInterface.tsx');
  assert.ok(files.length > 100 && files.includes('src/components/HindsightStatusBanner.tsx'), 'the walk reads the imports');
  const launcher = /^src\/(App|components\/(Launcher|SettingsOverlay|MeetingDetails|NotesWindow|ProfileIntelligenceSettings|FeatureSpotlight|settings\/(ModesSettings|OverlaySettings|NativelyApiSettings)|onboarding\/OrchestratedToasterHost)|lib\/onboarding\/orchestrator)\.tsx?$/;
  assert.deepEqual(files.filter((f) => launcher.test(f)), []);
  assert.doesNotMatch(read('src/App.tsx'), /NativelyInterface['"]\)|isOverlayWindow/, 'and the launcher nothing of the overlay');
});

test('main.tsx gives the overlay its root, with the translations', () => {
  const main = read('src/main.tsx');
  assert.match(main, /windowParam === 'overlay' \? import\('\.\/OverlayRoot'\) : import\('\.\/App'\)/);
  assert.match(main, /<LanguageProvider>\s*<Root \/>\s*<\/LanguageProvider>/);
});

// The hooks run for real, with a stand-in for React that runs an effect at once and keeps a state.
let dir;
before(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-root-')));
  const react = `const g = globalThis.__hooks; export const useEffect = (run) => { g.ends.push(run()); }; export const useState = (first) => { const at = g.at++; if (!(at in g.state)) g.state[at] = typeof first === 'function' ? first() : first; return [g.state[at], (v) => { g.state[at] = v; }]; }; export default { useEffect, useState };`;
  await build({
    entryPoints: ['src/hooks/useAnalyticsSession.ts', 'src/hooks/useOverlayOpacity.ts', 'src/hooks/useInterfaceTheme.ts'].map((f) => path.join(root, f)),
    outdir: dir, bundle: true, format: 'cjs', platform: 'node', logLevel: 'silent', outExtension: { '.js': '.cjs' },
    plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }));
      b.onResolve({ filter: /analytics\.service$/ }, () => ({ path: 'analytics', namespace: 'stub' }));
      b.onResolve({ filter: /useResolvedTheme$/ }, () => ({ path: 'theme', namespace: 'stub' }));
      b.onLoad({ filter: /^react$/, namespace: 'stub' }, () => ({ contents: react }));
      b.onLoad({ filter: /^analytics$/, namespace: 'stub' }, () => ({ contents: 'export const analytics = globalThis.__analytics;' }));
      b.onLoad({ filter: /^theme$/, namespace: 'stub' }, () => ({ contents: 'export const useResolvedTheme = () => globalThis.__theme;' }));
    } }],
  });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function page(electronAPI, stored = {}) {
  const heard = new Map();
  const said = [];
  globalThis.__hooks = { at: 0, state: {}, ends: [] };
  globalThis.__theme = 'dark';
  globalThis.__analytics = new Proxy({}, { get: (_, name) => (...args) => { said.push([name, ...args.filter((a) => typeof a === 'boolean')].join(' ')); return Promise.resolve(true); } });
  globalThis.localStorage = { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = String(v); }, removeItem: (k) => { delete stored[k]; } };
  globalThis.document = { documentElement: { getAttribute: () => 'dark' } };
  globalThis.window = { electronAPI, addEventListener: (name, fn) => heard.set(name, fn), removeEventListener: (name) => heard.delete(name) };
  const use = (file, name, ...args) => { globalThis.__hooks.at = 0; const at = path.join(dir, `${file}.cjs`); delete require.cache[at]; return require(at)[name](...args); };
  return { heard, said, use, stored, end: () => globalThis.__hooks.ends.forEach((off) => off?.()) };
}

test('the overlay counts its own start and stop, the launcher its own, and both follow the two switches', async () => {
  for (const [window, first, last] of [['overlay', 'trackAssistantStart', 'trackAssistantStop'], ['launcher', 'trackAppOpen', 'trackAppClose']]) {
    let undetectable, statistics;
    const p = page({ onUndetectableChanged: (f) => { undetectable = f; return () => { undetectable = null; }; }, onUsageStatisticsChanged: (f) => { statistics = f; return () => { statistics = null; }; } });
    p.use('useAnalyticsSession', 'useAnalyticsSession', window);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(p.said, ['startAnalytics', first]);
    undetectable(true); undetectable(false); statistics(false);
    assert.deepEqual(p.said.slice(2), ['setUndetectable true', 'setUndetectable false', 'initAnalytics', 'setStatisticsOff true']);
    p.heard.get('beforeunload')();
    assert.equal(p.said.at(-1), last);
    p.end();
    assert.equal(undetectable, null); assert.equal(statistics, null); assert.equal(p.heard.size, 0);
  }
});

test('the opacity is the one that was set, follows the setting, and the theme only when none was', () => {
  let opacity, theme;
  const api = { onOverlayOpacityChanged: (f) => { opacity = f; return () => {}; }, onThemeChanged: (f) => { theme = f; return () => {}; } };
  const chosen = page(api, { natively_overlay_opacity: '0.42' });
  assert.equal(chosen.use('useOverlayOpacity', 'useOverlayOpacity'), 0.42);
  theme();
  assert.equal(chosen.use('useOverlayOpacity', 'useOverlayOpacity'), 0.42);
  opacity(0.8);
  assert.equal(chosen.use('useOverlayOpacity', 'useOverlayOpacity'), 0.8);
  const none = page(api);
  const usual = none.use('useOverlayOpacity', 'useOverlayOpacity');
  opacity(0.1); theme();
  assert.equal(none.use('useOverlayOpacity', 'useOverlayOpacity'), usual);
});

test('the style is painted as picked, from either side it can be changed', () => {
  let theme;
  const p = page({ onMeetingInterfaceThemeChanged: (f) => { theme = f; return () => {}; } });
  assert.equal(p.use('useInterfaceTheme', 'useInterfaceTheme'), 'lavender', 'Default is Lavender');
  theme('modern');
  assert.equal(p.use('useInterfaceTheme', 'useInterfaceTheme'), 'modern');
  theme('no such style');
  assert.equal(p.use('useInterfaceTheme', 'useInterfaceTheme'), 'modern');
});
