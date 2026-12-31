// What a new text size does to a meeting overlay that is already open.
//
// test:overlay:text-size watches the overlay's growing and contracting. This one
// picks a size (Settings › Overlay › Text size) while something is on screen
// that has to follow it: the live transcript, the stealth-typing caret, the
// reader's place in the chat and its "jump to latest" pill, and the words of a
// coaching card and of a failed answer. Mounts the real overlay in headless
// Chromium through the shared harness.
//
// Run:  npm run test:overlay:text-size-pick
import { startOverlayHarness } from '../diagram/overlayHarness.mjs';

const KEY = 'natively_overlay_text_size';
const PARA = 'I led the migration of our billing service to an event driven design. We split the monolith into three services, moved the ledger to an append only table and kept both paths running for a month, so every invoice could be compared before we switched over. ';
const paras = (n) => Array.from({ length: n }, (_, i) => `**Point ${i + 1}.** ${PARA}`).join('\n\n');
const failures = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(name);
};

const harness = await startOverlayHarness();
const open = async (size, storage = {}) => {
  const o = await harness.openOverlay({
    width: 732, height: 982, screen: { width: 1512, height: 982 },
    initScript: ({ storage }) => { for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v); },
    initArg: { storage: { [KEY]: String(size), natively_meeting_interface_theme: 'lavender', ...storage } },
  });
  const { page } = o;
  await page.waitForTimeout(500);
  return Object.assign(o, {
    emit: (name, data) => page.evaluate(({ name, data }) => window.__emit(name, data), { name, data }),
    pick: async (n) => {
      await page.evaluate(({ KEY, n }) => { localStorage.setItem(KEY, String(n)); window.__emit('onOverlayTextSizeChanged', n); }, { KEY, n });
      await page.waitForTimeout(900);
    },
    say: async (text) => {
      await page.evaluate((text) => { window.__emit('onIntelligenceSuggestedAnswerToken', { token: text }); window.__emit('onIntelligenceSuggestedAnswer', { answer: text }); }, text);
      let last = ''; let same = 0;
      for (let i = 0; i < 120 && same < 8; i++) {
        const now = await page.evaluate(() => { const c = document.querySelector('.overlay-scroll-fade'); return c ? `${c.scrollHeight}/${c.scrollTop}/${c.clientHeight}` : ''; });
        same = now && now === last ? same + 1 : 0; last = now;
        await page.waitForTimeout(80);
      }
    },
    chat: () => page.evaluate(() => {
      const c = document.querySelector('.overlay-scroll-fade');
      const pill = document.querySelector('[data-testid="jump-to-latest"]') ?? [...document.querySelectorAll('button')].find((b) => /latest/i.test(`${b.getAttribute('aria-label')} ${b.title} ${b.textContent}`));
      return { top: Math.round(c.scrollTop), below: Math.round(c.scrollHeight - c.clientHeight - c.scrollTop), overflow: c.scrollHeight - c.clientHeight, pill: Boolean(pill) };
    }),
  });
};

