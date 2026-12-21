/**
 * ServerNoticeCard.test.mjs
 *
 * The server notice card (2026-12-20) draws a message the server signed, so
 * what it may draw is the security boundary in the renderer. This runner has
 * no JSX renderer: the wiring is asserted on source text, in the style of
 * GenieModal.test.mjs. The decisions the card makes (re-validation, which
 * pictures, countdown, button routes, colours) are pure and EXECUTED in
 * src/lib/notices/__tests__/noticeView.test.mjs.
 *
 * Run: node --test src/components/notices/__tests__/ServerNoticeCard.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(__dirname, '../../..');
const read = rel => readFileSync(resolve(SRC, rel), 'utf8');
// Source with comments removed, so a comment cannot satisfy (or trip) a check.
const code = rel => read(rel)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/[^\n]*$/gm, '')
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '');

const NOTICES_DIR = resolve(SRC, 'components/notices');
function noticeFiles(dir = NOTICES_DIR) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== '__tests__') out.push(...noticeFiles(p)); continue; }
    if (/\.(tsx?|mjs|js|jsx)$/.test(name)) out.push(p);
  }
  return out;
}
const CARD = 'components/notices/ServerNoticeCard.tsx';
const BLOCKS = 'components/notices/noticeBlocks.tsx';
const HOST = 'components/onboarding/OrchestratedToasterHost.tsx';
const APP = 'App.tsx';

// ─── What the card may draw ──────────────────────────────────────

test('the notice card files exist', () => {
  const names = noticeFiles().map(p => p.slice(NOTICES_DIR.length + 1));
  assert.ok(names.includes('ServerNoticeCard.tsx'), names.join(', '));
  assert.ok(names.includes('noticeBlocks.tsx'), names.join(', '));
});

test('no HTML from the server: no dangerouslySetInnerHTML, iframe or webview in the notice card', () => {
  for (const file of noticeFiles()) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /dangerouslySetInnerHTML/, file);
    assert.doesNotMatch(src, /<iframe/i, file);
    assert.doesNotMatch(src, /<webview/i, file);
    assert.doesNotMatch(src, /\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|\beval\(|new Function\(/, file);
  }
});

test('no class names or CSS strings from the payload: the notice card sets no className at all', () => {
  for (const file of noticeFiles()) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /className\s*=/, file);
    assert.doesNotMatch(src, /cssText|style\s*=\s*\{\s*[a-z]+\.style\b/, file);
  }
});

test('pictures come only from the data: URLs main handed over', () => {
  for (const file of noticeFiles()) {
    const src = code(file.slice(SRC.length + 1));
    const srcs = src.match(/\bsrc=\{[^}]*\}/g) ?? [];
    for (const s of srcs) assert.equal(s, 'src={dataUrl}', `${file}: ${s}`);
    assert.doesNotMatch(src, /backgroundImage|url\(/, file);
  }
});

test('every block type the schema accepts has a renderer case', () => {
  const schema = read('lib/notices/noticeSchema.mjs');
  const fn = schema.slice(schema.indexOf('function normalizeBlock'), schema.indexOf('function normalizeSidePanel'));
  const types = [...fn.matchAll(/case '([a-z_]+)':/g)].map(m => m[1]);
  assert.ok(types.length >= 10, `parsed ${types.length} block types from the schema`);
  const blocks = code(BLOCKS);
  const cases = new Set([...blocks.matchAll(/case '([a-z_]+)':/g)].map(m => m[1]));
  for (const t of types) assert.ok(cases.has(t), `noticeBlocks.tsx has no case '${t}'`);
  for (const c of cases) assert.ok(types.includes(c), `noticeBlocks.tsx draws '${c}', which the schema does not accept`);
});

test('text is drawn as text nodes; a newline in text is kept by white-space, not markup', () => {
  const blocks = code(BLOCKS);
  assert.match(blocks, /whiteSpace:\s*'pre-line'/);
});

test('no platform branches in the notice card (CLAUDE.md)', () => {
  for (const file of noticeFiles()) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /process\.platform|electronAPI\??\.platform/, file);
  }
});

// ─── The frame ───────────────────────────────────────────────────

test('the card is the fixed 600 x 440 frame, through GenieModal, like the permissions card', () => {
  const card = code(CARD);
  assert.match(card, /<GenieModal\b/);
  assert.match(card, /wrapStyle=\{\{\s*width:\s*'600px',\s*maxWidth:\s*'92vw'\s*\}\}/);
  assert.match(card, /height:\s*`\$\{CARD_H\}px`|height:\s*'440px'/);
  assert.match(card, /const CARD_H = 440;/);
});

test('with a side panel: a 60/40 split with the inset panel of the permissions card', () => {
  const card = code(CARD);
  assert.match(card, /padding:\s*'8px 8px 8px 0'/);
  assert.match(card, /borderRadius:\s*'14px'/);
  assert.match(card, /flex:\s*'0 0 40%'/);
});

test('long content cannot push the buttons out: the content column hides its overflow and the buttons sit at its bottom', () => {
  const card = code(CARD);
  assert.match(card, /overflow:\s*'hidden'/);
  assert.match(card, /marginTop:\s*'auto'/);
  assert.match(card, /type === 'buttons'/);
});

test('the card re-validates before drawing and never draws a failed payload', () => {
  const card = code(CARD);
  assert.match(card, /prepareNotice\(/);
  assert.match(card, /onRenderFailed/);
  const lib = read('lib/notices/noticeView.mjs');
  assert.match(lib, /validatePayload\(/);
});

test('colours come from the validated style for the resolved theme', () => {
  const card = code(CARD);
  assert.match(card, /useResolvedTheme\(\)/);
  assert.match(card, /style\[\s*isLight \? 'light' : 'dark'\s*\]|isLight \? style\.light : style\.dark/);
});

test('item 18: a colour panel draws color_dark in the dark theme (panelColor), and its close ink follows', () => {
  const card = code(CARD);
  assert.match(card, /const panelFill = panelColor\(panel, isLight \? 'light' : 'dark'\)/);
  assert.match(card, /background: panelFill \?\?/);
  assert.match(card, /ink: inkOn\(panelFill\)/);
  assert.doesNotMatch(card, /panel\.color\b/, 'never the light colour alone');
});

test('close: a button at the top right, Escape and the backdrop; no focus rings', () => {
  const card = code(CARD);
  assert.match(card, /aria-label="Close"/);
  assert.match(card, /position:\s*'absolute',\s*top:\s*`\$\{inset\}px`,\s*right:\s*`\$\{inset\}px`/);
  assert.match(card, /inset=\{8\}/);
  assert.match(card, /e\.key === 'Escape'/);
  assert.match(card, /removeEventListener\('keydown'/);
  assert.match(card, /onBackdropClick=/);
  for (const file of noticeFiles()) {
    const src = code(file.slice(SRC.length + 1));
    assert.doesNotMatch(src, /outline:(?!\s*'none')|outlineOffset|focusRing/, file);
  }
  assert.match(code(BLOCKS), /outline:\s*'none'/);
  assert.match(card, /outline:\s*'none'/);
});

test('item 16: focus moves into the dialog on open (first primary button, else the card) and goes back on close; still no ring', () => {
  const card = code(CARD);
  assert.match(card, /cardRef=\{cardRef\}/);
  assert.match(card, /tabIndex: -1/);
  assert.match(card, /querySelector<HTMLElement>\('button\[data-notice-primary\]'\) \?\? card/);
  assert.match(card, /target\.focus\(\{ preventScroll: true \}\)/);
  assert.match(card, /const previous = document\.activeElement instanceof HTMLElement/);
  assert.match(card, /previous\.isConnected && focusStillOurs[\s\S]{0,80}previous\.focus\(\{ preventScroll: true \}\)/);
  // the focus target never draws a ring
  assert.match(card, /outline: 'none',\s*\} as React\.CSSProperties\}\s*cardRef=\{cardRef\}/);
  const blocks = code(BLOCKS);
  assert.match(blocks, /data-notice-primary=\{button\.style === 'primary' \? '' : undefined\}/);
  assert.match(blocks, /outline: 'none'/);
  for (const src of [card, blocks]) assert.doesNotMatch(src, /focus-visible:ring|outline: '[1-9]|boxShadow:[^\n]*focus/);
});

test('review 2 item 2: focus moves from GenieModal onOpened (the card is hidden while the genie plays), the restore stays in cleanup, scripted focus shows no hover look', () => {
  const card = code(CARD);
  // the move runs when the card has landed, not on a frame after visible flips
  assert.match(card, /onOpened=\{focusIntoCard\}/);
  const effect = card.slice(card.indexOf('const previous = document.activeElement'), card.indexOf('}, [visible, notice.campaignId]);', card.indexOf('const previous = document.activeElement')));
  assert.doesNotMatch(effect, /requestAnimationFrame|\.focus\(\{ preventScroll: true \}\);\s*\} catch \{ \/\* not focusable/, 'the effect only remembers and restores');
  assert.match(effect, /return \(\) => \{[\s\S]*previous\.focus\(/);
  assert.doesNotMatch(card, /requestAnimationFrame\(/);
  const move = card.slice(card.indexOf('const focusIntoCard = () => {'), card.indexOf('useEffect(', card.indexOf('const focusIntoCard = () => {')));
  assert.match(move, /target\.dataset\.noticeScriptedFocus = '1';\s*target\.focus\(/);
  const blocks = code(BLOCKS);
  assert.match(blocks, /onFocus=\{\(e\) => \{ if \(!e\.currentTarget\.dataset\.noticeScriptedFocus && e\.currentTarget\.matches\(':focus-visible'\)\) setActive\(true\); \}\}/);
  assert.match(blocks, /onBlur=\{\(e\) => \{ delete e\.currentTarget\.dataset\.noticeScriptedFocus; setActive\(false\); \}\}/);
  // GenieModal really calls onOpened once the card has poured out
  const genie = read('components/ui/GenieModal.tsx');
  assert.match(genie, /onOpened: \(\) => \{ landedRef\.current = true; onOpened\?\.\(\); \}/);
});

test('buttons are real buttons', () => {
  const blocks = code(BLOCKS);
  assert.match(blocks, /<button\b[^>]*type="button"/);
});

test('the countdown ticks once a second, stops at zero and cleans up', () => {
  const blocks = code(BLOCKS);
  assert.match(blocks, /setInterval\([^]*?,\s*1000\)/);
  assert.match(blocks, /clearInterval\(/);
  assert.match(blocks, /countdownMsLeft\(/);
  assert.match(blocks, /formatCountdown\(/);
});

// ─── The host ────────────────────────────────────────────────────

test('the host renders the card for server_notice', () => {
  const host = code(HOST);
  assert.match(host, /case 'server_notice':/);
  assert.match(host, /<ServerNoticeCard\b/);
});

test('the host records shown, clicked (with the button id), closed and render_failed', () => {
  const host = code(HOST);
  assert.match(host, /noticesRecord\?\.\(/);
  assert.match(host, /recordNotice\([^)]*'shown'/);
  assert.match(host, /recordNotice\([^)]*'clicked',\s*\{\s*buttonId:/);
  assert.match(host, /recordNotice\([^)]*'closed'/);
  assert.match(host, /recordNotice\([^)]*'render_failed'/);
});

test('item 4: every record carries the version the host drew (the pinned notice), not the latest one', () => {
  const host = code(HOST);
  assert.match(host, /noticesRecord\?\.\(drawn\.campaignId, event, \{ \.\.\.meta, version: drawn\.version \}\)/);
  for (const ev of ['shown', 'clicked', 'closed', 'render_failed']) {
    assert.match(host, new RegExp(`recordNotice\\(forced, drawn, '${ev}'`), ev);
  }
  assert.match(host, /const drawn = pinnedRef\.current;/);
});

test('the host routes button actions through the existing openers', () => {
  const host = code(HOST);
  assert.match(host, /openExternal\?\.\([^)]*\{\s*surface:\s*'server_notice'\s*\}/);
  assert.match(host, /noticeActionRoute\(/);
  assert.match(host, /openSettings\(route\.tab\)/);
  assert.match(host, /requestUpdateCard\(\(\) => openSettings\('about'\)\)/);
});

test('server_notice is a known funnel surface, so a notice\'s checkout link is not tagged "other"', async () => {
  const { SURFACES } = await import(new URL('../../../lib/funnel/funnelCatalog.mjs', import.meta.url).href);
  assert.ok(SURFACES.includes('server_notice'));
  // the main process keeps only known surfaces (anything else becomes 'other')
  const ipc = readFileSync(resolve(SRC, '../electron/ipcHandlers.ts'), 'utf8');
  assert.match(ipc, /\(FUNNEL_SURFACES as readonly string\[\]\)\.includes\(v\) \? v : 'other'/);
});

test('every way out completes the card in the orchestrator and asks main for the next notice', () => {
  const host = code(HOST);
  assert.match(host, /refreshServerNotice/);
  // finding 2 (2026-12-21): a closed notice completes the stage without the
  // per-launch dismissal, so another campaign can show later in the launch;
  // only a forced (dev) showing, which main does not record, is dismissed
  const finish = host.slice(host.indexOf('const finish = () => {'), host.indexOf('const finish = () => {') + 300);
  assert.match(finish, /if \(forced\) orch\.markDismissed\('server_notice'\);\s*else orch\.markCompleted\('server_notice'\);/);
  // main has nothing on the stale path: completed, not dismissed
  assert.match(host, /if \(!n\) orch\.markCompleted\('server_notice'\);/);
});

test('the generic card recorder leaves server_notice to main (notices:record writes its ledger entry)', () => {
  const host = code(HOST);
  assert.match(host, /if \(activeId === 'server_notice'\) \{ recorder\.end\(\); return; \}/);
});

test('a stale notice is never drawn: a campaign other than the orchestrator\'s is refreshed first', () => {
  const host = code(HOST);
  assert.match(host, /serverNotice\?\.campaignId/);
  assert.match(host, /notice\.campaignId !== /);
});

// ─── App: where the notice comes from ───────────────────────────

test('the launcher asks main for a check on mount and focus, without awaiting it in a render path', () => {
  const app = code(APP);
  assert.match(app, /noticesCheckIfDue\?\.\(\)/);
  assert.doesNotMatch(app, /await\s+[\w.?]*noticesCheckIfDue/);
  assert.match(app, /noticesGetCurrent\?\.\(\)/);
  assert.match(app, /onNoticesChanged\?\.\(/);
  assert.match(app, /setOrchestratorUserState\(\{\s*serverNotice:/);
  assert.match(app, /refreshServerNotice=\{/);
});

test('the update button asks for the update card through UpdateBanner, with Settings > About when there is no release', () => {
  const banner = code('components/UpdateBanner.tsx');
  assert.match(banner, /export function requestUpdateCard\(onNoRelease\?: \(\) => void\)/);
  assert.match(banner, /updateRequest\.request\(onNoRelease\)/);
  assert.match(banner, /checkForUpdates/);
  assert.match(banner, /const asked = updateRequest\.available\(\);/);
  assert.match(banner, /onUpdateNotAvailable(\?\.)?\(\(\) => updateRequest\.noRelease\(\)\)/);
  const onError = banner.slice(banner.indexOf('onUpdateError('), banner.indexOf('onUpdateError(') + 400);
  assert.match(onError, /updateRequest\.noRelease\(\)/);
  assert.doesNotMatch(banner, /userAskedRef/);
});

test('item 17: the request is tied to its own check and ends when UpdateBanner unmounts', () => {
  const banner = code('components/UpdateBanner.tsx');
  assert.match(banner, /const req = updateRequest\.request\(onNoRelease\);/);
  assert.match(banner, /\.then\(\(r\) => updateRequest\.checkFinished\(req, [\s\S]{0,80}?success !== false\)\)/);
  assert.match(banner, /\.catch\(\(\) => updateRequest\.checkFinished\(req, false\)\)/);
  assert.match(banner, /onUpdateChecking\?\.\(\(\) => updateRequest\.checkStarted\(\)\)/);
  const cleanup = banner.slice(banner.indexOf('unsubChecking?.();'), banner.indexOf('unsubChecking?.();') + 300);
  assert.match(cleanup, /updateRequest\.cancel\(\);/);
});

test('App reads a notice into state only when it changed (campaign or picture set)', () => {
  const app = code(APP);
  assert.match(app, /noticeIdentity\(notice\)/);
  const read = app.slice(app.indexOf('const readCurrent'), app.indexOf('refreshServerNoticeRef.current = readCurrent'));
  assert.ok(read.indexOf('identity === lastIdentity') > -1 && read.indexOf('identity === lastIdentity') < read.indexOf('setServerNotice('),
    'unchanged notices return before any state write');
});
