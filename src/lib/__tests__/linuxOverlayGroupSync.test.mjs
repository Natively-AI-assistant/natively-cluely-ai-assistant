import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLinuxOverlayGroupSync,
  overlayPositionFromPill,
  pillPositionFromOverlay,
  sameBounds,
} from '../linuxOverlayGroupSync.mjs';

const PILL_GAP = 8;
const OVERLAY_PANEL_INSET = 6;
const geometry = (o, panelCentre = o.width / 2) => ({
  panelCentre, pillWidth: 148, pillHeight: 40, pillGap: PILL_GAP, panelInset: OVERLAY_PANEL_INSET,
});

test('macOS and Windows get no Linux group sync (their code paths stay as they were)', () => {
  assert.equal(createLinuxOverlayGroupSync('darwin'), null);
  assert.equal(createLinuxOverlayGroupSync('win32'), null);
  assert.ok(createLinuxOverlayGroupSync('linux'));
});

test('reverse placement is the exact inverse of the forward one, odd widths and panel centres included', () => {
  for (const width of [732, 733, 520, 901]) {
    for (const panelCentre of [width / 2, 300.5, 301, 17.25]) {
      for (const pillWidth of [148, 149, 200]) {
        const o = { x: 627, y: 412, width, height: 228 };
        const g = { ...geometry(o, panelCentre), pillWidth };
        const p = pillPositionFromOverlay(o, g);
        assert.deepEqual(overlayPositionFromPill(p, g), { x: o.x, y: o.y });
      }
    }
  }
});

test('reverse placement includes OVERLAY_PANEL_INSET (the old formula drifted by it each round)', () => {
  const o = { x: 627, y: 412, width: 732, height: 228 };
  const p = pillPositionFromOverlay(o, geometry(o));
  const oldReverseY = p.y + 40 + PILL_GAP; // the pre-fix reverse mirror
  assert.equal(oldReverseY - o.y, OVERLAY_PANEL_INSET);
  assert.equal(overlayPositionFromPill(p, geometry(o)).y, o.y);
});

test('echo filter: ignores our own bounds coming back (1 px rounding allowed), not real moves', () => {
  const sync = createLinuxOverlayGroupSync('linux');
  const pill = {};
  const other = {};
  sync.noteSet(pill, { x: 919, y: 380, width: 148, height: 40 });
  assert.equal(sync.isEcho(pill, { x: 919, y: 380, width: 148, height: 40 }), true);
  assert.equal(sync.isEcho(pill, { x: 920, y: 379, width: 148, height: 40 }), true);
  assert.equal(sync.isEcho(pill, { x: 960, y: 380, width: 148, height: 40 }), false);
  assert.equal(sync.isEcho(other, { x: 919, y: 380, width: 148, height: 40 }), false, 'per window');
});

test('shouldSet skips a set whose target equals the current bounds', () => {
  const sync = createLinuxOverlayGroupSync('linux');
  const b = { x: 1, y: 2, width: 36, height: 36 };
  assert.equal(sync.shouldSet(b, { ...b }), false);
  assert.equal(sync.shouldSet(b, { ...b, x: 2 }), true);
  assert.equal(sameBounds(b, { ...b, x: 2 }, 1), true);
});

// Model of WindowHelper's overlay <-> pill mirroring with move events delivered
// ASYNCHRONOUSLY (as X11 does): every set queues a 'move' event that is handled
// after the auxSyncing guard has been cleared.
function simulate({ fixed, userDragPillTo }) {
  const sync = fixed ? createLinuxOverlayGroupSync('linux') : null;
  const overlay = { b: { x: 627, y: 412, width: 732, height: 228 } };
  const pill = { b: { x: 0, y: 0, width: 148, height: 40 } };
  const queue = [];
  const set = (win, b) => {
    if (sameBounds(win.b, b)) return; // window system sends no event when nothing changes
    win.b = { ...b };
    queue.push(win);
  };
  const placePill = () => {
    const p = pillPositionFromOverlay(overlay.b, geometry(overlay.b));
    const t = { ...pill.b, x: p.x, y: p.y };
    if (sameBounds(pill.b, t)) return;
    sync?.noteSet(pill, t);
    set(pill, t);
  };
  const onOverlayMove = () => {
    if (sync && sync.isEcho(overlay, overlay.b)) return;
    placePill();
  };
  const onPillMove = () => {
    if (sync) {
      if (sync.isEcho(pill, pill.b)) return;
      const t = sync.overlayPositionFromPill(pill.b, geometry(overlay.b));
      if (t.x === overlay.b.x && t.y === overlay.b.y) return;
      sync.noteSet(overlay, { ...overlay.b, ...t });
      set(overlay, { ...overlay.b, ...t });
      return;
    }
    // Pre-fix reverse mirror (1 px tolerance, no inset).
    const targetX = Math.round(pill.b.x + pill.b.width / 2 - overlay.b.width / 2);
    const targetY = pill.b.y + pill.b.height + PILL_GAP;
    if (Math.abs(targetX - overlay.b.x) <= 1 && Math.abs(targetY - overlay.b.y) <= 1) return;
    set(overlay, { ...overlay.b, x: targetX, y: targetY });
  };
  placePill();
  if (userDragPillTo) { pill.b = { ...pill.b, ...userDragPillTo }; queue.push(pill); }
  let events = 0;
  while (queue.length && events < 10_000) {
    const w = queue.shift();
    events++;
    (w === pill ? onPillMove : onOverlayMove)();
  }
  return { events, overlay: overlay.b, pill: pill.b };
}

