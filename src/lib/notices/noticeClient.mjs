// The app-side brain of server notices: when to ask the server, which signed
// campaigns to hold, which pictures to keep, which notice may show now, the
// per-device limits, and the events to report.
//
// Pure JS with injected deps (clock, network, storage, hashing, signature
// check), so it is testable without Electron and carries no platform branches.
// The Electron wiring (Task 11) supplies the deps. Never throws to its caller.
import { openEnvelope } from './noticeEnvelope.mjs';
import { RENDERER_SCHEMA_VERSION } from './noticeSchema.mjs';

const HOUR_MS = 3_600_000;
export const CHECK_MIN_S = 3600;
export const CHECK_MAX_S = 604800;
export const DEFAULT_CHECK_S = 86400;
export const ERROR_RETRY_MS = HOUR_MS;
export const SERVER_VERSION_FORCE_MS = 10 * 60_000;
export const DEFAULT_GLOBAL_GAP_HOURS = 24;
export const OUTBOX_MAX = 500;
export const EVENT_BATCH_MAX = 50;
// Same cap as the admin upload route; a larger picture is treated as missing.
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const HISTORY_MARGIN_MS = 24 * HOUR_MS;
// A shown or retired campaign's history is kept this long after it was last
// listed in an answer (or last recorded), whatever its end date said: a
// campaign window is at most 90 days, so an end date extended after the old
// one passed still finds the history and the campaign does not show again.
export const DEAD_HISTORY_KEEP_MS = 90 * 24 * HOUR_MS;
// Bound on history entries; past it the entries touched longest ago go first.
export const HISTORY_MAX = 1000;
// Versions handed to the renderer, remembered so a showing is counted against
// the version that was drawn (record), not one that arrived meanwhile.
const SERVED_MAX = 32;

const EVENTS = Object.freeze(['received', 'shown', 'clicked', 'closed', 'retired', 'render_failed', 'signature_failed']);
const RECORDABLE = Object.freeze(['shown', 'clicked', 'closed', 'render_failed']);
// openEnvelope errors raised before (or by) the signature check.
const PRE_VERIFY_ERRORS = Object.freeze(['shape', 'unknown_key', 'revoked_key', 'bad_signature', 'internal']);
const CAMPAIGN_RE = /^[a-z0-9-]{8,64}$/;
// A history entry is kept per campaign id, and per signed version for a test
// (`<campaign id>#t:<first 16 signature characters>`), see historyKeyFor.
const HISTORY_KEY_RE = /^[a-z0-9-]{8,64}(#t:[A-Za-z0-9_-]{16})?$/;
const BUTTON_RE = /^[a-z0-9_]{1,24}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const timeOrNull = (v) => (finite(v) ? v : null);
const clampCheckS = (s) => Math.min(CHECK_MAX_S, Math.max(CHECK_MIN_S, s));

function freshState() {
  return {
    etag: null,
    nextCheckAt: null,
    intervalMs: DEFAULT_CHECK_S * 1000,
    lastForcedAt: null,
    serverVersion: null,
    globalGapMs: DEFAULT_GLOBAL_GAP_HOURS * HOUR_MS,
    revokedKeyIds: [],
    held: {},
    images: {},
    history: {},
    lastServerNoticeAt: null,
    outbox: [],
  };
}

// ---------- base64 without Buffer (renderer-safe globals) ----------

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}
function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function isEvent(e) {
  return isObject(e) && typeof e.campaign_id === 'string' && CAMPAIGN_RE.test(e.campaign_id)
    && EVENTS.includes(e.event) && typeof e.occurred_at === 'string'
    && (e.button_id === undefined || (typeof e.button_id === 'string' && BUTTON_RE.test(e.button_id)));
}

