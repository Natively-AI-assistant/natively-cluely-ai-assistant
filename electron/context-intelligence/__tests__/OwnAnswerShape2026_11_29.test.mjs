// A heard interview question about something only the user knows gets a thing to write, not another prohibition
// (2026-11-29).
//
// "Are you interviewing anywhere else?" with a résumé and a job description loaded and no saved answer: the model
// picked the user's answer every time ("I'm talking with a couple of other teams"). Three prompt rules against it
// measured as ignored. A conditional section that gives the model two options to write (or an open line for a
// number) is followed. The model decides whether a question is one of these (a keyword list caught 14 of 30 held-out
// questions and split 3 of 12 look-alikes); what the USER has already said on a topic is found deterministically and
// named as settled, so a saved answer is still said once, as written.
// String work only: no platform branches, the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/OwnAnswerShape2026_11_29.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence');
const load = (p) => import(pathToFileURL(path.join(base, p)).href);
const { MODE_POLICIES } = await load('policies/mode-policy-registry.js');
const { decide } = await load('orchestration/orchestrator.js');
const { composePrompt } = await load('generation/prompt-composer.js');
const { ownAnswerShapeSection, settledOwnTopics, userSideEvidence, OWN_ANSWER_SHAPE, OWN_ANSWER_SHAPE_POINTER, OWN_ANSWER_TOPICS, ownAnswerDecidedLine } = await load('generation/ownAnswerShape.js');
// Since 2026-12-16 the section's fixed text rides in the system prompt and the user message carries the heading and a
// pointer to it (PromptSizeCuts2026_12_16.test.mjs). IN_USER is what the user message holds.
const IN_USER = OWN_ANSWER_SHAPE_POINTER;
// The section for a question whose wording the code also reads ("are you interviewing anywhere else"): the same text plus one line.
const DECIDED = IN_USER + ownAnswerDecidedLine(['other interviews or offers']);

const ev = (type, text) => `<evidence evidence_id="e-${type}" source_type="${type}">\n${text}\n</evidence>`;
const RESUME = ev('RESUME', 'TESSA LINDQVIST\nFrontend Engineer | Portland, OR\nBrindle Ticketing, Chicago, IL (hybrid) - Backend Engineer II, 2022 - Present');
const JD = ev('JOB_DESCRIPTION', 'Base salary $128,000 to $158,000. Hybrid, 3 days per week onsite. Must be authorized to work in the US; we cannot sponsor visas. Relocation support offered. Start date flexible.');
const BLOCK = `${JD}\n\n${RESUME}`;
const Q = 'Are you interviewing anywhere else right now?';
const section = (over = {}) => ownAnswerShapeSection({ question: Q, modeId: 'looking-for-work', heard: true, evidenceBlock: BLOCK, env: {}, ...over });
const ALL_NOTES = 'Other processes: final rounds with Pellucid. I am a US citizen. Not relocating. Hybrid at 2 days a week. Salary: base between 182 and 198. Notice: three weeks.';

describe('when the section rides', () => {
  test('a heard question to the candidate in a job mode, with only a résumé and a job description', () => {
    assert.equal(section(), DECIDED);
    assert.equal(section({ modeId: 'technical-interview' }), DECIDED);
    // The model decides what the question is: there is no keyword gate, so an unusual phrasing still carries it.
    assert.equal(section({ question: 'Where does this one sit for you against whatever else you have going?' }), IN_USER);
  });
  test('no other mode, no typed turn, no question that is not addressed to the candidate', () => {
    for (const modeId of ['general', 'sales', 'recruiting', 'team-meet', 'lecture', 'seminar', 'call-center', undefined]) assert.equal(section({ modeId }), '', String(modeId));
    assert.equal(section({ heard: false }), '');
    assert.equal(section({ question: 'What is a Bloom filter?' }), '');
  });
  test('the switch turns it off', () => {
    assert.equal(section({ env: { NATIVELY_OWN_ANSWER_SHAPE: '0' } }), '');
  });
  test('the section states the ordinary answer as the default and both shapes', () => {
    assert.match(OWN_ANSWER_SHAPE, /Skip this section and answer normally unless BOTH are true/);
    assert.match(OWN_ANSWER_SHAPE, /exactly two options/);
    assert.match(OWN_ANSWER_SHAPE, /gives no figure or date of their own and does not call a stated range fine/);
    assert.match(OWN_ANSWER_SHAPE, /exactly two options to choose from, never three/);
    assert.match(OWN_ANSWER_SHAPE, /ONE sentence of at most 20 words/);
    assert.match(OWN_ANSWER_SHAPE, /about their past work, about the role, or about how to do something is not this/);
  });
});

