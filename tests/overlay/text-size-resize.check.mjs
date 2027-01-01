// Does the meeting overlay still grow and contract by itself at every text size?
//
// Mounts the REAL overlay (NativelyInterface.tsx) in headless Chromium through
// the shared harness and plays the main process's half of the sizing contract:
// every height the overlay asks for is granted a few milliseconds later, like
// the real IPC round trip, clamped to 90% of the display the way
// WindowHelper.setOverlayDimensionsAnchored clamps it. The panel and that window
// are then compared on EVERY painted frame while answers stream.
//
// What must hold at every size (Settings › Overlay › Text size):
//   1. text answers grow the overlay downwards at the resting width;
//   2. a code answer opens the wide width, the same width as at 14 px;
//   3. the overlay contracts again: when code leaves the view (with "Keep
//      overlay size" off) and when a new meeting clears the chat;
//   4. the window is never shorter than the panel for longer than the default
//      size already allows, and it settles on the panel's exact height;
//   5. the chat never outgrows its limit, so the send row stays on screen,
//      also on a short display;
//   6. the newest text stays in view while an answer streams;
//   7. changing the size mid-answer does none of this any harm.
//
// Run:  npm run test:overlay:text-size
//       node tests/overlay/text-size-resize.check.mjs --json out.json --sizes 14
import { writeFileSync } from 'node:fs';
import { startOverlayHarness } from '../diagram/overlayHarness.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const SIZES = arg('sizes', '12,14,16,18,20').split(',').map(Number);
const JSON_OUT = arg('json', '');
const ONLY = arg('only', '');
// Pages at once, in one browser on one dev server. 14 px runs under the same
// load as the other sizes, so the comparison stays fair.
const JOBS = Number(arg('jobs', '10'));
const TEXT_SIZE_KEY = 'natively_overlay_text_size';

const SHORT = 'I would start with a hash map, because it turns the inner lookup into constant time.';
const PARA = 'I led the migration of our billing service to an event driven design. We split the monolith into three services, moved the ledger to an append only table and kept both paths running for a month, so every invoice could be compared before we switched over. ';
const LONG = Array.from({ length: 9 }, (_, i) => `**Point ${i + 1}.** ${PARA}`).join('\n\n');
const BULLETS = `Three things matter here:\n\n${Array.from({ length: 6 }, (_, i) => `- Reason ${i + 1}: the cache stays warm, so the second request costs almost nothing.`).join('\n')}\n\nI would pick the first one.`;
const CODE = `Use a hash map for one pass.\n\n\`\`\`python\ndef two_sum(nums, target):\n${Array.from({ length: 14 }, (_, i) => `    step_${i} = nums[${i}] if len(nums) > ${i} else None  # keep the value`).join('\n')}\n    return []\n\`\`\`\n\nTime O(n), space O(n).`;
const DIAGRAM = `I would put a queue between them.\n\n\`\`\`mermaid\nflowchart LR\n    a["Producer"] --> q["Queue"]\n    q --> w["Worker"]\n    w --> d[("Log")]\n\`\`\`\n\n${PARA}`;
const LONG_CODE = `Here is the full version.\n\n\`\`\`ts\n${Array.from({ length: 44 }, (_, i) => `export const step${i} = (input: number) => input * ${i} + offset;`).join('\n')}\n\`\`\`\n\nIt runs in linear time.`;

const failures = [];
const report = {};
function check(name, ok, detail = '') {
  if (!ok) {
    failures.push(`${name}${detail ? ` (${String(detail).slice(0, 300)})` : ''}`);
    console.log(`  FAIL ${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ''}`);
  }
}

