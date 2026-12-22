// A weekday said next to a date is checked against the calendar before it is shown (2026-12-19).
//
// The dinner is on Saturday 17 April 2027; asked for the date ten days before, the answer now and then said "Tuesday
// 7 April". 7 April 2027 is a Wednesday (2026's was a Tuesday). Seen in 2 of 14 recordings of that meeting; telling
// the model to count the weekday changed nothing. Code replaces the weekday word, in the stream, before the first
// paint. Over 16,433 recorded answers it changes exactly those two and nothing else.
//
// NATIVELY_WEEKDAY_FIX=0 turns it off. Run: npm run build:electron, then node --test this file.
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixWeekdays, weekdayFixContext, StreamingWeekdayFixer, WEEKDAY_FIX_BACK_DAYS, WEEKDAY_FIX_AHEAD_DAYS, WEEKDAY_FIX_HOLD_CHARS } from '../../../dist-electron/electron/llm/weekdayFix.js';
import { LLMHelper } from '../../../dist-electron/electron/LLMHelper.js';
import { todayNotice } from '../../../dist-electron/electron/context-intelligence/generation/prompt-composer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const TODAY = '# Today\nIt is Thursday 11 March 2027 where the user is. Read validity dates against it.';
const prompt = (extra = '') => `# Evidence\n${extra}\n\n${TODAY}\n\n# Question\nWhat date would that be?`;
const ctx = (extra = '') => weekdayFixContext(prompt(extra));
const fix = (text, extra = '') => fixWeekdays(text, ctx(extra));
const off = (fn) => { process.env.NATIVELY_WEEKDAY_FIX = '0'; try { return fn(); } finally { delete process.env.NATIVELY_WEEKDAY_FIX; } };

describe('the weekday is replaced when the calendar says otherwise', () => {
  test('the recorded slip, bold marks and the trailing gist included', () => {
    const said = "Ten days before the seventeenth of April is **Tuesday 7 April**. So that's the date.\n\n[[GIST]] Final numbers due Tuesday 7 April";
    const r = fix(said, 'Dinner on Saturday 17 April 2027.');
    assert.equal(r.text, "Ten days before the seventeenth of April is **Wednesday 7 April**. So that's the date.\n\n[[GIST]] Final numbers due Wednesday 7 April");
    assert.equal(r.fixed, 2);
  });
  test('every way of writing the date', () => {
    for (const [said, want] of [
      ['Tuesday 7 April', 'Wednesday 7 April'], ['Tuesday, 7 April', 'Wednesday, 7 April'], ['Tuesday the 7th of April', 'Wednesday the 7th of April'],
      ['Tuesday the seventh of April', 'Wednesday the seventh of April'], ['Tuesday, April 7', 'Wednesday, April 7'], ['Tuesday April 7th', 'Wednesday April 7th'],
      ['Tuesday 7 Apr', 'Wednesday 7 Apr'], ['Monday the twenty-first of April', 'Wednesday the twenty-first of April'], ['tuesday 7 april', 'wednesday 7 april'],
      ['TUESDAY 7 APRIL', 'WEDNESDAY 7 APRIL'], ['Tuesday **7 April**', 'Wednesday **7 April**'],
    ]) assert.equal(fix(`It is ${said}, then.`).text, `It is ${want}, then.`, said);
  });
  test('only the weekday word changes: the rest of the answer is the same text', () => {
    const said = 'I can do Tuesday 7 April at 3pm, or Friday 9 April if that suits Dana better. Call me on Thursday.';
    assert.equal(fix(said).text, said.replace('Tuesday 7 April', 'Wednesday 7 April'));
  });
  test('a right weekday is left exactly as written', () => {
    for (const said of ['Wednesday 7 April', 'Saturday the seventeenth of April', 'Thursday, March 11', 'Friday 12 March 2027', 'Monday 1 March']) {
      const r = fix(`We meet on ${said}.`);
      assert.equal(r.text, `We meet on ${said}.`);
      assert.equal(r.fixed, 0);
    }
  });
});

