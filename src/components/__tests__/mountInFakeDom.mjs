// Runs the real renderer components in a node:test file: no browser, no Electron,
// no window on screen. Not a test itself.
//
//   const code = await bundle(`export { default as Chat } from './src/components/Chat';`);
//   const app = start(code, { platform: 'win32', api: { ask: async () => 'x' } });
//   await app.show('Chat', { isOpen: true });
//   await app.type(app.find('input'), 'hello');
//   await app.pass(3000);
//   await app.close();
//
// - The component, React and everything they import are the app's own code, bundled
//   by esbuild. Only what needs a real browser (diagram drawing, formulas) is stubbed.
// - window.electronAPI is the test's `api` over the plain replies of QUIET_MAIN. Any
//   other call returns a promise of undefined. app.callsTo(name) lists the arguments of
//   every call; app.emit('onX', ...) sends an event to whoever listens with onX.
// - The clock is mocked: setTimeout, animation frames, Date and performance.now move
//   only in app.pass(ms), so a 20 s limit is tested in milliseconds.
// - The DOM is the small part React needs. It has no layout: every size is 0.

import { mock } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const XHTML = 'http://www.w3.org/1999/xhtml';
const FRAME_MS = 16;

// ---------------------------------------------------------------- bundling

const STUBS = {
  mermaid: 'export default { initialize() {}, render: async () => ({ svg: "" }), parse: async () => true };',
  'rehype-katex': 'export default () => () => {};',
  dompurify: 'export default { sanitize: (html) => String(html), addHook() {}, isSupported: true };',
};
const NO_CONTENT = ['.css', '.png', '.jpg', '.jpeg', '.svg', '.webp', '.gif', '.mp3', '.wav', '.mp4', '.webm', '.woff', '.woff2', '.ttf', '.md', '.txt'];

/** Bundles `entry` (paths from the repo root) with React. */
export async function bundle(entry) {
  const out = await build({
    stdin: {
      contents: `${entry}\nexport { createRoot } from 'react-dom/client'; export { act, createElement } from 'react';`,
      resolveDir: ROOT, loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'browser', mainFields: ['module', 'main'], write: false, logLevel: 'error', jsx: 'automatic',
    loader: Object.fromEntries(NO_CONTENT.map((ext) => [ext, 'empty'])),
    define: {
      'process.env.NODE_ENV': '"development"', 'process.env': '{}',
      // Vite's own: a production build without the optional premium components.
      'import.meta.env': '{"DEV":false,"PROD":true}', 'import.meta.url': '"file:///app.js"', 'import.meta.hot': 'undefined', 'import.meta.glob': 'noViteGlob',
    },
    plugins: [{
      name: 'stubs',
      setup(b) {
        b.onResolve({ filter: new RegExp(`^(?:${Object.keys(STUBS).join('|')})$`) }, (a) => ({ path: a.path, namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: STUBS[a.path] }));
      },
    }],
  });
  return out.outputFiles[0].text;
}

// ---------------------------------------------------------------- the DOM

class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, { type, bubbles: true, cancelable: true, defaultPrevented: false, timeStamp: Date.now(), target: null }, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  stopImmediatePropagation() { this.stopped = this.stoppedNow = true; }
  composedPath() { return this.path; }
}

class FakeTarget {
  listeners = new Map();
  #key(type, options) { return `${type}${options === true || options?.capture ? ' capture' : ''}`; }
  addEventListener(type, fn, options) {
    const key = this.#key(type, options);
    const list = this.listeners.get(key) ?? [];
    if (fn && !list.includes(fn)) this.listeners.set(key, [...list, fn]);
  }
  removeEventListener(type, fn, options) {
    const key = this.#key(type, options);
    this.listeners.set(key, (this.listeners.get(key) ?? []).filter((f) => f !== fn));
  }
  /** Capture from the window down to the target, then bubble back up. */
  dispatchEvent(event) {
    event.target ??= this;
    event.path = [];
    for (let n = this; n; n = n.parentNode ?? n.defaultView) event.path.push(n);
    const run = (node, key) => {
      for (const fn of node.listeners.get(key) ?? []) {
        event.currentTarget = node;
        if (typeof fn === 'function') fn.call(node, event); else fn.handleEvent(event);
        if (event.stoppedNow) return;
      }
    };
    for (const node of [...event.path].reverse()) if (!event.stopped) run(node, `${event.type} capture`);
    for (const node of event.bubbles ? event.path : [this]) if (!event.stopped) run(node, event.type);
    return !event.defaultPrevented;
  }
}

