// Rules of 25 December that were right for what they were written for and wrong beside it. Each of these was
// answered correctly by 3.3.3; the first lines of a pair are the older repair, which has to hold too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const built = (file) => createRequire(import.meta.url)(path.join(process.env.NATIVELY_TEST_ROOT || root, 'dist-electron/electron', file));
const { toolRecordVerdict } = built('llm/experienceQuestion.js');
const { fixLastYear, lastYearFixContext } = built('llm/lastYearFix.js');
const { isSmallTalk } = built('context-intelligence/generation/smallTalk.js');
const { analyzeUserInstructions } = built('llm/userInstructionContract.js');
const { questionDateSumNote } = built('context-intelligence/generation/questionDateSum.js');
const { windowCheckNote, clockTimeIn } = built('context-intelligence/generation/windowCheck.js');
const { ownAnswerShapeSection } = built('context-intelligence/generation/ownAnswerShape.js');
const { stripPlanningPreamble } = built('llm/planningPreamble.js');
const { asksSomething } = built('llm/ownSpokenQuestion.js');
const { reduceDashesInChunk, StreamingDashReducer } = built('llm/postProcessor.js');

const now = new Date(2027, 2, 11, 10, 0); // Thursday 11 March 2027, 10:00

test('a tool is in the record as a word, not as letters inside or across others', () => {
  const absent = (tool, line) => toolRecordVerdict(`Have you worked with ${tool}?`, `Dana Reyes\n## Experience\nEngineer, Finlytics, 2021 - present\n- Built the billing service with Kafka and Go.\n- ${line}\n## Skills\nDocker, Terraform\n`, true)?.verdict === 'absent';
  for (const [tool, line] of [
    ['Asana', 'Worked as an analyst at Finlytics.'], ['Unity', 'Community lead for the Berlin meetup.'], ['Unity', 'Spotted a $2M opportunity in billing.'], ['Scala', 'Escalated and closed 40 incidents.'],
    ['Scala', 'Made the platform scalable.'], ['Excel', 'Known for excellent service.'], ['Rails', 'Built guardrails for the release process.'], ['React', 'Owned core activities in finance.'], ['React', 'Ran the reactivation campaign.'], ['Redis', 'Discovered issues early in staging.'],
    ['Tableau', 'Kept a comfortable audit trail.'], ['Ember', 'Member of the board in September 2020.'], ['InDesign', 'Ten years of experience in design.'],
  ]) assert.equal(absent(tool, line), true, `${tool}: ${line}`);
  for (const [tool, line] of [
    ['Power BI', 'Dashboards in PowerBI.'], ['PowerBI', 'Dashboards in Power BI.'], ['Postgres', 'Moved to PostgreSQL 15.'], ['Angular', 'Front end in AngularJS.'], ['Spring', 'Services in SpringBoot.'], ['GitHub Actions', 'Releases through GitHub-Actions.'],
    ['Node.js', 'Wrote NodeJS services.'], ['REST API', 'Designed RESTful services.'], ['Photoshop', 'Adobe Photoshop, Illustrator.'], ['Unity', 'Games in Unity3D.'], ['BigQuery', 'Reports from Big Query.'],
  ]) assert.equal(absent(tool, line), false, `${tool}: ${line}`);
});

