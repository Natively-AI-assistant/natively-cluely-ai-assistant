// Test helper: a small stand-in DOM, enough for react-dom to mount a real component,
// update it and dispatch events. No layout (every size is 0) and no CSS. The repo has
// no jsdom; see mountRealFixture.mjs for the way to use this.

class Target {
  #listeners = new Map();
  #of(type, capture) {
    const key = capture ? `${type}|capture` : type;
    if (!this.#listeners.has(key)) this.#listeners.set(key, new Set());
    return this.#listeners.get(key);
  }
  addEventListener(type, fn, o) { if (fn) this.#of(type, o === true || o?.capture).add(fn); }
  removeEventListener(type, fn, o) { this.#of(type, o === true || o?.capture).delete(fn); }
  dispatchEvent(event) {
    event.target ??= this;
    const path = [];
    for (let n = this; n; n = n.parentNode ?? (n.nodeType === 9 ? n.defaultView : null)) path.push(n);
    event.composedPath = () => path;
    const visit = (node, capture) => {
      for (const fn of [...node.#of(event.type, capture)]) {
        event.currentTarget = node;
        typeof fn === 'function' ? fn.call(node, event) : fn.handleEvent(event);
        if (event.stoppedNow) return;
      }
    };
    for (const node of path.toReversed()) { if (event.stopped) break; visit(node, true); }
    for (const node of path) { if (event.stopped) break; visit(node, false); if (!event.bubbles) break; }
    return !event.defaultPrevented;
  }
}

export class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, { type, bubbles: true, cancelable: true, defaultPrevented: false, timeStamp: Date.now() }, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; this.cancelBubble = true; }
  stopImmediatePropagation() { this.stopPropagation(); this.stoppedNow = true; }
}

class FakeNode extends Target {
  parentNode = null;
  childNodes = [];
  constructor(nodeType, doc) { super(); this.nodeType = nodeType; this.ownerDocument = doc; }
  #sibling(step) { const all = this.parentNode?.childNodes; return all?.[all.indexOf(this) + step] ?? null; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get nextSibling() { return this.#sibling(1); }
  get previousSibling() { return this.#sibling(-1); }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { return this.getRootNode().nodeType === 9; }
  getRootNode() { let n = this; while (n.parentNode) n = n.parentNode; return n; }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, before) {
    if (child.nodeType === 11) { for (const c of [...child.childNodes]) this.insertBefore(c, before); return child; }
    child.parentNode?.removeChild(child);
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) { this.childNodes.splice(this.childNodes.indexOf(child), 1); child.parentNode = null; return child; }
  append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n); }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); this.append(...nodes); }
  get nodeValue() { return this.data ?? null; }
  set nodeValue(v) { this.data = String(v); }
  get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.filter((c) => c.nodeType !== 8).map((c) => c.textContent).join(''); }
  set textContent(v) {
    if (this.nodeType === 3) { this.data = String(v); return; }
    for (const c of [...this.childNodes]) this.removeChild(c);
    if (v != null && v !== '') this.append(String(v));
  }
}

