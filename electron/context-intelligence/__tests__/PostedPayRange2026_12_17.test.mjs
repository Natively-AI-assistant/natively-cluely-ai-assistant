// The pay range a job posting states (2026-12-17).
//
// "What salary are you looking for?" with a posting on the turn that says "Salary: 70,000 to 85,000" was answered
// "I'd rather hear what range is set for this role before I put a number on it": the other side had already
// published the range. Two causes, both in ownAnswerShape.ts:
//   - a job description says nothing about what the user wants, so the turn is "only they know" and the section
//     ends the answer by asking for the range set for the role;
//   - a posting loaded as one of the mode's files was read as the user's own notes, and its "Salary:" line marked
//     pay as already settled by them.
// Now a posting is not the user's own notes: nothing in it settles what only they know (its "three days in the
// office" line had marked office days as settled by them the same way). And on a question that asks what pay they
// want, with nothing of theirs stating it, one line in the section names the posted range. What the user wrote about their own pay
// still wins, and a file they wrote about themselves is never read as a posting.
//
// Only the two job modes carry the section, so Recruiting (where the posted range is the user's own side) and every
// other mode get the request they had. NATIVELY_JOB_POSTING_READ=0 turns both parts off.
//
// String work only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/PostedPayRange2026_12_17.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt } = await load('context-intelligence/generation/prompt-composer.js');
const { postedPay, ownAnswerPostedPayLine, settledOwnTopics, ownAnswerShapeSection, jobPostingReadOn } = await load('context-intelligence/generation/ownAnswerShape.js');

const item = (type, body, name = 'file.md') => `<evidence evidence_id="e-${type}-${name}" source_type="${type}" source_name="${name}">\n${body}\n</evidence>`;
const JD = '# Head of Growth Marketing, Ostler Bikes\n- Requires: managing a team of 8 or more, a budget above 500,000.\n- Salary: 70,000 to 85,000.';
const RESUME = item('RESUME', '# Amara Nwosu\n- 2022 to now: Marketing Manager, Pine & Loom. Team of 4.', 'amara-resume.md');
const ASK = 'What salary are you looking for?';
const section = (evidenceBlock, over = {}) => ownAnswerShapeSection({ question: ASK, modeId: 'looking-for-work', heard: true, evidenceBlock, env: {}, ...over });

describe('the pay range a posting states is read as written', () => {
  test('a job description', () => {
    const p = postedPay(item('JOB_DESCRIPTION', JD));
    assert.equal(p.range, '70,000 to 85,000');
    assert.deepEqual(p.lines, ['- Salary: 70,000 to 85,000.']);
  });
  test('the shapes a posting uses', () => {
    const range = (line) => postedPay(item('JOB_DESCRIPTION', `# Role\n- Requires: five years.\n${line}`)).range;
    assert.equal(range('- Compensation: up to 90k plus bonus.'), 'up to 90k plus bonus');
    assert.equal(range('The salary for this role is $120,000 - $140,000 per year.'), '$120,000 - $140,000 per year');
    assert.equal(range('**Base pay:** £65,000'), '£65,000');
    assert.equal(range('OTE 110k'), '110k');
    assert.equal(range('Pay range: 18 to 22 LPA'), '18 to 22 LPA');
    assert.equal(range('Salary range €70.000–€85.000'), '€70.000–€85.000');
    assert.equal(range('Salary: from 4500 a month'), 'from 4500 a month');
  });
  test('a pay line with no money figure gives no range, and is still the posting\'s line', () => {
    for (const line of ['- Competitive salary and benefits.', '- Salary reviewed every 12 months.', '- Salary: depends on experience.']) {
      const p = postedPay(item('JOB_DESCRIPTION', `# Role\n${line}`));
      assert.equal(p.range, null, line);
      assert.deepEqual(p.lines, [line], line);
    }
  });
  test('the first pay line with a figure is the one', () => {
    assert.equal(postedPay(item('JOB_DESCRIPTION', '# Role\n- Competitive salary.\n- Salary: 70,000 to 85,000.\n- OTE 110k.')).range, '70,000 to 85,000');
  });
  test('a line about the user\'s own pay is theirs, also inside a posting', () => {
    for (const line of ['- Salary expectations: 82,000.', '- Current salary: 62,000.', '- Salary: 85k minimum.', '- Target salary 82k.', '- Salary: asking 84,000.', '- If they ask about salary: at least 82,000.']) {
      const p = postedPay(item('JOB_DESCRIPTION', `# Role\n- Requires: five years.\n${line}`));
      assert.equal(p.range, null, line);
      assert.deepEqual(p.lines, [], line);
    }
  });
});

