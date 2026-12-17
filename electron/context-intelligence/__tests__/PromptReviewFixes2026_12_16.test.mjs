// Prompt review fixes (2026-12-16).
//
// A read of the prompts as they are sent found places where the live prompt said two things at once. Each block
// below holds one of the fixes:
//
// 1. The persona's <final_check> was written to be the last thing the model reads, and the composer then appended
//    8,400 to 10,500 characters of its own rules after it. It is lifted to the end of the composed system prompt.
// 2. "Do you have experience with X?" and "How much experience do you have with X?" were not read as experience
//    questions, so the code's verdict never ran for them. And the full-record notice quoted a Kafka answer for
//    whatever tool was asked about.
// 3. The arithmetic notice counted the words "one" and "two" and a résumé's years as figures, so plain interview
//    questions got it.
// 4. Small pairs: two highlight marks everywhere; Sound smart has no lead line; in Technical Interview an incomplete
//    problem gets the clarifying questions to read aloud (owner decision); example lines no longer promise a time.
// 5. Two fixed fallback sentences: one carried an em dash, one was written in internal terms.
//
// Platform: string composition and pattern matching only, the same on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron');
const ci = path.join(base, 'context-intelligence');
const composer = await import(pathToFileURL(path.join(ci, 'generation/prompt-composer.js')).href);
const { decide } = await import(pathToFileURL(path.join(ci, 'orchestration/orchestrator.js')).href);
const { MODE_POLICIES } = await import(pathToFileURL(path.join(ci, 'policies/mode-policy-registry.js')).href);
const v2 = await import(pathToFileURL(path.join(base, 'llm/promptSystemV2.js')).href);
const xp = await import(pathToFileURL(path.join(base, 'llm/experienceQuestion.js')).href);
const av = await import(pathToFileURL(path.join(base, 'llm/AnswerValidator.js')).href);
const followup = await import(pathToFileURL(path.join(base, 'llm/codingFollowup.js')).href);
const planner = await import(pathToFileURL(path.join(base, 'llm/AnswerPlanner.js')).href);
const src = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

const heard = (q, modeId) => decide({
  requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId,
  scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q,
});
const compose = (q, modeId, extra = {}) => composer.composePrompt({
  decision: heard(q, modeId), policy: MODE_POLICIES[modeId], evidence: [], attachedSourceCount: 0, profileSourceCount: 0,
  heardQuestion: true, ...extra,
});
const MODES = ['general', 'looking-for-work', 'technical-interview', 'sales', 'recruiting', 'team-meet', 'lecture', 'call-center'];