describe("what the user already said is settled, deterministically", () => {
  const file = (t) => `${BLOCK}\n\n${ev('REFERENCE_FILE', t)}`;
  test('a prep file: each topic it speaks to is named as settled', () => {
    assert.deepEqual(settledOwnTopics({ evidenceBlock: file('Salary: I am targeting a base between $182,000 and $198,000. Notice: three weeks.') }), ['pay', 'notice period or start date']);
    // The vocabulary errs toward "settled" on purpose: a topic wrongly called settled keeps the old behaviour, a saved
    // answer wrongly called open could be split into options.
    assert.ok(settledOwnTopics({ evidenceBlock: file('Notice: three weeks from a signed offer.') }).includes('other interviews or offers'));
    const s = section({ evidenceBlock: file('Relocation: Denver only, not before June 2027.') });
    assert.ok(s.startsWith(IN_USER));
    assert.match(s, /already speak to: relocating\. A question on any of those is NOT this case: say what they state once, as written/);
  });
  test('About you, mode notes, always-on skills, and what the user typed to the assistant count', () => {
    assert.deepEqual(settledOwnTopics({ evidenceBlock: BLOCK, ownWords: 'I am on an H-1B visa and need a transfer.' }), ['work authorization or sponsorship']);
    assert.deepEqual(settledOwnTopics({ evidenceBlock: BLOCK, conversation: '[INTERVIEWER]: Do you need a visa?\n[ME TYPED]: i have two other offers btw' }), ['other interviews or offers']);
    assert.deepEqual(settledOwnTopics({ evidenceBlock: BLOCK, conversation: 'User: my notice is 3 weeks' }), ['notice period or start date']);
  });
  test('ordinary speech in the meeting settles nothing: it would switch the section off by chance', () => {
    const speech = ['[ME]: The API offers a batch mode, and we were hybrid then, mostly on-site for launches.', '[ME]: I gave notice of the change a week early.', '[ME]: We took Visa cards and I looked at the salary tables for the comp tool.', '[ME]: I was interviewing users weekly, and relocating the service to a new region.', '[ME]: I started on the base image and moved to the new office tooling.'].join('\n');
    assert.deepEqual(settledOwnTopics({ evidenceBlock: BLOCK, conversation: speech }), []);
    assert.equal(section({ conversation: speech }), DECIDED);
  });
  test('a first-person statement of their own answer, said aloud, settles its topic', () => {
    const said = (line) => settledOwnTopics({ evidenceBlock: BLOCK, conversation: `[INTERVIEWER]: Tell me about your situation.\n[ME]: ${line}` });
    assert.deepEqual(said("I'm a US citizen, so no sponsorship needed."), ['work authorization or sponsorship']);
    assert.deepEqual(said("I'm in final rounds with one other company and nothing else."), ['other interviews or offers']);
    assert.deepEqual(said('I need to give four weeks notice.'), ['notice period or start date']);
    assert.deepEqual(said("I'm not willing to relocate right now."), ['relocating']);
    assert.deepEqual(said("I'd prefer two days a week in the office at most."), ['office days or working hours']);
    assert.deepEqual(said("I'm targeting a base of 190k."), ['pay']);
    assert.match(section({ conversation: "[ME]: I'm a US citizen." }), /their own words above already speak to: work authorization or sponsorship\./);
  });
  test("the interviewer's lines and the job description settle nothing", () => {
    assert.deepEqual(settledOwnTopics({ evidenceBlock: BLOCK, conversation: '[INTERVIEWER]: We cannot sponsor visas, the salary is fixed and it is hybrid.\n[INTERVIEWER]: Do you have other offers?' }), []);
    assert.deepEqual(settledOwnTopics({ evidenceBlock: JD }), []);
  });
  test('a résumé settles work authorization and relocation only', () => {
    const withResume = (t) => `${JD}\n\n${ev('RESUME', t)}`;
    assert.deepEqual(settledOwnTopics({ evidenceBlock: withResume('US citizen. Open to relocation.') }), ['work authorization or sponsorship', 'relocating']);
    // "(hybrid)" is where a past job was, and an offer letter in a project line is not the user's job search.
    assert.deepEqual(settledOwnTopics({ evidenceBlock: withResume('Brindle, Chicago, IL (hybrid). Built the offers service. Salary tooling.') }), []);
  });
  test('everything on record: no section at all, the prompt is left as it was', () => {
    assert.equal(settledOwnTopics({ evidenceBlock: file(ALL_NOTES) }).length, OWN_ANSWER_TOPICS.length);
    assert.equal(section({ evidenceBlock: file(ALL_NOTES) }), '');
  });
  test('evidence is split by source type', () => {
    const s = userSideEvidence(`${BLOCK}\n\n${ev('REFERENCE_FILE', 'my notes')}`);
    assert.match(s.resume, /TESSA LINDQVIST/);
    assert.equal(s.notes.trim(), 'my notes');
    assert.ok(!/128,000/.test(s.resume + s.notes));
  });
  // Seen live 2026-11-29: the live transcript rides as evidence from the second turn on, and the interviewer's own
  // question in it ("THEM: Would you be open to relocating…") marked the topic being asked about as settled.
  test('the live transcript in the evidence: the interviewer settles nothing, the user only by a plain first-person statement', () => {
    const live = (t) => `${BLOCK}\n\n${ev('MEETING_TRANSCRIPT', t)}`;
    assert.deepEqual(settledOwnTopics({ evidenceBlock: live('\nTHEM: Would you be open to relocating to Denver for this role?\n') }), []);
    assert.deepEqual(settledOwnTopics({ evidenceBlock: live('\nTHEM: Do you have other offers? What salary are you after, and is hybrid fine? What is your notice? Any visa needs?\n') }), []);
    assert.deepEqual(settledOwnTopics({ evidenceBlock: live('\nTHEM: Tell me about Kafka.\nME: The API offers a batch mode and we were hybrid then.\n') }), []);
    assert.deepEqual(settledOwnTopics({ evidenceBlock: live("\nTHEM: Are you interviewing anywhere else right now?\nME: Yes, I'm in final rounds with one other company.\n") }), ['other interviews or offers']);
    assert.equal(userSideEvidence(live('\nTHEM: a\nME: b\n')).spoken.trim(), 'ME: b');
  });
  test('what they said aloud is quoted in the section, once, newest last, capped', async () => {
    const { saidOwnLines } = await load('generation/ownAnswerShape.js');
    const live = `${BLOCK}\n\n${ev('MEETING_TRANSCRIPT', "\nTHEM: Are you interviewing anywhere else right now?\nME: Yes, I'm in final rounds with one other company.\nTHEM: Tell me about Kafka.\nME: We ran dual publishing for six weeks.\n")}`;
    const conversation = "[INTERVIEWER]: Are you interviewing anywhere else right now?\n[ME]: Yes, I'm in final rounds with one other company.\n[ME]: We ran dual publishing for six weeks.";
    assert.deepEqual(saidOwnLines({ evidenceBlock: live, conversation }), ["Yes, I'm in final rounds with one other company."]);
    const s = section({ evidenceBlock: live, conversation });
    assert.match(s, /already speak to: other interviews or offers\./);
    assert.match(s, /The user already said this aloud in this meeting: "Yes, I'm in final rounds with one other company\." Those words settle only what they state\. Asked about exactly that again, in any wording, they give the same answer in one line/);
    assert.ok(!s.includes('dual publishing'));
    assert.ok(!section().includes('already said this aloud'));
    const many = Array.from({ length: 7 }, (_, i) => `[ME]: I need to give ${i + 2} weeks notice ${'x'.repeat(i === 6 ? 400 : 0)}`).join('\n');
    const lines = saidOwnLines({ evidenceBlock: BLOCK, conversation: many });
    assert.equal(lines.length, 4);
    assert.ok(lines.at(-1).length <= 241 && lines.at(-1).endsWith('…'));
  });
  test('a candidate file, the screen and earlier assistant output are not the user\'s notes', () => {
    for (const type of ['CANDIDATE_FILE', 'SCREEN_CONTEXT', 'CONVERSATION_STATE', 'CODING_SAMPLE']) {
      assert.deepEqual(settledOwnTopics({ evidenceBlock: `${BLOCK}\n\n${ev(type, 'Not relocating. Salary 150k. Two offers. Notice 4 weeks. Hybrid only. US citizen.')}` }), [], type);
    }
    assert.deepEqual(settledOwnTopics({ evidenceBlock: `${BLOCK}\n\n${ev('PROFILE_FACT', 'US citizen. Open to relocating. Salary history: 150k.')}` }), ['work authorization or sponsorship', 'relocating']);
  });
});