/** Runs in the page before the app: the window half of the sizing contract. */
function installWindow({ storage, availHeight }) {
  for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
  const base = window.electronAPI;
  const win = { width: 732, height: 216, asks: [] };
  window.__win = win;
  const max = Math.floor(availHeight * 0.9);
  const over = {
    updateContentDimensionsCentered: ({ width, height }) =>
      new Promise((resolve) => {
        win.asks.push({ t: performance.now(), height });
        // The IPC round trip and the native setBounds.
        setTimeout(() => {
          win.width = width;
          win.height = Math.min(Math.max(Math.round(height), 1), max);
          resolve({ width: win.width, height: win.height });
        }, 4);
      }),
    streamGeminiChat: (_text, _images, _context, options) => {
      window.__chat = options;
      return Promise.resolve(undefined);
    },
  };
  window.electronAPI = new Proxy(base, { get: (t, p) => (p in over ? over[p] : t[p]) });

  const one = (sel) => document.querySelector(sel);
  window.__measure = () => {
    const card = one('[data-shell-card]');
    const panel = one('[data-interface-theme].ov-motion');
    const scroller = one('.overlay-scroll-fade');
    if (!card || !panel) return null;
    const max = scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
    return {
      cardW: Math.round(card.getBoundingClientRect().width * 10) / 10,
      panelH: panel.offsetHeight,
      winH: win.height,
      chatH: scroller ? scroller.clientHeight : 0,
      contentH: scroller ? scroller.scrollHeight : 0,
      below: scroller ? Math.round(max - scroller.scrollTop) : 0,
      chars: scroller ? scroller.textContent.length : 0,
      sideways: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
    };
  };
  // One sample per painted frame, taken after the frame's own work.
  window.__frames = [];
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    const m = window.__measure();
    if (m && window.__recording) window.__frames.push({ t: Math.round(performance.now()), ...m });
  };
  const loop = () => { channel.port2.postMessage(0); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}

const rest = (page, ms) => page.waitForTimeout(ms);

/** Wait until panel, window and the answer's own text stop moving. */
// (the stream's own settle timer is 400ms)
async function settle(page, quietMs = 550, limitMs = 9000) {
  const until = Date.now() + limitMs;
  let last = '';
  let since = Date.now();
  while (Date.now() < until) {
    const m = await page.evaluate(() => { const v = window.__measure(); return v && [v.cardW, v.panelH, v.winH, v.contentH, v.chars].join(); });
    if (m !== last) { last = m; since = Date.now(); }
    if (Date.now() - since >= quietMs) break;
    await rest(page, 50);
  }
  return page.evaluate(() => window.__measure());
}

/** Stream `text` on one of the overlay's answer channels and return the frames. */
async function answer(page, kind, text, { chunk = 12, gapMs = 9, mid = null } = {}) {
  if (kind === 'typed') {
    await page.fill('[data-testid="overlay-chat-input"]', 'How would you solve this?');
    await page.press('[data-testid="overlay-chat-input"]', 'Enter');
    await page.waitForFunction(() => Boolean(window.__chat));
  }
  await page.evaluate(() => { window.__frames = []; window.__recording = true; });
  await page.evaluate(async ({ kind, text, chunk, gapMs, mid, key }) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    window.__streamNo = (window.__streamNo || 0) + 1;
    const streamId = window.__streamNo;
    if (kind === 'typed') window.__emit('onGeminiStreamStarted', { streamId, clientRequestId: window.__chat.clientRequestId });
    let resized = false;
    for (let i = 0; i < text.length; i += chunk) {
      const token = text.slice(i, i + chunk);
      if (kind === 'typed') window.__emit('onGeminiStreamToken', token, { streamId });
      else if (kind === 'recap') window.__emit('onIntelligenceRecapToken', { token });
      else if (kind === 'button') window.__emit('onIntelligenceRefinedAnswerToken', { intent: 'shorten', token });
      else window.__emit('onIntelligenceSuggestedAnswerToken', { token });
      if (mid && !resized && i > text.length / 2) {
        resized = true;
        localStorage.setItem(key, String(mid));
        window.__emit('onOverlayTextSizeChanged', mid);
      }
      await wait(gapMs);
    }
    if (kind === 'typed') window.__emit('onGeminiStreamDone', { streamId, finalText: text });
    else if (kind === 'recap') window.__emit('onIntelligenceRecap', { summary: text });
    else if (kind === 'button') window.__emit('onIntelligenceRefinedAnswer', { intent: 'shorten', answer: text });
    else window.__emit('onIntelligenceSuggestedAnswer', { answer: text });
  }, { kind, text, chunk, gapMs, mid, key: TEXT_SIZE_KEY });
  await page.waitForFunction(() => document.querySelectorAll('.natively-streaming-answer').length === 0, null, { timeout: 30_000 }).catch(() => {});
  const end = await settle(page);
  const frames = await page.evaluate(() => { window.__recording = false; return window.__frames; });
  return { frames, end };
}

