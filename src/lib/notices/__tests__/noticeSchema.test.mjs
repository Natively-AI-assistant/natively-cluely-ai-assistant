import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validatePayload, RENDERER_SCHEMA_VERSION, SETTINGS_TAB_IDS, DEFAULT_STYLE } from '../noticeSchema.mjs';
import { samplePayload } from './fixtures/samplePayload.mjs';

const buttons = (p) => p.message.blocks.at(-1);

test('a valid payload passes and gets defaults', () => {
  const r = validatePayload(samplePayload());
  assert.equal(r.ok, true);
  assert.equal(r.payload.max_shows, 1);
  assert.equal(r.payload.gap_hours, 24);
  assert.equal(r.payload.priority, 50);
});
test('unknown block type rejects the whole message', () => {
  const p = samplePayload(); p.message.blocks.push({ type: 'video', src: 'x' });
  assert.deepEqual(validatePayload(p), { ok: false, error: 'unknown_block:video' });
});
test('schema newer than the renderer is refused', () => {
  const p = samplePayload(); p.schema_version = RENDERER_SCHEMA_VERSION + 1;
  assert.equal(validatePayload(p).error, 'schema_too_new');
});
test('a bad colour falls back to the default, not an error', () => {
  const p = samplePayload(); p.message.style = { light: { accent: 'url(javascript:x)' } };
  const r = validatePayload(p);
  assert.equal(r.ok, true);
  assert.equal(r.payload.message.style.light.accent, DEFAULT_STYLE.light.accent);
});
test('http links and unknown app targets are refused', () => {
  const a = samplePayload(); buttons(a).items[0].action = { type: 'open_url', url: 'http://x.test' };
  assert.equal(validatePayload(a).ok, false);
  const b = samplePayload(); buttons(b).items[0].action = { type: 'open_app', target: 'settings:nope' };
  assert.equal(validatePayload(b).ok, false);
});
test('image ids must be declared', () => {
  const p = samplePayload(); p.message.side_panel = { kind: 'image', image_id: 'missing' };
  assert.equal(validatePayload(p).ok, false);
});
test('ends_at must be after starts_at and within 90 days', () => {
  const p = samplePayload(); p.ends_at = p.starts_at;
  assert.equal(validatePayload(p).ok, false);
  const q = samplePayload(); q.ends_at = '2027-04-02T00:00:00Z'; // 91 days
  assert.equal(validatePayload(q).ok, false);
  const ok = samplePayload(); ok.ends_at = '2027-04-01T00:00:00Z'; // exactly 90 days
  assert.equal(validatePayload(ok).ok, true);
});
test('SETTINGS_TAB_IDS matches SETTINGS_NAV_ORDER in SettingsOverlay.tsx', () => {
  const src = readFileSync(new URL('../../../components/SettingsOverlay.tsx', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('const SETTINGS_NAV_ORDER'), src.indexOf(']', src.indexOf('const SETTINGS_NAV_ORDER')));
  const ids = [...block.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...SETTINGS_TAB_IDS], ids);
});

// ---- beyond the brief's seven: the boundary itself -------------------------