/** Campaign id read from an envelope that did not open, only if it looks like one. */
function unverifiedCampaignId(envelope) {
  try {
    if (!isObject(envelope) || typeof envelope.payload !== 'string') return null;
    const id = JSON.parse(envelope.payload)?.campaign_id;
    return typeof id === 'string' && CAMPAIGN_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** A test: a signed list of the installs that may show it. */
const isTest = (payload) => !!payload?.test_install_ids;

/**
 * Where a campaign's per-device limits (shows, gap, retirement) are kept.
 * A live campaign: its campaign id. A test: its campaign id plus the start of
 * its signature, so each edited (re-signed) test version shows again, and the
 * live version of the same campaign (no test list, plain id) starts with a
 * clean history on the tester's device too.
 */
function historyKeyFor(payload, envelope) {
  const id = payload.campaign_id;
  if (!isTest(payload)) return id;
  const sig = typeof envelope?.sig === 'string' ? envelope.sig : '';
  return `${id}#t:${sig.slice(0, 16)}`;
}
const campaignOfKey = (key) => key.split('#')[0];

/** Changes with every signed version of a campaign (the start of its signature). */
const versionOf = (envelope) => (typeof envelope?.sig === 'string' ? envelope.sig.slice(0, 16) : '');

function buttonsOf(payload) {
  const out = [];
  for (const block of payload?.message?.blocks ?? []) {
    if (block.type === 'buttons') out.push(...block.items);
  }
  return out;
}

/**
 * @param {import('./noticeClient.d.mts').NoticeClientDeps} deps
 * @returns {import('./noticeClient.d.mts').NoticeClient}
 */
export function createNoticeClient(deps) {
  const now = () => {
    try {
      const t = deps.now();
      return finite(t) ? t : Date.now();
    } catch {
      return Date.now();
    }
  };
  const safe = (fn, fallback) => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };
  const telemetryOn = () => safe(() => deps.telemetryOn() === true, false);
  const installId = () => safe(() => {
    const id = deps.installId();
    return typeof id === 'string' && id.length > 0 ? id : null;
  }, null);
  const hashOf = (bytes) => safe(() => String(deps.sha256Hex(bytes)).toLowerCase(), '');

  /** sha256 → verified bytes (in memory; state.images holds the base64 copy). */
  const imageBytes = new Map();
  let state = loadState();
  let inflight = null;
  let followUp = null;
  let flushing = null;
  let flushAgain = false;
  // when a check last got an answer (200 or 304) in this run; see noteServerVersion
  let lastAnsweredAt = null;
  /** `${campaign id}|${version}` → what current() handed out: { hk, test, payload } */
  const served = new Map();
  // pictures no held campaign refers to (left by an older run) are not kept
  if (dropUnreferencedImages()) save();

  function save() {
    try {
      deps.save(state);
    } catch {
      // storage failures must never break showing or checking
    }
  }
  function notifyChange() {
    try {
      deps.onChange();
    } catch {
      // ignore
    }
  }

  function openCtx() {
    return { keys: deps.keys, revokedKeyIds: state.revokedKeyIds, verify: deps.verify, maxSchema: RENDERER_SCHEMA_VERSION, imageBase: deps.imageBase };
  }

  function testAllowed(payload) {
    if (!payload.test_install_ids) return true;
    const id = installId();
    return id !== null && payload.test_install_ids.includes(id);
  }

  function historyOf(id) {
    return state.history[id] ?? { shows: 0, lastShownAt: null, retired: false, received: false };
  }
  function isDead(payload, envelope) {
    const h = historyOf(historyKeyFor(payload, envelope));
    return h.retired || h.shows >= payload.max_shows;
  }
  /** Whether any signed test version of this campaign already queued 'received'. */
  function testReceived(campaignId) {
    const prefix = `${campaignId}#t:`;
    return Object.entries(state.history).some(([k, h]) => k.startsWith(prefix) && h.received);
  }
  function hasAllImages(payload) {
    return payload.images.every((img) => imageBytes.has(img.sha256));
  }

  function loadState() {
    const s = freshState();
    let raw = null;
    try {
      raw = deps.load();
    } catch {
      raw = null;
    }
    if (!isObject(raw)) return s;
    try {
      if (typeof raw.etag === 'string') s.etag = raw.etag;
      s.nextCheckAt = timeOrNull(raw.nextCheckAt);
      if (finite(raw.intervalMs)) s.intervalMs = clampCheckS(raw.intervalMs / 1000) * 1000;
      s.lastForcedAt = timeOrNull(raw.lastForcedAt);
      if (typeof raw.serverVersion === 'string') s.serverVersion = raw.serverVersion;
      if (finite(raw.globalGapMs) && raw.globalGapMs >= 0) s.globalGapMs = raw.globalGapMs;
      if (Array.isArray(raw.revokedKeyIds)) s.revokedKeyIds = [...new Set(raw.revokedKeyIds.filter((k) => typeof k === 'string'))];
      s.lastServerNoticeAt = timeOrNull(raw.lastServerNoticeAt);
      if (isObject(raw.history)) {
        for (const [id, h] of Object.entries(raw.history)) {
          if (!HISTORY_KEY_RE.test(id) || !isObject(h)) continue;
          s.history[id] = {
            shows: Number.isInteger(h.shows) && h.shows >= 0 ? h.shows : 0,
            lastShownAt: timeOrNull(h.lastShownAt),
            retired: h.retired === true,
            received: h.received === true,
          };
          if (finite(h.endsAt)) s.history[id].endsAt = h.endsAt;
          if (finite(h.touchedAt)) s.history[id].touchedAt = h.touchedAt;
        }
      }
      if (Array.isArray(raw.outbox)) s.outbox = raw.outbox.filter(isEvent).slice(-OUTBOX_MAX).map((e) => ({ ...e }));
      if (isObject(raw.images)) {
        for (const [hash, b64] of Object.entries(raw.images)) {
          if (!SHA_RE.test(hash) || typeof b64 !== 'string') continue;
          let bytes;
          try {
            bytes = fromBase64(b64);
          } catch {
            continue;
          }
          if (hashOf(bytes) !== hash) continue; // corrupt or edited: download again
          imageBytes.set(hash, bytes);
          s.images[hash] = b64;
        }
      }
      // Held campaigns are opened again: a stored message is trusted only if
      // it still verifies with the keys and revocations of this run.
      if (isObject(raw.held)) {
        const ctx = { keys: deps.keys, revokedKeyIds: s.revokedKeyIds, verify: deps.verify, maxSchema: RENDERER_SCHEMA_VERSION, imageBase: deps.imageBase };
        for (const [id, entry] of Object.entries(raw.held)) {
          if (!isObject(entry)) continue;
          const r = openEnvelope(entry.envelope, ctx);
          if (!r.ok || r.payload.campaign_id !== id) continue;
          s.held[id] = { envelope: entry.envelope, payload: r.payload, keyId: r.keyId, receivedAt: finite(entry.receivedAt) ? entry.receivedAt : null };
        }
      }
    } catch {
      imageBytes.clear();
      return freshState();
    }
    // test campaigns follow the current install id
    for (const [id, h] of Object.entries(s.held)) {
      if (h.payload.test_install_ids) {
        const iid = safe(() => deps.installId(), null);
        if (typeof iid !== 'string' || !h.payload.test_install_ids.includes(iid)) delete s.held[id];
      }
    }
    // a held campaign without its pictures needs a full answer to get them again
    if (Object.values(s.held).some((h) => !h.payload.images.every((img) => imageBytes.has(img.sha256)))) s.etag = null;
    return s;
  }

  function dropUnreferencedImages() {
    const used = new Set();
    for (const h of Object.values(state.held)) for (const img of h.payload.images) used.add(img.sha256);
    let changed = false;
    for (const hash of Object.keys(state.images)) {
      if (!used.has(hash)) {
        delete state.images[hash];
        imageBytes.delete(hash);
        changed = true;
      }
    }
    for (const hash of [...imageBytes.keys()]) if (!used.has(hash)) imageBytes.delete(hash);
    return changed;
  }

  /** Deletes campaigns whose ends_at has passed. Returns true when the held set changed. */
  function pruneEnded(t) {
    // History outlives its campaign by a day (late records, clock wobble).
    // A shown or retired one is kept DEAD_HISTORY_KEEP_MS after it was last
    // touched (listed in an answer, or recorded), so an end date extended
    // later still finds it. Entries without endsAt are kept (bounded below).
    let historyChanged = false;
    for (const [id, h] of Object.entries(state.history)) {
      if (!finite(h.endsAt) || state.held[campaignOfKey(id)]) continue;
      let until = h.endsAt + HISTORY_MARGIN_MS;
      if ((h.shows > 0 || h.retired) && finite(h.touchedAt)) until = Math.max(until, h.touchedAt + DEAD_HISTORY_KEEP_MS);
      if (t >= until) {
        delete state.history[id];
        historyChanged = true;
      }
    }
    const keys = Object.keys(state.history);
    if (keys.length > HISTORY_MAX) {
      const age = (k) => {
        const h = state.history[k];
        return Math.max(finite(h.touchedAt) ? h.touchedAt : -Infinity, finite(h.endsAt) ? h.endsAt : -Infinity, finite(h.lastShownAt) ? h.lastShownAt : -Infinity);
      };
      const removable = keys.filter((k) => !state.held[campaignOfKey(k)]).sort((a, b) => age(a) - age(b));
      for (const k of removable.slice(0, keys.length - HISTORY_MAX)) delete state.history[k];
      historyChanged = true;
    }
    if (historyChanged) save();
    let changed = false;
    for (const [id, h] of Object.entries(state.held)) {
      if (t >= Date.parse(h.payload.ends_at)) {
        delete state.held[id];
        changed = true;
      }
    }
    if (changed) {
      dropUnreferencedImages();
      // the next answer must be a full one, so a wrong clock cannot lose a
      // campaign behind a 304
      state.etag = null;
      save();
    }
    return changed;
  }

  function queue(campaignId, event, buttonId) {
    if (!telemetryOn()) return;
    const e = { campaign_id: campaignId, event, occurred_at: new Date(now()).toISOString() };
    if (buttonId) e.button_id = buttonId;
    state.outbox.push(e);
    if (state.outbox.length > OUTBOX_MAX) state.outbox.splice(0, state.outbox.length - OUTBOX_MAX);
  }

  function heldFingerprint() {
    return Object.keys(state.held).sort().map((id) => `${id}:${state.held[id].envelope.sig}`).join('|');
  }

  // ---------- network answers ----------

  async function fetchImageChecked(img, failed) {
    if (imageBytes.has(img.sha256)) return true;
    if (failed.has(img.sha256)) return false;
    let bytes = null;
    try {
      bytes = await deps.fetchImage(img.url);
    } catch {
      bytes = null;
    }
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES || hashOf(bytes) !== img.sha256) {
      failed.add(img.sha256);
      return false;
    }
    const copy = new Uint8Array(bytes);
    imageBytes.set(img.sha256, copy);
    state.images[img.sha256] = toBase64(copy);
    return true;
  }

  async function apply200(res) {
    let body = res.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        return false;
      }
    }
    if (!isObject(body) || !Array.isArray(body.campaigns)) return false;

    const t = now();
    const opened = [];
    for (const envelope of body.campaigns) {
      const r = openEnvelope(envelope, openCtx());
      if (Array.isArray(r.revokes)) {
        for (const k of r.revokes) if (typeof k === 'string' && !state.revokedKeyIds.includes(k)) state.revokedKeyIds.push(k);
      }
      if (!r.ok) {
        const id = unverifiedCampaignId(envelope);
        // a failure after the signature verified (revokes is set) is never a signature failure
        const preVerify = !Array.isArray(r.revokes) && PRE_VERIFY_ERRORS.includes(r.error);
        if (id) queue(id, preVerify ? 'signature_failed' : 'render_failed');
        continue;
      }
      opened.push({ envelope, payload: r.payload, keyId: r.keyId });
    }

    const prev = state.held;
    const next = {};
    const failed = new Set();
    let imagesMissing = false;
    // a campaign skipped as ended by this device's clock: if the clock is
    // ahead, the next answer must be a full one so it can come back
    let skippedAsEnded = false;
    for (const o of opened) {
      const id = o.payload.campaign_id;
      // signed by a key that a later message in this answer revoked
      if (state.revokedKeyIds.includes(o.keyId)) {
        queue(id, 'signature_failed');
        continue;
      }
      if (next[id]) continue; // one message per campaign id: the first wins
      if (!testAllowed(o.payload)) continue;
      const hk = historyKeyFor(o.payload, o.envelope);
      const endsAt = Date.parse(o.payload.ends_at);
      // The end date of every campaign this answer lists is kept, a dead
      // (shown out or retired) one included: otherwise extending a finished
      // campaign would let its history be pruned at the old end date, and the
      // campaign would show again.
      if (state.history[hk]) state.history[hk] = { ...state.history[hk], endsAt, touchedAt: t };
      if (t >= endsAt) {
        skippedAsEnded = true;
        continue;
      }
      if (isDead(o.payload, o.envelope)) continue;
      let all = true;
      for (const img of o.payload.images) {
        if (!(await fetchImageChecked(img, failed))) all = false;
      }
      if (!all) {
        imagesMissing = true;
        continue;
      }
      next[id] = { envelope: o.envelope, payload: o.payload, keyId: o.keyId, receivedAt: prev[id]?.receivedAt ?? t };
      const h = historyOf(hk);
      // 'received' once per campaign on this device: each edited test version
      // has its own history (limits) but shares one 'received' (the live
      // version, a different phase of the campaign, reports its own)
      const alreadyReceived = h.received || (isTest(o.payload) && testReceived(id));
      // endsAt lets the entry be pruned once the campaign is over for good
      state.history[hk] = { ...h, received: true, endsAt, touchedAt: t };
      if (!alreadyReceived) queue(id, 'received');
    }
    state.held = next;
    dropUnreferencedImages();

    const t2 = now();
    const s = typeof body.next_check_after_s === 'number' && Number.isFinite(body.next_check_after_s)
      ? clampCheckS(body.next_check_after_s)
      : DEFAULT_CHECK_S;
    state.intervalMs = s * 1000;
    // a campaign left out for a missing picture is tried again within an hour
    state.nextCheckAt = t2 + (imagesMissing ? Math.min(state.intervalMs, ERROR_RETRY_MS) : state.intervalMs);
    applyGlobalGap(body.global_gap_hours);
    // a campaign left out (missing picture, or ended by a clock that may be
    // ahead) is fetched again next time: no etag, so the server cannot answer 304
    const keepEtag = !imagesMissing && !skippedAsEnded && typeof res.etag === 'string' && res.etag.length > 0;
    state.etag = keepEtag ? res.etag : null;
    return true;
  }

  function applyGlobalGap(hours) {
    if (typeof hours === 'number' && Number.isFinite(hours) && hours >= 0 && hours <= 720) {
      state.globalGapMs = hours * HOUR_MS;
    }
  }

  async function runCheck() {
    let res;
    try {
      res = await deps.request({ etag: state.etag });
    } catch {
      res = { status: 'error' };
    }
    const before = heldFingerprint();
    let handled = false;
    try {
      if (isObject(res) && res.status === 200) {
        handled = await apply200(res);
      } else if (isObject(res) && res.status === 304) {
        const s = res.nextCheckAfterS;
        if (typeof s === 'number' && Number.isFinite(s)) state.intervalMs = clampCheckS(s) * 1000;
        state.nextCheckAt = now() + state.intervalMs;
        applyGlobalGap(res.globalGapHours);
        handled = true;
      }
    } catch {
      handled = false;
    }
    // error, garbage or anything unexpected: keep everything, try again in an hour
    if (!handled) state.nextCheckAt = now() + ERROR_RETRY_MS;
    else lastAnsweredAt = now();
    pruneEnded(now());
    save();
    if (heldFingerprint() !== before) notifyChange();
    void flush();
  }

  function forceAllowed(reason, t) {
    if (reason !== 'server_version') return true;
    const last = state.lastForcedAt;
    // a lastForcedAt in the future (clock moved back) counts as passed
    return last === null || last > t || t >= last + SERVER_VERSION_FORCE_MS;
  }

  function checkIfDue(reason, opts = {}) {
    const t = now();
    let force = isObject(opts) && opts.force === true;
    if (force && !forceAllowed(reason, t)) force = false;
    if (force && reason === 'server_version') {
      state.lastForcedAt = t;
      save();
    }
    if (inflight) {
      if (!force) return inflight;
      // a forced check (new identity, new server version) must see the new
      // state, so it runs once more after the current one
      if (!followUp) {
        followUp = inflight.then(() => {
          followUp = null;
          return startCheck();
        });
      }
      return followUp;
    }
    if (pruneEnded(t)) notifyChange();
    const next = state.nextCheckAt;
    // a nextCheckAt further away than the current interval means the clock moved back
    const due = force || next === null || t >= next || next > t + Math.max(state.intervalMs, ERROR_RETRY_MS);
    if (!due) {
      void flush();
      return Promise.resolve();
    }
    return startCheck();
  }

  function startCheck() {
    if (inflight) return inflight;
    inflight = runCheck()
      .catch(() => {})
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  function noteServerVersion(version) {
    if (typeof version !== 'string' || version.length === 0 || version.length > 200) return;
    if (version === state.serverVersion) return;
    // The first value this device ever sees, while a check runs or just after
    // one answered: that check has (or is getting) the current set, so the
    // value is only stored. Forcing would send a fresh install a second
    // request straight after its first.
    const t = now();
    const recentAnswer = lastAnsweredAt !== null && t >= lastAnsweredAt && t - lastAnsweredAt < SERVER_VERSION_FORCE_MS;
    if (state.serverVersion === null && (inflight || recentAnswer)) {
      state.serverVersion = version;
      save();
      return;
    }
    // stored only when the forced check is allowed, so a refused change is
    // picked up by a later header
    if (!forceAllowed('server_version', t)) return;
    state.serverVersion = version;
    save();
    void checkIfDue('server_version', { force: true });
  }

  // ---------- selection ----------

  function current(nowMs) {
    const t = finite(nowMs) ? nowMs : now();
    if (pruneEnded(t)) notifyChange();
    const gapPassed = (last, gapMs) => last === null || last > t || t >= last + gapMs;
    // A test (shown only on the tester's install) skips the gap between server
    // notices, and its showing does not start one (record), so a reviewed fix
    // shows at once and the live card is not held back by the test.
    const globalGapPassed = gapPassed(state.lastServerNoticeAt, state.globalGapMs);
    const candidates = Object.values(state.held)
      .filter(({ payload: p, envelope }) => {
        if (p.trigger !== 'launcher_shown') return false;
        // a held test is shown only while this install may still see it
        // (Usage statistics switched off since: no install id, no test)
        if (isTest(p) && !testAllowed(p)) return false;
        if (!isTest(p) && !globalGapPassed) return false;
        if (!(Date.parse(p.starts_at) <= t && t < Date.parse(p.ends_at))) return false;
        const h = historyOf(historyKeyFor(p, envelope));
        if (h.retired || h.shows >= p.max_shows) return false;
        return gapPassed(h.lastShownAt, p.gap_hours * HOUR_MS);
      })
      .sort((a, b) => b.payload.priority - a.payload.priority || Date.parse(a.payload.ends_at) - Date.parse(b.payload.ends_at));
    for (const { payload: p, envelope } of candidates) {
      if (!hasAllImages(p)) continue;
      const images = {};
      for (const img of p.images) images[img.id] = new Uint8Array(imageBytes.get(img.sha256));
      const version = versionOf(envelope);
      const key = `${p.campaign_id}|${version}`;
      served.delete(key);
      served.set(key, { hk: historyKeyFor(p, envelope), test: isTest(p), payload: p });
      while (served.size > SERVED_MAX) served.delete(served.keys().next().value);
      return { campaignId: p.campaign_id, version, payload: p, images };
    }
    return null;
  }

  // ---------- results ----------

  /**
   * The campaign version a record is for: the one the renderer drew (meta
   * version, remembered from current()), else the held one. null when this
   * device does not hold the campaign, or the drawn version is unknown.
   */
  function targetOf(campaignId, meta) {
    if (typeof campaignId !== 'string' || !CAMPAIGN_RE.test(campaignId)) return null;
    // only campaigns this device holds have limits to keep
    const held = state.held[campaignId];
    if (!held) return null;
    const v = isObject(meta) && typeof meta.version === 'string' && meta.version ? meta.version : null;
    if (v !== null && v !== versionOf(held.envelope)) return served.get(`${campaignId}|${v}`) ?? null;
    return { hk: historyKeyFor(held.payload, held.envelope), test: isTest(held.payload), payload: held.payload };
  }

  function isTestShowing(campaignId, meta) {
    try {
      return targetOf(campaignId, meta)?.test === true;
    } catch {
      return false;
    }
  }

  function record(campaignId, event, meta) {
    try {
      if (!RECORDABLE.includes(event)) return false;
      const target = targetOf(campaignId, meta);
      if (!target) return false;
      const t = now();
      const hk = target.hk;
      const h = { ...historyOf(hk), touchedAt: t };
      if (event === 'shown') {
        h.shows += 1;
        h.lastShownAt = t;
        // a test's showing starts no gap between server notices (see current)
        if (!target.test) state.lastServerNoticeAt = t;
        state.history[hk] = h;
        queue(campaignId, 'shown');
      } else if (event === 'clicked') {
        const raw = isObject(meta) ? meta.buttonId : undefined;
        const buttonId = typeof raw === 'string' && BUTTON_RE.test(raw) ? raw : undefined;
        queue(campaignId, 'clicked', buttonId);
        const button = buttonId ? buttonsOf(target.payload).find((b) => b.id === buttonId) : undefined;
        if (button?.retires && !h.retired) {
          h.retired = true;
          state.history[hk] = h;
          queue(campaignId, 'retired');
        }
      } else if (event === 'closed') {
        // The X, Escape and the backdrop carry no button; a `dismiss` button
        // ("Not now") names itself, and may retire the campaign like any button.
        const raw = isObject(meta) ? meta.buttonId : undefined;
        const buttonId = typeof raw === 'string' && BUTTON_RE.test(raw) ? raw : undefined;
        queue(campaignId, 'closed', buttonId);
        const button = buttonId ? buttonsOf(target.payload).find((b) => b.id === buttonId) : undefined;
        if (button?.action?.type === 'dismiss' && button.retires && !h.retired) {
          h.retired = true;
          state.history[hk] = h;
          queue(campaignId, 'retired');
        }
      } else if (event === 'render_failed') {
        h.retired = true;
        state.history[hk] = h;
        queue(campaignId, 'render_failed');
      }
      save();
      void flush();
      return true;
    } catch {
      // never throw into the IPC handler
      return false;
    }
  }

  // ---------- event delivery ----------

  async function drain() {
    while (state.outbox.length > 0) {
      if (!telemetryOn()) {
        // Usage statistics switched off: nothing queued earlier is sent
        state.outbox = [];
        save();
        return true;
      }
      const batch = state.outbox.slice(0, EVENT_BATCH_MAX);
      let sent = false;
      try {
        sent = (await deps.postEvents(batch.map((e) => ({ ...e })))) === true;
      } catch {
        sent = false;
      }
      if (!sent) return false;
      const done = new Set(batch);
      state.outbox = state.outbox.filter((e) => !done.has(e));
      save();
    }
    return true;
  }

  function flush() {
    if (flushing) {
      flushAgain = true;
      return flushing;
    }
    flushing = (async () => {
      let okSoFar = true;
      do {
        flushAgain = false;
        okSoFar = await drain();
      } while (flushAgain && okSoFar);
    })()
      .catch(() => {})
      .finally(() => {
        flushing = null;
      });
    return flushing;
  }

  return { checkIfDue, noteServerVersion, current, record, isTestShowing, flush };
}