/** What one recorded answer did to the overlay. */
function describe({ frames, end }) {
  const short = frames.filter((f) => f.panelH > f.winH + 1);
  const follow = frames.filter((f) => f.chatH > 0 && f.below > 60);
  const widths = frames.map((f) => f.cardW);
  let steps = 0;
  for (let i = 1; i < frames.length; i++) if (frames[i].winH !== frames[i - 1].winH) steps++;
  return {
    startW: widths[0], maxW: Math.max(...widths), endW: end.cardW,
    startH: frames[0]?.panelH, maxH: Math.max(...frames.map((f) => f.panelH)), endH: end.panelH,
    windowEnd: end.winH, chatMax: Math.max(...frames.map((f) => f.chatH)),
    cutFrames: short.length, cutWorst: Math.max(0, ...short.map((f) => f.panelH - f.winH)),
    lostNewest: follow.length, sideways: Math.max(...frames.map((f) => f.sideways)),
    windowMoves: steps, frames: frames.length, endBelow: end.below,
  };
}

const WIDE = 720;
const near = (a, b, by = 1) => Math.abs(a - b) <= by;

/** Every size against the rules, and against 14 px in the same run. */
function judge(all) {
  for (const [name, bySize] of Object.entries(all)) {
    const ref = bySize[14];
    for (const [size, r] of Object.entries(bySize)) {
      const at = (what) => `${name} ${size}px: ${what}`;
      for (const [step, v] of Object.entries(r)) {
        if (step === 'errors') continue;
        if (!('cutFrames' in v)) {
          check(at(`${step}: the window is the panel's height`), near(v.panelH, v.winH), `${v.panelH} in ${v.winH}`);
          if (ref) check(at(`${step}: same width as at 14 px`), near(v.cardW, ref[step].cardW), `${v.cardW} vs ${ref[step].cardW}`);
          continue;
        }
        // On the short display the first settle already sits on the display's
        // limit (576) with the panel 8px under it, at 14 px as well.
        check(at(`${step}: settles on the panel's exact height`), near(v.endH, v.windowEnd, name === 'shortScreen' ? 8 : 1), `${v.endH} in ${v.windowEnd}`);
        check(at(`${step}: ends at the newest text`), v.endBelow <= 2, `${v.endBelow}px below`);
        check(at(`${step}: never scrolls sideways`), v.sideways <= 0, v.sideways);
        check(at(`${step}: the chat keeps its height limit`), v.chatMax <= (v.maxW > 700 ? 560 : 320) + 1, v.chatMax);
        if (ref) {
          check(at(`${step}: opens as wide as at 14 px`), near(v.maxW, ref[step].maxW), `${v.maxW} vs ${ref[step].maxW}`);
          check(at(`${step}: ends as wide as at 14 px`), near(v.endW, ref[step].endW), `${v.endW} vs ${ref[step].endW}`);
          check(at(`${step}: the newest text stays in view`), v.lostNewest <= ref[step].lostNewest + 3, `${v.lostNewest} frames vs ${ref[step].lostNewest}`);
          // A few frames at the start of an answer are the IPC round trip and
          // are there at 14 px too.
          check(at(`${step}: the window leads the panel as at 14 px`), v.cutFrames <= ref[step].cutFrames + 6, `${v.cutFrames} frames vs ${ref[step].cutFrames}`);
        }
      }
      if (name === 'text') {
        check(at('a short answer grows the overlay'), r.short.endH > r.atRest.panelH + 40, `${r.atRest.panelH} to ${r.short.endH}`);
        check(at('text answers keep the resting width'), near(r.long.maxW, r.atRest.cardW));
      }
      if (name === 'code') {
        check(at('code opens the wide width'), near(r.code.endW, WIDE), r.code.endW);
        check(at('it narrows again once the code is out of view'), near(r.afterCode.endW, r.atRest.cardW), r.afterCode.endW);
      }
      if (name === 'keep') check(at('"Keep overlay size" holds the wide width'), near(r.next.endW, WIDE), r.next.endW);
      if (r.cleared) check(at('a new meeting contracts to the resting size'), near(r.cleared.panelH, r.atRest.panelH) && near(r.cleared.cardW, r.atRest.cardW), `${r.cleared.panelH} vs ${r.atRest.panelH}`);
      if (name === 'shortScreen') for (const step of ['code', 'long']) check(at(`${step}: the send row stays on screen`), r[step].endH <= Math.floor(640 * 0.9), r[step].endH);
      if (name === 'live') {
        check(at('picking 14 again gives the same panel back'), near(r.idleBack.panelH, r.backTo14.panelH), `${r.idleBack.panelH} vs ${r.backTo14.panelH}`);
        for (const step of ['backTo14', 'idle', 'idleBack']) check(at(`${step}: a pick keeps the newest text in view`), r[step].below <= 2, `${r[step].below}px below`);
      }
    }
  }
}

