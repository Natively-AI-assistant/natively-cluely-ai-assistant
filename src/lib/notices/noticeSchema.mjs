// src/lib/notices/noticeSchema.mjs
//
// The security boundary for server notices: what a signed message may contain.
// validatePayload() takes the parsed, already signature-checked payload and
// returns a NEW normalized object holding only known fields (defaults filled),
// or `{ ok:false, error }`. Nothing the renderer receives is unvalidated.
//
// Rules: an unknown block `type` rejects the whole message; unknown extra
// fields are dropped; an invalid *style* value falls back to DEFAULT_STYLE;
// any other invalid field is an error naming its path. No I/O, no platform
// branches.

export const RENDERER_SCHEMA_VERSION = 1;

// Copy of SETTINGS_NAV_ORDER in src/components/SettingsOverlay.tsx (a test
// keeps the two equal).
export const SETTINGS_TAB_IDS = Object.freeze([
  'general', 'plans', 'ai-providers', 'retrieval', 'audio', 'overlay', 'calendar',
  'keybinds', 'phone-mirror', 'connections', 'intelligence', 'help', 'about',
]);

export const DEFAULT_STYLE = Object.freeze({
  light: Object.freeze({
    background: '#F7F8FC', text: '#0B1020', muted: 'rgba(11,16,32,0.68)', accent: '#6B5BD6',
  }),
  dark: Object.freeze({
    background: '#1C1C1E', text: '#F2F2F4', muted: 'rgba(255,255,255,0.66)', accent: '#A99BFF',
  }),
  align: 'left',
  spacing: 'normal',
});

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 90 * DAY_MS;
const MAX_URL_LENGTH = 500;
const PALETTE_KEYS = ['background', 'text', 'muted', 'accent'];
const ID_RE = /^[a-z0-9_]{1,24}$/;
const CAMPAIGN_RE = /^[a-z0-9-]{8,64}$/;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const HEX_COLOR_RE = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGBA_RE = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+)\s*\)$/;

class Invalid extends Error {}
const fail = (path) => { throw new Invalid(`invalid:${path}`); };

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);

function str(v, path, max, { min = 1 } = {}) {
  if (typeof v !== 'string' || v.length < min || v.length > max) fail(path);
  return v;
}
function optStr(o, k, path, max) {
  const v = own(o, k);
  return v === undefined ? undefined : str(v, `${path}.${k}`, max);
}
function int(v, path, lo, hi) {
  if (!Number.isInteger(v) || v < lo || v > hi) fail(path);
  return v;
}
function oneOf(v, path, allowed) {
  if (!allowed.includes(v)) fail(path);
  return v;
}
function iso(v, path) {
  if (typeof v !== 'string' || !ISO_RE.test(v) || Number.isNaN(Date.parse(v))) fail(path);
  return v;
}
function isColor(v) {
  if (typeof v !== 'string') return false;
  if (HEX_COLOR_RE.test(v)) return true;
  const m = RGBA_RE.exec(v);
  return !!m && Number(m[1]) <= 255 && Number(m[2]) <= 255 && Number(m[3]) <= 255 && Number(m[4]) <= 1;
}
function httpsUrl(v, path) {
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_URL_LENGTH) fail(path);
  let u;
  try { u = new URL(v); } catch { fail(path); }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) fail(path);
  // Strict: the canonical form must equal the input. The WHATWG parser silently
  // rewrites stray whitespace, newlines, backslashes and "https:/x", and a
  // consumer must never see a string other than the one validated here.
  if (u.href !== v) fail(path);
  return v;
}

function normalizeStyle(raw) {
  const style = isObject(raw) ? raw : {};
  const out = { light: {}, dark: {}, align: DEFAULT_STYLE.align, spacing: DEFAULT_STYLE.spacing };
  for (const mode of ['light', 'dark']) {
    // own() throughout: nothing inherited (a polluted prototype) is read
    const given = isObject(own(style, mode)) ? own(style, mode) : {};
    for (const k of PALETTE_KEYS) {
      const v = own(given, k);
      out[mode][k] = isColor(v) ? v : DEFAULT_STYLE[mode][k];
    }
  }
  const align = own(style, 'align');
  const spacing = own(style, 'spacing');
  if (align === 'left' || align === 'center') out.align = align;
  if (['compact', 'normal', 'roomy'].includes(spacing)) out.spacing = spacing;
  return out;
}