test('"last year" gets its year in the usual forms, and a right one stays', () => {
  const ctx = lastYearFixContext(`# Today\nIt is Thursday 11 March 2027 where the user is.\n\n# Résumé\n- Cut finished-goods stock from 41 days of cover to 26 days in 2024.\n- Raised yearly revenue from $850,000 to $1,200,000 in 2023.\n- Reduced churn from 18% to 11% in 2023.\n- Moved 1,400 users to 2,300 users in 2024.`);
  const fixed = (s) => fixLastYear(s, ctx).text;
  for (const [said, is] of [
    ['Last year at Brightwell, I cut cover from 41 days to 26.', 'In 2024 at Brightwell, I cut cover from 41 days to 26.'],
    ['So last year, I cut cover from 41 days to 26.', 'So in 2024, I cut cover from 41 days to 26.'],
    ['In my current role last year, I cut cover from 41 days to 26.', 'In my current role in 2024, I cut cover from 41 days to 26.'],
    ['I grew revenue from $850,000 to $1,200,000 last year.', 'I grew revenue from $850,000 to $1,200,000 in 2023.'],
    ['We went from 1,400 to 2,300 users last year.', 'We went from 1,400 to 2,300 users in 2024.'],
    ['My biggest win last year was churn, which we took from 18% to 11%.', 'My biggest win in 2023 was churn, which we took from 18% to 11%.'],
    ['We cut churn from 18% to 11%, my biggest win last year.', 'We cut churn from 18% to 11%, my biggest win in 2023.'],
    ['We cut churn, from 18% to 11%, last year.', 'We cut churn, from 18% to 11%, in 2023.'],
  ]) assert.equal(fixed(said), is);
  for (const stays of [
    'We cut churn from 18% to 11%, and last year we opened a second office.', 'We cut churn from 18% to 11%, and last year, we opened a second office.', 'We cut churn from 18% to 11%, and last year, at Brightwell, we opened a second office.',
    'Last year we moved to Leeds.',
  ]) assert.equal(fixed(stays), stays);
});

test('a second friendly question is still small talk; one about the work is the question', () => {
  for (const q of ['How was your flight? Did you manage to get any sleep on the plane?', 'Happy birthday! Are you doing anything nice to celebrate it tonight?', 'Did you catch the match last night? Who do you support in the league?', 'How is the weather in Lahore today? Is it as warm as it was last week?']) assert.equal(isSmallTalk(q), true, q);
  for (const q of ['How was your flight? Now tell me about your experience with distributed systems.', 'How was your flight? So what brings you to our company today?', 'How was your flight? Why do you want this role with us?', 'Did you catch the match last night? What is the price for fifty seats?']) assert.equal(isSmallTalk(q), false, q);
});

test('a length for the answer is one, a length for its parts is not', () => {
  const length = (s) => { const t = analyzeUserInstructions(s).lengthTarget ?? analyzeUserInstructions(s).length; return t ? `${t.count} ${t.unit}` : null; };
  for (const [s, is] of [
    ['Short answers. Max 40 words each.', '40 words'], ['Two sentences each.', '2 sentences'], ['Answer briefly, two sentences each.', '2 sentences'], ['Use bullet points and keep it under 30 words.', '30 words'],
    ['Give me the key points and stay under 30 words.', '30 words'], ['Give talking points in 30 words or less.', '30 words'], ['Use short sentences and keep everything under 30 words.', '30 words'],
    ['Keep sentences under 15 words.', null], ['Give me three short bullet points, each under 10 words.', null], ['3 bullets, two sentences each.', '3 bullets'], ['Use bullet points. Max 10 words each.', null], ['Give short answers, 40 words each.', '40 words'], ['Use short sentences (max 15 words).', null], ['Use short sentences, keep them under 15 words.', null],
  ]) assert.equal(length(s), is, s);
});

test('a date in the "if" part is where the count starts', () => {
  const material = '- Invoices are sent within 10 working days after the contract is signed.\n- Refunds: we send the refund 14 days after the return arrives.\n- Orders: delivery takes 3 weeks after the order.\n- Notice period: 4 weeks.';
  const note = (question) => questionDateSumNote({ question, heard: true, material, now });
  assert.match(note('When do you send the refund if the return arrives on 20 April?'), /14 days after .* is Tuesday 4 May 2027/);
  assert.match(note('When would we send the invoice if we sign the contract on 20 April?'), /10 working days after /);
  assert.match(note('When do we have to order so that the delivery is here by 20 April?'), /3 weeks before /);
  assert.match(note('When do I have to give notice to leave on 30 June?'), /4 weeks before /);
});

