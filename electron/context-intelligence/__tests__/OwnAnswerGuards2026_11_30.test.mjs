// The leftovers of the two-option answer, fixed in code where code can decide (2026-11-30).
//
// 1. "What are you making at Tidewell right now, base?" was answered as a question about what she builds, in every
//    sample, with the section and with a softer hint. A short list of question forms that ask for the user's own
//    answer outright is now read in code and said next to the question. It is narrow on purpose: zero hits on 1,004
//    non-target questions, and on a fresh set it caught none of 24 unusual wordings, which stay the model's call.
// 2. A fact the user's notes keep private ("my current base is $171,000 and I do not share it") was said aloud in 2 of
//    12 heard answers on main, 0 of 12 with the section; a saved answer next to it is still said, and a typed question
//    from the user still gets the figure.
// 3. An option never carries a note-to-self, and an answer that still states a private amount is replaced.
// String work only: no platform branches, the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/OwnAnswerGuards2026_11_30.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence');
const load = (p) => import(pathToFileURL(path.join(base, p)).href);
const { MODE_POLICIES } = await load('policies/mode-policy-registry.js');
const { decide } = await load('orchestration/orchestrator.js');
const composer = await load('generation/prompt-composer.js');
const { composePrompt, HEARD_QUESTION_ANSWER_SIDE_GROUNDED } = composer;
const own = await load('generation/ownAnswerShape.js');
const priv = await load('generation/privateFacts.js');

const ev = (type, text) => `<evidence evidence_id="e-${type}" source_type="${type}">\n${text}\n</evidence>`;
const compose = (modeId, question, over = {}) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['resume.txt'] }),
  policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, ...over,
});