test('regression model: the pre-fix mirroring never settles under async move events', () => {
  const r = simulate({ fixed: false });
  assert.equal(r.events, 10_000, 'still looping when the model gave up');
  assert.ok(r.overlay.y > 412 + 1000, 'and the group drifted far down');
});

test('Linux fix: async echoes settle at once and the group does not drift', () => {
  const r = simulate({ fixed: true });
  assert.ok(r.events <= 2, `settled after ${r.events} events`);
  assert.deepEqual({ x: r.overlay.x, y: r.overlay.y }, { x: 627, y: 412 });
});

test('Linux fix: a real pill drag moves the overlay with it, then settles', () => {
  const r = simulate({ fixed: true, userDragPillTo: { x: 300, y: 200 } });
  assert.ok(r.events <= 4, `settled after ${r.events} events`);
  assert.deepEqual(pillPositionFromOverlay(r.overlay, geometry(r.overlay)), { x: 300, y: 200 });
  assert.deepEqual({ x: r.pill.x, y: r.pill.y }, { x: 300, y: 200 });
});

function fakeTimers() {
  let now = 0; let seq = 0; const pending = new Map();
  return {
    setTimer: (fn, ms) => { const id = ++seq; pending.set(id, { at: now + ms, fn }); return id; },
    clearTimer: id => { pending.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...pending]) if (t.at <= now) { pending.delete(id); t.fn(); }
    },
    get pending() { return pending.size; },
  };
}

test('settle (Linux pull-back): runs once, only after the group has been still for settleMs', () => {
  const timers = fakeTimers();
  const sync = createLinuxOverlayGroupSync('linux', { settleMs: 400, ...timers });
  let clamps = 0;
  // A drag: a move every 16 ms for ~1 s never lets the timer fire.
  for (let i = 0; i < 60; i++) { sync.settle(() => clamps++); timers.advance(16); }
  assert.equal(clamps, 0, 'no pull-back while the drag is still moving');
  timers.advance(399 - 16);
  assert.equal(clamps, 0);
  timers.advance(17);
  assert.equal(clamps, 1, 'pulled back once the drag came to rest');
  timers.advance(5000);
  assert.equal(clamps, 1, 'and only once');
});

test('settle can be cancelled; the default delay is exported', async () => {
  const timers = fakeTimers();
  const sync = createLinuxOverlayGroupSync('linux', { ...timers });
  let clamps = 0;
  sync.settle(() => clamps++);
  sync.cancelSettle();
  timers.advance(10_000);
  assert.equal(clamps, 0);
  assert.equal(timers.pending, 0);
  const { LINUX_GROUP_SETTLE_MS } = await import('../linuxOverlayGroupSync.mjs');
  assert.ok(LINUX_GROUP_SETTLE_MS >= 200 && LINUX_GROUP_SETTLE_MS <= 1000);
});

