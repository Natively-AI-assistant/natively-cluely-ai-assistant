// "Last year" for a result the user's material dates to another year (2026-12-20).
//
// Résumé: "Cut finished-goods stock from 41 days of cover to 26 days in 2024." Meeting in March 2027. "Last year that
// work cut finished-goods cover from 41 days to 26" in 14 of 16 replays; two wordings in the prompt did not move it.
// Checked in the stream before the text is shown: on those 16 answers, 14 said it before the check and 0 after.
// NATIVELY_LAST_YEAR_FIX=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { lastYearFixContext, lastYearVerdict, fixLastYear, StreamingLastYearFixer } = await import(pathToFileURL(path.join(dist, 'llm/lastYearFix.js')).href);

const TODAY = '# Today\nIt is Thursday 11 March 2027 where the user is. Read validity dates, deadlines, ages and which version is current against it.';
const RESUME = ['- 2022 to now: Senior Supply Planner, Asantewaa Cocoa Processing, Tema, Ghana. Plan cocoa bean intake and production for 3 processing lines.',
  '- Cut finished-goods stock from 41 days of cover to 26 days in 2024.', '- Raised on-time shipments from 86% to 95%.'].join('\n');
const ctx = lastYearFixContext('system text', `# Evidence\n${RESUME}\n\n${TODAY}\n\n# Question\nWhat does your current job involve?`);
const fix = (text, c = ctx) => fixLastYear(text, c).text;

describe('which sentences are wrong', () => {
  test('two figures of the sentence stand on a line the material dates to 2024', () => {
    assert.equal(lastYearVerdict('Last year we cut finished-goods stock from 41 days of cover to 26.', ctx), 2024);
    assert.equal(lastYearVerdict('Last year that work cut cover from 41 days to 26 and lifted on-time shipments from 86% to 95%.', ctx), 'drop');
  });
  test('left alone: no figures, one figure, figures the material does not date', () => {
    assert.equal(lastYearVerdict('Last year we tightened the planning cycle.', ctx), null);
    assert.equal(lastYearVerdict('Last year we got cover down to 26 days.', ctx), null);
    assert.equal(lastYearVerdict('Last year on-time shipments went from 86% to 95%.', ctx), null);
  });
  test('left alone when the material\'s year IS last year, or is not in the past', () => {
    const c26 = lastYearFixContext(`- Cut stock from 41 days to 26 days in 2026.\n\n${TODAY}`);
    assert.equal(lastYearVerdict('Last year we cut stock from 41 days to 26.', c26), null);
    const c27 = lastYearFixContext(`- Target for 2027: from 41 days to 26 days.\n\n${TODAY}`);
    assert.equal(lastYearVerdict('Last year we cut stock from 41 days to 26.', c27), null);
  });
  test('left alone when the material itself says "last year" for the figure', () => {
    const c = lastYearFixContext(`- Trading since March 2023. Two shops: Mill Lane and the station kiosk. - Turnover last year: $412,000. Profit before tax: $38,500.\n\n${TODAY}`);
    assert.equal(fix('Turnover last year was $412,000, with profit before tax of $38,500.', c), 'Turnover last year was $412,000, with profit before tax of $38,500.');
  });
  test('two lines that give different years for the same figures: left alone', () => {
    const c = lastYearFixContext(`- Cut stock from 41 days to 26 days in 2024.\n- In 2021 stock stood between 41 and 26 days.\n\n${TODAY}`);
    assert.equal(lastYearVerdict('Last year we cut stock from 41 days to 26.', c), null);
  });
});