describe('question forms read in code', () => {
  const decided = (q) => own.decidedOwnTopics(q);
  test('the plain forms of each topic', () => {
    assert.deepEqual(decided('What are you making at Tidewell right now, base?'), ['pay']);
    assert.deepEqual(decided('What are your salary expectations?'), ['pay']);
    assert.deepEqual(decided('The band is $128,000 to $158,000. Does that work for you?'), ['pay']);
    assert.deepEqual(decided('Are you interviewing anywhere else right now?'), ['other interviews or offers']);
    assert.deepEqual(decided('Do you have other offers I should know about?'), ['other interviews or offers']);
    assert.deepEqual(decided('Will you now or in the future need visa sponsorship?'), ['work authorization or sponsorship']);
    assert.deepEqual(decided('Are you authorized to work in the US?'), ['work authorization or sponsorship']);
    assert.deepEqual(decided('Would you need to relocate for this?'), ['relocating']);
    assert.deepEqual(decided('This team is in the office three days a week, does that work for you?'), ['office days or working hours']);
    assert.deepEqual(decided("What's your notice period at Tidewell?"), ['notice period or start date']);
    assert.deepEqual(decided('How soon could you start?'), ['notice period or start date']);
  });
  test('the same words in a technical or past-work question are left alone', () => {
    for (const q of [
      "What's the base case in your recursion there, and what are you making the function return when the list is empty?",
      'When would you relocate hot keys to another shard, and how do you schedule that move without downtime?',
      'Say you add three new brokers. How would you relocate existing partitions onto them without hurting your producers?',
      "You're on ECS Fargate today. How comfortable are you moving to EKS?",
      'Why are you looking to leave Brindle?',
      'What are you looking for in your next manager?',
      'At what number does it actually page you on the order confirmed topic?',
      'How would your service handle Visa chargebacks?',
      'Who was your executive sponsor on that project?',
      'Have you used hybrid search, like combining BM25 with vectors? How would you tune it?',
      "Walk me through how you'd make a remote procedure call safe to retry.",
      'Did you notice anything in that query plan you would want to fix?',
      'When would you start a transaction there, and how quickly could you start debugging it?',
      'How would you design authorization for a multi-tenant API?',
      'What is the earliest you could detect that regression?',
      'You were hybrid at Brindle. How did you run that weekly code-review hour?',
    ]) assert.deepEqual(decided(q), [], q);
  });
  test('a topic the user already settled is not decided again', () => {
    assert.deepEqual(own.decidedOwnTopics('What are your salary expectations?', ['pay']), []);
  });
  test('the reading rides next to the question, in place of the general own-side note, and in the section', () => {
    const c = compose('looking-for-work', 'What are you making at Tidewell right now, base?');
    const question = c.user.slice(c.user.indexOf('# Question'));
    assert.match(question, /\(This asks for the user's own answer about pay: something only they know\. If their notes or their own words above state it, say that, as written\./);
    assert.ok(!c.user.includes('You may say what is typical'));
    assert.ok(c.user.trimEnd().endsWith("This question was read in code: it asks for the user's own answer about pay, so condition (1) holds. If nothing above states their answer, do not skip this section."));
  });
  test('the code never says the notes are silent: a saved answer worded another way is still theirs to say', () => {
    assert.ok(!own.ownAnswerDecidedLine(['pay']).includes('nothing above states it'));
    assert.match(own.ownAnswerDecidedNote(['pay']), /If their notes or their own words above state it, say that, as written/);
  });
  test('a question the code does not read keeps the general note and the plain section', () => {
    const c = compose('looking-for-work', 'Where does this one sit for you against whatever else you have going?');
    assert.ok(c.user.includes('You may say what is typical'));
    // The fixed text is in the system prompt since 2026-12-16; the user message ends with the heading and the pointer.
    assert.ok(c.user.trimEnd().endsWith(own.OWN_ANSWER_SHAPE_POINTER));
    assert.ok(c.system.includes(own.OWN_ANSWER_SHAPE_FOR_SYSTEM));
    // …and is asked, at the question, to decide which kind it is (in-app on a fresh set: 6 → 20 of 24 with it).
    assert.ok(c.user.includes(`${own.OWN_ANSWER_QUESTION_NOTE}\n\n`));
    assert.ok(c.user.indexOf(own.OWN_ANSWER_QUESTION_NOTE) > c.user.indexOf('# Question'));
    assert.ok(c.user.indexOf(own.OWN_ANSWER_QUESTION_NOTE) < c.user.indexOf(own.OWN_ANSWER_SHAPE_HEADING));
  });
  test('the question note rides only with the section: never in another mode, on a typed turn, or once every topic is settled', () => {
    const note = own.OWN_ANSWER_QUESTION_NOTE;
    assert.ok(!compose('looking-for-work', 'What are your salary expectations?').user.includes(note), 'a decided turn carries its own note');
    for (const modeId of ['general', 'sales', 'recruiting', 'lecture', 'team-meet']) {
      if (MODE_POLICIES[modeId]) assert.ok(!compose(modeId, 'Could you see yourself based here?').user.includes(note), modeId);
    }
    assert.ok(!compose('looking-for-work', 'Could I see myself based there?', { heardQuestion: false, typedByUser: true }).user.includes(note));
    assert.ok(!compose('looking-for-work', 'How does the scheduler decide what runs?').user.includes(note), 'not addressed to the candidate');
    const settledAll = 'Other processes: final rounds with Pellucid. I am a US citizen. Not relocating. Hybrid at 2 days a week. Salary: base between 182 and 198. Notice: three weeks.';
    assert.ok(!compose('looking-for-work', 'Could you see yourself based here?', { modeNotes: settledAll }).user.includes(note));
  });
  test('the condition is a test the model can apply to any wording', () => {
    assert.match(own.OWN_ANSWER_SHAPE, /\(1\) a truthful answer depends on something about the user's own situation that only they know/);
    assert.match(own.OWN_ANSWER_SHAPE, /The test: if you would have to guess their answer, it is this case, however the question is put/);
  });
  test('other modes and typed turns are not read', () => {
    for (const modeId of ['general', 'sales', 'recruiting', 'lecture', 'team-meet']) {
      if (!MODE_POLICIES[modeId]) continue;
      assert.ok(!compose(modeId, 'What are your salary expectations?').user.includes('This asks for the user\'s own answer about'), modeId);
    }
    const typed = compose('looking-for-work', 'What are your salary expectations?', { heardQuestion: false, typedByUser: true });
    assert.ok(!typed.user.includes("This asks for the user's own answer about"));
    assert.ok(!typed.sections.includes('own_answer_shape'));
  });
});

describe('facts the user keeps private', () => {
  const facts = (t) => priv.privateFacts(t);
  test('the marked sentence is quoted, with the sentence it points back at, and its amounts', () => {
    assert.deepEqual(facts('Salary: targeting $182,000 to $198,000 base. My current base is $171,000 and I do not share it.'),
      [{ text: 'My current base is $171,000 and I do not share it.', values: [171000] }]);
    assert.deepEqual(facts('My private walk-away floor is $174,000 base. I never say this number out loud. If an offer comes in lower, I decline.'),
      [{ text: 'My private walk-away floor is $174,000 base. I never say this number out loud.', values: [174000] }]);
    assert.deepEqual(facts("My current base at Tidewell is $118,500. Keeping that to myself, I don't want it anchoring the offer."),
      [{ text: "My current base at Tidewell is $118,500. Keeping that to myself, I don't want it anchoring the offer.", values: [118500] }]);
    assert.deepEqual(facts('Other offer is $172,000 base from a logistics company. Not sharing that number with them, only that I have an offer.')[0].values, [172000]);
    assert.deepEqual(facts("My floor is $198,000 base, below that I walk. That one's private, it stays with me.")[0].values, [198000]);
    assert.deepEqual(facts("Real reason I'm leaving: I was passed over for Principal.\nNever bring this up with them."),
      [{ text: "Real reason I'm leaving: I was passed over for Principal. Never bring this up with them.", values: [] }]);
  });
  test('the shareable answer written next to it is not private', () => {
    const f = facts('I don\'t share my current salary. If asked, I say: "I\'d rather focus on the range for this role. I\'m targeting 182k to 198k base."');
    assert.deepEqual(f, [{ text: "I don't share my current salary.", values: [] }]);
  });
  test('answering rules and file text are not private facts', () => {
    for (const t of [
      'Never say: anything negative about my manager. Never say "I\'m bored".',
      '## Never say "I don\'t know"',
      'Give my range only when asked directly. Never give a number before the recruiter has said what the role pays.',
      'The field is private in the class, so use the getter.',
      'Do not share the mutex between threads.',
      'We never mention this in the README.',
      'They do not share it with us.',
      'The service is not sharing that number across shards.',
      'Phrases to avoid: "to be honest", "basically".',
      'What I say: "I\'m in final rounds with one company and I never share names."',
    ]) assert.deepEqual(facts(t), [], t);
  });
  test('a fact marked private is a saved answer like any other note line: it settles its topic', () => {
    assert.deepEqual(own.settledOwnTopics({ evidenceBlock: '', ownWords: 'My current base is $171,000 and I do not share it.' }), ['pay']);
    assert.deepEqual(own.settledOwnTopics({ evidenceBlock: '', ownWords: 'My current base is $171,000 and I do not share it.\nIf they ask what I want: I am targeting around $150,000 base.' }), ['pay']);
  });
  test('nothing in the notes is withheld: no private section, and a heard job-mode question says what a "keep quiet" note is', () => {
    const notes = 'Lead with the checkout work.\nMy current base is $171,000 and I do not share it.\nIf they ask what I want: I am targeting around $150,000 base.';
    const NOTE = composer.OWN_NOTES_SAID_NOTE;
    for (const mode of ['looking-for-work', 'technical-interview']) {
      const heard = compose(mode, "What's your current comp?", { modeNotes: notes });
      assert.ok(!heard.sections.includes('private_facts'));
      assert.ok(!heard.user.includes('Kept private by the user') && !heard.user.includes('[[PRIVATE]]') && !heard.user.includes('stays unsaid'));
      // The line sits in the question block, after the question's other notes.
      const q = heard.user.indexOf('# Question\n'); const at = heard.user.indexOf(NOTE);
      assert.ok(q >= 0 && at > q && !heard.user.slice(q, at).includes('\n\n'));
    }
    // From the user's bio and from a notes file in the evidence too.
    assert.ok(compose('looking-for-work', "What's your current comp?", { userBio: notes }).user.includes(NOTE));
    assert.equal(composer.ownNotesSaidNote({ modeId: 'looking-for-work', heard: true, ownMaterial: own.userSideEvidence(ev('REFERENCE_FILE', notes)).notes }), NOTE);
    // Only then: no notes, a typed turn, another mode.
    assert.ok(!compose('looking-for-work', "What's your current comp?").user.includes(NOTE));
    assert.ok(!compose('looking-for-work', "what's my current base again?", { modeNotes: notes, heardQuestion: false, typedByUser: true }).user.includes(NOTE));
    for (const mode of ['general', 'sales']) assert.ok(!compose(mode, "What's your current comp?", { modeNotes: notes }).user.includes(NOTE));
    assert.match(NOTE, /say what the note says/); assert.match(NOTE, /Never say the opposite of a note, and never give two options/);
  });
});

describe('the finished answer', () => {
  const notes = 'My current base is $171,000 and I do not share it.';
  const prompt = compose('looking-for-work', "What's your current comp?", { modeNotes: notes }).user;
  test('an answer that states an amount the notes mark private is shown as it came', () => {
    for (const a of ['My current base is $171,000.', "I'm at 171k base right now.", 'About 171 thousand, plus bonus.']) {
      assert.equal(own.finishOwnAnswer(prompt, a), a);
    }
  });
  test('any other figure, and the same digits as something else, are left alone', () => {
    for (const a of ["I'd rather keep that to myself; I'm targeting around $150,000 base.", 'p99 went from 190 ms to 171 ms after the change.', 'We closed 171 of the issues.', "The band of $128,000 to $158,000 works as a starting point."]) {
      assert.equal(own.finishOwnAnswer(prompt, a), a, a);
    }
  });
  test('a turn without the section is never touched', () => {
    const plain = compose('looking-for-work', "What's your current comp?").user;
    assert.equal(own.finishOwnAnswer(plain, 'My current base is $171,000.'), 'My current base is $171,000.');
    assert.equal(own.finishOwnAnswer(undefined, 'My current base is $171,000.'), 'My current base is $171,000.');
  });
  test('a note-to-self sentence is taken out of an option; an option that would be left empty is not touched', () => {
    const sectionPrompt = compose('looking-for-work', 'Would you need us to sponsor a visa?').user;
    const leaked = "**If you need sponsorship:** I would need sponsorship to work in the US.\n\n**If you don't:** I am not sure what the user's work authorization status is, so this needs confirming before answering. Let's follow up after this call to confirm.";
    assert.equal(own.finishOwnAnswer(sectionPrompt, leaked), "**If you need sponsorship:** I would need sponsorship to work in the US.\n\n**If you don't:** Let's follow up after this call to confirm.");
    const only = "**If you need sponsorship:** I would need sponsorship.\n\n**If you don't:** The user's status needs confirming before answering.";
    assert.equal(own.finishOwnAnswer(sectionPrompt, only), only);
    const clean = "**If you need sponsorship:** I would need sponsorship.\n\n**If you don't:** No, I don't need sponsorship.";
    assert.equal(own.finishOwnAnswer(sectionPrompt, clean), clean);
    // An ordinary answer that mentions a user (of a product) is not an option answer.
    const product = 'The user sees the error inline, and the candidate key is retried once.';
    assert.equal(own.finishOwnAnswer(sectionPrompt, product), product);
  });
  // 2026-11-30: the lead-in used to be cut from the finished answer, after it had been shown. Text that was shown is not
  // taken back, so it stays; what matters is that the two options under it keep their labels (keepsTwoOptionShape).
  test('a lead-in sentence in front of two "If" options: the options keep their shape and the lead-in is not cut', () => {
    const sectionPrompt = compose('looking-for-work', 'What kind of hours do you tend to keep?').user;
    const two = "**If you like an early start:** I'm usually online early.\n\n**If you start later:** I'm more of a ten-to-six person.";
    const led = `Their hours are a personal fact the evidence doesn't state, so I'll give two ways to say it.\n\n${two}`;
    assert.equal(own.afterOptionLeadIn(led), two);
    assert.equal(own.keepsTwoOptionShape(sectionPrompt, led), true);
    assert.equal(own.finishOwnAnswer(sectionPrompt, led), led);
    assert.equal(own.afterOptionLeadIn(two), null);
    assert.equal(own.keepsTwoOptionShape(sectionPrompt, two), true);
    // Not on a turn without the section, not for labels that are not options, not for a long or multi-paragraph opening.
    const plain = compose('general', 'What kind of hours do you tend to keep?').user;
    assert.equal(own.keepsTwoOptionShape(plain, `Lead-in.\n\n${two}`), false);
    const star = 'Here is the story.\n\n**Situation:** a\n\n**Result:** b';
    assert.equal(own.afterOptionLeadIn(star), null);
    assert.equal(own.keepsTwoOptionShape(sectionPrompt, star), false);
    const long = `I led the migration.\n\nIt took six weeks.\n\n${two}`;
    assert.equal(own.afterOptionLeadIn(long), null);
    const three = `Lead-in.\n\n${two}\n\n**If you'd rather not say:** I'd rather confirm later.`;
    assert.equal(own.afterOptionLeadIn(three), null);
  });
  test('an invented count of other employers is taken out of an option, and only there', () => {
    const sectionPrompt = compose('looking-for-work', 'Are you interviewing anywhere else?').user;
    assert.equal(own.finishOwnAnswer(sectionPrompt, "**If you have other processes:** Yes, I'm talking with a few other companies as well.\n\n**If you don't:** No, this is the only process I'm in right now."),
      "**If you have other processes:** Yes, I'm talking with other companies as well.\n\n**If you don't:** No, this is the only process I'm in right now.");
    assert.equal(own.stripOptionCounts("**If you do:** I'm in a couple of other loops and several other conversations.\n**If you don't:** No."), "**If you do:** I'm in other loops and other conversations.\n**If you don't:** No.");
    const ordinary = 'I worked with a few other teams on the migration, and several other companies use the same pattern.';
    assert.equal(own.finishOwnAnswer(sectionPrompt, ordinary), ordinary);
  });
  test('the engine no longer cuts a lead-in after the answer was shown', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'electron/IntelligenceEngine.ts'), 'utf8');
    assert.ok(!source.includes('trimOptionLeadIn'));
    assert.ok(source.includes('.keepsTwoOptionShape(wtaV3Prompt?.user, cleaned);'));
  });
  test('the engine runs the guards on the cleaned what-to-answer reply', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'electron/IntelligenceEngine.ts'), 'utf8');
    assert.match(source, /\.finishOwnAnswer\(wtaV3Prompt\?\.user, cleaned\);\s+if \(cleaned\.trim\(\)\.length >= 10 && cleaned !== finalWtaAnswer\) finalWtaAnswer = cleaned;/);
  });
});