test('an early trip is in the morning; one that could be either gets no sum', () => {
  const note = (question) => windowCheckNote({ question, heard: true, now, material: '- Cancellation: at least 24 hours before departure full refund; from 12 to 24 hours before, 50% refund.' });
  assert.match(note('Can I cancel the early ferry tomorrow at 6:15?'), /24 hours before it is .* already past/);
  assert.match(note('Can I still cancel tomorrow at 3:30?'), /at 15:30 is 29 hours/);
  for (const q of ['Can I cancel the ferry tomorrow at 6:15 for free?', 'Can I cancel the 6.30 ferry tomorrow?', 'Our flight is tomorrow at 5:45, can we still cancel?']) assert.equal(note(q), '', q);
  assert.deepEqual(clockTimeIn('my dinner tomorrow at 6:30'), { h: 18, m: 30 });
});

test('planning is taken out again when the user is asked; what others want stays', () => {
  const says = (question, answer) => stripPlanningPreamble(answer, question).text;
  assert.equal(says('What do you want from your next role?', 'The interviewer is asking what I want from the next role. I want a team that ships.'), 'I want a team that ships.');
  assert.equal(says('Tell me about a conflict.', "I'll respond to your question with an example. At Acme I had one."), 'At Acme I had one.');
  const kept = 'The client is asking for a 15% discount. They also want delivery by June.';
  assert.equal(says('What does the client want?', kept), kept);
  assert.equal(says('When do I hear back?', "I'll reply to you by Friday. Until then, use the old file."), "I'll reply to you by Friday. Until then, use the old file.");
});

test('the user\'s own question without a question mark', () => {
  for (const s of ['what happens if we cancel early', 'which plan includes SSO', 'what time works for you', 'when exactly would I start', 'what kind of team would I join', 'and what about the contract length', 'what percentage of revenue comes from Europe', 'tell me what your budget looks like']) assert.equal(asksSomething(s), true, s);
  for (const s of ['what matters to me is the team', 'what happens is that the queue fills up', 'which reduces costs and saves time', 'when I was at Acme we rebuilt it', 'which means the client retries']) assert.equal(asksSomething(s), false, s);
});

test('the user\'s notes in their short forms count as an answer', () => {
  const settled = (question, text) => {
    const section = ownAnswerShapeSection({ question, modeId: 'looking-for-work', heard: true, evidenceBlock: `<evidence id="1" source_type="REFERENCE_FILE" source_name="my notes.md">\n${text}\n</evidence>`, ownWords: '', conversation: '', env: {} });
    return /already speak to: /.test(section);
  };
  assert.equal(settled("What's your notice period?", 'Notice 2 months'), true);
  assert.equal(settled('Will you now or in the future need visa sponsorship?', 'Visa: H-1B, transferable, valid until 2028'), true);
  assert.equal(settled('Would you be open to relocating to Austin?', 'Can relocate after June'), true);
  assert.equal(settled('Will you now or in the future need visa sponsorship?', 'Visa: built the tokenization API'), false);
  assert.equal(settled("What's your notice period?", 'The customer got no notice of the change.'), false);
});

test('a span with bold figures, quarters or "present" keeps its dash, in whatever pieces it comes', () => {
  for (const [said, is] of [
    ['Between **$120k** – **$150k** base.', 'Between **$120k** - **$150k** base.'], ['Expect **40** – **50** people.', 'Expect **40** - **50** people.'], ['Q1 – Q3 were flat.', 'Q1 - Q3 were flat.'],
    ['2021 — present: Finlytics', '2021 - present: Finlytics'], ['I left in 2023 – two years after the merger.', 'I left in 2023, two years after the merger.'], ['We grew **40%** — **3** points more.', 'We grew **40%**, **3** points more.'],
    ['In 2021 — presently closed — it paid.', 'In 2021, presently closed, it paid.'],
  ]) {
    assert.equal(reduceDashesInChunk(said), is);
    for (let size = 1; size <= 7; size++) {
      const stream = new StreamingDashReducer();
      let out = '';
      for (let i = 0; i < said.length; i += size) out += stream.reduce(said.slice(i, i + size));
      assert.equal(out + stream.flush(), is, `pieces of ${size}`);
    }
  }
});