function normalizeImages(raw) {
  if (!Array.isArray(raw) || raw.length > 4) fail('images');
  const seen = new Set();
  return raw.map((img, i) => {
    const p = `images[${i}]`;
    if (!isObject(img)) fail(p);
    const id = own(img, 'id');
    if (typeof id !== 'string' || !ID_RE.test(id) || seen.has(id)) fail(`${p}.id`);
    seen.add(id);
    const sha = own(img, 'sha256');
    if (typeof sha !== 'string' || !SHA256_RE.test(sha)) fail(`${p}.sha256`);
    return { id, url: httpsUrl(own(img, 'url'), `${p}.url`), sha256: sha.toLowerCase() };
  });
}

function normalizeAction(raw, path) {
  if (!isObject(raw)) fail(path);
  const type = own(raw, 'type');
  if (type === 'open_url') return { type, url: httpsUrl(own(raw, 'url'), `${path}.url`) };
  if (type === 'open_app') {
    const t = own(raw, 'target');
    const ok = t === 'plans' || t === 'update'
      || (typeof t === 'string' && t.startsWith('settings:') && SETTINGS_TAB_IDS.includes(t.slice(9)));
    if (!ok) fail(`${path}.target`);
    return { type, target: t };
  }
  return fail(`${path}.type`);
}

function normalizeButtons(raw, path, buttonIds) {
  const items = own(raw, 'items');
  if (!Array.isArray(items) || items.length < 1 || items.length > 3) fail(`${path}.items`);
  return {
    type: 'buttons',
    items: items.map((b, i) => {
      const bp = `${path}.items[${i}]`;
      if (!isObject(b)) fail(bp);
      const id = own(b, 'id');
      if (typeof id !== 'string' || !ID_RE.test(id) || buttonIds.has(id)) fail(`${bp}.id`);
      buttonIds.add(id);
      const retires = own(b, 'retires');
      if (retires !== undefined && typeof retires !== 'boolean') fail(`${bp}.retires`);
      return {
        id,
        label: str(own(b, 'label'), `${bp}.label`, 28),
        style: oneOf(own(b, 'style'), `${bp}.style`, ['primary', 'secondary', 'plain']),
        retires: retires === true,
        action: normalizeAction(own(b, 'action'), `${bp}.action`),
      };
    }),
  };
}

function normalizeBlock(b, path, ctx) {
  if (!isObject(b)) fail(path);
  const type = own(b, 'type');
  if (typeof type !== 'string') fail(`${path}.type`);
  const omitUndefined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  switch (type) {
    case 'eyebrow':
      return { type, text: str(own(b, 'text'), `${path}.text`, 40) };
    case 'heading': {
      const size = own(b, 'size');
      return omitUndefined({
        type,
        text: str(own(b, 'text'), `${path}.text`, 80),
        size: size === undefined ? undefined : oneOf(size, `${path}.size`, ['md', 'lg', 'xl']),
      });
    }
    case 'text':
      return { type, text: str(own(b, 'text'), `${path}.text`, 400) };
    case 'list': {
      const items = own(b, 'items');
      if (!Array.isArray(items) || items.length < 1 || items.length > 6) fail(`${path}.items`);
      return { type, items: items.map((s, i) => str(s, `${path}.items[${i}]`, 80)) };
    }
    case 'price':
      return omitUndefined({
        type,
        amount: str(own(b, 'amount'), `${path}.amount`, 12),
        was: optStr(b, 'was', path, 12),
        period: optStr(b, 'period', path, 16),
      });
    case 'countdown': {
      const to = own(b, 'to');
      return omitUndefined({
        type,
        to: to === undefined ? ctx.endsAt : iso(to, `${path}.to`),
        label: optStr(b, 'label', path, 24),
      });
    }
    case 'divider':
      return { type };
    case 'spacer':
      return { type, size: oneOf(own(b, 'size'), `${path}.size`, ['sm', 'md', 'lg']) };
    case 'image': {
      const imageId = own(b, 'image_id');
      if (typeof imageId !== 'string' || !ctx.imageIds.has(imageId)) fail(`${path}.image_id`);
      const height = own(b, 'height');
      const alt = own(b, 'alt');
      if (typeof alt !== 'string' || alt.length > 120) fail(`${path}.alt`); // empty alt = decorative
      return omitUndefined({
        type,
        image_id: imageId,
        alt,
        height: height === undefined ? undefined : oneOf(height, `${path}.height`, ['sm', 'md', 'lg']),
      });
    }
    case 'buttons':
      return normalizeButtons(b, path, ctx.buttonIds);
    default:
      throw new Invalid(`unknown_block:${type.slice(0, 40)}`);
  }
}