const jobs = {
  transcript: async () => {
    const o = await open(14);
    await o.emit('onNativeAudioTranscript', { speaker: 'interviewer', final: true, text: 'So could you walk me through how you would design the notification service, and tell me what happens when one of the providers goes down for an hour?' });
    await o.page.waitForTimeout(900);
    const gap = () => o.page.evaluate(() => { const c = document.querySelector('.overlay-transcript-surface'); return { gap: Math.round(c.scrollWidth - c.clientWidth - c.scrollLeft), over: c.scrollWidth - c.clientWidth }; });
    const before = await gap();
    for (const n of [20, 12, 18]) {
      await o.pick(n);
      const g = await gap();
      check(`the transcript's newest words stay in view, picked ${n}px`, before.over > 0 && g.over > 0 && g.gap <= 1, { before, g });
    }
    return o;
  },
  caret: async () => {
    const o = await open(14);
    await o.emit('onStealthTapState', { active: true, target: 'overlay' });
    const typed = 'could you give me a shorter version of that answer and also mention the rollback plan we discussed';
    await o.page.evaluate((typed) => { for (const ch of typed) window.__emit('onStealthKeyCaptured', { isKeyDown: true, keyCode: 0, characters: ch, chars: ch, char: ch, flags: 0, modifiers: 0 }); }, typed);
    await o.page.waitForTimeout(500);
    const at = () => o.page.evaluate(() => { const i = document.querySelector('[data-testid="overlay-chat-input"]'); return { typed: i.value.length, over: i.scrollWidth - i.clientWidth, gap: Math.round(i.scrollWidth - i.clientWidth - i.scrollLeft) }; });
    const before = await at();
    await o.pick(20);
    const after = await at();
    check('stealth typing: the end of the line and its caret stay in view, picked 20px', after.typed > 50 && after.over > 0 && after.gap <= 1, { before, after });
    return o;
  },
  follow: async () => {
    const o = await open(20);
    await o.say(paras(3));
    await o.page.evaluate(() => { const c = document.querySelector('.overlay-scroll-fade'); c.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true })); c.scrollTop -= 40; });
    await o.page.waitForTimeout(300);
    const scrolled = await o.chat();
    await o.pick(12);
    const landed = await o.chat();
    await o.say(paras(4));
    const next = await o.chat();
    check('scrolled up, then a smaller size shows the newest text: the next answer is followed', scrolled.below > 0 && landed.below <= 2 && next.below <= 2 && !next.pill, { scrolled, landed, next });
    return o;
  },
  pill: async () => {
    const o = await open(14, { natively_keep_answer_start_in_view: 'on' });
    await o.page.evaluate(() => { window.__emit('onIntelligenceManualStarted'); });
    await o.page.fill('[data-testid="overlay-chat-input"]', 'Tell me about a project.');
    await o.page.press('[data-testid="overlay-chat-input"]', 'Enter');
    await o.page.waitForTimeout(400);
    const text = paras(3);
    await o.page.evaluate((text) => { window.__emit('onGeminiStreamStarted', { streamId: 1 }); window.__emit('onGeminiStreamToken', text, { streamId: 1 }); window.__emit('onGeminiStreamDone', { streamId: 1, finalText: text }); }, text);
    await o.page.waitForTimeout(4500);
    const seen = new Set();
    for (const n of [12, 20, 12, 20, 14]) {
      await o.pick(n);
      const c = await o.chat();
      seen.add(c.below > 2);
      check(`answer's start held, picked ${n}px: the pill shows only when newer text is below`, c.pill === c.below > 2, c);
    }
    check('answer\'s start held: the sizes covered both a fitting and an overflowing answer', seen.size === 2, [...seen]);
    return o;
  },
  words: async () => {
    const o = await open(14);
    await o.emit('onIntelligenceNegotiationCoaching', { payload: { tacticalNote: 'They moved first. Do not fill the silence.', exactScript: 'Thank you. Based on the scope we discussed, I was expecting something closer to one eighty.', showSilenceTimer: false, phase: 'COUNTER', theirOffer: 160000, yourTarget: 180000, currency: 'USD' } });
    await o.page.waitForTimeout(900);
    const sizes = () => o.page.evaluate(() => { const px = (needle) => { const e = [...document.querySelectorAll('.overlay-scroll-fade p, .overlay-scroll-fade div, .overlay-scroll-fade span')].filter((x) => x.textContent.includes(needle)).pop(); return e ? parseFloat(getComputedStyle(e).fontSize) : 0; }; return { script: px('Based on the scope'), note: px('Do not fill the silence') }; });
    const a = await sizes();
    // The card is part of the premium submodule, which not every checkout has.
    if (!a.script) { console.log('  --   coaching card: not in this checkout, skipped'); return o; }
    await o.pick(20); const b = await sizes();
    for (const k of ['script', 'note']) check(`coaching card: the ${k} grows with the size`, a[k] > 0 && Math.abs(b[k] / a[k] - 20 / 14) < 0.02, { at14: a[k], at20: b[k] });
    return o;
  },
};