describe('the final check is the last thing in the composed system prompt', () => {
  for (const tier of ['cloud', 'local']) {
    test(`${tier}: nothing follows </final_check>, in every mode`, () => {
      for (const mode of MODES) {
        const persona = v2.buildSystemPromptV2({ mode, action: 'what_to_say', tier, surface: 'live' });
        const p = compose('Can you walk me through how you would approach that?', mode, { personaBase: persona });
        assert.ok(p.system.trimEnd().endsWith('</final_check>'), `${mode}: something follows the final check`);
        assert.equal(p.system.split('<final_check>').length - 1, 1, `${mode}: the block must appear once`);
        assert.ok(p.system.indexOf('# Rules') < p.system.indexOf('<final_check>'), `${mode}: the composer's rules must come before it`);
        assert.ok(p.system.indexOf('# Capabilities') < p.system.indexOf('<final_check>'), `${mode}: capabilities must come before it`);
        assert.equal(p.sections.at(-1) === 'final_check' || p.sections.includes('final_check'), true);
      }
    });
  }

  test('the persona is otherwise carried whole: only the block moves', () => {
    const persona = v2.buildSystemPromptV2({ mode: 'looking-for-work', action: 'what_to_say', tier: 'cloud', surface: 'live' });
    const { body, finalCheck } = composer.liftFinalCheck(persona);
    assert.ok(finalCheck.startsWith('<final_check>') && finalCheck.endsWith('</final_check>'));
    assert.ok(!body.includes('<final_check>'));
    assert.equal(`${body}\n\n${finalCheck}`, persona);
    const p = compose('Tell me about yourself.', 'looking-for-work', { personaBase: persona });
    assert.ok(p.system.startsWith(body), 'the persona body still opens the system prompt');
    assert.ok(v2.carriesV2Core(p.system), 'the local-model path still recognises the core');
  });

  test('a persona without the block (a legacy prompt) is left as it is', () => {
    const legacy = 'You are a helpful assistant.\nAnswer briefly.';
    assert.deepEqual(composer.liftFinalCheck(legacy), { body: legacy, finalCheck: '' });
    const p = compose('Tell me about yourself.', 'general', { personaBase: legacy });
    assert.ok(!p.system.includes('<final_check>'));
    assert.ok(!p.sections.includes('final_check'));
  });

  test('with the user\'s own instructions on the turn, the check says its format items defer to them', () => {
    const persona = v2.buildSystemPromptV2({ mode: 'general', action: 'what_to_say', tier: 'cloud', surface: 'live' });
    const withUser = compose('What changed in the plan?', 'general', { personaBase: persona, realtimeInstruction: 'Always answer as three bullet points.' });
    const fc = withUser.system.slice(withUser.system.indexOf('<final_check>'));
    assert.ok(withUser.user.includes('<user_instructions'), 'this turn must carry the user block for the test to mean anything');
    assert.match(fc, /Shape and formatting in this check are DEFAULTS: where the <user_instructions> block/);
    assert.match(fc, /Output only the final result\.\n<\/final_check>$/);
    assert.ok(withUser.system.indexOf('# User instructions') < withUser.system.indexOf('<final_check>'), 'the authority note still comes before the check');
    const without = compose('What changed in the plan?', 'general', { personaBase: persona });
    assert.doesNotMatch(without.system, /are DEFAULTS/);
  });

  test('a check that already defers (built with custom instructions) is not given a second line', () => {
    const fc = '<final_check>\nShape and formatting in this check are DEFAULTS: where <custom_instructions> set ...\nOutput only the final result.\n</final_check>';
    assert.equal(composer.finalCheckForTurn(fc, true), fc);
    assert.equal(composer.finalCheckForTurn('', true), '');
  });

  test('the local tier\'s one-line check takes the line too', () => {
    const persona = v2.buildSystemPromptV2({ mode: 'general', action: 'what_to_say', tier: 'local', surface: 'live' });
    const out = composer.finalCheckForTurn(composer.liftFinalCheck(persona).finalCheck, true);
    assert.match(out, /are DEFAULTS/);
    assert.match(out, /Output only the final result\.\n<\/final_check>$/);
  });
});