function normalizeSidePanel(raw, imageIds) {
  if (raw === undefined) return undefined;
  const path = 'message.side_panel';
  if (!isObject(raw)) fail(path);
  const kind = own(raw, 'kind');
  if (kind === 'image') {
    const id = own(raw, 'image_id');
    if (typeof id !== 'string' || !imageIds.has(id)) fail(`${path}.image_id`);
    return { kind, image_id: id };
  }
  if (kind === 'color') {
    // `color` for the light theme (and the dark one when `color_dark` is absent)
    const color = own(raw, 'color');
    if (!isColor(color)) fail(`${path}.color`);
    const colorDark = own(raw, 'color_dark');
    if (colorDark === undefined) return { kind, color };
    if (!isColor(colorDark)) fail(`${path}.color_dark`);
    return { kind, color, color_dark: colorDark };
  }
  return fail(`${path}.kind`);
}

function normalizeMessage(raw, ctx) {
  if (!isObject(raw)) fail('message');
  const blocksIn = own(raw, 'blocks');
  if (!Array.isArray(blocksIn) || blocksIn.length < 1 || blocksIn.length > 12) fail('message.blocks');
  const blocks = blocksIn.map((b, i) => normalizeBlock(b, `message.blocks[${i}]`, ctx));
  if (!blocks.some((b) => b.type === 'heading' || b.type === 'text')) fail('message.blocks');
  const sidePanel = normalizeSidePanel(own(raw, 'side_panel'), ctx.imageIds);
  const message = { style: normalizeStyle(own(raw, 'style')) };
  if (sidePanel) message.side_panel = sidePanel;
  message.blocks = blocks;
  return message;
}

function normalize(payload, maxSchema) {
  if (!isObject(payload)) fail('payload');
  const version = own(payload, 'schema_version');
  if (!Number.isInteger(version) || version < 1) fail('schema_version');
  if (version > maxSchema) throw new Invalid('schema_too_new');

  const campaignId = own(payload, 'campaign_id');
  if (typeof campaignId !== 'string' || !CAMPAIGN_RE.test(campaignId)) fail('campaign_id');
  const issuedAt = iso(own(payload, 'issued_at'), 'issued_at');
  const startsAt = iso(own(payload, 'starts_at'), 'starts_at');
  const endsAt = iso(own(payload, 'ends_at'), 'ends_at');
  const window = Date.parse(endsAt) - Date.parse(startsAt);
  if (window <= 0 || window > MAX_WINDOW_MS) fail('ends_at');
  if (own(payload, 'trigger') !== 'launcher_shown') fail('trigger');

  const opt = (k, def, lo, hi) => (own(payload, k) === undefined ? def : int(own(payload, k), k, lo, hi));
  const out = {
    campaign_id: campaignId,
    schema_version: version,
    issued_at: issuedAt,
    starts_at: startsAt,
    ends_at: endsAt,
    trigger: 'launcher_shown',
    priority: opt('priority', 50, 0, 100),
    max_shows: opt('max_shows', 1, 1, 10),
    gap_hours: opt('gap_hours', 24, 1, 720),
  };

  const testIds = own(payload, 'test_install_ids');
  if (testIds !== undefined) {
    if (!Array.isArray(testIds) || testIds.length < 1 || testIds.length > 10) fail('test_install_ids');
    out.test_install_ids = testIds.map((s, i) => str(s, `test_install_ids[${i}]`, 100));
  }

  out.images = normalizeImages(own(payload, 'images'));
  const ctx = { imageIds: new Set(out.images.map((i) => i.id)), buttonIds: new Set(), endsAt };
  out.message = normalizeMessage(own(payload, 'message'), ctx);
  return out;
}

/**
 * @param {unknown} payload parsed, signature-verified JSON
 * @param {{ maxSchema?: number }} [opts]
 * @returns {{ ok: true, payload: object } | { ok: false, error: string }}
 */
export function validatePayload(payload, opts = {}) {
  const maxSchema = Number.isInteger(opts.maxSchema) ? opts.maxSchema : RENDERER_SCHEMA_VERSION;
  try {
    return { ok: true, payload: normalize(payload, maxSchema) };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, error: e.message };
    throw e;
  }
}