describe('which year the date belongs to', () => {
  test('a year written after the date decides', () => {
    assert.equal(fix('It was Tuesday 7 April 2026.').fixed, 0);
    assert.equal(fix('It was Wednesday 7 April 2026.').text, 'It was Tuesday 7 April 2026.');
    assert.equal(fix('It is Tuesday, April 7, 2027.').text, 'It is Wednesday, April 7, 2027.');
    assert.equal(fix('Tuesday 29 February 2028 it is.').fixed, 0);
  });
  test('else the year the material gives that day and month', () => {
    assert.equal(fix('The launch was Friday 9 October.', 'Launch: 9 October 2026.').fixed, 0);
    assert.equal(fix('The launch was Saturday 9 October.', 'Launch: 9 October 2026.').text, 'The launch was Friday 9 October.');
    assert.equal(fix('The launch was Saturday 9 October.', 'Launch: October 9, 2026.').text, 'The launch was Friday 9 October.');
  });
  test('two different years for one day and month in the material: left alone', () => {
    assert.equal(fix('The review is Tuesday 7 April.', 'Review 7 April 2026. Next review 7 April 2027.').fixed, 0);
  });
  test('else only a date from 90 days back to 180 days ahead is judged', () => {
    assert.equal(WEEKDAY_FIX_BACK_DAYS, 90);
    assert.equal(WEEKDAY_FIX_AHEAD_DAYS, 180);
    assert.equal(fix('We met on Monday 5 January.').text, 'We met on Tuesday 5 January.');          // 65 days back: 2027
    assert.equal(fix('It is due Monday 7 September.').text, 'It is due Tuesday 7 September.');      // 180 days ahead: 2027
    assert.equal(fix('It is due Monday 8 September.').fixed, 0);                                    // 181 days ahead: could be last year
    assert.equal(fix('We met on Monday 5 October.').fixed, 0);                                      // last autumn or the next
    assert.equal(fix('We met on Sunday 11 December.').text, 'We met on Friday 11 December.');       // 90 days back: 2026
    assert.equal(fix('We met on Sunday 10 December.').fixed, 0);                                    // 91 days back: could be next December
    assert.equal(fix('We met on Sunday 11 December 2026.').text, 'We met on Friday 11 December 2026.');
  });
  test('a date that does not exist is left alone', () => {
    assert.equal(fix('See you Monday 31 April.').fixed, 0);
    assert.equal(fix('See you Monday 29 February.').fixed, 0);
  });
});