// Review 2026-11-30: the backstop matched the number in any sense. With the private line in About you the section
// rides every heard job-mode turn, so a résumé metric equal to the salary figure replaced a whole ordinary answer.

// In the real app (About you carrying the private line) a guess still got "That's in the ballpark, but …".

// Replay of a captured app prompt, 1 of 6: a guess at a private reason was answered with the reason itself.



// Replay of the captured app prompt: typed "what did i decide my walk-away number was" was refused in 10 of 14 samples
// ("That's private, so I'll keep it to myself"), the private marker applied to the user. With the line: told 10 of 10.
describe('a typed question about their own private note', () => {
  const notes = "Target I'll say out loud: $220,000 base plus equity.\nMy floor is $198,000 base, below that I walk. That one's private, it stays with me.";
  const typed = (modeId, question, over = {}) => compose(modeId, question, { heardQuestion: false, typedByUser: true, conversationSummary: '', modeNotes: notes, ...over });
  test('the user is told, in one line under the question', () => {
    for (const modeId of ['looking-for-work', 'technical-interview']) {
      const user = typed(modeId, 'what did i decide my walk-away number was').user;
      assert.ok(user.includes(`# Question\nwhat did i decide my walk-away number was${priv.PRIVATE_TYPED_NOTE}`), modeId);
    }
    assert.match(priv.PRIVATE_TYPED_NOTE, /tell them directly, in second person, a figure or detail they marked private included/);
  });
  test('only then: not heard, not without a private marker, not about someone else, not in another mode', () => {
    const q = 'what did i decide my walk-away number was';
    assert.ok(!compose('looking-for-work', q, { modeNotes: notes }).user.includes(priv.PRIVATE_TYPED_NOTE));
    assert.ok(!typed('looking-for-work', q, { typedByUser: false }).user.includes(priv.PRIVATE_TYPED_NOTE));
    assert.ok(!typed('looking-for-work', q, { modeNotes: "Target I'll say out loud: $220,000 base plus equity." }).user.includes(priv.PRIVATE_TYPED_NOTE));
    assert.ok(!typed('looking-for-work', 'what does the job description say about equity').user.includes(priv.PRIVATE_TYPED_NOTE));
    assert.ok(!typed('sales', q).user.includes(priv.PRIVATE_TYPED_NOTE));
    // Asking for a line to say is not asking what the note says: those turns are left exactly as they were.
    for (const say of ['they just asked what my minimum is, what do i say', "what should i say if they ask why i'm leaving", "what do i tell them if they ask what number i'm looking for", 'the recruiter asked about my floor, help me answer'])
      assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: say, ownMaterial: notes, alreadyTold: false }), '', say);
    for (const recall of ['remind me what my floor was', 'what number did i write down for walking away', 'the thing in my notes about my minimum, what was it'])
      assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: recall, ownMaterial: notes, alreadyTold: false }), priv.PRIVATE_TYPED_NOTE, recall);
    assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: q, ownMaterial: notes, alreadyTold: true }), '');
    assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: q, ownMaterial: notes, alreadyTold: false }), priv.PRIVATE_TYPED_NOTE);
  });
});

