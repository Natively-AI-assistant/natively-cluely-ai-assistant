// "Last year I also ran 36 fabric supplier audits" (2026-12-20).
//
// The résumé: "Ran 36 fabric supplier audits in 2025." The interview is in March 2027, so 2025 is not last year. The
// check that runs before an answer is shown asked for two figures shared with a dated line; this sentence has one,
// so it went through, and "36 audits last year" was then repeated in two later answers of the same recording. A
// figure together with the thing it counts ties a sentence to a line as well ("36 ... audits" in both).
// NATIVELY_LAST_YEAR_ONE_FIGURE=0 turns this part off.
// String work only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { lastYearFixContext, fixLastYear, countedThings, StreamingLastYearFixer } = await import(pathToFileURL(path.join(dist, 'llm/lastYearFix.js')).href);
const off = (fn) => { process.env.NATIVELY_LAST_YEAR_ONE_FIGURE = '0'; try { return fn(); } finally { delete process.env.NATIVELY_LAST_YEAR_ONE_FIGURE; } };

const TODAY = '# Today\nIt is Thursday 11 March 2027 where the user is. Read validity dates against it.';
const RESUME = ['- QA Lead, Kelani Knitwear, 2021 to now: quality for 2 factories, leading 12 inline and final inspectors.', '- Ran 36 fabric supplier audits in 2025.', '- Certificate: ISO 9001 Internal Auditor, Lanka Quality Institute, 2020.', '- Trained 40 new operators in 2026.'].join('\n');
const ctx = () => lastYearFixContext(`${TODAY}\n${RESUME}`);
const fix = (text) => fixLastYear(text, ctx());

describe('a figure and the thing it counts', () => {
  test('read from a line', () => {
    assert.deepEqual(countedThings('Ran 36 fabric supplier audits in 2025.').map((c) => [c.figure, [...c.things]]), [[36, ['fabri', 'suppl', 'audit']]]);
    assert.deepEqual(countedThings('leading 12 inline and final inspectors').map((c) => [c.figure, [...c.things]]), [[12, ['inlin', 'final', 'inspe']]]);
    assert.deepEqual(countedThings('about 9 audits, and 4.5 percent').map((c) => c.figure), []);
  });
});

describe('"last year" for a line dated to another year', () => {
  test('the recorded sentences', () => {
    assert.deepEqual(fix('Last year I also ran 36 fabric supplier audits.'), { text: 'In 2025 I also ran 36 fabric supplier audits.', fixed: 1 });
    assert.deepEqual(fix('What I do bring is fabric supplier auditing, 36 audits last year, plus my ISO 9001 internal auditor training.'),
      { text: 'What I do bring is fabric supplier auditing, 36 audits, plus my ISO 9001 internal auditor training.', fixed: 1 });
    assert.equal(fix('What I do bring is fabric supplier auditing, **36 audits last year**, plus my ISO 9001 internal auditor training.').text, 'What I do bring is fabric supplier auditing, **36 audits**, plus my ISO 9001 internal auditor training.');
    assert.equal(fix('What I do have is the auditing discipline behind it, including **36 fabric supplier audits** last year.').text, 'What I do have is the auditing discipline behind it, including **36 fabric supplier audits** in 2025.');
  });
  test('"36 of them last year": the things stand before the comma', () => {
    assert.equal(fix('I lead a team of 12 inspectors, and I run the fabric supplier audits, 36 of them last year.').text, 'I lead a team of 12 inspectors, and I run the fabric supplier audits, 36 of them.');
    assert.equal(fix('We ran a few marathons, 36 of them last year.').fixed, 0);
  });
  test('the app\'s own earlier answer is not the user\'s wording: it does not excuse the next one', () => {
    const later = lastYearFixContext(`${TODAY}\n${RESUME}\n# Conversation so far\nAssistant: Last year I also ran 36 fabric supplier audits.`);
    assert.equal(fixLastYear('I ran 36 fabric supplier audits last year.', later).text, 'I ran 36 fabric supplier audits in 2025.');
    const said = lastYearFixContext(`${TODAY}\n${RESUME}\n# Conversation so far\n[ME]: Last year I also ran 36 fabric supplier audits.`);
    assert.equal(fixLastYear('I ran 36 fabric supplier audits last year.', said).fixed, 0, 'the user said it that way aloud: left alone');
  });
  test('in a stream, cut anywhere, the shown text is the same', () => {
    const answer = 'I lead quality for two factories. Last year I also ran 36 fabric supplier audits. That is the nearest I have.';
    for (const size of [1, 3, 7, 20, 200]) { const f = new StreamingLastYearFixer(ctx()); let out = ''; for (let i = 0; i < answer.length; i += size) out += f.feed(answer.slice(i, i + size)); out += f.finish();
      assert.equal(out, 'I lead quality for two factories. In 2025 I also ran 36 fabric supplier audits. That is the nearest I have.', `chunk ${size}`); }
  });
  test('off: as before', () => {
    assert.equal(off(() => fix('Last year I also ran 36 fabric supplier audits.')).fixed, 0);
  });
});

describe('left alone', () => {
  test('the line\'s year IS last year', () => {
    assert.equal(fix('Last year I trained 40 new operators.').fixed, 0);
  });
  test('the line gives a period, not a year: what holds since 2021 also held last year', () => {
    assert.equal(fix('Last year I led 12 inspectors across two factories.').fixed, 0);
  });
  test('the figure counts something else, or stands in another part of the sentence', () => {
    assert.equal(fix('Last year we ran 36 marathons for charity.').fixed, 0);
    assert.equal(fix('I ran 36 audits, and last year we changed suppliers.').fixed, 0);
    assert.equal(fix('My ISO 9001 internal auditor training helped a lot last year.').fixed, 0);
  });
  test('a small count, no figure, or the material saying "last year" itself', () => {
    assert.equal(fix('Last year I ran 6 audits.').fixed, 0);
    assert.equal(fix('Last year I ran many supplier audits.').fixed, 0);
    assert.equal(fixLastYear('Last year I ran 36 fabric supplier audits.', lastYearFixContext(`${TODAY}\n- Ran 36 fabric supplier audits last year.\n- Ran 36 fabric supplier audits in 2025.`)).fixed, 0);
  });
  test('two different years for the same thing: not decided', () => {
    assert.equal(fixLastYear('Last year I ran 36 fabric supplier audits.', lastYearFixContext(`${TODAY}\n- Ran 36 fabric supplier audits in 2025.\n- Ran 36 fabric supplier audits in 2023.`)).fixed, 0);
  });
  test('no "# Today" line: nothing is checked', () => {
    assert.equal(fixLastYear('Last year I also ran 36 fabric supplier audits.', lastYearFixContext(RESUME)).fixed, 0);
  });
});