test('managed pill drag (like Windows): Linux X11 only, opt-out honoured, never on macOS/Windows', async () => {
  const { wantsLinuxManagedGroupDrag } = await import('../linuxOverlayGroupSync.mjs');
  for (const platform of ['darwin', 'win32']) {
    assert.equal(wantsLinuxManagedGroupDrag(platform, 'x11', {}), false);
    assert.equal(wantsLinuxManagedGroupDrag(platform, null, {}), false);
  }
  assert.equal(wantsLinuxManagedGroupDrag('linux', 'x11', {}), true);
  assert.equal(wantsLinuxManagedGroupDrag('linux', 'x11', null), true);
  assert.equal(wantsLinuxManagedGroupDrag('linux', 'x11', { NATIVELY_OVERLAY_GROUP_DRAG: '0' }), false);
  assert.equal(wantsLinuxManagedGroupDrag('linux', 'wayland', {}), false, 'native Wayland: pill is inline');
  assert.equal(wantsLinuxManagedGroupDrag('linux', null, {}), false);
});

test('group drag sender: the pill everywhere; the overlay box only on Linux with the managed drag', async () => {
  const { overlayGroupDragSenderAllowed } = await import('../linuxOverlayGroupSync.mjs');
  const ids = { pillId: 7, overlayId: 3 };
  for (const platform of ['darwin', 'win32', 'linux']) {
    assert.equal(overlayGroupDragSenderAllowed(platform, { senderId: 7, ...ids, managed: true }), true);
  }
  for (const platform of ['darwin', 'win32']) {
    assert.equal(overlayGroupDragSenderAllowed(platform, { senderId: 3, ...ids, managed: true }), false);
  }
  assert.equal(overlayGroupDragSenderAllowed('linux', { senderId: 3, ...ids, managed: true }), true);
  assert.equal(overlayGroupDragSenderAllowed('linux', { senderId: 3, ...ids, managed: false }), false);
  assert.equal(overlayGroupDragSenderAllowed('linux', { senderId: 9, ...ids, managed: true }), false);
});

test('shell drag starts on the box surface, never on a control inside it', async () => {
  const { startsShellDrag } = await import('../linuxOverlayGroupSync.mjs');
  // Minimal element stubs: closest() walks a parent chain matching by "selectors".
  const el = (name, tags, parent = null) => ({
    name, tags, parent,
    closest(sel) {
      const want = sel.split(',').map(x => x.trim());
      for (let n = this; n; n = n.parent) if (n.tags.some(t => want.includes(t))) return n;
      return null;
    },
    contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; },
  });
  const root = el('root', []);
  const shell = el('shell', ['.draggable-area'], root);
  const text = el('text', [], shell);
  const button = el('button', ['button'], shell);
  const iconInButton = el('svg', [], button);
  const scroller = el('scroller', ['.no-drag'], shell);
  const handle = el('handle', ['.resize-handle'], shell);
  assert.equal(startsShellDrag(shell), true);
  assert.equal(startsShellDrag(text), true);
  assert.equal(startsShellDrag(button), false);
  assert.equal(startsShellDrag(iconInButton), false);
  assert.equal(startsShellDrag(scroller), false);
  assert.equal(startsShellDrag(handle), false);
  assert.equal(startsShellDrag(el('outside', [], root)), false);
  assert.equal(startsShellDrag(null), false);
});

test('Linux clamp uses the visible panel edges, so no gutter gap at the left/right screen edges', async () => {
  const { clampLinuxGroupOrigin } = await import('../linuxOverlayGroupSync.mjs');
  const workArea = { x: 67, y: 32, width: 1853, height: 1048 };
  // 732 px window, 600 px panel centred: 66 px transparent gutter each side.
  const g = { workArea, width: 732, height: 228, panelLeft: 66, panelRight: 666, topReserve: 48 };
  assert.deepEqual(clampLinuxGroupOrigin(-500, 400, g), { x: 67 - 66, y: 400 }, 'panel flush with the left edge');
  const r = clampLinuxGroupOrigin(5000, 400, g);
  assert.equal(r.x + 666, 67 + 1853, 'panel flush with the right edge');
  assert.deepEqual(clampLinuxGroupOrigin(300, -100, g), { x: 300, y: 32 + 48 }, 'top keeps room for the pill');
  assert.equal(clampLinuxGroupOrigin(300, 5000, g).y, 32 + 1048 - 228, 'bottom: window on the work area');
  assert.deepEqual(clampLinuxGroupOrigin(300, 400, g), { x: 300, y: 400 }, 'inside: unchanged');
  // No streamed left edge: the panel is centred, the left gutter mirrors the right.
  assert.equal(clampLinuxGroupOrigin(-500, 400, { ...g, panelLeft: null }).x, 67 - 66);
  // Panel as wide as the window: the window's own edges.
  assert.equal(clampLinuxGroupOrigin(-500, 400, { ...g, panelLeft: 0, panelRight: 732 }).x, 67);
});
