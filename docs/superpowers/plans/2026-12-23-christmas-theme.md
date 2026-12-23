# Christmas Theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The launcher wears "A. Evergreen night" with a green Start button until 6 January 2027, with a switch in Settings.

**Architecture:** One pure module decides dates and preference, one hook exposes it, and `Launcher` passes a plain `festive` prop down. With `festive` false every component renders exactly what it renders today. Art is SVG files plus one JPG; snow is generated SVG tiles moved by CSS transforms.

**Tech Stack:** React 18, TypeScript, Tailwind, plain CSS, node:test. No new package.

**Spec:** `docs/superpowers/specs/2026-12-23-christmas-theme-design.md`

## Global Constraints

- On from 1 December 2026 00:00 to the end of 6 January 2027, computer's own clock, fixed dates.
- Preference in `localStorage` key `natively_xmas_theme`; only the value `off` turns it off.
- Start Natively: emerald-400 / emerald-500 / green-600, glow `16, 185, 129` at 0.45. Meeting ongoing: sky-400 / sky-500 / blue-600, glow `14, 165, 233` at 0.4.
- Grey area keeps `bg-bg-elevated` (dark) and `bg-bg-secondary` (light). No tint.
- Overlay, meeting list, header, search, slide texts, links and order: unchanged.
- Animate `transform` and `opacity` only. Everything still under `prefers-reduced-motion`.
- Renderer only: no main-process change, no IPC, no `process.platform` branch. Same on macOS and Windows.
- Copy: no dashes, no emoji. Work in a worktree from `origin/main`; commit only when Evin asks.

## Review Focus

- `localStorage` throws or holds junk: the theme is on in season and nothing crashes (Task 1).
- The app stays open past midnight on 6 January: the theme goes at the next focus (Task 1).
- A meeting starts while the launcher is open: snow leaves, Start becomes a blue "Meeting ongoing" (Task 3).
- A narrow launcher: no ornament touches the words (Task 2, checked in Task 5).
- Calendar not linked, empty or loading: no violet left on the crimson card (Task 4, checked in Task 5).

---

### Task 1: Dates, preference, hook, Settings row

**Files:**
- Create: `src/lib/xmasTheme.mjs`, `src/lib/xmasTheme.d.mts`, `src/hooks/useXmasTheme.ts`, `src/i18n.xmasTheme.ts`
- Modify: `src/i18n.tsx`, `src/components/SettingsOverlay.tsx` (row directly after Theme, before Language)
- Test: `src/lib/__tests__/XmasTheme2026_12_23.test.mjs`, `src/lib/__tests__/xmasThemeI18n2026_12_23.test.mjs`

**Interfaces (produces):**
- `XMAS_PREF_KEY: 'natively_xmas_theme'`
- `xmasSeasonOn(now: Date): boolean`
- `readXmasPref(storage: Pick<Storage,'getItem'> | null | undefined): boolean`
- `writeXmasPref(storage: Pick<Storage,'setItem'> | null | undefined, on: boolean): void` (writes `on` or `off`)
- `useXmasTheme(): { inSeason: boolean; on: boolean; setOn: (on: boolean) => void }`; re-reads on window `focus` and `storage`; `setOn` writes and dispatches `new Event('storage')`, the app's same-window pattern.

- [ ] **Step 1: Failing tests**

```js
assert.equal(xmasSeasonOn(new Date(2026, 10, 30, 23, 59, 59)), false);
assert.equal(xmasSeasonOn(new Date(2026, 11, 1)), true);
assert.equal(xmasSeasonOn(new Date(2027, 0, 6, 23, 59, 59)), true);
assert.equal(xmasSeasonOn(new Date(2027, 0, 7)), false);
assert.equal(xmasSeasonOn(new Date(2027, 11, 24)), false); // does not come back by itself
const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
assert.equal(readXmasPref(throwing), true); assert.doesNotThrow(() => writeXmasPref(throwing, false));
for (const [v, on] of [[null, true], ['on', true], ['junk', true], ['off', false]]) assert.equal(readXmasPref({ getItem: () => v }), on);
```
Source checks: the hook listens to `focus` and `storage`; the Settings row sits between Theme and Language and is wrapped in `xmas.inSeason &&`. i18n test copies `foundUsI18n2026_12_06.test.mjs`: every row in ru, zh, ja, es, pt, spread into the dictionary, no dash or emoji.

- [ ] **Step 2:** `node --experimental-strip-types --test src/lib/__tests__/XmasTheme2026_12_23.test.mjs src/lib/__tests__/xmasThemeI18n2026_12_23.test.mjs` → FAIL, module not found.
- [ ] **Step 3:** Implement. Row: `TreePine` icon tile, title "Christmas theme", line "Snow, a tree and bells on the home screen until 6 January", `SettingsToggle`, same markup as the Ambient AI Chat row.
- [ ] **Step 4:** Same command → PASS.

### Task 2: The scene and the snow

**Files:**
- Create: `src/lib/xmasSnow.mjs`, `src/lib/xmasSnow.d.mts`, `src/components/xmas/XmasSnow.tsx`, `src/components/xmas/XmasScene.tsx`, `src/components/xmas/xmas.css`, `src/UI_comp/xmas/{treeline,trees-left,trees-right,bells}.svg`, `src/UI_comp/xmas/curtain-crimson.jpg`
- Test: `src/lib/__tests__/XmasSnow2026_12_23.test.mjs`, `src/components/__tests__/XmasThemeWiring2026_12_23.test.mjs`