// Sizes picked as fast as a hand (or a held arrow key) can, while every kind of
// answer streams: nothing throws, the overlay stays up, and it ends exactly
// where an overlay that never changed size ends.
const CODE = 'Use a hash map.\n\n```python\n' + Array.from({ length: 12 }, (_, i) => `step_${i} = nums[${i}] if len(nums) > ${i} else None  # keep the value`).join('\n') + '\n```\n\nTime O(n).';
const DIAGRAM = 'Put a queue between them.\n\n```mermaid\nflowchart LR\n  a["Producer"] --> q["Queue"]\n  q --> w["Worker"]\n```\n\nThen the worker can fall behind safely.';
const stream = (o, text, picks) => o.page.evaluate(async ({ KEY, text, picks }) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let n = 0;
  // As main sends them: in batches, every answer with its number. The next one starts
  // here before the last one is typed out, and must not take its row.
  const generationId = window.__answers = (window.__answers ?? 0) + 1;
  for (let i = 0; i < text.length; i += 10) {
    window.__emit('onIntelligenceTokenBatch', { kind: 'suggested_answer', items: [{ token: text.slice(i, i + 10), generationId }] });
    if (picks.length && i % 30 === 0) { const size = picks[n++ % picks.length]; localStorage.setItem(KEY, String(size)); window.__emit('onOverlayTextSizeChanged', size); }
    await wait(12);
  }
  window.__emit('onIntelligenceSuggestedAnswer', { answer: text, generationId });
}, { KEY, text, picks });
const hammer = (theme) => async () => {
  const end = [];
  for (const picks of [[], [20, 12, 18, 14, 16, 20, 14, 12]]) {
    const o = await open(14, { natively_meeting_interface_theme: theme });
    const bad = [];
    o.page.on('console', (m) => { if (m.type() === 'error' || /Maximum update depth|Cannot update/.test(m.text())) bad.push(m.text().slice(0, 200)); });
    for (const text of [paras(2), CODE, DIAGRAM]) await stream(o, text, picks);
    await o.pick(99); // not an offered size: read as the default
    await o.pick(14);
    await o.page.waitForTimeout(2500);
    end.push(await o.page.evaluate(() => { const c = document.querySelector('.overlay-scroll-fade'); const p = document.querySelector('[data-interface-theme].ov-motion'); return { panel: p?.offsetHeight, content: c?.scrollHeight, below: Math.round(c.scrollHeight - c.clientHeight - c.scrollTop), drawn: document.querySelectorAll('figure.diagram-card').length, size: document.querySelector('[data-overlay-text-size]')?.getAttribute('data-overlay-text-size') }; }));
    check(`${theme}, ${picks.length ? 'sizes switched all the time' : 'size never touched'}: no page or console errors`, o.errors.length === 0 && bad.length === 0, [...o.errors, ...bad]);
    await o.context.close();
  }
  check(`${theme}: ends exactly like an overlay whose size was never touched`, JSON.stringify(end[0]) === JSON.stringify(end[1]) && end[0].drawn === 1, end);
};
for (const theme of ['lavender', 'default', 'modern', 'liquid-glass']) jobs[`hammer-${theme}`] = hammer(theme);

const only = process.argv[2];
await Promise.all(Object.entries(jobs).filter(([k]) => !only || k.startsWith(only)).map(async ([name, run]) => {
  try { const o = await run(); if (o) { check(`${name}: no page errors`, o.errors.length === 0, o.errors); await o.context.close(); } } catch (e) { check(`${name} ran`, false, e.message.slice(0, 300)); }
}));
console.log(failures.length ? `${failures.length} check(s) failed.` : 'all checks passed');
await harness.close();
process.exit(failures.length ? 1 : 0);