describe('the composed prompt', () => {
  const compose = (modeId, q, extra = {}, surface = 'what_to_answer') => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface, modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: q, hasAttachedDocuments: false, attachedFileNames: [] }),
    policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, ...extra,
  });
  test('a heard job-mode turn carries the section after everything the app says', () => {
    const c = compose('looking-for-work', Q);
    assert.ok(c.sections.includes('own_answer_shape'));
    assert.ok(c.user.trimEnd().endsWith(DECIDED));
    // The notices that were already there stay: the section adds, it does not replace.
    assert.ok(c.sections.includes('personal_commitment'));
  });
  test("the user's own instructions still come after it", () => {
    const c = compose('looking-for-work', Q, { realtimeInstruction: 'Answer in one sentence.' });
    if (c.sections.includes('user_instructions')) assert.ok(c.sections.indexOf('own_answer_shape') < c.sections.indexOf('user_instructions'));
  });
  test('About you on a topic names it as settled', () => {
    const c = compose('looking-for-work', 'Do you need any visa sponsorship from us?', { userBio: 'I am a US citizen, no sponsorship needed.' });
    assert.match(c.user, /already speak to: work authorization or sponsorship\./);
  });
  test('typed turns and the other modes are byte-identical with the switch on or off', () => {
    const both = (fn) => { const on = fn(); process.env.NATIVELY_OWN_ANSWER_SHAPE = '0'; try { return [on, fn()]; } finally { delete process.env.NATIVELY_OWN_ANSWER_SHAPE; } };
    for (const modeId of Object.keys(MODE_POLICIES)) {
      if (modeId === 'looking-for-work' || modeId === 'technical-interview') continue;
      const [on, off] = both(() => compose(modeId, 'Do you have other offers, and are you authorized to work here?'));
      assert.equal(`${on.system}\n${on.user}`, `${off.system}\n${off.user}`, modeId);
    }
    const [on, off] = both(() => compose('looking-for-work', 'recruiter asked if I have other offers, what do I say', { heardQuestion: false, typedByUser: true }, 'manual_chat'));
    assert.equal(on.user, off.user);
    assert.ok(!on.sections.includes('own_answer_shape'));
  });
  test('with the switch off a job-mode heard prompt has no trace of it', () => {
    process.env.NATIVELY_OWN_ANSWER_SHAPE = '0';
    try {
      const c = compose('looking-for-work', Q);
      assert.ok(!c.sections.includes('own_answer_shape'));
      assert.ok(!c.user.includes('Only if this question asks for something only the user knows'));
    } finally { delete process.env.NATIVELY_OWN_ANSWER_SHAPE; }
  });
});

