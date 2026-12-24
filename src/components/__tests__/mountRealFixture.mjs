// Test helper: bundles real renderer source with esbuild and runs it on the stand-in
// DOM (fakeDomFixture.mjs), with the test's own answers as window.electronAPI. For tests of
// what a page DOES (effects, saved values, IPC calls), not of how it looks.
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { makeWindow, installWindow, FakeEvent } from './fakeDomFixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** React's act() opens a MessageChannel per task; Node's real ports would keep the test process alive. */
class TaskChannel {
  port1 = { onmessage: null };
  port2 = { postMessage: (data) => setImmediate(() => this.port1.onmessage?.({ data })) };
}

const ASSETS = Object.fromEntries(
  ['.png', '.jpg', '.jpeg', '.svg', '.webp', '.gif', '.mp3', '.wav', '.mp4', '.webm', '.woff', '.woff2', '.ttf', '.css', '.md', '.txt'].map((ext) => [ext, 'empty']),
);
/** The page's own timers: a poll a failed test left behind must not keep the process alive either. */
const pageTimers = Object.fromEntries(['setTimeout', 'setInterval'].map((name) => [name, (...args) => {
  const timer = globalThis[name](...args);
  timer?.unref?.();
  return timer;
}]));

/** Vite's eager globs (src/premium/index.tsx) become plain imports, or {} without premium/, as in the app. */
const viteGlobs = {
  name: 'vite-globs',
  setup(b) {
    b.onLoad({ filter: /src[\\/]premium[\\/]index\.tsx$/ }, ({ path: file }) => {
      const imports = [];
      const body = readFileSync(file, 'utf8').replace(/import\.meta\.glob<any>\(\s*'([^']+)',\s*\{ eager: true \}\s*\)/g, (_, spec) => {
        if (!existsSync(path.resolve(path.dirname(file), spec))) return '({})';
        imports.push(`import * as glob${imports.length} from '${spec}';`);
        return `({ '${spec}': glob${imports.length - 1} })`;
      });
      return { contents: `${imports.join('\n')}\n${body}`, loader: 'tsx' };
    });
  },
};

/**
 * @param entry source text of the entry, e.g. `export { X } from './src/components/X';`
 * @param options.api      answers of window.electronAPI by name. Any other method resolves
 *                         undefined; every onSomething registers a listener that emit() calls.
 * @param options.platform 'darwin' | 'win32', as the preload reports it.
 * @param options.stub     { importSpecifierRegex: replacementSource }
 * @param options.window   extra or replaced window properties.
 */
export async function loadReal(entry, { api = {}, platform = 'darwin', stub = {}, window: extra = {} } = {}) {
  const calls = [];
  const listeners = new Map();
  const electronAPI = new Proxy({}, { get(_, name) {
    if (typeof name !== 'string' || name === 'then' || name === 'toJSON') return undefined;
    if (name === 'platform') return platform;
    if (name in api && typeof api[name] !== 'function') return api[name];
    if (/^on[A-Z]/.test(name) && !(name in api)) {
      return (fn) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
        return () => listeners.get(name).delete(fn);
      };
    }
    return (...args) => { calls.push([name, ...args]); return name in api ? api[name](...args) : Promise.resolve(undefined); };
  } });
  const win = makeWindow({ electronAPI, ...pageTimers, ...extra });
  installWindow(win);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const stubs = { name: 'stubs', setup(b) {
    Object.entries(stub).forEach(([filter, contents], i) => {
      b.onResolve({ filter: new RegExp(filter) }, (a) => ({ path: a.path, namespace: `stub${i}` }));
      b.onLoad({ filter: /.*/, namespace: `stub${i}` }, () => ({ contents, loader: 'tsx', resolveDir: ROOT }));
    });
  } };
  const out = await build({
    stdin: { contents: `${entry}\nexport { createRoot } from 'react-dom/client';\nexport * as React from 'react';`, resolveDir: ROOT, loader: 'tsx' },
    bundle: true, format: 'cjs', platform: 'browser', mainFields: ['module', 'main'], conditions: ['import', 'module', 'browser'],
    write: false, logLevel: 'error', jsx: 'automatic', loader: ASSETS, plugins: [stubs, viteGlobs],
    define: {
      'process.env.NODE_ENV': '"development"', 'import.meta.env': 'VITE_ENV', 'import.meta.url': '"file:///test"', 'import.meta.hot': 'undefined',
    },
    banner: { js: 'const VITE_ENV = { DEV: false, PROD: true, MODE: "production" };' },
  });
  const mod = { exports: {} };
  const scope = { module: mod, exports: mod.exports, require: (id) => { throw new Error(`not bundled: ${id}`); }, MessageChannel: TaskChannel, ...pageTimers };
  new Function(...Object.keys(scope), out.outputFiles[0].text)(...Object.values(scope));
  const { createRoot, React } = mod.exports;
  const { act } = React;

  /** Lets `ms` of real time pass. In small steps: what changes during one act is drawn only at its end. */
  const settle = async (ms = 40) => {
    const end = performance.now() + ms;
    do await act(() => wait(Math.min(ms, 20))); while (performance.now() < end);
  };
  const find = (selector, text) => win.document.body.querySelectorAll(selector)
    .find((el) => text === undefined || el.textContent.trim() === text || el.getAttribute('aria-label') === text);
  return {
    ...mod.exports, win, calls, act, settle, find,
    body: win.document.body,
    callsTo: (name) => calls.filter(([called]) => called === name).map(([, ...args]) => args),
    listenerCount: (name) => listeners.get(name)?.size ?? 0,
    /** Sends a main-process event to the page. */
    emit: (name, ...args) => act(async () => { for (const fn of [...(listeners.get(name) ?? [])]) fn(...args); }),
    click: async (el, ms) => { await act(async () => { el.click(); }); await settle(ms); },
    type: (el, value) => act(async () => { el.value = value; el.dispatchEvent(new FakeEvent('input')); }),
    async mount(Component, props = {}) {
      const root = createRoot(win.document.body.appendChild(win.document.createElement('div')));
      const render = async (next) => { await act(async () => { root.render(React.createElement(Component, next)); }); await settle(); };
      await render(props);
      return { render, unmount: () => act(async () => root.unmount()) };
    },
  };
}