describe('what counts as a posting', () => {
  test('one of the mode\'s own files that reads as a posting: by its name or by its text', () => {
    assert.equal(postedPay(item('REFERENCE_FILE', JD, 'notes.md')).range, '70,000 to 85,000');
    assert.equal(postedPay(item('REFERENCE_FILE', '# Ostler Bikes\n- Salary: 70,000 to 85,000.', 'ostler-bikes-job.md')).range, '70,000 to 85,000');
    assert.equal(postedPay(item('PROJECT_FILE', '# Ostler\nSalary: 70,000 to 85,000', 'Ostler JD.pdf')).range, '70,000 to 85,000');
    assert.equal(postedPay(item('REFERENCE_FILE', '# Ostler\nResponsibilities: own paid growth.\nSalary: 70,000 to 85,000', 'ostler.md')).range, '70,000 to 85,000');
  });
  test('a file the user wrote about themselves is never a posting', () => {
    const none = (body, name = 'my-notes.md') => assert.deepEqual(postedPay(item('REFERENCE_FILE', body, name)), { range: null, lines: [] }, body);
    none('# Notes for the interview\n- Salary: 80,000.');
    none('# Prep\n- Requirements I meet: team lead, budget owner.\n- I cycle to work.\n- Salary: 80,000 to 85,000.');
    none('# Ostler JD, with my notes\n- Requires: a team of 8.\n- Salary: 70,000 to 85,000.\n- My answer on the team size: four now.', 'ostler-job.md');
  });
  test('a résumé, a transcript, a candidate\'s file and the screen are never one', () => {
    for (const type of ['RESUME', 'PROFILE_FACT', 'MEETING_TRANSCRIPT', 'CANDIDATE_FILE', 'SCREEN_CONTEXT', 'CONVERSATION_STATE']) {
      assert.deepEqual(postedPay(item(type, JD, 'ostler-bikes-job.md')), { range: null, lines: [] }, type);
    }
  });
  test('nothing on the turn', () => {
    assert.deepEqual(postedPay(''), { range: null, lines: [] });
    assert.deepEqual(postedPay(undefined), { range: null, lines: [] });
  });
});

describe('a posting\'s pay line is not the user\'s own word on pay', () => {
  const posting = item('REFERENCE_FILE', JD, 'ostler-bikes-job.md');
  test('pay is not settled by it', () => {
    assert.ok(!settledOwnTopics({ evidenceBlock: `${RESUME}\n${posting}`, env: {} }).includes('pay'));
  });
  test('it was, and with the switch off it still is', () => {
    assert.ok(settledOwnTopics({ evidenceBlock: `${RESUME}\n${posting}`, env: { NATIVELY_JOB_POSTING_READ: '0' } }).includes('pay'));
    assert.equal(jobPostingReadOn({ NATIVELY_JOB_POSTING_READ: '0' }), false);
    assert.equal(jobPostingReadOn({}), true);
  });
  test('what the user wrote about their own pay settles it, beside a posting too', () => {
    const own = item('REFERENCE_FILE', '# My interview notes\n- Salary expectations: 82,000.', 'my-notes.md');
    assert.ok(settledOwnTopics({ evidenceBlock: `${posting}\n${own}`, env: {} }).includes('pay'));
    assert.ok(settledOwnTopics({ evidenceBlock: posting, ownWords: 'My salary floor is 82,000.', env: {} }).includes('pay'));
    assert.ok(settledOwnTopics({ evidenceBlock: posting, conversation: "[ME]: I'm looking for 82,000 base.", env: {} }).includes('pay'));
  });
  test('nor is any other topic: the posting\'s office days and start date are the employer\'s', () => {
    const more = item('REFERENCE_FILE', `${JD}\n- Location: Leeds, hybrid, three days in the office.\n- Start date: 1 April.`, 'ostler-bikes-job.md');
    assert.deepEqual(settledOwnTopics({ evidenceBlock: more, env: {} }), []);
    assert.ok(settledOwnTopics({ evidenceBlock: more, env: { NATIVELY_JOB_POSTING_READ: '0' } }).length >= 2);
  });
  test('the same lines in a file the user wrote about themselves still settle them', () => {
    const own = item('REFERENCE_FILE', '# My notes\n- I can do three days in the office.\n- My notice is one month.\n- Salary: 80,000.', 'my-notes.md');
    const settled = settledOwnTopics({ evidenceBlock: `${own}\n${item('REFERENCE_FILE', JD, 'ostler-bikes-job.md')}`, env: {} });
    assert.ok(settled.includes('pay') && settled.includes('notice period or start date'), settled.join(', '));
  });
});