// Seen live in the overlay 2026-11-29: the what-to-answer clean-up deleted both labels and joined the paragraphs,
// so "Yes, I'm authorized… I'm not currently authorized…" showed as one answer.
describe('the two options survive the what-to-answer clean-up', async () => {
  const { isTwoOptionAnswer, keepsTwoOptionShape } = await load('generation/ownAnswerShape.js');
  const { compressToSpeakable } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/llm/answerPolish.js')).href);
  const TWO = "**If you're authorized to work in the US:** Yes, I'm authorized to work in the US, so that's not an issue on my end.\n\n**If you're not authorized:** I'd need to be straight with you, I'm not currently authorized to work in the US without sponsorship.";
  const prompt = (on) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId: 'looking-for-work', scope: { userId: 'u1' }, sessionId: 's', manualQuestion: Q, hasAttachedDocuments: false, attachedFileNames: [] }),
    policy: MODE_POLICIES['looking-for-work'], evidence: [], heardQuestion: on,
  }).user;

  test('the clean-up, left alone, turns the two options into one paragraph that says both', () => {
    const flat = compressToSpeakable(TWO);
    assert.ok(!flat.includes('If you'), flat);
    assert.match(flat, /not an issue on my end\. I'd need to be straight with you/);
  });
  test('two line-leading bold labels, the first opening the answer, is the two-option shape', () => {
    assert.equal(isTwoOptionAnswer(TWO), true);
    assert.equal(isTwoOptionAnswer(TWO.replace('\n\n', '\n')), true);
    assert.equal(isTwoOptionAnswer(`  ${TWO}\n`), true);
    // The label on its own line, the option under it (2 of 26 live answers), and Windows line endings.
    assert.equal(isTwoOptionAnswer('**If you have other offers:**\nI do, and I can share timing.\n\n**If you don\'t:**\nNot right now.'), true);
    assert.equal(isTwoOptionAnswer(TWO.replace(/\n/g, '\r\n')), true);
    assert.equal(isTwoOptionAnswer('**If you have other offers:**\r\nI do.\r\n\r\n**If you don\'t:**\r\nNot right now.'), true);
    assert.equal(isTwoOptionAnswer('**If you have other offers:**\n\n**If you don\'t:** Not right now.'), false);
  });
  test('ordinary answers are not: one label, three labels, a label mid-sentence, text before the first label, code', () => {
    assert.equal(isTwoOptionAnswer("Yes, I'm authorized to work in the US."), false);
    assert.equal(isTwoOptionAnswer('**Direct answer:** I led the migration.'), false);
    assert.equal(isTwoOptionAnswer('**Situation:** a\n**Task:** b\n**Result:** c'), false);
    // A third "If …" option still came back in 1 of 68: kept as written. Any other three labels are an ordinary answer.
    assert.equal(isTwoOptionAnswer("**If you're free now:** I can start right away.\n**If you have notice to serve:** I need to work my notice first.\n**If you'd rather not say yet:** I'd like to confirm the date later."), true);
    assert.equal(isTwoOptionAnswer('I ran it as a **hybrid review:** written first.\nThen **live:** for the rest.'), false);
    assert.equal(isTwoOptionAnswer(`Here are two ways to say it.\n\n${TWO}`), false);
    assert.equal(isTwoOptionAnswer('**Option A:** use a map\n```js\nconst m = new Map();\n```\n**Option B:** use an object'), false);
    assert.equal(isTwoOptionAnswer(''), false);
  });
  test('the engine asks before it compresses a what-to-answer reply', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync(path.resolve(process.cwd(), 'electron/IntelligenceEngine.ts'), 'utf8');
    assert.match(source, /\.keepsTwoOptionShape\(wtaV3Prompt\?\.user, cleaned\);\s+const speakable = keepsOptionShape \? cleaned : compressToSpeakable\(cleaned\);/);
  });
  test('kept only on a turn whose prompt carried the section: every other turn is cleaned as before', () => {
    assert.equal(keepsTwoOptionShape(prompt(true), TWO), true);
    assert.equal(keepsTwoOptionShape(prompt(false), TWO), false);
    assert.equal(keepsTwoOptionShape(undefined, TWO), false);
    assert.equal(keepsTwoOptionShape(prompt(true), '**Direct answer:** I led the migration.'), false);
  });
});