class FakeNode extends FakeTarget {
  childNodes = [];
  parentNode = null;
  constructor(nodeType, nodeName, ownerDocument) { super(); Object.assign(this, { nodeType, nodeName, ownerDocument }); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get previousSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) - 1] ?? null; }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { return this.getRootNode().nodeType === 9; }
  getRootNode() { return this.parentNode ? this.parentNode.getRootNode() : this; }
  /** Framer Motion sorts the children of a staggered list by it. */
  compareDocumentPosition(other) {
    if (other === this) return 0;
    const order = []; const walk = (n) => { order.push(n); for (const c of n.childNodes) walk(c); }; walk(this.getRootNode());
    const a = order.indexOf(this), b = order.indexOf(other);
    return b < 0 ? 1 : a < b ? 4 : 2;
  }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, before) {
    if (child.nodeType === 11) { for (const c of [...child.childNodes]) this.insertBefore(c, before); return child; }
    child.parentNode?.removeChild(child);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) this.childNodes.splice(at, 1);
    child.parentNode = null;
    return child;
  }
  remove() { this.parentNode?.removeChild(this); }
  append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n); }
  insertAdjacentElement(where, node) { // dialogs put a focus guard at each end of the page
    return where === 'afterbegin' ? this.insertBefore(node, this.firstChild) : this.appendChild(node);
  }
  replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); this.append(...nodes); }
  get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.filter((c) => c.nodeType !== 8).map((c) => c.textContent).join(''); }
  set textContent(text) {
    if (this.nodeType === 3) this.data = String(text);
    else this.replaceChildren(...(text ? [String(text)] : []));
  }
  get nodeValue() { return this.data ?? null; }
  set nodeValue(text) { this.data = String(text); }
}