**Interfaces (produces):**
- `snowTile({ width, height, count, rMin, rMax, oMin, oMax, seed, shadow?: boolean, soft?: boolean }): string` returns a `data:image/svg+xml,` URL. Same input, same output. A flake crossing an edge is drawn again on the other side, so the tile repeats without a seam.
- `<XmasSnow place="hero" | "card" | "calendar" light={boolean} />`, `aria-hidden`, `pointer-events: none`, three depth layers.
- `<XmasScene />` fills its parent: sky gradient, treeline (bottom, full width), trees left and right pinned to their edges, bells pinned top right, twinkling lights, `<XmasSnow place="card">`.
- CSS state on an ancestor: `[data-xmas="still"]` pauses every `.xmas-*` animation, `[data-xmas="meeting"]` pauses them and hides `.xmas-snow`.

Art comes from `~/natively-xmas-theme/art.py` through a new `export.py` there. Bells swing as one image around the ribbon's top. Below a card width of 520px the bells and the right-hand trees hide (container query).

- [ ] **Step 1: Failing tests**

```js
const a = { width: 600, height: 200, count: 20, rMin: 1, rMax: 2, oMin: .3, oMax: .8, seed: 4 };
assert.equal(snowTile(a), snowTile(a));
assert.notEqual(snowTile(a), snowTile({ ...a, seed: 5 }));
assert.ok(snowTile(a).startsWith('data:image/svg+xml,'));
// seamless: for each circle within r of an edge there is a twin one tile away
```
Source checks on `xmas.css`: `@keyframes` bodies contain only `transform` and `opacity`; a `prefers-reduced-motion: reduce` block sets `animation: none`; `data-xmas` rules exist.

- [ ] **Step 2:** Run both → FAIL. - [ ] **Step 3:** Implement. - [ ] **Step 4:** Run both → PASS.

### Task 3: Launcher, Start button, wordmark

**Files:** Modify `src/components/Launcher.tsx` (hero section 1019, wordmark 1027, detectable pill 1042, CTA 1152 to 1175, cards 1243 and 1251), `src/components/NativelyWordmark.tsx`. Test: the wiring test.

**Interfaces:**
- Consumes: `useXmasTheme`, `XmasSnow`.
- Produces: `NativelyWordmark` prop `starDot?: string` (a colour; the dot of the i becomes a star of that colour). `FeatureSpotlight` prop `festive?: boolean`. `UpcomingCalendarCard` prop `festive?: boolean`.

- [ ] **Step 1: Failing test** (source): `data-xmas` is set only when festive, `meeting` when `isMeetingActive`, `still` when the window is not focused, otherwise `live`; the CTA idle and meeting gradients and glows swap with `festive`; section background classes are unchanged; only `Launcher.tsx` passes `starDot`.
- [ ] **Step 2:** FAIL. - [ ] **Step 3:** Implement. The switch turns green through `--toggle-on-track: #10b981` on its pill. Star colour `#e6b852` dark, `#a8741a` light. - [ ] **Step 4:** PASS.

### Task 4: The two cards

**Files:** Modify `src/components/FeatureSpotlight.tsx` (background block, footer opacity), `src/components/ui/UpcomingCalendarCard.tsx` (root class, backdrop `src`, snow), `src/components/ui/UpcomingCalendarCard.css` (`.cal-xmas` block). Test: the wiring test.

- `festive` feature card: `<XmasScene />` in place of the image, its hover zoom and the `bg-black/20` veil. Text styles stay, footer at 0.8 opacity.
- `.cal-xmas` overrides `--cal-card`, `--cal-ring`, `--cal-rim`, `--cal-shadow`, `--cal-accent`, `--cal-lead` (gold), `--cal-peek` at depths 1 and 2, the edge tints, the tile's cyan weekday and arc, and both `.cal-classic-peek` colours.

- [ ] **Step 1: Failing test** (source): every violet literal in the untouched rules that a linked, empty, loading or sample card can show has a `.cal-xmas` override; both props default to false.
- [ ] **Step 2:** FAIL. - [ ] **Step 3:** Implement. - [ ] **Step 4:** PASS.

### Task 5: Prove it on the real launcher

**Files:** Modify `src/dev/launcherAppPreview.tsx` (URL switches `xmas`, `theme`, `meeting`, `calendar=linked|empty|loading|none`); create `launcherPreviewHarness.html` (dev only, not shipped, like the other harness pages).

- [ ] **Step 1:** Headless screenshots, no app started: six slides, dark and light; calendar linked, empty, loading, not linked; meeting running; 1200 wide and the launcher's minimum width; reduced motion; theme off.
- [ ] **Step 2:** Theme off is pixel-identical to `origin/main`.
- [ ] **Step 3:** Measure text contrast against the rendered card pixels: 4.5:1 or better for body text.
- [ ] **Step 4:** Computed state: snow running when focused, paused when blurred, gone in a meeting, no animation under reduced motion.
- [ ] **Step 5:** `npm run typecheck:ts7`, `npx vite build`, `npm run test:lib`, `npm run test:components`, compared with `origin/main` for any failure that was already there. Then `detect_changes` and a review of the whole diff.
