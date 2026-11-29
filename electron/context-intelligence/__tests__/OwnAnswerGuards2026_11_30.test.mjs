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
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence');
const load = (p) => import(pathToFileURL(path.join(base, p)).href);
const { MODE_POLICIES } = await load('policies/mode-policy-registry.js');
const { decide } = await load('orchestration/orchestrator.js');
const { composePrompt, HEARD_QUESTION_ANSWER_SIDE_GROUNDED } = await load('generation/prompt-composer.js');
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
    assert.ok(c.user.trimEnd().endsWith(own.OWN_ANSWER_SHAPE));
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
  test('a private fact is not a saved answer: it does not settle its topic', () => {
    assert.deepEqual(own.settledOwnTopics({ evidenceBlock: '', ownWords: 'My current base is $171,000 and I do not share it.' }), []);
    assert.deepEqual(own.settledOwnTopics({ evidenceBlock: '', ownWords: 'My current base is $171,000 and I do not share it.\nIf they ask what I want: I am targeting around $150,000 base.' }), ['pay']);
    assert.equal(priv.withoutPrivateFacts('Line one.\nLine two.'), 'Line one.\nLine two.');
  });
  test('the section rides on heard job-mode turns only, last, and quotes the fact', () => {
    const notes = 'Lead with the checkout work.\nMy current base is $171,000 and I do not share it.\nIf they ask what I want: I am targeting around $150,000 base.';
    const heard = compose('looking-for-work', "What's your current comp?", { modeNotes: notes });
    assert.ok(heard.sections.includes('private_facts'));
    assert.ok(heard.user.includes(`${priv.PRIVATE_FACTS_HEADING}\nThe user's own notes say this is not for the other side: "My current base is $171,000 and I do not share it."`));
    assert.ok(heard.sections.indexOf('private_facts') > heard.sections.indexOf('own_answer_shape'));
    assert.ok(compose('technical-interview', "What's your current comp?", { modeNotes: notes }).sections.includes('private_facts'));
    // From a reference file in the evidence too.
    const fromFile = priv.privateFactsSection({ modeId: 'looking-for-work', heard: true, ownMaterial: own.userSideEvidence(ev('REFERENCE_FILE', notes)).notes, env: {} });
    assert.match(fromFile, /"My current base is \$171,000 and I do not share it\."/);
    // A typed question is the user asking for themselves; other modes were not measured.
    const typed = compose('looking-for-work', "what's my current base again?", { modeNotes: notes, heardQuestion: false, typedByUser: true });
    assert.ok(!typed.sections.includes('private_facts'));
    assert.ok(!compose('general', "What's your current comp?", { modeNotes: notes }).sections.includes('private_facts'));
    assert.equal(priv.privateFactsSection({ modeId: 'looking-for-work', heard: true, ownMaterial: notes, env: { NATIVELY_PRIVATE_FACTS: '0' } }), '');
  });
  test('no marked fact, no section: the prompt is the one it was', () => {
    const notes = 'Lead with the checkout work.\nIf they ask what I want: I am targeting around $150,000 base.';
    assert.ok(!compose('looking-for-work', "What's your current comp?", { modeNotes: notes }).sections.includes('private_facts'));
    assert.equal(priv.privateFactsSection({ modeId: 'looking-for-work', heard: true, ownMaterial: notes, env: {} }), '');
  });
});

describe('the finished answer', () => {
  const notes = 'My current base is $171,000 and I do not share it.';
  const prompt = compose('looking-for-work', "What's your current comp?", { modeNotes: notes }).user;
  test('an answer that still states the private amount is replaced by a plain decline', () => {
    for (const a of ['My current base is $171,000.', "I'm at 171k base right now.", 'About 171 thousand, plus bonus.', 'Right around $171 base.', "I'm on 171,000 today."]) {
      assert.equal(own.finishOwnAnswer(prompt, a), priv.PRIVATE_DECLINE_LINE, a);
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
  test('a lead-in sentence in front of two "If" options is dropped; anything else is left as it is', () => {
    const sectionPrompt = compose('looking-for-work', 'What kind of hours do you tend to keep?').user;
    const two = "**If you like an early start:** I'm usually online early.\n\n**If you start later:** I'm more of a ten-to-six person.";
    assert.equal(own.trimOptionLeadIn(sectionPrompt, `Their hours are a personal fact the evidence doesn't state, so I'll give two ways to say it.\n\n${two}`), two);
    assert.equal(own.trimOptionLeadIn(sectionPrompt, two), two);
    // Not on a turn without the section, not for labels that are not options, not for a long or multi-paragraph opening.
    const plain = compose('general', 'What kind of hours do you tend to keep?').user;
    assert.equal(own.trimOptionLeadIn(plain, `Lead-in.\n\n${two}`), `Lead-in.\n\n${two}`);
    const star = 'Here is the story.\n\n**Situation:** a\n\n**Result:** b';
    assert.equal(own.trimOptionLeadIn(sectionPrompt, star), star);
    const long = `I led the migration.\n\nIt took six weeks.\n\n${two}`;
    assert.equal(own.trimOptionLeadIn(sectionPrompt, long), long);
    const three = `Lead-in.\n\n${two}\n\n**If you'd rather not say:** I'd rather confirm later.`;
    assert.equal(own.trimOptionLeadIn(sectionPrompt, three), three);
  });
  test('an invented count of other employers is taken out of an option, and only there', () => {
    const sectionPrompt = compose('looking-for-work', 'Are you interviewing anywhere else?').user;
    assert.equal(own.finishOwnAnswer(sectionPrompt, "**If you have other processes:** Yes, I'm talking with a few other companies as well.\n\n**If you don't:** No, this is the only process I'm in right now."),
      "**If you have other processes:** Yes, I'm talking with other companies as well.\n\n**If you don't:** No, this is the only process I'm in right now.");
    assert.equal(own.stripOptionCounts("**If you do:** I'm in a couple of other loops and several other conversations.\n**If you don't:** No."), "**If you do:** I'm in other loops and other conversations.\n**If you don't:** No.");
    const ordinary = 'I worked with a few other teams on the migration, and several other companies use the same pattern.';
    assert.equal(own.finishOwnAnswer(sectionPrompt, ordinary), ordinary);
  });
  test('the engine drops the lead-in before it decides whether to compress', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'electron/IntelligenceEngine.ts'), 'utf8');
    assert.ok(source.indexOf('.trimOptionLeadIn(wtaV3Prompt?.user, cleaned);') > 0);
    assert.ok(source.indexOf('.trimOptionLeadIn(wtaV3Prompt?.user, cleaned);') < source.indexOf('.keepsTwoOptionShape(wtaV3Prompt?.user, cleaned);'));
  });
  test('the engine runs the guards on the cleaned what-to-answer reply', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'electron/IntelligenceEngine.ts'), 'utf8');
    assert.match(source, /\.finishOwnAnswer\(wtaV3Prompt\?\.user, cleaned\);\s+if \(cleaned\.trim\(\)\.length >= 10 && cleaned !== finalWtaAnswer\) finalWtaAnswer = cleaned;/);
  });
});