async function main() {
  const harness = await startOverlayHarness({ root: process.cwd() });
  const open = (size, { theme = 'lavender', availHeight = 982, keep = true, storage = {} } = {}) =>
    harness.openOverlay({
      width: 732, height: Math.max(900, availHeight), screen: { width: 1512, height: availHeight },
      initScript: installWindow,
      initArg: {
        availHeight,
        storage: {
          [TEXT_SIZE_KEY]: String(size),
          natively_meeting_interface_theme: theme,
          natively_keep_overlay_size: keep ? 'on' : 'off',
          ...storage,
        },
      },
    });

  const scenarios = {
    // Text answers, one after another, then a new meeting.
    text: async (size) => {
      const o = await open(size);
      const out = { atRest: await settle(o.page) };
      out.short = describe(await answer(o.page, 'spoken', SHORT));
      out.bullets = describe(await answer(o.page, 'recap', BULLETS));
      out.long = describe(await answer(o.page, 'typed', LONG));
      out.button = describe(await answer(o.page, 'button', BULLETS));
      await o.page.evaluate(() => window.__emit('onSessionReset', {}));
      out.cleared = await settle(o.page);
      out.errors = o.errors;
      await o.context.close();
      return out;
    },
    // Code answers: wide, then back.
    code: async (size) => {
      const o = await open(size, { keep: false });
      const out = { atRest: await settle(o.page) };
      out.code = describe(await answer(o.page, 'spoken', CODE));
      out.longCode = describe(await answer(o.page, 'typed', LONG_CODE));
      out.afterCode = describe(await answer(o.page, 'spoken', LONG));
      await o.page.evaluate(() => window.__emit('onSessionReset', {}));
      out.cleared = await settle(o.page);
      out.errors = o.errors;
      await o.context.close();
      return out;
    },
    // "Keep overlay size" on (the default): the wide width stays.
    keep: async (size) => {
      const o = await open(size);
      await settle(o.page);
      const out = { code: describe(await answer(o.page, 'typed', CODE)), next: describe(await answer(o.page, 'spoken', LONG)) };
      out.errors = o.errors;
      await o.context.close();
      return out;
    },
    // A 13" laptop with a big Dock: the send row must stay on screen.
    shortScreen: async (size) => {
      const o = await open(size, { availHeight: 640 });
      const out = { atRest: await settle(o.page) };
      out.code = describe(await answer(o.page, 'spoken', LONG_CODE));
      out.long = describe(await answer(o.page, 'typed', LONG));
      out.errors = o.errors;
      await o.context.close();
      return out;
    },
    // The other themes share the sizing but not the text styles.
    defaultTheme: async (size) => {
      const o = await open(size, { theme: 'default' });
      const out = { atRest: await settle(o.page) };
      out.code = describe(await answer(o.page, 'typed', CODE));
      out.long = describe(await answer(o.page, 'spoken', LONG));
      out.errors = o.errors;
      await o.context.close();
      return out;
    },
    // A drawing arrives in the middle of the answer, then a text answer.
    diagram: async (size) => {
      const o = await open(size, { keep: false });
      const out = { atRest: await settle(o.page) };
      out.diagram = describe(await answer(o.page, 'spoken', DIAGRAM));
      out.next = describe(await answer(o.page, 'typed', LONG));
      out.drawn = await o.page.evaluate(() => document.querySelectorAll('figure.diagram-card').length);
      check(`diagram ${size}px: the diagram was drawn`, out.drawn === 1, out.drawn);
      delete out.drawn;
      out.errors = o.errors;
      await o.context.close();
      return out;
    },
    // The size picked in Settings while the meeting is open.
    live: async (size) => {
      const o = await open(14);
      const out = {};
      const pick = async (n) => {
        await o.page.evaluate(({ key, n }) => { localStorage.setItem(key, String(n)); window.__emit('onOverlayTextSizeChanged', n); }, { key: TEXT_SIZE_KEY, n });
        return settle(o.page);
      };
      out.midText = describe(await answer(o.page, 'spoken', LONG, { mid: size }));
      out.backTo14 = await pick(14);
      out.idle = await pick(size);
      out.idleBack = await pick(14);
      out.midCode = describe(await answer(o.page, 'typed', LONG_CODE, { mid: size }));
      // Reading an earlier answer: the pick must not pull the view to the end.
      await pick(14);
      await o.page.evaluate(() => {
        const c = document.querySelector('.overlay-scroll-fade');
        c.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
        c.scrollTop = Math.round((c.scrollHeight - c.clientHeight) / 3);
      });
      await settle(o.page);
      const place = () => o.page.evaluate(() => {
        const top = document.querySelector('.overlay-scroll-fade').getBoundingClientRect().top;
        const rows = [...document.querySelectorAll('[data-msg-id]')];
        const i = rows.findIndex((row) => row.getBoundingClientRect().bottom > top);
        const box = rows[i].getBoundingClientRect();
        return { row: i, part: Math.round(((top - box.top) / box.height) * 1000) / 1000 };
      });
      const before = await place();
      out.reading = await pick(size);
      const after = await place();
      check(`live ${size}px: a pick while reading back keeps the place`, before.row === after.row && near(before.part, after.part, 0.02), JSON.stringify([before, after]));
      out.errors = o.errors;
      await o.context.close();
      return out;
    },
  };

  try {
    // One page first, alone: the dev server compiles the app once.
    await (await open(14)).context.close();
    const tasks = Object.entries(scenarios)
      .filter(([name]) => !ONLY || ONLY.split(',').includes(name))
      .flatMap(([name, run]) => SIZES.map((size) => ({ name, run, size })));
    const next = tasks.values();
    await Promise.all(Array.from({ length: JOBS }, async () => {
      for (const { name, run, size } of next) (report[name] ||= {})[size] = await run(size);
    }));
    for (const { name, size } of tasks) {
      console.log(`${name} @ ${size}px`);
      for (const [step, v] of Object.entries(report[name][size])) {
        if (step === 'errors') { check(`${name} ${size}: no page errors`, v.length === 0, v.join(' | ')); continue; }
        if ('cutFrames' in v) {
          console.log(`  ${step.padEnd(9)} width ${v.startW}→${v.maxW}→${v.endW}  height ${v.startH}→${v.maxH}→${v.endH}  window ${v.windowEnd}  chat≤${v.chatMax}  cut ${v.cutFrames}f/${v.cutWorst}px  behind ${v.lostNewest}f  moves ${v.windowMoves}  frames ${v.frames}`);
        } else {
          console.log(`  ${step.padEnd(9)} width ${v.cardW}  height ${v.panelH}  window ${v.winH}  below ${v.below}`);
        }
      }
    }
    judge(report);
    if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(report, null, 1));
    console.log(failures.length ? `\n${failures.length} failed` : '\nall checks passed');
  } finally {
    await harness.close();
  }
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