describe('what is written instead', () => {
  test('every figure dated: the year', () => {
    assert.equal(fix('I run the monthly S&OP meeting. Last year we cut finished-goods stock from 41 days of cover to 26.'), 'I run the monthly S&OP meeting. In 2024 we cut finished-goods stock from 41 days of cover to 26.');
    assert.equal(fix('I run S&OP, and last year we cut stock from 41 days to 26.'), 'I run S&OP, and in 2024 we cut stock from 41 days to 26.');
    assert.equal(fix('We cut stock from 41 days of cover to 26 last year.'), 'We cut stock from 41 days of cover to 26 in 2024.');
    assert.equal(fix('Over the last year we cut stock from 41 days to 26.'), 'In 2024 we cut stock from 41 days to 26.');
  });
  test('an undated figure in the same sentence: the phrase is taken out, nothing new is dated', () => {
    assert.equal(fix('I lead four planners. Last year that work cut cover from 41 days to 26 and lifted on-time shipments from 86% to 95%.'), 'I lead four planners. That work cut cover from 41 days to 26 and lifted on-time shipments from 86% to 95%.');
    assert.equal(fix('I run S&OP, and last year we cut cover from 41 days to 26 and raised on-time shipments to 95%.'), 'I run S&OP, and we cut cover from 41 days to 26 and raised on-time shipments to 95%.');
    assert.equal(fix('We cut cover from 41 days to 26 and reached 95% on time last year.'), 'We cut cover from 41 days to 26 and reached 95% on time.');
    assert.equal(fix('**Last year** we cut cover from 41 days to 26 and reached 95%.').includes('last year'), false);
  });
  test('a form that cannot be taken out cleanly is left as it was', () => {
    const s = 'Compared with last year the cover of 41 days fell to 26 and on-time reached 95%.';
    assert.equal(fix(s), s);
  });
  test('"last year\'s" and other sentences are not touched', () => {
    for (const s of ["Last year's cut from 41 days to 26 still holds.", 'I plan intake for three lines.', 'In 2024 we cut stock from 41 days to 26.'])
      assert.equal(fix(s), s);
  });
  test('code fences pass through', () => {
    const s = 'Here:\n```\nlast year 41 26\n```\nDone.';
    assert.equal(fix(s), s);
  });
});

describe('in the stream', () => {
  const ANSWER = 'I plan cocoa bean intake across **three processing lines** and lead four planners. Last year that work cut finished-goods cover from 41 days to 26 and lifted on-time shipments from 86% to 95%. Happy to go into the S&OP side.';
  const WANT = 'I plan cocoa bean intake across **three processing lines** and lead four planners. That work cut finished-goods cover from 41 days to 26 and lifted on-time shipments from 86% to 95%. Happy to go into the S&OP side.';
  test('the same result whatever the size of the pieces, and nothing shown is taken back', () => {
    let sizes = 0;
    for (const size of [1, 2, 3, 5, 7, 11, 23, 64, 500]) {
      const f = new StreamingLastYearFixer(ctx); let out = ''; const seen = [];
      for (let i = 0; i < ANSWER.length; i += size) { out += f.feed(ANSWER.slice(i, i + size)); seen.push(out); }
      out += f.finish();
      assert.equal(out, WANT, 'size ' + size);
      for (const partial of seen) assert.ok(WANT.startsWith(partial), 'size ' + size + ': shown text is a prefix of the final text');
      assert.equal(f.fixed, 1);
      sizes++;
    }
    assert.equal(sizes, 9);
  });
  test('text without the phrase is not held back: each piece comes out with at most a few letters kept', () => {
    const f = new StreamingLastYearFixer(ctx); const text = 'I plan intake for three lines and lead four planners in Tema.'; let out = '';
    for (let i = 0; i < text.length; i += 4) { out += f.feed(text.slice(i, i + 4)); assert.ok(text.slice(0, i + 4).length - out.length <= 20); }
    assert.equal(out + f.finish(), text);
  });
  test('a sentence that never ends is let go at the end of the answer', () => {
    const f = new StreamingLastYearFixer(ctx);
    assert.equal(f.feed('Last year we cut stock from 41 days to 26') + f.finish(), 'In 2024 we cut stock from 41 days to 26');
  });
});

describe('when it does nothing', () => {
  test('no "# Today" line in the prompt: no context, the text passes untouched', () => {
    assert.equal(lastYearFixContext(`# Evidence\n${RESUME}`), null);
    const f = new StreamingLastYearFixer(null);
    assert.equal(f.feed('Last year we cut stock from 41 days to 26.') + f.finish(), 'Last year we cut stock from 41 days to 26.');
  });
  test('the switch', () => {
    process.env.NATIVELY_LAST_YEAR_FIX = '0';
    try { assert.equal(lastYearFixContext(`# Evidence\n${RESUME}\n\n${TODAY}`), null); } finally { delete process.env.NATIVELY_LAST_YEAR_FIX; }
  });
});