const FORM_FIELDS = new Set(['input', 'textarea', 'select', 'option']);
const kebab = (key) => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export class FakeElement extends FakeNode {
  #attrs = new Map();
  scrollTop = 0; scrollHeight = 0; scrollWidth = 0;
  clientHeight = 0; clientWidth = 0; offsetHeight = 0; offsetWidth = 0; offsetTop = 0; offsetLeft = 0;
  constructor(tag, doc, ns) {
    super(1, doc);
    this.localName = tag.toLowerCase();
    this.namespaceURI = ns;
    this.tagName = this.nodeName = ns.endsWith('xhtml') ? tag.toUpperCase() : tag;
    if (FORM_FIELDS.has(this.localName)) { this.value = ''; this.checked = false; }
    if (this.localName === 'input') this.type = 'text';
    this.style = new Proxy({}, { get: (o, k) => {
      if (k === 'setProperty') return (name, v) => { o[name] = v; };
      if (k === 'removeProperty') return (name) => { delete o[name]; };
      if (k === 'getPropertyValue') return (name) => o[name] ?? '';
      return o[k] ?? '';
    } });
    this.dataset = new Proxy({}, {
      get: (_, k) => (typeof k === 'string' ? this.getAttribute(kebab(k)) ?? undefined : undefined),
      set: (_, k, v) => { this.setAttribute(kebab(k), v); return true; },
      deleteProperty: (_, k) => { this.removeAttribute(kebab(k)); return true; },
    });
    const names = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      add: (...c) => { this.className = [...new Set([...names(), ...c])].join(' '); },
      remove: (...c) => { this.className = names().filter((n) => !c.includes(n)).join(' '); },
      contains: (c) => names().includes(c),
      toggle: (c, on = !names().includes(c)) => { this.classList[on ? 'add' : 'remove'](c); return on; },
    };
  }
  get attributes() { return [...this.#attrs].map(([name, value]) => ({ name, value })); }
  setAttribute(name, v) { this.#attrs.set(name, String(v)); }
  setAttributeNS(_, name, v) { this.setAttribute(name, v); }
  getAttribute(name) { return this.#attrs.get(name) ?? null; }
  hasAttribute(name) { return this.#attrs.has(name); }
  removeAttribute(name) { this.#attrs.delete(name); }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get tabIndex() { return Number(this.getAttribute('tabindex') ?? -1); }
  set tabIndex(v) { this.setAttribute('tabindex', v); }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get offsetParent() { return this.parentElement; }
  get innerHTML() { return this.childNodes.map((c) => c.textContent).join(''); }
  set innerHTML(v) { this.textContent = v; }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  getClientRects() { return []; }
  getAnimations() { return []; }
  /** Every animation is over at once, so what waits for an exit animation goes away. */
  animate() {
    const animation = {
      playState: 'finished', currentTime: 0, playbackRate: 1, finished: Promise.resolve(), effect: { getComputedTiming: () => ({}), updateTiming() {} },
      play() {}, pause() {}, cancel() {}, finish() {}, commitStyles() {}, addEventListener(type, fn) { if (type === 'finish') setTimeout(fn); }, removeEventListener() {},
    };
    setTimeout(() => animation.onfinish?.());
    return animation;
  }
  /** A canvas on which every call draws nothing. */
  getContext() { return new Proxy({}, { get: (o, k) => o[k] ?? (() => ({ width: 0, data: [], addColorStop() {} })) }); }
  insertAdjacentElement(where, el) {
    if (where === 'afterbegin') this.insertBefore(el, this.firstChild);
    else if (where === 'beforeend') this.appendChild(el);
    else this.parentNode.insertBefore(el, where === 'beforebegin' ? this : this.nextSibling);
    return el;
  }
  scrollIntoView() {} scrollTo() {} setPointerCapture() {} releasePointerCapture() {}
  hasPointerCapture() { return false; }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { this.ownerDocument.activeElement = this.ownerDocument.body; }
  select() {}
  play() { return Promise.resolve(); } pause() {}
  click() { this.dispatchEvent(new FakeEvent('click', { button: 0, detail: 1 })); }
  matches(selector) { return selector.split(',').some((part) => matchesOne(this, part.trim())); }
  closest(selector) { for (let n = this; n?.nodeType === 1; n = n.parentNode) if (n.matches(selector)) return n; return null; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector) {
    const found = [];
    const walk = (n) => { for (const c of n.children ?? []) { if (c.matches(selector)) found.push(c); walk(c); } };
    walk(this);
    return found;
  }
}

/** tag, .class, #id, [attr], [attr="value"]; of a descendant selector only the last part. */
function matchesOne(el, selector) {
  const [, tag, rest] = /^([\w-]*|\*)((?:[.#][\w-]+|\[[^\]]+\]|:[\w-]+(?:\([^)]*\))?)*)$/.exec(selector.split(/\s+/).at(-1)) ?? [];
  if (rest === undefined || (tag && tag !== '*' && tag !== el.localName)) return false;
  return (rest.match(/[.#][\w-]+|\[[^\]]+\]/g) ?? []).every((part) => {
    if (part[0] === '.') return el.classList.contains(part.slice(1));
    if (part[0] === '#') return el.id === part.slice(1);
    const [, name, value] = /^\[([\w-]+)(?:[~|^$*]?="?([^"\]]*)"?)?\]$/.exec(part) ?? [];
    return !!name && el.hasAttribute(name) && (value === undefined || el.getAttribute(name) === value);
  });
}

const HTML = 'http://www.w3.org/1999/xhtml';

export function makeWindow(extra = {}) {
  const win = new Target();
  const doc = Object.assign(new FakeNode(9, null), {
    nodeName: '#document', defaultView: win, readyState: 'complete', visibilityState: 'visible', hidden: false, cookie: '',
    oninput: null, // react-dom looks for it to know that typing sends 'input' events
  });
  const leaf = (nodeType, nodeName, data) => Object.assign(new FakeNode(nodeType, doc), { nodeName, data: String(data) });
  Object.assign(doc, {
    hasFocus: () => true,
    createElement: (tag) => new FakeElement(tag, doc, HTML),
    createElementNS: (ns, tag) => new FakeElement(tag, doc, ns),
    createTextNode: (data) => leaf(3, '#text', data),
    createComment: (data) => leaf(8, '#comment', data),
    createDocumentFragment: () => new FakeNode(11, doc),
    querySelector: (s) => doc.documentElement.querySelector(s),
    querySelectorAll: (s) => doc.documentElement.querySelectorAll(s),
    getElementById: (id) => doc.documentElement.querySelector(`#${id}`),
    // What a dialog's focus trap walks: the elements its filter accepts, in order.
    createTreeWalker: (root, _what, filter) => {
      const nodes = root.querySelectorAll('*').filter((el) => filter.acceptNode(el) === 1);
      return { nextNode() { this.currentNode = nodes.shift(); return !!this.currentNode; } };
    },
  });
  doc.documentElement = doc.appendChild(doc.createElement('html'));
  doc.head = doc.documentElement.appendChild(doc.createElement('head'));
  doc.body = doc.documentElement.appendChild(doc.createElement('body'));
  doc.activeElement = doc.body;

  const stored = new Map();
  const storage = {
    getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => { stored.set(k, String(v)); },
    removeItem: (k) => { stored.delete(k); }, clear: () => stored.clear(),
  };
  const Observer = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  return Object.assign(win, {
    window: win, self: win, document: doc, localStorage: storage, sessionStorage: storage,
    location: { search: '', hash: '', pathname: '/', href: 'http://localhost/' },
    navigator: { platform: '', userAgent: 'test', language: 'en-US', languages: ['en-US'], clipboard: { writeText: async () => {} } },
    innerWidth: 1200, innerHeight: 800, devicePixelRatio: 2,
    NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
    Node: FakeNode, Element: FakeElement, HTMLElement: FakeElement, SVGElement: FakeElement, HTMLIFrameElement: class {},
    HTMLInputElement: FakeElement, HTMLTextAreaElement: FakeElement,
    CustomEvent: FakeEvent, KeyboardEvent: FakeEvent, MouseEvent: FakeEvent,
    ResizeObserver: Observer, IntersectionObserver: Observer, MutationObserver: Observer,
    getSelection: () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {} }),
    getComputedStyle: () => ({ fontSize: '12px', getPropertyValue: () => '' }),
    matchMedia: (media) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 16),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout, clearTimeout, setInterval, clearInterval, performance,
    scrollTo() {}, open() {}, history: { replaceState() {}, pushState() {} },
  }, extra);
}

/** Puts the window's names on globalThis, where the bundled code and react-dom look for them. */
export function installWindow(win) {
  for (const name of [
    'document', 'navigator', 'localStorage', 'sessionStorage', 'location', 'history', 'NodeFilter', 'Node', 'Element', 'HTMLElement', 'SVGElement',
    'HTMLIFrameElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'ResizeObserver',
    'IntersectionObserver', 'MutationObserver', 'getSelection', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame',
  ]) Object.defineProperty(globalThis, name, { value: win[name], configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
}