describe('left alone on purpose', () => {
  test('a weekday and date the material itself pairs: the answer is quoting', () => {
    const said = 'The flyer says Tuesday 7 April.';
    assert.equal(fix(said, 'Flyer text: "Join us Tuesday 7 April for the tasting."').fixed, 0);
    assert.equal(fix(said, 'Them: can you do Tuesday, April 7?').fixed, 0);
    assert.equal(fix(said, 'Flyer text: "Join us Wednesday 7 April."').text, 'The flyer says Wednesday 7 April.');
  });
  test('the Today line itself does not count as a quotation', () => {
    assert.equal(fix('Today is Friday 11 March.').text, 'Today is Thursday 11 March.');
  });
  test('a weekday with no date next to it, and a date with no weekday', () => {
    for (const said of ['Tuesday works for me.', 'On Tuesday we ship; 7 April is the deadline.', 'Tuesday at 7, in April.', 'Every Tuesday in April.', 'Tuesday 7pm.', '7 April is fine.']) assert.equal(fix(said).fixed, 0, said);
  });
  test('no Today line in the prompt: nothing is judged', () => {
    assert.equal(weekdayFixContext('# Question\nWhat date would that be?'), null);
    assert.equal(weekdayFixContext(), null);
    assert.equal(weekdayFixContext(undefined, ''), null);
    assert.deepEqual(fixWeekdays('It is Tuesday 7 April.', null), { text: 'It is Tuesday 7 April.', fixed: 0 });
  });
  test('the switch', () => {
    assert.equal(off(() => weekdayFixContext(prompt())), null);
    assert.notEqual(weekdayFixContext(prompt()), null);
  });
  test('the Today line the composer writes is the one this reads', () => {
    const line = todayNotice(new Date(2027, 2, 11, 9, 0), 'what date is ten days before 17 April', '', '');
    assert.match(line, /^# Today\nIt is Thursday 11 March 2027 where the user is\./);
    assert.equal(fixWeekdays('It is Tuesday 7 April.', weekdayFixContext(`${line}\n\n# Question\nq`)).text, 'It is Wednesday 7 April.');
  });
});

describe('in the stream: corrected before it is shown, the same text as the whole-answer form', () => {
  const SAMPLES = [
    "Ten days before the seventeenth of April is **Tuesday 7 April**. So that's the date I'll have the final numbers to you by.\n\n[[GIST]] Final numbers due Tuesday 7 April",
    'Tuesday 7 April',
    'That would be Tuesday, April 7, 2027, and the follow-up on Friday 9 April.',
    'Tuesdays are fine. Sunny days too. Monday morning, 7 April at the latest. Friday the thirteenth of nothing.',
    'No dates here at all, just a plain answer about the menu and the parking.',
    'Code:\n```\nconst d = "Tuesday 7 April";\n```\nand in prose Tuesday 7 April.',
    'It ends on a weekday: Tuesday',
    'It ends mid-date: Tuesday 7',
    'Thursday 11 March is today; Tuesday the seventh of April is the deadline; Mon 5 April is not a weekday name.',
  ];
  const stream = (text, size, c = ctx()) => { const s = new StreamingWeekdayFixer(c); let out = ''; let worst = 0; for (let i = 0; i < text.length; i += size) { out += s.feed(text.slice(i, i + size)); worst = Math.max(worst, Math.min(i + size, text.length) - out.length); } out += s.finish(); return { out, worst, fixed: s.fixed }; };
  test('every chunk size from one character up gives the whole-answer result', () => {
    for (const text of SAMPLES) for (const size of [1, 2, 3, 4, 5, 7, 11, 16, 40, 400]) assert.equal(stream(text, size).out, fixWeekdays(text, ctx()).text, `${size}: ${text.slice(0, 40)}`);
  });
  test('the wrong weekday never leaves the filter', () => {
    const s = new StreamingWeekdayFixer(ctx());
    let out = '';
    for (const ch of 'It is Tuesday 7 April. Then lunch.') { out += s.feed(ch); assert.ok(!/Tuesday/.test(out), out); }
    out += s.finish();
    assert.equal(out, 'It is Wednesday 7 April. Then lunch.');
    assert.equal(s.fixed, 1);
  });
  test('a fenced code block passes through as written', () => {
    const text = 'Code:\n```\nconst d = "Tuesday 7 April";\n```\nand in prose Tuesday 7 April.';
    assert.equal(stream(text, 3).out, 'Code:\n```\nconst d = "Tuesday 7 April";\n```\nand in prose Wednesday 7 April.');
  });
  test('it holds back a few words at most, and nothing when no weekday is in sight', () => {
    assert.equal(stream('No dates here at all, just a plain answer about the menu and the parking.', 400).worst, 0);
    for (const text of SAMPLES) assert.ok(stream(text, 1).worst <= WEEKDAY_FIX_HOLD_CHARS, text.slice(0, 30));
    const s = new StreamingWeekdayFixer(ctx());
    assert.equal(s.feed('See you on Tuesday'), 'See you on ');
    assert.equal(s.feed(' at the usual place'), 'Tuesday at the usual place');
  });
  test('without a context every chunk passes through untouched', () => {
    const s = new StreamingWeekdayFixer(null);
    assert.equal(s.feed('It is Tuesday 7 April'), 'It is Tuesday 7 April');
    assert.equal(s.finish(), '');
    assert.equal(s.fixed, 0);
  });
});

describe('at the one point every answer stream passes', () => {
  const run = async (chunks, ...args) => {
    const self = Object.create(LLMHelper.prototype);
    self._streamChatInner = async function* () { for (const c of chunks) yield c; };
    const { stream } = self.streamChatWithOutcome(...args);
    const seen = [];
    for await (const c of stream) seen.push(c);
    return seen;
  };
  const SAID = 'Ten days before the seventeenth of April is **Tuesday 7 April**. I will have the numbers by then.';
  test('the user never sees the wrong weekday, whatever the chunking', async () => {
    for (const size of [1, 3, 9, 200]) {
      const seen = await run(SAID.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')), prompt('Dinner on Saturday 17 April 2027.'));
      let shown = '';
      for (const c of seen) { shown += c; assert.ok(!/Tuesday/.test(shown), shown); }
      assert.equal(shown, SAID.replace('Tuesday', 'Wednesday'));
    }
  });
  test('the Today line may sit in any text argument (the context, the system prompt)', async () => {
    const seen = await run([SAID], 'What date would that be?', undefined, prompt());
    assert.equal(seen.join(''), SAID.replace('Tuesday', 'Wednesday'));
  });
  test('no Today line: the stream is what the model wrote', async () => {
    assert.equal((await run([SAID], 'What date would that be?')).join(''), SAID);
  });
  test('the switch off: the stream is what the model wrote', async () => {
    process.env.NATIVELY_WEEKDAY_FIX = '0';
    try { assert.equal((await run([SAID], prompt())).join(''), SAID); } finally { delete process.env.NATIVELY_WEEKDAY_FIX; }
  });
  test('an answer with no weekday in it is byte-identical', async () => {
    const plain = 'The quote is 4,200 and it is valid until the fourteenth. **Yes**, still in date.\n\n- one\n- two';
    assert.equal((await run(plain.match(/[\s\S]{1,5}/g), prompt())).join(''), plain);
  });
});

describe('the source', () => {
  const src = fs.readFileSync(path.join(here, '..', 'weekdayFix.ts'), 'utf8');
  const helper = fs.readFileSync(path.join(here, '..', '..', 'LLMHelper.ts'), 'utf8');
  test('one switch, one place in the stream, no platform branch', () => {
    assert.equal(src.split("process.env.NATIVELY_WEEKDAY_FIX === '0'").length, 2);
    assert.equal(helper.split('new StreamingWeekdayFixer(').length, 2);
    assert.ok(!/process\.platform|darwin|win32/.test(src));
    assert.ok(!src.includes('\x08'));
  });
});