test('the input is never mutated and the output carries only known fields', () => {
  const p = samplePayload();
  p.evil = '<script>'; p.message.evil = 1; p.message.blocks[0].evil = 1; p.images[0].evil = 1;
  const before = JSON.stringify(p);
  const r = validatePayload(p);
  assert.equal(JSON.stringify(p), before);
  assert.equal(r.ok, true);
  assert.equal('evil' in r.payload, false);
  assert.equal('evil' in r.payload.message, false);
  assert.equal('evil' in r.payload.message.blocks[0], false);
  assert.equal('evil' in r.payload.images[0], false);
});
test('style defaults are merged and the output does not share objects with DEFAULT_STYLE', () => {
  const r = validatePayload(samplePayload());
  assert.deepEqual(r.payload.message.style, DEFAULT_STYLE);
  assert.notEqual(r.payload.message.style.light, DEFAULT_STYLE.light);
  assert.equal(Object.isFrozen(DEFAULT_STYLE), true);
});
test('valid style values are kept; invalid align and spacing fall back', () => {
  const p = samplePayload();
  p.message.style = { dark: { background: '#000000', text: 'rgba(255, 255, 255, 0.5)' }, align: 'center', spacing: 'huge' };
  const s = validatePayload(p).payload.message.style;
  assert.equal(s.dark.background, '#000000');
  assert.equal(s.dark.text, 'rgba(255, 255, 255, 0.5)');
  assert.equal(s.dark.accent, DEFAULT_STYLE.dark.accent);
  assert.equal(s.align, 'center');
  assert.equal(s.spacing, DEFAULT_STYLE.spacing);
});
test('colour forms: 8-digit hex ok, out-of-range rgba channels fall back', () => {
  const p = samplePayload();
  p.message.style = { light: { background: '#FFFFFF80', text: 'rgba(300,0,0,1)', muted: 'rgba(0,0,0,1.5)', accent: 'red' } };
  const l = validatePayload(p).payload.message.style.light;
  assert.equal(l.background, '#FFFFFF80');
  assert.equal(l.text, DEFAULT_STYLE.light.text);
  assert.equal(l.muted, DEFAULT_STYLE.light.muted);
  assert.equal(l.accent, DEFAULT_STYLE.light.accent);
});
test('non-object payloads and a style that is not an object are handled', () => {
  for (const bad of [null, undefined, 'x', 5, [], true]) assert.equal(validatePayload(bad).ok, false);
  const p = samplePayload(); p.message.style = 'red';
  assert.deepEqual(validatePayload(p).payload.message.style, DEFAULT_STYLE);
});
test('campaign id, schema version, trigger and dates are checked', () => {
  const cases = [
    (p) => { p.campaign_id = 'SHORT'; },
    (p) => { p.campaign_id = 'has_underscore_x'; },
    (p) => { p.schema_version = 0; },
    (p) => { p.schema_version = 1.5; },
    (p) => { p.trigger = 'app_start'; },
    (p) => { p.starts_at = 'tomorrow'; },
    (p) => { p.issued_at = undefined; },
    (p) => { p.ends_at = '2026-12-31T00:00:00Z'; },
  ];
  for (const mutate of cases) {
    const p = samplePayload(); mutate(p);
    assert.equal(validatePayload(p).ok, false, mutate.toString());
  }
});
test('maxSchema option overrides the renderer version', () => {
  const p = samplePayload(); p.schema_version = 2;
  assert.equal(validatePayload(p, { maxSchema: 2 }).ok, true);
  assert.equal(validatePayload(p).error, 'schema_too_new');
});
test('priority, max_shows, gap_hours: ranges and integer-ness', () => {
  const good = samplePayload(); Object.assign(good, { priority: 100, max_shows: 10, gap_hours: 720 });
  const r = validatePayload(good);
  assert.equal(r.ok, true);
  assert.deepEqual([r.payload.priority, r.payload.max_shows, r.payload.gap_hours], [100, 10, 720]);
  for (const patch of [{ priority: 101 }, { priority: -1 }, { priority: 1.5 }, { max_shows: 0 }, { max_shows: 11 }, { gap_hours: 0 }, { gap_hours: 721 }, { gap_hours: '24' }]) {
    const p = samplePayload(); Object.assign(p, patch);
    assert.equal(validatePayload(p).ok, false, JSON.stringify(patch));
  }
});
test('test_install_ids: 1..10 strings, or absent', () => {
  const a = samplePayload(); a.test_install_ids = ['abc'];
  assert.deepEqual(validatePayload(a).payload.test_install_ids, ['abc']);
  assert.equal('test_install_ids' in validatePayload(samplePayload()).payload, false);
  for (const v of [[], Array(11).fill('x'), [1], 'abc']) {
    const p = samplePayload(); p.test_install_ids = v;
    assert.equal(validatePayload(p).ok, false);
  }
});
test('images: count, id shape, https url, sha256, uniqueness', () => {
  const img = (id) => ({ id, url: 'https://example.test/a.png', sha256: 'b'.repeat(64) });
  const five = samplePayload(); five.images = ['a', 'b', 'c', 'd', 'e'].map(img); five.message.side_panel = undefined;
  assert.equal(validatePayload(five).ok, false);
  const none = samplePayload(); none.images = []; delete none.message.side_panel;
  assert.equal(validatePayload(none).ok, true);
  const cases = [
    (i) => { i.id = 'BAD ID'; },
    (i) => { i.url = 'http://example.test/a.png'; },
    (i) => { i.url = 'not a url'; },
    (i) => { i.sha256 = 'xyz'; },
    (i) => { i.sha256 = 'a'.repeat(63); },
  ];
  for (const m of cases) {
    const p = samplePayload(); m(p.images[0]);
    assert.equal(validatePayload(p).ok, false, m.toString());
  }
  const dup = samplePayload(); dup.images.push({ ...dup.images[0] });
  assert.equal(validatePayload(dup).ok, false);
});
test('blocks: 1..12, and at least one heading or text', () => {
  const none = samplePayload(); none.message.blocks = [];
  assert.equal(validatePayload(none).ok, false);
  const thirteen = samplePayload(); thirteen.message.blocks = Array(13).fill({ type: 'divider' });
  assert.equal(validatePayload(thirteen).ok, false);
  const noText = samplePayload(); noText.message.blocks = [{ type: 'eyebrow', text: 'x' }, { type: 'divider' }];
  assert.equal(validatePayload(noText).ok, false);
  const textOnly = samplePayload(); textOnly.message.blocks = [{ type: 'text', text: 'line one\nline two' }];
  assert.equal(validatePayload(textOnly).ok, true);
});
test('text fields enforce their maximum lengths and string-ness', () => {
  const cases = [
    { type: 'eyebrow', text: 'x'.repeat(41) },
    { type: 'heading', text: 'x'.repeat(81) },
    { type: 'heading', text: 5 },
    { type: 'text', text: 'x'.repeat(401) },
    { type: 'list', items: [] },
    { type: 'list', items: Array(7).fill('x') },
    { type: 'list', items: ['x'.repeat(81)] },
    { type: 'price', amount: 'x'.repeat(13) },
    { type: 'price', amount: '$1', was: 'x'.repeat(13) },
    { type: 'price', amount: '$1', period: 'x'.repeat(17) },
    { type: 'countdown', label: 'x'.repeat(25) },
    { type: 'countdown', to: 'soon' },
    { type: 'spacer', size: 'xl' },
    { type: 'heading', text: 'ok', size: 'xxl' },
    { type: 'image', image_id: 'hero', alt: 'x'.repeat(121) },
    { type: 'image', image_id: 'hero', alt: 'ok', height: 'tall' },
  ];
  for (const block of cases) {
    const p = samplePayload(); p.message.blocks.splice(1, 0, block);
    assert.equal(validatePayload(p).ok, false, JSON.stringify(block).slice(0, 60));
  }
  const edge = samplePayload();
  edge.message.blocks.splice(1, 0, { type: 'text', text: 'x'.repeat(400) }, { type: 'heading', text: 'x'.repeat(80) });
  assert.equal(validatePayload(edge).ok, true);
});
test('each block type normalizes to its known fields; countdown defaults to ends_at', () => {
  const p = samplePayload();
  p.message.blocks = [
    { type: 'heading', text: 'Hi' },
    { type: 'divider', junk: 1 },
    { type: 'spacer', size: 'md' },
    { type: 'image', image_id: 'hero', alt: 'A picture', height: 'sm' },
    { type: 'countdown' },
    { type: 'countdown', to: '2027-01-02T00:00:00Z', label: 'Soon' },
  ];
  const b = validatePayload(p).payload.message.blocks;
  assert.deepEqual(b[0], { type: 'heading', text: 'Hi' });
  assert.deepEqual(b[1], { type: 'divider' });
  assert.deepEqual(b[3], { type: 'image', image_id: 'hero', alt: 'A picture', height: 'sm' });
  assert.deepEqual(b[4], { type: 'countdown', to: p.ends_at });
  assert.deepEqual(b[5], { type: 'countdown', to: '2027-01-02T00:00:00Z', label: 'Soon' });
});
test('image block with an undeclared image_id is refused', () => {
  const p = samplePayload(); p.message.blocks.splice(1, 0, { type: 'image', image_id: 'nope', alt: '' });
  assert.equal(validatePayload(p).ok, false);
});
test('side panel: image or colour, nothing else', () => {
  const c = samplePayload(); c.message.side_panel = { kind: 'color', color: '#112233' };
  assert.deepEqual(validatePayload(c).payload.message.side_panel, { kind: 'color', color: '#112233' });
  for (const sp of [{ kind: 'color', color: 'blue' }, { kind: 'video' }, { kind: 'image' }, 'x']) {
    const p = samplePayload(); p.message.side_panel = sp;
    assert.equal(validatePayload(p).ok, false, JSON.stringify(sp));
  }
  const none = samplePayload(); delete none.message.side_panel;
  assert.equal('side_panel' in validatePayload(none).payload.message, false);
});
test('buttons: count, ids unique, label length, style, retires, actions', () => {
  const btn = (id, extra = {}) => ({ id, label: 'Go', style: 'primary', action: { type: 'open_app', target: 'update' }, ...extra });
  const withItems = (items) => { const p = samplePayload(); p.message.blocks.at(-1).items = items; return p; };
  assert.equal(validatePayload(withItems([])).ok, false);
  assert.equal(validatePayload(withItems([btn('a'), btn('b'), btn('c'), btn('d')])).ok, false);
  assert.equal(validatePayload(withItems([btn('a'), btn('a')])).ok, false);
  assert.equal(validatePayload(withItems([btn('Bad Id')])).ok, false);
  assert.equal(validatePayload(withItems([btn('a', { label: 'x'.repeat(29) })])).ok, false);
  assert.equal(validatePayload(withItems([btn('a', { style: 'neon' })])).ok, false);
  assert.equal(validatePayload(withItems([btn('a', { retires: 'yes' })])).ok, false);
  assert.equal(validatePayload(withItems([btn('a', { action: { type: 'run', cmd: 'rm' } })])).ok, false);
  assert.equal(validatePayload(withItems([btn('a', { action: undefined })])).ok, false);
  const r = validatePayload(withItems([btn('a', { retires: true, junk: 1 }), btn('b', { action: { type: 'open_app', target: 'settings:ai-providers', junk: 1 } })]));
  assert.equal(r.ok, true);
  assert.deepEqual(r.payload.message.blocks.at(-1).items[0], { id: 'a', label: 'Go', style: 'primary', retires: true, action: { type: 'open_app', target: 'update' } });
  assert.equal(r.payload.message.blocks.at(-1).items[1].retires, false);
});
test('button ids are unique across every buttons block', () => {
  const p = samplePayload();
  p.message.blocks.push({ type: 'buttons', items: [{ id: 'plans', label: 'Again', style: 'plain', action: { type: 'open_app', target: 'plans' } }] });
  assert.equal(validatePayload(p).ok, false);
});
test('every real settings tab is an allowed open_app target; others are not', () => {
  for (const id of SETTINGS_TAB_IDS) {
    const p = samplePayload(); buttons(p).items[0].action = { type: 'open_app', target: `settings:${id}` };
    assert.equal(validatePayload(p).ok, true, id);
  }
  for (const target of ['settings:', 'settings', 'Plans', 'billing', 'file:///x']) {
    const p = samplePayload(); buttons(p).items[0].action = { type: 'open_app', target };
    assert.equal(validatePayload(p).ok, false, target);
  }
});
test('open_url: https only, parseable, 500 chars max, no embedded credentials', () => {
  const urlCase = (url) => { const p = samplePayload(); buttons(p).items[0].action = { type: 'open_url', url }; return validatePayload(p).ok; };
  assert.equal(urlCase('https://heynatively.com/a?b=c'), true);
  assert.equal(urlCase('javascript:alert(1)'), false);
  assert.equal(urlCase('file:///etc/passwd'), false);
  assert.equal(urlCase('https://'), false);
  assert.equal(urlCase('https://user:pw@example.test/'), false);
  assert.equal(urlCase('https://example.test/' + 'a'.repeat(500)), false);
  assert.equal(urlCase(42), false);
});
test('errors name the path of the offending field', () => {
  const p = samplePayload(); p.message.blocks[1].text = 'x'.repeat(81);
  assert.equal(validatePayload(p).error, 'invalid:message.blocks[1].text');
});
test('URLs must already be in canonical form (open_url and images[].url)', () => {
  const bad = [
    ' https://x.test/',
    'https://x.test/ ',
    'https://x.test/\n',
    'https://x.test/\nfoo',
    'https://x.\ttest/',
    'https:\\\\x.test/',
    'https:/x.test',
    'https://X.test/',
    'https://x.test:443/',
  ];
  for (const url of bad) {
    const a = samplePayload(); buttons(a).items[0].action = { type: 'open_url', url };
    assert.equal(validatePayload(a).ok, false, `open_url ${JSON.stringify(url)}`);
    const b = samplePayload(); b.images[0].url = url;
    assert.equal(validatePayload(b).ok, false, `image ${JSON.stringify(url)}`);
  }
  const a = samplePayload(); buttons(a).items[0].action = { type: 'open_url', url: 'https://x.test/' };
  assert.equal(validatePayload(a).payload.message.blocks.at(-1).items[0].action.url, 'https://x.test/');
});