describe('"do you have experience with X?" and "how much experience do you have with X?" are read', () => {
  const RECORD = ['Senior Backend Engineer, Fintrail, 2019 to 2023', 'Built payment reconciliation services in Go and PostgreSQL on AWS.',
    'Skills: Go, PostgreSQL, Redis, Docker, AWS'].join('\n');
  const NEW = ['Do you have experience with Terraform?', 'Do you have hands-on experience with Terraform?', 'Do you have a lot of experience with Terraform?',
    'How much experience do you have with Terraform?', 'How much hands-on experience do you have with Terraform?', 'How much experience have you had with Terraform?'];
  for (const q of NEW) {
    test(q, () => {
      assert.ok(xp.isExperienceQuestion(q));
      assert.ok(xp.isToolExperienceQuestion(q));
      assert.equal(xp.experienceThing(q), 'Terraform');
      for (const mode of ['looking-for-work', 'technical-interview']) {
        const notice = composer.toolVerdictNotice(q, mode, true, RECORD, '', true);
        assert.match(notice, /Checked for you: Terraform is nowhere in the user's record above/, `${mode}: the code's verdict must run`);
      }
    });
  }
  test('the opening fits a "how much experience" question: no leading "No,"', () => {
    for (const thing of ['Terraform', 'Kafka', 'Snowflake', 'Jenkins', 'Rust', 'Airflow']) {
      const opening = xp.absentOpening(`How much experience do you have with ${thing}?`, thing);
      assert.match(opening, /hands-on (?:experience|time) with|No hands-on experience with/);
      assert.doesNotMatch(opening, /^No, I haven't/);
    }
  });
  test('the wordings that were read before still are, with the same verdict', () => {
    for (const q of ['Have you used Terraform?', 'Do you have any experience with Terraform?', 'What is your experience with Terraform?', 'How comfortable are you with Terraform?']) {
      assert.match(composer.toolVerdictNotice(q, 'looking-for-work', true, RECORD, '', true), /Terraform is nowhere in the user's record/);
    }
    assert.match(composer.toolVerdictNotice('Do you have experience with Docker?', 'looking-for-work', true, RECORD, '', true), /Docker is in the user's skills list above/);
  });
  test('not a tool: people, situations and skills keep out of the verdict', () => {
    for (const q of ['Do you have experience with difficult stakeholders?', 'Do you have experience in managing people?', 'How much experience do you have with remote teams?',
      'Do you have experience in leadership?', 'How much experience do you have with conflict?']) {
      assert.equal(xp.isToolExperienceQuestion(q), false, q);
      assert.equal(composer.toolVerdictNotice(q, 'looking-for-work', true, RECORD, '', true), '', q);
    }
  });
  test('not a question about the user\'s experience at all', () => {
    for (const q of ['We have experience with Kafka on our side, so how would you design the consumer?', 'What does the team have to deliver this quarter?',
      'How much do you have left on the migration?']) {
      assert.equal(xp.isExperienceQuestion(q), false, q);
    }
  });
  test('only in the two interview modes, only heard, and never when the résumé is partial', () => {
    const q = 'Do you have experience with Terraform?';
    assert.equal(composer.toolVerdictNotice(q, 'sales', true, RECORD, '', true), '');
    assert.equal(composer.toolVerdictNotice(q, 'looking-for-work', false, RECORD, '', true), '');
    assert.equal(composer.toolVerdictNotice(q, 'looking-for-work', true, RECORD, '', false), '');
  });
  test('the full-record notice quotes no fixed answer about one tool', () => {
    for (const q of ['Have you used Django?', 'Do you have experience with Terraform?']) {
      const n = composer.personalCommitmentNotice(q, 'looking-for-work', true, false, true, true);
      assert.match(n, /^\(This asks whether the user has done something\./);
      assert.doesNotMatch(n, /Kafka|distributed log|I haven't used/);
      assert.match(n, /Word the first clause to fit how the question was asked/);
    }
  });
});

describe('the arithmetic notice: which figures are in play', () => {
  const tx = 'THEM: Thanks for joining. We have two rounds today.\nME: Sounds good.\nTHEM: One more thing before we start, feel free to think out loud.';
  const resume = '<evidence source_type="RESUME" source_name="resume.pdf" section="Document (whole)">\nSenior Engineer, Fintrail, 2019 to 2023. Cut p95 latency by 40%. Led a team of 6.\n</evidence>';
  const jd = '<evidence source_type="JOB_DESCRIPTION" source_name="jd.txt">\n5+ years of experience. Salary band $150,000 to $180,000.\n</evidence>';
  const QUIET = ['What is the difference between a process and a thread?', 'What is the difference between TCP and UDP?', 'How many years of experience do you have with Python?',
    'How much do you know about distributed systems?', 'What is the cost of a context switch?', 'What is the average case of quicksort?', 'How would you budget your time on a project like this?'];
  for (const q of QUIET) {
    test(`quiet: ${q}`, () => {
      assert.equal(composer.calculationNotice(q, tx, resume), '');
      assert.equal(composer.calculationNotice(q, tx, `${resume}\n${jd}`), '');
    });
  }
  const SUMS = [
    ['Alright, so who owes who and how much?', 'THEM: I paid $84 for the campsite and $40 for gas.\nME: I got groceries, about sixty two, and firewood, twelve.', ''],
    ['So what does that come to with the bonus?', 'THEM: The base is one forty two and the bonus is twelve percent.', resume],
    ['How many gateways do we need in total?', 'THEM: We have three warehouses.', '<evidence source_type="REFERENCE_FILE" source_name="sizing.txt">Each warehouse needs 6 gateways.</evidence>'],
    ['What is the difference?', 'THEM: Last year it was 2,214 and this year 2,266.', ''],
    ['What is the difference between the 84 and the 40?', '', ''],
    ['Ballpark, what would year one run us for 320 sensors?', '', '<evidence>HL-T3 sensor: $89 each. Gateway $340.</evidence>'],
    ['The compact is forty-eight a day and they charged two hundred forty-four dollars. How is that two days?', '', ''],
    ['What do I owe for the cabin?', 'THEM: Seven hundred twenty for the four of us, and I covered the ninety deposit.', resume],
  ];
  for (const [q, c, e] of SUMS) {
    test(`fires: ${q}`, () => assert.equal(composer.calculationNotice(q, c, e), composer.CALCULATION_NOTICE));
  }
  test('"one" alone is not a figure, and a figure beside it still counts', () => {
    assert.equal(composer.calculationNotice('How much is one of these?', 'THEM: One moment.'), '');
    assert.equal(composer.calculationNotice('How much is one of these if we take twelve?', 'THEM: They are nine dollars each.'), composer.CALCULATION_NOTICE);
  });
  test('a résumé, profile fact or job description never supplies the figures, unless the question is about pay', () => {
    const q = 'How much would that be?';
    assert.equal(composer.calculationNotice(q, '', resume), '');
    assert.equal(composer.calculationNotice(q, '', jd), '');
    assert.equal(composer.calculationNotice(q, '', '<evidence source_type="PROFILE_FACT">8 years in fintech, 3 of them leading a team of 12.</evidence>'), '');
    assert.equal(composer.calculationNotice(q, '', '<evidence source_type="REFERENCE_FILE">Seats are $49 a month. Onboarding is $1,200.</evidence>'), composer.CALCULATION_NOTICE);
    assert.equal(composer.calculationNotice(q, '', '<evidence source_type="MEETING_TRANSCRIPT">THEM: forty seats at forty-nine a month.</evidence>'), composer.CALCULATION_NOTICE);
  });
  test('the concept guard yields as soon as the question carries a figure', () => {
    assert.equal(composer.calculationNotice('What is the difference between 2,214 and 2,266?', ''), composer.CALCULATION_NOTICE);
  });
  test('the rules that already held still hold', () => {
    assert.equal(composer.calculationNotice('What is the time complexity of this function for n = 10 and 20?', ''), '');
    assert.equal(composer.calculationNotice('How much does it cost?', 'The plan is great.'), '');
    assert.equal(composer.calculationNotice('Tell me about yourself', SUMS[0][1]), '');
  });
});

describe('the small pairs now say one thing', () => {
  test('two highlight marks: core, final check and local core agree', () => {
    for (const mode of MODES) {
      const cloud = v2.buildSystemPromptV2({ mode, action: 'what_to_say', tier: 'cloud', surface: 'live' });
      assert.match(cloud, /At most two marks, each at most four words/);
      assert.match(cloud.slice(cloud.indexOf('<final_check>')), /at most two short \*\*marks\*\*/);
      assert.doesNotMatch(cloud, /at most three (?:short \*\*marks|load-bearing)/);
      const local = v2.buildSystemPromptV2({ mode, action: 'what_to_say', tier: 'local', surface: 'live' });
      assert.match(local, /at most two load-bearing words or short terms/);
      assert.doesNotMatch(local, /at most three (?:short \*\*marks|load-bearing)/);
    }
  });
  test('the spoken-contract check still tolerates a third mark, and rejects a fourth', () => {
    const three = 'We moved **billing** to **Postgres** and kept **Redis** for the cache.';
    const four = 'We moved **billing** to **Postgres** and kept **Redis** for the **cache**.';
    const rules = (t) => v2.spokenFormatViolations(t).map((x) => x.rule);
    assert.ok(!rules(three).includes('markdown_bold'));
    assert.ok(rules(four).includes('markdown_bold'));
  });
  test('Sound smart asks for the line itself, with no lead line', () => {
    for (const tier of ['cloud', 'local']) {
      const p = v2.buildSystemPromptV2({ mode: 'general', action: 'sound_smart', tier });
      assert.doesNotMatch(p.slice(p.indexOf('<active_action')), /lead line|You could say:|sharper way to say it/);
      assert.match(p, /Output the line itself as a "> " quote, with nothing before it/);
    }
    const helper = src('electron/llm/liveHelpers.ts');
    assert.ok(!/You could say:|sharper way to say it:/.test(helper), 'the fallback helper prompt must match');
  });
  test('Technical Interview: an incomplete problem gets the clarifying questions to read aloud', () => {
    const p = v2.buildSystemPromptV2({ mode: 'technical-interview', action: 'what_to_say', tier: 'cloud', surface: 'live' });
    assert.match(p, /output the one or two clarifying questions that decide the solution, worded for the user to read aloud to the interviewer, and stop/);
    assert.match(p, /Once the interviewer has answered them, answer in full\./);
    assert.match(p, /The one exception is a case the active mode names where the answer IS a clarifying question for the user to say aloud: there the mode wins\./);
    const local = v2.buildSystemPromptV2({ mode: 'technical-interview', action: 'what_to_say', tier: 'local', surface: 'live' });
    assert.match(local, /state an assumption rather than ask, unless the active mode names a case to ask in/);
  });
  test('the composer\'s "never ask the user to clarify" rule makes room for it, in Technical Interview only', () => {
    const q = 'Write a function that returns the top items.';
    const ti = compose(q, 'technical-interview');
    assert.match(ti.system, /Never ask the user to repeat, rephrase or clarify\.[^\n]*This is about the user, not the interviewer: when the interviewer's problem is materially incomplete/);
    for (const mode of MODES.filter((m) => m !== 'technical-interview')) {
      const p = compose(q, mode);
      assert.match(p.system, /Never ask the user to repeat, rephrase or clarify\./, mode);
      assert.doesNotMatch(p.system, /This is about the user, not the interviewer/, mode);
    }
  });
  test('"never promise a follow-up time" and its examples agree', () => {
    const c = src('electron/context-intelligence/generation/prompt-composer.ts');
    assert.ok(c.includes('Never promise a follow-up time'));
    // In the strings the model reads (comments quote the old wording on purpose).
    const strings = c.split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.doesNotMatch(strings, /right after this\.|send it over after this|through it Thursday/);
    const sales = compose('What does it cost?', 'sales');
    assert.doesNotMatch(`${sales.system}\n${sales.user}`, /right after this|after this\."|Thursday\./);
  });
});

describe('the two fixed fallback sentences', () => {
  const engine = src('electron/IntelligenceEngine.ts');
  const ipc = src('electron/ipcHandlers.ts');
  test('the Sales fallback is two plain sentences, no em dash, in both answer paths', () => {
    for (const s of [engine, ipc]) {
      assert.ok(s.includes(`"I don't have enough context on that yet. Could you share a bit more?"`));
      assert.ok(!s.includes('yet — could you share a bit more'));
    }
  });
  test('the unusable-answer notice is in plain words, the same in both answer paths', () => {
    for (const s of [engine, ipc]) {
      assert.ok(s.includes(`"The model produced an answer that was not usable, so I won't guess from your profile. Please try again."`));
      assert.ok(!s.includes('invalid assistant-identity answer, so'));
    }
  });
  test('no fixed fallback line the engine can show carries an em dash or a semicolon', () => {
    const lines = [...engine.matchAll(/"(I don't have enough context[^"]*|Could you give me a bit more to go on\?|The model [^"]*so I won't guess from your profile[^"]*)"/g)].map((m) => m[1]);
    assert.ok(lines.length >= 4, `expected the fallback lines, found ${lines.length}`);
    for (const l of lines) assert.doesNotMatch(l, /[—–;]/, l);
  });
});

// The clarifying questions and the coding answer format. The mode says "ask, and stop"; the coding contract says all
// six sections are mandatory, and the check behind it rebuilt any answer without them into a scaffold whose code block
// reads "The model did not return code". Both sides now know the case.
describe('Technical Interview: the clarifying questions survive a coding turn', () => {
  const NOTE = /One case comes before this contract: when the incomplete-problem rule of the active mode applies, the whole answer is the one or two clarifying questions in plain prose, with no headings and no code\./;
  const contractOf = (p) => p.slice(p.indexOf('<coding_contract>'), p.indexOf('</coding_contract>'));
  const TWO = 'Is the input array already sorted? And how large can it get, are we talking thousands or millions of elements?';

  test('every form of the coding contract says the case comes first, on both tiers', () => {
    const forms = [{}, { codingShape: 'code' }, { codingShape: 'explain' }, { codingFormat: 'code_only' }, { codingTaskKind: 'impl' }];
    for (const tier of ['cloud', 'local']) {
      for (const extra of forms) {
        const p = v2.buildSystemPromptV2({ mode: 'technical-interview', action: 'answer', tier, surface: 'live', codingTask: true, ...extra });
        assert.ok(p.includes('<coding_contract>'), `${tier} ${JSON.stringify(extra)}: no contract rendered`);
        assert.match(contractOf(p), NOTE, `${tier} ${JSON.stringify(extra)}`);
        assert.ok(contractOf(p).indexOf('One case comes before') < 40, 'it opens the contract');
      }
    }
  });
  test('the mode no longer says "follow the coding contract exactly" about an incomplete problem', () => {
    const p = v2.buildSystemPromptV2({ mode: 'technical-interview', action: 'answer', tier: 'cloud', surface: 'live', codingTask: true });
    assert.match(p, /For a coding problem that is complete, follow the coding contract exactly\./);
  });
  test('no other mode carries it', () => {
    for (const mode of MODES.filter((m) => m !== 'technical-interview')) {
      const p = v2.buildSystemPromptV2({ mode, action: 'answer', tier: 'cloud', surface: 'live', codingTask: true });
      assert.doesNotMatch(p, /One case comes before this contract/, mode);
    }
  });

  test('what counts as a clarifying-questions answer', () => {
    for (const a of [TWO, 'Can I assume the list fits in memory?', '1. Is the array sorted?\n2. Can values repeat?',
      `${TWO}\n[[GIST]] ask about order and size`, '"Should the function return indexes or the values themselves?"']) {
      assert.equal(av.isClarifyingQuestionsAnswer(a), true, a);
    }
    for (const a of ['', 'I would use a hash map here.', '## Approach\n- Use two pointers. Is that okay?',
      'Is it sorted?\n```python\nprint(1)\n```\nDoes that work?', 'Is it sorted? If so I would binary search, otherwise I would hash it.',
      'A? B? C? D?', `${'Why would that be the case, and '.repeat(25)}is it sorted?`]) {
      assert.equal(av.isClarifyingQuestionsAnswer(a), false, a.slice(0, 60));
    }
  });
  test('in Technical Interview the check leaves the questions as they are, for every coding shape', () => {
    for (const type of ['dsa_question_answer', 'coding_question_answer']) {
      for (const [contract, shape] of [[null, undefined], [null, 'full'], [null, 'code'], ['code_only', undefined]]) {
        const r = av.validateAnswerStructure(type, TWO, contract, shape, 'technical-interview');
        assert.equal(r.ok, true, `${type} ${contract} ${shape}`);
        assert.equal(r.repaired, undefined, `${type} ${contract} ${shape}: nothing is rebuilt`);
      }
    }
  });
  test('in any other mode, and with no mode known, the check is what it was', () => {
    for (const mode of ['looking-for-work', 'general', null, undefined]) {
      const r = av.validateAnswerStructure('dsa_question_answer', TWO, null, 'full', mode);
      assert.equal(r.ok, false, String(mode));
      assert.ok(r.repaired, String(mode));
    }
    assert.deepEqual(av.validateAnswerStructure('dsa_question_answer', TWO, null, 'full'), av.validateAnswerStructure('dsa_question_answer', TWO, null, 'full', 'sales'));
  });
  test('an answer that started the sections and broke off is still repaired in Technical Interview', () => {
    const partial = '## Approach\n- Use a hash map to count each value.\n\n## Code\n```python\ndef f(a):\n    return a\n```';
    const r = av.validateAnswerStructure('dsa_question_answer', partial, null, 'full', 'technical-interview');
    assert.equal(r.ok, false);
    assert.ok(r.repaired);
    const prose = av.validateAnswerStructure('dsa_question_answer', 'I would sort it and then walk it once.', null, 'full', 'technical-interview');
    assert.equal(prose.ok, false);
  });
  test('all three places the check runs pass the active mode\'s type', () => {
    const engine = src('electron/IntelligenceEngine.ts');
    const ipc = src('electron/ipcHandlers.ts');
    assert.match(engine, /liveExplicitCodingContract, liveCodingShape,\s*snapshotModeInfo\?\.templateType \?\? null,\s*\);/);
    assert.match(engine, /_manualSignals\.codingShape,\s*\(activeModeInfo as any\)\?\.templateType \?\? null,\s*\);/);
    assert.match(ipc, /validateAnswerStructure\(validationType, fullResponse, explicitCodingContract, manualCodingShape, chatModeTemplateType\)/);
    assert.equal((`${engine}\n${ipc}`.match(/validateAnswerStructure\(/g) ?? []).length, 3, 'a new call site must pass the mode too');
  });
});

// The second half of that decision: once the interviewer has answered the questions, the full answer comes. Their reply
// has no coding words, so on its own it is planned as general talk and the solution never came. The engine remembers
// that it asked, and the reply is tied back to the problem.
describe('Technical Interview: the interviewer\'s reply to the clarifying questions brings the full answer', () => {
  const PROBLEM = 'Write a function that finds a target value in an array of numbers.';
  const T0 = 1_800_000_000_000;
  const asked = { problem: PROBLEM, at: T0 };
  const bare = (q) => planner.planAnswer({ question: q, source: 'what_to_answer' }).answerType;
  const isReply = (q, over = {}) => followup.isClarificationReply({
    asked, heardSinceAsked: q, activeProblem: PROBLEM, latestAsk: q, bareAnswerType: bare(q), modeTemplateType: 'technical-interview', now: T0 + 20_000, ...over,
  });
  const REPLIES = ['Yes, it is sorted, and it can be up to a million elements.', 'Assume no duplicates and the values fit in a 32 bit integer.',
    'It can be empty. Return minus one in that case.', 'Yeah sorted ascending, size up to ten to the five.', 'No, it is not sorted.',
    'Good question. You can assume the input is valid.', 'Okay great, thanks.'];
  const NEW_QUESTIONS = ['Tell me about a time you disagreed with your manager.', 'Why do you want to work here?', 'Have you used Kafka?',
    'What is the difference between a process and a thread?', 'Okay, let us move on. How would you design a rate limiter?', 'What are your salary expectations?'];

  test('a reply with no subject of its own is tied back', () => {
    for (const q of REPLIES) assert.equal(isReply(q), true, q);
    assert.equal(isReply(PROBLEM, { heardSinceAsked: REPLIES[0] }), true, 'the extractor still returning the problem itself counts too');
  });
  test('a new question keeps its own route', () => {
    for (const q of NEW_QUESTIONS) assert.equal(isReply(q), false, `${q} → ${bare(q)}`);
  });
  test('only after the questions were shown, only in Technical Interview, only for the same problem, only for three minutes', () => {
    const q = REPLIES[0];
    assert.equal(isReply(q, { asked: null }), false);
    for (const mode of ['looking-for-work', 'general', null, undefined]) assert.equal(isReply(q, { modeTemplateType: mode }), false, String(mode));
    assert.equal(isReply(q, { activeProblem: 'Reverse a linked list.' }), false);
    // The session appends a reply that follows the problem with no pause: still the same problem.
    assert.equal(isReply(q, { activeProblem: `${PROBLEM} ${q}` }), true);
    assert.equal(isReply(PROBLEM, { activeProblem: `${PROBLEM} ${q}`, heardSinceAsked: q }), true);
    assert.equal(isReply(q, { activeProblem: `${PROBLEM}s and more` }), false, 'a longer word is not the same problem');
    assert.equal(isReply(q, { activeProblem: '' }), false);
    assert.equal(isReply(q, { now: T0 + followup.CLARIFICATION_REPLY_WINDOW_MS }), true);
    assert.equal(isReply(q, { now: T0 + followup.CLARIFICATION_REPLY_WINDOW_MS + 1 }), false);
    assert.equal(isReply(q, { now: T0 - 1 }), false);
    assert.equal(isReply('', {}), false);
    assert.equal(followup.CLARIFICATION_REPLY_WINDOW_MS, 3 * 60 * 1000);
  });
  test('the note routes the turn as coding and says the questions are answered', () => {
    for (const q of REPLIES) {
      const note = followup.withAnsweredClarification(q, PROBLEM, q);
      assert.ok(note.startsWith(q));
      assert.equal(followup.isActiveCodingProblemFollowUp(note), true, q);
      assert.match(note, /The interviewer has now replied to the clarifying questions: "/);
      assert.match(note, /Solve the problem in full with what they said\. Do not ask again: state any detail still missing as an assumption\.\)$/);
      assert.ok(note.includes(`"${PROBLEM}"`));
      const type = planner.planAnswer({ question: note, source: 'what_to_answer' }).answerType;
      assert.ok(type === 'coding_question_answer' || type === 'dsa_question_answer', `${q} → ${type}`);
    }
  });
  test('when the extractor returns the problem itself, the note does not repeat it as the reply', () => {
    const note = followup.withAnsweredClarification(PROBLEM, PROBLEM, '');
    assert.ok(note.startsWith('The interviewer replied to the clarifying questions. (follow-up to the coding problem: '));
    assert.equal(note.split(PROBLEM).length - 1, 1);
    assert.equal(followup.isActiveCodingProblemFollowUp(note), true);
    const withSaid = followup.withAnsweredClarification(PROBLEM, PROBLEM, 'Yes, sorted. Up to a million.');
    assert.match(withSaid, /clarifying questions: "Yes, sorted\. Up to a million\."/);
  });
  test('a questions-only answer is still recognised with the hidden test block attached', () => {
    const a = 'Is the array sorted? And can values repeat?\n<verification_spec>{"cases":[]}</verification_spec>';
    assert.equal(av.isClarifyingQuestionsAnswer(a), true);
    assert.equal(av.validateAnswerStructure('dsa_question_answer', a, null, 'full', 'technical-interview').ok, true);
  });
  test('the engine remembers that it asked, and uses it on the next heard turn', () => {
    const engine = src('electron/IntelligenceEngine.ts');
    assert.match(engine, /private clarifyingQuestionsAsked: \{ problem: string; at: number; questions: string \} \| null = null;/);
    // Set only from an answer the user saw, on a coding turn, in Technical Interview; any other coding answer clears it.
    assert.match(engine, /private noteShownCodingAnswer\(answerType: AnswerType \| undefined, text: string, modeTemplateType: string \| null \| undefined, shownAt: number = Date\.now\(\)\): void \{\s*if \(!answerType \|\| !isCodingAnswerType\(answerType\)\) return;\s*const askedClarifying = modeTemplateType === CLARIFYING_QUESTIONS_MODE && isClarifyingQuestionsAnswer\(text\);/);
    assert.match(engine, /this\.clarifyingQuestionsAsked = activeProblem \? \{ problem: activeProblem, at: shownAt, questions: text \} : null;/);
    // Both ways an answer reaches the screen record it: a press, and a draft prepared ahead that was adopted.
    assert.match(engine, /if \(!isSpeculative\) \{\s*try \{ this\.noteShownCodingAnswer\(answerPlan\.answerType, finalWtaAnswer, snapshotModeInfo\?\.templateType \?\? null, firstPaintAt \?\? undefined\); \}/);
    // An adopted draft: from its first paint, in the mode its prompt was built with (second code review 2026-12-17).
    assert.match(engine, /const modeTemplateType = finished\.modeTemplateType !== undefined \? finished\.modeTemplateType : \(this\.getActiveModeInfo\(\)\?\.templateType \?\? null\);\s*this\.noteShownCodingAnswer\(finished\.answerType, text, modeTemplateType, finished\.firstPaintAt \?\? Date\.now\(\)\);/);
    // Read at the active-coding-problem step, for heard turns only, judged on the turn alone.
    // Heard turns: a press (no question passed in), and since 2026-12-17 Auto Answer and its prefetch, which pass the heard line in.
    assert.match(engine, /const heardRun = !question \|\| \(\(runIsAutomatic \|\| isSpeculative\) && process\.env\.NATIVELY_CLARIFY_REPLY_AUTO !== '0'\);\s*const repliesToClarification = !isContinuation && heardRun && [^\n]*\n\s*&& isClarificationReply\(\{\s*asked: this\.clarifyingQuestionsAsked,/);
    assert.match(engine, /bareAnswerType: planAnswer\(\{ question: latestAsk, source: 'what_to_answer' \}\)\.answerType,/);
    assert.match(engine, /\? withAnsweredClarification\(latestAsk, problem, heardSinceAsked\)\s*: withActiveCodingProblem\(latestAsk, problem, activeCoding\.saidAfter\);/);
  });
});

// natively-api reads the mode of a request from this tag (lib/flashModelPicker.js INTERVIEW_MODE_RE: a live interview
// turn never gets MiniMax-M3 first). Its own tests run on a saved copy of these prompts, so a change here would not
// fail there. This is the check that does: rename the tag and the server stops recognising the two interview modes.
// natively-api (lib/queryClassifier.js) labels a request by two things in the app's text: the mode tag in the system
// prompt, and the question on the line under "# Question" in the user message. The server keeps a saved copy of both,
// so only a test on this side can notice a rename.
describe('what the server reads', () => {
  test('every mode carries one mode tag, on both tiers and after composing', () => {
    for (const mode of MODES) {
      for (const tier of ['cloud', 'local']) {
        const persona = v2.buildSystemPromptV2({ mode, action: 'what_to_say', tier, surface: 'live' });
        assert.equal((persona.match(/<active_mode name="[a-z_]+">/g) ?? []).length, 1, `${mode} ${tier}`);
        const p = compose('Can you walk me through that?', mode, { personaBase: persona });
        assert.equal((p.system.match(/<active_mode name="[a-z_]+">/g) ?? []).length, 1, `${mode} ${tier} composed`);
      }
    }
  });

  test('the user message has one "# Question" heading with the question on the next line', () => {
    for (const mode of MODES) {
      for (const q of ['Can you walk me through that?', 'Write a function that reverses a linked list.']) {
        const p = compose(q, mode, { conversationSummary: `THEM: Thanks for joining.\nME: Happy to be here.\nTHEM: ${q}` });
        assert.equal((p.user.match(/(?:^|\n)# Question\n/g) ?? []).length, 1, mode);
        const line = (p.user.match(/(?:^|\n)# Question\n([^\n]+)/) ?? [])[1] ?? '';
        assert.ok(line.startsWith(q), `${mode}: ${line}`);
      }
    }
  });
});

describe('the mode tag the server reads', () => {
  for (const [mode, tag] of [['looking-for-work', '<active_mode name="looking_for_work">'], ['technical-interview', '<active_mode name="technical_interview">']]) {
    test(`${mode} carries ${tag} once, on both tiers and after composing`, () => {
      for (const tier of ['cloud', 'local']) {
        const persona = v2.buildSystemPromptV2({ mode, action: 'what_to_say', tier, surface: 'live' });
        assert.equal(persona.split(tag).length - 1, 1, tier);
        assert.equal((persona.match(/<active_mode name="/g) ?? []).length, 1, tier);
        const p = compose('Can you walk me through that?', mode, { personaBase: persona });
        assert.equal(p.system.split(tag).length - 1, 1, `${tier} composed`);
        assert.equal((p.system.match(/<active_mode name="/g) ?? []).length, 1, `${tier} composed`);
      }
    });
  }
});