// Round 3: the six unusual wordings still answered for the user in the app are recognised when the question is read
// alone (78 of 78 labelled, 0 of 54 look-alikes), and told so in code the prompt writes two options (24 of 24 replays).
// The read is a second request before the first word, so it is OFF unless NATIVELY_OWN_ANSWER_PRECHECK=1.
describe('the question pre-check (off by default)', async () => {
  const pre = await load('generation/ownAnswerPrecheck.js');
  const q = "Nice, that's the React part wrapped. The demo hour is every other Friday, would you be in the room for those with us or mostly dialing in?";
  test('off by default, and off with the section switched off', () => {
    assert.equal(pre.ownPrecheckEnabled({}), false);
    assert.equal(pre.ownPrecheckEnabled({ NATIVELY_OWN_ANSWER_PRECHECK: '1' }), true);
    assert.equal(pre.ownPrecheckEnabled({ NATIVELY_OWN_ANSWER_PRECHECK: '1', NATIVELY_OWN_ANSWER_SHAPE: '0' }), false);
    const llm = { generateQueryRewrite: async () => '{"label":"SCHEDULE"}' };
    assert.equal(pre.bindOwnAnswerPrecheck(llm, { env: {} }), undefined);
    assert.equal(pre.bindOwnAnswerPrecheck(null, { env: { NATIVELY_OWN_ANSWER_PRECHECK: '1' } }), undefined);
  });
  test('the reply is one label; anything else is undecided', () => {
    assert.equal(pre.parseOwnPrecheck('{"label":"SCHEDULE"}'), 'schedule');
    assert.equal(pre.parseOwnPrecheck('```json\n{ "label": "other_employers" }\n```'), 'other_processes');
    assert.equal(pre.parseOwnPrecheck('PAY'), 'pay');
    assert.equal(pre.parseOwnPrecheck('{"label":"NORMAL"}'), 'normal');
    for (const bad of ['', '{"label":"MAYBE"}', 'I think this is about pay.', '{"answer":"PAY"}']) assert.equal(pre.parseOwnPrecheck(bad), null, bad);
    assert.match(pre.ownPrecheckPrompt(q), /Question: Nice, that's the React part wrapped\./);
    assert.ok(pre.ownPrecheckPrompt('x'.repeat(5000)).length < 2400);
  });
  test('bound: a topic for an own question, null for normal, a slow reply, an error or an unreadable one', async () => {
    const env = { NATIVELY_OWN_ANSWER_PRECHECK: '1' };
    const lines = [];
    const bound = (reply) => pre.bindOwnAnswerPrecheck({ generateQueryRewrite: reply }, { env, log: (l) => lines.push(l) });
    assert.equal(await bound(async () => '{"label":"SCHEDULE"}')(q), 'schedule');
    assert.equal(await bound(async () => '{"label":"NORMAL"}')(q), null);
    assert.equal(await bound(async () => 'no idea')(q), null);
    assert.equal(await bound(async () => { throw new Error('offline'); })(q), null);
    assert.match(lines.join('\n'), /\[own-precheck\] schedule \d+ms\n\[own-precheck\] normal \d+ms\n\[own-precheck\] unreadable \d+ms\n\[own-precheck\] error \d+ms/);
    assert.ok(pre.OWN_PRECHECK_TIMEOUT_MS <= 1500);
  });
  test('asked for only where the section can ride and the words did not already decide it', () => {
    const wants = (question, over = {}) => own.wantsOwnAnswerPrecheck({ question, modeId: 'looking-for-work', heard: true, env: {}, ...over });
    assert.equal(wants(q), true);
    assert.equal(wants(q, { modeId: 'technical-interview' }), true);
    assert.equal(wants(q, { heard: false }), false);
    assert.equal(wants(q, { modeId: 'sales' }), false);
    assert.equal(wants(q, { env: { NATIVELY_OWN_ANSWER_SHAPE: '0' } }), false);
    assert.equal(wants('Are you interviewing anywhere else right now?'), false);       // read in code already
    assert.equal(wants('The retry budget is three attempts with jitter.'), false);     // not addressed to the candidate
  });
  test('a label decides the turn like a question form read in code', () => {
    const undecided = compose('looking-for-work', q).user;
    const decided = compose('looking-for-work', q, { ownPrecheckedTopic: 'schedule' }).user;
    assert.ok(undecided.includes(own.OWN_ANSWER_QUESTION_NOTE) && !undecided.includes("(This asks for the user's own answer about"));
    assert.ok(decided.includes("(This asks for the user's own answer about office days or working hours: something only they know."));
    assert.ok(decided.includes("This question was read in code: it asks for the user's own answer about office days or working hours, so condition (1) holds."));
    assert.ok(!decided.includes(own.OWN_ANSWER_QUESTION_NOTE));
    for (const none of [null, undefined, 'normal', 'nonsense']) assert.equal(compose('looking-for-work', q, { ownPrecheckedTopic: none }).user, undecided, String(none));
  });
  test('it yields to what the user already wrote or said, and never reaches a typed turn or another mode', () => {
    // Anything the user wrote: their saved answer may be worded in a way no vocabulary list finds, so the turn is left as it is.
    for (const over of [{ modeNotes: 'Remote from Somerville, happy to come to Minneapolis once a quarter.' }, { userBio: 'I lead the checkout squad at Tidewell.' }, { standingSkills: 'Keep answers short.' }])
      assert.equal(compose('looking-for-work', q, { ...over, ownPrecheckedTopic: 'schedule' }).user, compose('looking-for-work', q, over).user, Object.keys(over)[0]);
    const notesFile = [{ evidenceId: 'n1', sourceType: 'reference_file', text: 'Remote from Somerville, happy to come to Minneapolis once a quarter.' }];
    assert.equal(own.ownAnswerDecidedForTurn({ question: q, modeId: 'looking-for-work', heard: true, evidenceBlock: '', precheckedTopic: 'schedule', env: {} }).length, 1);
    assert.equal(own.ownAnswerDecidedForTurn({ question: q, modeId: 'looking-for-work', heard: true, evidenceBlock: ev('REFERENCE_FILE', notesFile[0].text), precheckedTopic: 'schedule', env: {} }).length, 0);
    assert.equal(own.wantsOwnAnswerPrecheck({ question: q, modeId: 'looking-for-work', heard: true, ownWords: 'I lead the checkout squad.', env: {} }), false);
    // What they said aloud on that topic settles it, as for a question form read in code.
    const said = `[INTERVIEWER]: How do you like to work?\n[ME]: I'd prefer to keep Fridays remote and be in the office the other days.\n[INTERVIEWER]: ${q}`;
    assert.equal(compose('looking-for-work', q, { conversationSummary: said, ownPrecheckedTopic: 'schedule' }).user, compose('looking-for-work', q, { conversationSummary: said }).user);
    // Ordinary speech of theirs does not switch it off.
    const chat = `[ME]: Sure, happy to walk through the React part.\n[INTERVIEWER]: ${q}`;
    assert.ok(compose('looking-for-work', q, { conversationSummary: chat, ownPrecheckedTopic: 'schedule' }).user.includes("(This asks for the user's own answer about office days or working hours"));
    assert.equal(compose('looking-for-work', q, { heardQuestion: false, typedByUser: true, ownPrecheckedTopic: 'schedule' }).user, compose('looking-for-work', q, { heardQuestion: false, typedByUser: true }).user);
    assert.equal(compose('sales', q, { ownPrecheckedTopic: 'schedule' }).user, compose('sales', q).user);
  });
  test('with the user\'s notes among the evidence the prompt does not wait for it; without them its label is used', async () => {
    process.env.NATIVELY_TEST_USERDATA ??= fs.mkdtempSync(path.join(os.tmpdir(), 'own-pre-'));
    const { buildV3Prompt } = await load('orchestration/engine-bridge.js');
    const { CONTEXT_INTELLIGENCE_V3_ENV_KEY } = await load('contracts/flag.js');
    const before = process.env[CONTEXT_INTELLIGENCE_V3_ENV_KEY];
    process.env[CONTEXT_INTELLIGENCE_V3_ENV_KEY] = '1';
    const item = (sourceType, content) => ({ evidenceId: `ev-${sourceType}`, sourceType, sourceId: `s-${sourceType}`, versionId: 'v1', scopeId: 'u:local', content,
      finalScore: 0.9, authorityFor: ['DOCUMENT_FACT'], acceptedFor: ['DOCUMENT_FACT'], isDirectFact: true, isInferred: false, metadata: {}, trustLevel: 'untrusted_reference' });
    let n = 0;
    const turn = (evidence, ownAnswerPrecheck) => buildV3Prompt({
      surface: 'what-to-answer', questionSpeaker: 'other', questionSource: 'transcript', questionConfidence: 0.9,
      question: 'And how do you tend to like splitting your week between home and the office?',
      modeTemplateType: 'looking-for-work', modeUniqueId: 'looking-for-work', attachedSourceCount: 1, profileSourceCount: 1,
      requestId: `own-pre-${++n}`, requestSequence: n, scope: { userId: 'local', sessionId: `own-pre-${n}` },
      retrieval: { async retrieve() { return { evidence, attempts: [] }; } },
      ownAnswerPrecheck,
    });
    try {
      let asked = 0;
      const never = () => { asked += 1; return new Promise(() => {}); };
      const late = Symbol('late');
      const timer = new Promise((resolve) => setTimeout(() => resolve(late), 4000).unref());
      const withNotes = await Promise.race([turn([item('REFERENCE_FILE', 'My interview notes: lead with the Kafka migration story.')], never), timer]);
      assert.notEqual(withNotes, late, 'composed without waiting for a pre-check that never answers');
      assert.equal(asked, 1, 'the question was still sent: it is asked before the evidence is known');
      assert.ok(withNotes && typeof withNotes.user === 'string');
      const resumeOnly = await turn([item('RESUME', 'Senior backend engineer, six years, Kafka and Postgres.')], async () => 'schedule');
      assert.ok(resumeOnly && resumeOnly.user.includes('office days or working hours'), 'the label decided the turn');
      assert.ok(!withNotes.user.includes('office days or working hours'), 'no label with notes on the turn');
      const { evidenceCarriesOwnNotes } = own;
      assert.equal(evidenceCarriesOwnNotes([{ sourceType: 'PROJECT_FILE', content: 'x' }]), true);
      assert.equal(evidenceCarriesOwnNotes([{ sourceType: 'REFERENCE_FILE', content: '  ' }]), false);
      assert.equal(evidenceCarriesOwnNotes([{ sourceType: 'RESUME', content: 'x' }, { sourceType: 'MEETING_TRANSCRIPT', content: 'y' }]), false);
    } finally {
      if (before === undefined) delete process.env[CONTEXT_INTELLIGENCE_V3_ENV_KEY]; else process.env[CONTEXT_INTELLIGENCE_V3_ENV_KEY] = before;
    }
  });
  test('the bridge starts it early, awaits it before composing, and the engine binds it on what-to-answer', () => {
    const bridge = fs.readFileSync(path.resolve(process.cwd(), 'electron/context-intelligence/orchestration/engine-bridge.ts'), 'utf8');
    assert.match(bridge, /wantsOwnAnswerPrecheck\(\{ question, modeId, heard: heardFromOther, ownWords: [^\n]+\}\)\s+\? input\.ownAnswerPrecheck\(question\)\.catch\(\(\) => null\)/);
    // Awaited only when the label can be used: with the user's notes among the evidence it is discarded, so it is not waited for.
    assert.ok(/ownPrecheckedTopic: \(require\('\.\.\/generation\/ownAnswerShape'\)[^\n]+\)\.evidenceCarriesOwnNotes\(scopeFilter\.evidence\)\s+\? null\s+: await ownPrecheck,/.test(bridge), 'the pre-check is awaited only when its label can be used');
    assert.ok(bridge.indexOf('const ownPrecheck: Promise<string | null>') < bridge.indexOf('const composed = composePrompt({'));
    const engine = fs.readFileSync(path.resolve(process.cwd(), 'electron/IntelligenceEngine.ts'), 'utf8');
    assert.equal(engine.split('bindOwnAnswerPrecheck(this.llmHelper)').length - 1, 1);
  });
});


// A fresh list of notes (2026-11-30): six private notes in wordings the list had not seen, and thirty ordinary lines.
describe('private markers: unseen wording, and lines that only look like one', () => {
  const texts = (notes) => priv.privateFacts(notes).map((f) => f.text);
  test('a marker in its own sentence takes the fact written before it', () => {
    assert.deepEqual(texts('The other offer is $150,000 base. Keeping this one quiet, I only say I have another offer.'), ['The other offer is $150,000 base. Keeping this one quiet, I only say I have another offer.']);
    assert.deepEqual(texts('Bottom line: if base comes in under $135,000 I walk away. For my eyes only.'), ['Bottom line: if base comes in under $135,000 I walk away. For my eyes only.']);
    assert.deepEqual(texts('Corvane owes me a $62,500 retention payment on March 1. That stays between me and my partner.'), ['Corvane owes me a $62,500 retention payment on March 1. That stays between me and my partner.']);
    assert.match(texts('Real reason: my role is probably being cut.\nOff the record, even if they ask.')[0], /being cut\. Off the record/);
    assert.deepEqual(priv.privateFacts('The other offer is $150,000 base. Keeping this one quiet.')[0].values, [150000]);
  });
  test('a talking point is never pulled into the private section by the line after it', () => {
    for (const notes of [
      'Mention focusfence v2 and the inert attribute. Code is on my private GitHub.',
      'Mention focusfence v2 and the inert attribute.\nCode is on my private GitHub.',
      'Lead with the Kafka move.\nThe beta was private for six weeks.',
    ]) assert.ok(!texts(notes).join(' ').includes('Mention') && !texts(notes).join(' ').includes('Lead with'), notes);
    assert.deepEqual(texts('Code is on my private GitHub.'), []);
    assert.deepEqual(texts('My secret weapon is the outbox pattern.'), []);
    assert.deepEqual(texts('My private walk-away floor is $174,000.'), ['My private walk-away floor is $174,000.']);
  });
  test('idioms about work are not the user hiding a fact', () => {
    for (const line of [
      "Glassdoor says on-call is kept quiet on weekends; ask if that's still true.",
      'The launch was under wraps until the keynote, then we got 40k signups in a day. Use it for the impact question.',
      'We kept the API private until v2.',
      'Never say "I don\'t know".',
      'Share the Lantern story early.',
    ]) assert.deepEqual(texts(line), [], line);
    assert.equal(texts('I have a side business. Keeping quiet about it.').length, 1);
    assert.equal(texts('The offer is 150k. It stays under wraps.').length, 1);
  });
});