test('item 18: side_panel color_dark is optional, validated like color, and dropped when absent', () => {
  const c = samplePayload(); c.message.side_panel = { kind: 'color', color: '#112233', color_dark: 'rgba(10,20,30,0.9)' };
  assert.deepEqual(validatePayload(c).payload.message.side_panel, { kind: 'color', color: '#112233', color_dark: 'rgba(10,20,30,0.9)' });
  for (const bad of ['navy', '', 12, null]) {
    const p = samplePayload(); p.message.side_panel = { kind: 'color', color: '#112233', color_dark: bad };
    assert.deepEqual(validatePayload(p), { ok: false, error: 'invalid:message.side_panel.color_dark' }, String(bad));
  }
  const one = samplePayload(); one.message.side_panel = { kind: 'color', color: '#112233' };
  assert.equal('color_dark' in validatePayload(one).payload.message.side_panel, false);
  // an image panel takes no colours
  const img = samplePayload(); img.message.side_panel = { kind: 'image', image_id: img.images[0].id, color_dark: '#000000' };
  assert.deepEqual(validatePayload(img).payload.message.side_panel, { kind: 'image', image_id: img.images[0].id });
});

test('item 20: style values are read only from the style object itself, never from a prototype', () => {
  // a prototype carrying style fields (a polluted Object.prototype, or a crafted object)
  const p = samplePayload();
  p.message.style = Object.create({ align: 'center', spacing: 'roomy', light: { background: '#000000' }, dark: { text: '#FF0000' } });
  const out = validatePayload(p).payload.message.style;
  assert.equal(out.align, DEFAULT_STYLE.align);
  assert.equal(out.spacing, DEFAULT_STYLE.spacing);
  assert.equal(out.light.background, DEFAULT_STYLE.light.background);
  assert.equal(out.dark.text, DEFAULT_STYLE.dark.text);
  // "__proto__" as a JSON key is an own property named __proto__, not a prototype: ignored
  const q = JSON.parse(JSON.stringify(samplePayload()));
  q.message.style = JSON.parse('{"__proto__": {"align": "center", "light": {"background": "#000000"}}}');
  const out2 = validatePayload(q).payload.message.style;
  assert.equal(out2.align, DEFAULT_STYLE.align);
  assert.equal(out2.light.background, DEFAULT_STYLE.light.background);
  assert.equal(Object.getPrototypeOf(out2), Object.prototype);
  // Object.prototype itself polluted for the length of the check
  Object.prototype.align = 'center';
  Object.prototype.spacing = 'roomy';
  try {
    const r = samplePayload(); delete r.message.style.align; delete r.message.style.spacing;
    const out3 = validatePayload(r).payload.message.style;
    assert.equal(out3.align, DEFAULT_STYLE.align);
    assert.equal(out3.spacing, DEFAULT_STYLE.spacing);
  } finally {
    delete Object.prototype.align;
    delete Object.prototype.spacing;
  }
});
