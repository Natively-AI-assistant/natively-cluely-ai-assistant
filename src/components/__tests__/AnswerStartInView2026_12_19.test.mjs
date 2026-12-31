// Issue #854: Settings › Overlay › "Keep the answer's start in view". An
// answer the user asked for is followed only until its first line reaches the
// top of the view; scrolling by hand or "Jump to latest" hands control back.
// The geometry and the hold's life are pure (src/lib/scrollFollow.mjs, tested
// in src/lib/__tests__/scrollFollow.test.mjs); this file pins the wiring.
//
// Run with: node --experimental-strip-types --test src/components/__tests__/AnswerStartInView2026_12_19.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const overlay = () => read('components/NativelyInterface.tsx');

const rowBlock = () => {
  const src = read('components/settings/OverlaySettings.tsx');
  const start = src.indexOf('const AnswerStartInViewRow');
  const end = src.indexOf('const ScreenshotQuestionRow', start);
  assert.ok(start > 0 && end > start, 'AnswerStartInViewRow found');
  return { src, block: src.slice(start, end) };
};

test('the Settings row is a plain toggle row on the overlay surface only', () => {
  const { src, block } = rowBlock();
  assert.match(block, /useKeepAnswerStartInView\(\)/);
  assert.match(block, /<SettingsRow[\s\S]*control=\{\s*<SettingsToggle/);
  assert.match(block, /onChange=\{\(\) => setEnabled\(!enabled\)\}/);
  // Once: the overlay branch. The notepad has its own chat.
  assert.equal((src.match(/<AnswerStartInViewRow \/>/g) || []).length, 1);
  const overlayBranch = src.slice(src.indexOf("if (surface === 'notepad')"));
  const notepadBranch = overlayBranch.slice(0, overlayBranch.indexOf('return (\n        <div className="space-y-6 animated fadeIn" data-settings-stagger>\n            {switcher}\n            <section>\n                <div className="flex'));
  assert.doesNotMatch(notepadBranch, /AnswerStartInViewRow/);
});

test('every string in the row is translated, and the table has no leftover rows', async () => {
  const { block } = rowBlock();
  const used = [...new Set([...block.matchAll(/\bt\((['"])((?:(?!\1)[^\\]|\\.)+)\1\)/g)].map((m) => m[2].replace(/\\'/g, "'")))];
  assert.equal(used.length, 2, `found ${used.length} strings`);
  const table = await import(pathToFileURL(path.join(SRC, 'i18n.answerStartInView.ts')).href);
  const rows = new Set(table.ANSWER_START_IN_VIEW_EN);
  for (const s of used) assert.ok(rows.has(s), `no translation row for: ${s}`);
  for (const r of rows) assert.ok(used.includes(r), `leftover row: ${r}`);
  const i18n = read('i18n.tables.ts');
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) {
    const column = table[`ANSWER_START_IN_VIEW_${lang}`];
    for (const s of used) assert.ok(column[s] && column[s] !== s, `${lang} missing: ${s}`);
    assert.match(i18n, new RegExp(`\\.\\.\\.ANSWER_START_IN_VIEW_${lang},`));
  }
});

test('the preference is off by default and read from storage at use time', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    const mod = await import(pathToFileURL(path.join(SRC, 'lib/answerStartInView.ts')).href);
    assert.equal(mod.getKeepAnswerStartInView(), false);
    mod.setKeepAnswerStartInView(true);
    assert.equal(store.get(mod.ANSWER_START_IN_VIEW_KEY), 'on');
    assert.equal(mod.getKeepAnswerStartInView(), true);
    // Another window (Settings is in the launcher) turned it off: the overlay reads storage.
    store.set(mod.ANSWER_START_IN_VIEW_KEY, 'off');
    assert.equal(mod.getKeepAnswerStartInView(), false);
  } finally {
    delete globalThis.localStorage;
  }
});

test('the hold is set only where a user-started answer gets its placeholder', () => {
  const src = overlay();
  const sets = [...src.matchAll(/answerStartHoldIdRef\.current = getKeepAnswerStartInView\(\) \? placeholderId : null;/g)];
  assert.equal(sets.length, 4);
  // Every placeholder a press on this desktop opens holds: quick actions and
  // What to Answer, Direct Assist, Speak → Answer, and a typed question with
  // Direct Assist off (the last two were missed until a live run, 12-19).
  // The phone-mirror question (`${userId}-reply`) is asked on the phone and
  // keeps the ordinary follow.
  const phoneAt = src.indexOf('onPhoneMirrorIncomingChat(');
  const phoneEnd = src.indexOf('streamingMsgIdRef.current = placeholderId;', phoneAt);
  let opened = 0;
  for (const m of src.matchAll(/streamingMsgIdRef\.current = placeholderId;/g)) {
    if (m.index === phoneEnd) continue;
    opened += 1;
    const after = src.slice(m.index, m.index + 260);
    assert.match(after, /answerStartHoldIdRef\.current = getKeepAnswerStartInView\(\) \? placeholderId : null;/, `placeholder at offset ${m.index} sets no hold`);
  }
  assert.equal(opened, 4);
  assert.doesNotMatch(src.slice(phoneEnd, phoneEnd + 260), /answerStartHoldIdRef/);
  const placeholder = src.slice(src.indexOf('const prepareIntelligenceStreamPlaceholder'), src.indexOf('const prepareIntelligenceStreamPlaceholder') + 2500);
  assert.match(placeholder, /streamingMsgIdRef\.current = placeholderId;\s*\/\/[^\n]*\n\s*answerStartHoldIdRef\.current = getKeepAnswerStartInView\(\)/);
  const direct = src.slice(src.indexOf('const beginDirectAssist = useCallback'), src.indexOf('const beginDirectAssist = useCallback') + 4000);
  assert.match(direct, /answerStartHoldIdRef\.current = getKeepAnswerStartInView\(\) \? placeholderId : null;/);
  // Auto Answer's first-token path reserves its own id and never holds.
  const reserved = src.slice(src.indexOf('const reservedId = genMessageId();'), src.indexOf('const reservedId = genMessageId();') + 400);
  assert.doesNotMatch(reserved, /answerStartHoldIdRef/);
  // An Auto Answer arriving over a held start keeps the view and raises the pill.
  const firstToken = src.slice(src.indexOf('const heldContainer = scrollContainerRef.current;'), src.indexOf('const reservedId = genMessageId();'));
  assert.match(firstToken, /isAnswerStartHoldBinding\(heldContainer\)\) \{\s*armAutoScrollInterrupt\(\);\s*setJumpToLatestVisible\(true\);/);
});

test('every follow write goes through followTargetFor, so none can undo a hold', () => {
  const src = overlay();
  // The only bottom writes left are none: each follow path asks followTargetFor.
  assert.doesNotMatch(src, /\.scrollTop = (?:c|live|container)\.scrollHeight - (?:c|live|container)\.clientHeight/);
  for (const site of ['const pinScrollBottomIfNeeded', 'const scrollToLatest', 'const followStreamBottom']) {
    const body = src.slice(src.indexOf(site), src.indexOf(site) + 2200);
    assert.match(body, /followTargetFor\(/, site);
  }
  assert.match(src, /live\.scrollTop = followTargetFor\(live\);/);
  assert.match(src, /const target = followTargetFor\(c\);\s*c\.scrollTop = target;/);
});

test('the hold is dropped by the reader, the pill, a reset, never by resumeAutoScroll', () => {
  const src = overlay();
  const resume = src.slice(src.indexOf('const resumeAutoScroll = useCallback'), src.indexOf('const lastClientHeightRef'));
  assert.doesNotMatch(resume, /answerStartHoldIdRef/);
  // A scroll either way ends the hold, so a later return to the bottom
  // follows the bottom instead of jumping back up to the held start.
  const arm = src.slice(src.indexOf('const armAutoScrollInterrupt = useCallback'), src.indexOf('const resumeAutoScroll = useCallback'));
  assert.match(arm, /answerStartHoldIdRef\.current = null;/);
  const jump = src.slice(src.indexOf('const handleJumpToLatest'), src.indexOf('const handleJumpToLatest') + 500);
  assert.match(jump, /releaseAnswerStartHold\(\);\s*resumeAutoScroll\(\);/);
  const toLatest = src.slice(src.indexOf('const scrollToLatest'), src.indexOf('const scrollToLatest') + 800);
  assert.match(toLatest, /releaseAnswerStartHold\(\);/);
  const reset = src.slice(src.indexOf('const resetChatState = useCallback'), src.indexOf('const resetChatState = useCallback') + 400);
  assert.match(reset, /releaseAnswerStartHold\(\);/);
  const session = src.slice(src.indexOf('onSessionReset((payload)'), src.indexOf('onSessionReset((payload)') + 900);
  assert.match(session, /releaseAnswerStartHold\(\);\s*resumeAutoScroll\(\);/);
  // Moving down by hand: wheel, the scroll event, and the per-frame follow all detach.
  const wheel = src.slice(src.indexOf('const handleWheelIntent'), src.indexOf('const handleJumpToLatest'));
  assert.match(wheel, /isAnswerStartHoldBinding\(container\)[\s\S]*detachFromAnswerStart\(\)/);
  const scrollEvent = src.slice(src.indexOf('const handleScrollInterrupt'), src.indexOf('const handleWheelIntent'));
  assert.match(scrollEvent, /detectExternalDownwardScroll\([\s\S]*detachFromAnswerStart\(\)/);
  const follow = src.slice(src.indexOf('const followStreamBottom'), src.indexOf('const followStreamBottom') + 1500);
  assert.match(follow, /detectExternalDownwardScroll\([\s\S]*detachFromAnswerStart\(\)/);
});

test('each chat row carries its id, which is how the held row is found', () => {
  const src = overlay();
  assert.match(src, /<div className="w-full min-w-0" data-msg-id=\{msg\.id\}/);
  assert.match(src, /querySelector<HTMLElement>\(`\[data-msg-id="\$\{CSS\.escape\(holdId\)\}"\]`\)/);
});

test('Code Hint drops an earlier hold before its answer arrives, and is followed to its end', () => {
  // Review 12-19: a finished held answer stays active, so a code hint with no
  // screenshot (no scrollToLatest, no placeholder then) hit the Auto Answer arm
  // in queueToken and streamed below the fold.
  const src = overlay();
  const at = src.indexOf('const handleCodeHint = async () => {');
  const body = src.slice(at, src.indexOf('const handleBrainstorm = async () => {'));
  assert.ok(at > 0);
  const release = body.indexOf('releaseAnswerStartHold();');
  assert.ok(release > 0, 'handleCodeHint releases the hold');
  assert.ok(release < body.indexOf('setMessages('), 'before the question card is added');
  // Since 2026-12-25 it has a row of its own, as Brainstorm (the hint landed under whatever
  // was asked meanwhile). That row's hold goes at once: Code Hint never kept its start in view.
  assert.match(body, /const answerRowId = prepareIntelligenceStreamPlaceholder\('what_to_answer'\);\s*namedAnswerRowRef\.current\.code_hint = answerRowId;\s*releaseAnswerStartHold\(\);/);
});