const noStyle = () => new Proxy({}, {
  get: (o, k) => (k === 'setProperty' ? (name, value) => { o[name] = value; }
    : k === 'removeProperty' ? (name) => { delete o[name]; }
      : k === 'getPropertyValue' ? (name) => o[name] ?? '' : o[k] ?? ''),
});
const EMPTY_RECT = { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

class FakeElement extends FakeNode {
  #attributes = new Map();
  style = noStyle();
  scrollTop = 0;
  constructor(tag, doc, namespaceURI) {
    super(1, namespaceURI === XHTML ? tag.toUpperCase() : tag, doc);
    Object.assign(this, { tagName: this.nodeName, localName: tag.toLowerCase(), namespaceURI });
    if (['input', 'textarea', 'select', 'option'].includes(this.localName)) Object.assign(this, { value: '', checked: false });
    for (const size of ['scrollHeight', 'scrollWidth', 'clientHeight', 'clientWidth', 'offsetHeight', 'offsetWidth', 'offsetTop', 'offsetLeft']) this[size] = 0;
  }
  get attributes() { return [...this.#attributes].map(([name, value]) => ({ name, value })); }
  getAttribute(name) { return this.#attributes.get(name) ?? null; }
  hasAttribute(name) { return this.#attributes.has(name); }
  setAttribute(name, value) { this.#attributes.set(name, String(value)); }
  setAttributeNS(_, name, value) { this.setAttribute(name, value); }
  removeAttribute(name) { this.#attributes.delete(name); }
  get type() { return this.getAttribute('type') ?? (this.localName === 'input' ? 'text' : ''); }
  set type(v) { this.setAttribute('type', v); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(v) { this.setAttribute('id', v); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (c) => names().includes(c),
      add: (...c) => { this.className = [...new Set([...names(), ...c])].join(' '); },
      remove: (...c) => { this.className = names().filter((n) => !c.includes(n)).join(' '); },
    };
  }
  get dataset() {
    const attr = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    return new Proxy({}, {
      get: (_, k) => (typeof k === 'string' ? this.getAttribute(attr(k)) ?? undefined : undefined),
      set: (_, k, v) => { this.setAttribute(attr(k), v); return true; },
    });
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstElementChild() { return this.children[0] ?? null; }
  get offsetParent() { return this.parentElement; }
  // Only ever set, by code that paints a stream itself: kept as its text.
  set innerHTML(markup) { this.textContent = String(markup).replace(/<[^>]+>/g, ''); }
  get innerHTML() { return this.textContent; }
  getBoundingClientRect() { return EMPTY_RECT; }
  getClientRects() { return []; }
  getAnimations() { return []; }
  hasPointerCapture() { return false; }
  setPointerCapture() {} releasePointerCapture() {} scrollIntoView() {} scrollTo() {}
  focus() { this.ownerDocument.activeElement = this; }
  blur() { this.ownerDocument.activeElement = this.ownerDocument.body; }
  click() { this.dispatchEvent(new FakeEvent('click', { button: 0, detail: 1 })); }
  matches(selector) { return selector.split(',').some((s) => matchesCompound(this, s.trim().match(/(?:\[[^\]]*\]|[^\s[])+$/)?.[0] ?? '')); }
  closest(selector) { for (let n = this; n?.nodeType === 1; n = n.parentNode) if (n.matches(selector)) return n; return null; }
  querySelectorAll(selector) { return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

/** tag, #id, .class and [attr] or [attr="value"], in any combination. Of a longer selector, only the last part. */
function matchesCompound(el, selector) {
  const parts = selector.match(/\[[^\]]+\]|[.#]?[\w-]+|\*/g) ?? [];
  return parts.length > 0 && parts.every((p) => {
    if (p === '*') return true;
    if (p[0] === '.') return el.classList.contains(p.slice(1));
    if (p[0] === '#') return el.id === p.slice(1);
    if (p[0] !== '[') return el.localName === p.toLowerCase();
    const [, name, value] = p.match(/^\[([\w-]+)(?:="?([^"\]]*)"?)?/) ?? [];
    return el.hasAttribute(name) && (value === undefined || el.getAttribute(name) === value);
  });
}

function fakeWindow(extra, reducedMotion) {
  const doc = new FakeNode(9, '#document', null);
  const element = (tag, ns = XHTML) => new FakeElement(tag, doc, ns);
  const leaf = (type, name) => (data) => Object.assign(new FakeNode(type, name, doc), { data: String(data) });
  const html = doc.appendChild(element('html'));
  Object.assign(doc, {
    documentElement: html, head: html.appendChild(element('head')), body: html.appendChild(element('body')),
    readyState: 'complete', visibilityState: 'visible', hidden: false, cookie: '', hasFocus: () => true,
    oninput: null, // tells React that this browser has input events
    createElement: (tag) => element(tag), createElementNS: (ns, tag) => element(tag, ns),
    createTextNode: leaf(3, '#text'), createComment: leaf(8, '#comment'), createDocumentFragment: () => new FakeNode(11, '#document-fragment', doc),
    querySelector: (s) => html.querySelector(s), querySelectorAll: (s) => html.querySelectorAll(s), getElementById: (id) => html.querySelector(`#${id}`),
  });
  doc.createTreeWalker = () => ({ nextNode: () => null }); // words do not fade in here
  doc.activeElement = doc.body;
  const stored = new Map();
  const storage = {
    getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => { stored.set(k, String(v)); }, removeItem: (k) => { stored.delete(k); },
    clear: () => stored.clear(), key: (i) => [...stored.keys()][i] ?? null, get length() { return stored.size; },
  };
  const observer = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  const win = new FakeTarget();
  doc.defaultView = win;
  return Object.assign(win, {
    window: win, self: win, top: win, document: doc,
    location: { search: '', hash: '', pathname: '/', href: 'http://localhost/' },
    navigator: { platform: '', userAgent: '', language: 'en-US', languages: ['en-US'], clipboard: { writeText: async () => {} } },
    history: { replaceState() {}, pushState() {} }, localStorage: storage, sessionStorage: storage,
    innerWidth: 1200, innerHeight: 800, devicePixelRatio: 2, scrollTo() {},
    Node: FakeNode, Element: FakeElement, HTMLElement: FakeElement, SVGElement: FakeElement, HTMLIFrameElement: class {}, HTMLInputElement: class {},
    Event: FakeEvent, CustomEvent: FakeEvent, KeyboardEvent: FakeEvent, MouseEvent: FakeEvent,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 }, CSS: { escape: String, supports: () => false },
    ResizeObserver: observer, IntersectionObserver: observer, MutationObserver: observer,
    getSelection: () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {} }),
    getComputedStyle: noStyle,
    matchMedia: (media) => ({ media, matches: reducedMotion && media.includes('reduced-motion'), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), FRAME_MS), cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout: (...a) => setTimeout(...a), clearTimeout: (id) => clearTimeout(id), setInterval: (...a) => setInterval(...a), clearInterval: (id) => clearInterval(id),
    performance, console, URL, fetch: async () => { throw new Error('no network in tests'); },
  }, extra);
}

// ---------------------------------------------------------------- the app

/** What components ask on their own when they open: nothing set, nothing connected. */
const QUIET_MAIN = {
  getKeybinds: async () => [], getKeybindRegistrationFailures: async () => [], getNativeAudioStatus: async () => ({ connected: true }),
  getCalendarStatus: async () => ({ connected: false }), getUpcomingEvents: async () => [], getRecentMeetings: async () => [], getMeetingDetails: async () => null,
};

/**
 * One app window running `code` (from bundle) on `platform`, with `api` as the main process.
 * `reducedMotion`: the components' own short, simple exits, and answers that stand there at
 * once. Without it they are typed out as on most computers, after their last word has come.
 */
export function start(code, { platform = 'darwin', api = {}, search = '', now = Date.UTC(2026, 11, 24, 12), reducedMotion = true } = {}) {
  mock.reset(); // a test that failed did not close its app
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
  const t0 = Date.now();
  mock.method(performance, 'now', () => Date.now() - t0);
  for (const level of ['log', 'info', 'debug', 'warn', 'error']) mock.method(console, level, () => {});

  const calls = [];
  const listeners = new Map();
  const electronAPI = new Proxy({ platform, ...QUIET_MAIN, ...api }, {
    get(target, name) {
      if (typeof name !== 'string' || name === 'then') return undefined;
      const own = target[name];
      if (own !== undefined && typeof own !== 'function') return own;
      if (!own && /^on[A-Z]/.test(name)) {
        return (fn) => {
          listeners.set(name, [...(listeners.get(name) ?? []), fn]);
          return () => listeners.set(name, listeners.get(name).filter((f) => f !== fn));
        };
      }
      return (...args) => { calls.push([name, ...args]); return own ? own(...args) : Promise.resolve(undefined); };
    },
  });

  const window = fakeWindow({ electronAPI }, reducedMotion);
  window.location.search = search;
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  for (const name of Object.keys(window)) {
    if (!['listeners', 'performance', 'console', 'URL', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'electronAPI', 'top', 'self'].includes(name)) put(name, window[name]);
  }
  put('IS_REACT_ACT_ENVIRONMENT', true);
  // React's act() waits on one; Node's own keeps the process alive after the test.
  put('MessageChannel', class { port1 = {}; port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) }; });

  const mod = { exports: {} };
  new Function('module', 'exports', 'require', 'noViteGlob', code)(mod, mod.exports, () => { throw new Error('nothing is required at run time'); }, () => ({}));
  const { act, createElement, createRoot } = mod.exports;

  const failures = [];
  const root = createRoot(window.document.body.appendChild(window.document.createElement('div')), { onUncaughtError: (e) => failures.push(e) });
  const check = () => { if (failures.length) throw failures[0]; };

  /** Lets `ms` go by, a frame at a time: a timer that a promise starts still runs in its turn. */
  const pass = async (ms = 100, step = FRAME_MS) => {
    for (let left = ms; left > 0; left -= step) await act(async () => { mock.timers.tick(Math.min(step, left)); });
    check();
  };
  const run = async (fn) => { await act(async () => { await fn(); }); check(); };
  const send = (name, ...args) => { for (const fn of listeners.get(name) ?? []) fn(...args); };
  const { document } = window;

  return {
    window, pass, act: run,
    /** Renders an export of the bundle; again with new props, the same one is updated. */
    show: async (name, props = {}) => { await run(() => root.render(createElement(mod.exports[name], props))); await pass(FRAME_MS); },
    /** An event from the main process, drawn. `send` is the same from inside a timer of the test, which runs in pass(). */
    emit: async (name, ...args) => { await run(() => send(name, ...args)); await pass(2 * FRAME_MS); },
    send,
    callsTo: (name) => calls.filter((c) => c[0] === name).map((c) => c.slice(1)),
    find: (selector) => document.querySelector(selector),
    all: (selector) => document.querySelectorAll(selector),
    button: (label) => document.querySelectorAll('button').find((b) => b.textContent.trim() === label || b.getAttribute('aria-label') === label),
    click: async (node) => { await run(() => node.click()); },
    type: async (input, text) => { await run(() => { input.value = text; input.dispatchEvent(new FakeEvent('input')); }); },
    press: async (node, key, more = {}) => { await run(() => { node.dispatchEvent(new FakeEvent('keydown', { key, code: key, keyCode: 0, repeat: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...more })); }); },
    close: async () => {
      await run(() => root.unmount());
      mock.reset();
    },
  };
}