describe('the line in the section', () => {
  const posting = item('REFERENCE_FILE', JD, 'ostler-bikes-job.md');
  const LINE = ownAnswerPostedPayLine('70,000 to 85,000');
  test('the wording is the measured one', () => {
    assert.equal(LINE, '\nThe pay range for this role is already posted in the material above: 70,000 to 85,000. So when nothing above states what the user wants, '
      + 'the sentence does not ask for the range: it names that range as the one they posted, says nothing on whether it suits the user, and ends by '
      + 'asking what decides where in it an offer lands.');
  });
  test('a question that asks what pay the user wants, with a posted range: decided, with the line, and not "already settled"', () => {
    for (const block of [`${RESUME}\n${posting}`, `${RESUME}\n${item('JOB_DESCRIPTION', JD)}`]) {
      const s = section(block);
      assert.ok(s.includes('This question was read in code: it asks for the user\'s own answer about pay'), s);
      assert.ok(s.includes(LINE), s);
      assert.ok(!s.includes('already speak to'), s);
    }
  });
  test('other wordings of the pay question', () => {
    for (const q of ['What are your salary expectations?', "What's your expected compensation?", 'What kind of salary are you after?', 'The range is 70 to 85k base, does that work for you?']) {
      assert.ok(section(`${RESUME}\n${posting}`, { question: q }).includes(LINE), q);
    }
  });
  test('in a technical interview too', () => {
    assert.ok(section(`${RESUME}\n${posting}`, { modeId: 'technical-interview' }).includes(LINE));
  });
  test('no line: a posting with no figure, a question about something else, the user\'s own figure on the turn', () => {
    assert.ok(!section(`${RESUME}\n${item('JOB_DESCRIPTION', '# Role\n- Competitive salary.')}`).includes('already posted'));
    assert.ok(!section(`${RESUME}\n${posting}`, { question: 'Would you be open to relocating?' }).includes('already posted'));
    assert.ok(!section(`${RESUME}\n${posting}`, { question: 'How big is the team you manage?' }).includes('already posted'));
    const own = section(`${RESUME}\n${posting}\n${item('REFERENCE_FILE', '# My notes\n- Salary expectations: 82,000.', 'my-notes.md')}`);
    assert.ok(!own.includes('already posted'), own);
    assert.ok(own.includes('already speak to: pay'), own);
    assert.ok(!section(`${RESUME}\n${posting}`, { conversation: "[ME]: I'm looking for 82,000 base." }).includes('already posted'));
  });
  test('the switch gives the section it had', () => {
    const off = section(`${RESUME}\n${posting}`, { env: { NATIVELY_JOB_POSTING_READ: '0' } });
    assert.ok(!off.includes('already posted') && off.includes('already speak to: pay'), off);
    const offJd = section(`${RESUME}\n${item('JOB_DESCRIPTION', JD)}`, { env: { NATIVELY_JOB_POSTING_READ: '0' } });
    assert.ok(!offJd.includes('already posted') && offJd.includes('This question was read in code'), offJd);
  });
  test('a turn with no posting is the same with the switch on and off', () => {
    for (const block of ['', RESUME, `${RESUME}\n${item('REFERENCE_FILE', '# My notes\n- Salary: 80,000.', 'my-notes.md')}`]) {
      assert.equal(section(block), section(block, { env: { NATIVELY_JOB_POSTING_READ: '0' } }), block);
    }
  });
});

describe('the composed request', () => {
  const mk = (over) => ({ evidenceId: 'ev1', sourceType: 'REFERENCE_FILE', sourceId: 'f1', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', content: '', acceptedFor: [],
    authorityFor: [], finalScore: 0.5, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: {}, ...over });
  const compose = (modeId, question, evidence) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['ostler-bikes-job.md'] }),
    policy: MODE_POLICIES[modeId], evidence, heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`,
  });
  const withSwitch = (value, fn) => {
    const before = process.env.NATIVELY_JOB_POSTING_READ;
    if (value === undefined) delete process.env.NATIVELY_JOB_POSTING_READ; else process.env.NATIVELY_JOB_POSTING_READ = value;
    try { return fn(); } finally { if (before === undefined) delete process.env.NATIVELY_JOB_POSTING_READ; else process.env.NATIVELY_JOB_POSTING_READ = before; }
  };
  const evidence = [mk({ evidenceId: 'jd', sourceType: 'JOB_DESCRIPTION', content: JD, metadata: { sourceName: 'ostler-bikes-job.md' } })];

  test('a job interview: the line is in the request', () => withSwitch(undefined, () => {
    for (const mode of ['looking-for-work', 'technical-interview']) {
      const p = compose(mode, ASK, evidence);
      assert.ok(p.user.includes('The pay range for this role is already posted in the material above: 70,000 to 85,000.'), mode);
    }
  }));
  test('every other mode gets the request it had, Recruiting included', () => {
    for (const mode of Object.keys(MODE_POLICIES).filter((m) => m !== 'looking-for-work' && m !== 'technical-interview')) {
      const on = withSwitch(undefined, () => compose(mode, ASK, evidence));
      const off = withSwitch('0', () => compose(mode, ASK, evidence));
      assert.equal(on.user, off.user, mode);
      assert.equal(on.system, off.system, mode);
      assert.ok(!on.user.includes('already posted'), mode);
    }
  });
  test('a job-interview question that is not about pay is unchanged', () => {
    for (const q of ['How big is the team you manage?', 'Would you be open to relocating?', 'Tell me about your current role.']) {
      const on = withSwitch(undefined, () => compose('looking-for-work', q, evidence));
      const off = withSwitch('0', () => compose('looking-for-work', q, evidence));
      assert.equal(on.user, off.user, q);
      assert.equal(on.system, off.system, q);
    }
  });
});
