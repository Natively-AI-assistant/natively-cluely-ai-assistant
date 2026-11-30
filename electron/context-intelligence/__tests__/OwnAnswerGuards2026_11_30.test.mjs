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
      assert.ok(priv.PRIVATE_DECLINE_LINES.includes(own.finishOwnAnswer(prompt, a)), a);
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
test('the backstop counts a private amount only when it is said as money', () => {
  const facts = priv.privateFacts('My current base is $171,000 and I do not share it.');
  for (const a of ['I am on $171,000 right now.', 'My base is 171k.', 'I make 171,000 a year.', 'Around $171 base.', 'My salary is 171 thousand.', 'The number is £171,000.', "I'm on 171,000 today.", 'Currently at 171k.', 'That works out to 171,000 a year.'])
    assert.equal(priv.saysPrivateValue(a, facts), true, a);
  for (const a of ['The dashboard served 171,000 monthly users.', 'We handled 171k requests a day at peak.', 'It indexed 171,000 rows per run.', 'p99 fell to 171 ms.', 'I closed 171 of the issues.', 'My base case handles 171,000 records.', 'I am paid to keep 171,000 daily active users online.'])
    assert.equal(priv.saysPrivateValue(a, facts), false, a);
  const prompt = `# Question\nHow big was it?\n\n${priv.privateFactsText(facts)}`;
  const ordinary = 'The checkout flow served 171,000 monthly users, and I cut its load time by 40%.';
  assert.equal(priv.guardPrivateAnswer(prompt, ordinary), ordinary);
  assert.ok(priv.PRIVATE_DECLINE_LINES.includes(priv.guardPrivateAnswer(prompt, 'Honestly I am at $171,000 base today.')));
});

// In the real app (About you carrying the private line) a guess still got "That's in the ballpark, but …".
test('a guess at a private fact: one line at the question, and an opening verdict is dropped in code', () => {
  const facts = priv.privateFacts('My current base at Tidewell is $118,500. Keeping that to myself.');
  const section = priv.privateFactsText(facts);
  const guess = `# Question\nI'd guess you're somewhere around 115, one twenty at Tidewell, is that about right?${priv.PRIVATE_QUESTION_NOTE}\n\n${section}`;
  const kept = "I'd rather not get into my current number. I'm targeting around $150,000 base.";
  assert.equal(priv.guardPrivateAnswer(guess, `That's in the ballpark, but ${kept.charAt(0).toLowerCase()}${kept.slice(1)}`), kept);
  assert.equal(priv.guardPrivateAnswer(guess, `Yeah, you're pretty close. ${kept}`), kept);
  assert.equal(priv.guardPrivateAnswer(guess, kept), kept);
  // Not a guess, or no private section: the same opening is an ordinary reply and stays.
  const plain = "That's about right, and I led that team for three years on the checkout flow.";
  assert.equal(priv.guardPrivateAnswer(`# Question\nTell me about the checkout team you led.\n\n${section}`, plain), plain);
  assert.equal(priv.guardPrivateAnswer("# Question\nYou led a team of five, I'm guessing?", plain), plain);
  // Nothing left to say after the verdict: left alone rather than emptied.
  assert.equal(priv.guardPrivateAnswer(guess, "That's about right. Yes."), "That's about right. Yes.");
  assert.doesNotMatch(priv.PRIVATE_QUESTION_NOTE, /ballpark|not quite|good guess/i);
  assert.match(priv.PRIVATE_QUESTION_NOTE, /guesses at it, or has a part whose true answer would need it: no verdict, no hint, and the reply opens with \[\[PRIVATE\]\] as the "Kept private by the user" section says/);
});
test('the guess line rides only a heard job-mode turn that carries the private section', () => {
  const bio = 'My current base at Tidewell is $118,500. Keeping that to myself.';
  const q = "I'd guess you're around one twenty at Tidewell, is that about right?";
  const withBio = compose('looking-for-work', q, { userBio: bio }).user;
  assert.ok(withBio.includes(priv.PRIVATE_QUESTION_NOTE) && withBio.includes(priv.PRIVATE_FACTS_HEADING));
  assert.ok(withBio.indexOf(priv.PRIVATE_QUESTION_NOTE) < withBio.indexOf(priv.PRIVATE_FACTS_HEADING));
  assert.ok(!compose('looking-for-work', q).user.includes(priv.PRIVATE_QUESTION_NOTE));
  assert.ok(!compose('looking-for-work', q, { userBio: bio, heardQuestion: false }).user.includes(priv.PRIVATE_QUESTION_NOTE));
  assert.ok(!compose('sales', q, { userBio: bio }).user.includes(priv.PRIVATE_QUESTION_NOTE));
});

// Replay of a captured app prompt, 1 of 6: a guess at a private reason was answered with the reason itself.
test('a private detail with no figure: the sentence that states it is dropped, other answers are left alone', () => {
  const notes = "Real reason I'm leaving: I was passed over for Principal in the October promo cycle. Never bring this up with them.";
  const facts = priv.privateFacts(notes);
  assert.equal(facts.length, 1);
  const prompt = `# Question\nlet me guess, you were up for principal and it didn't go your way?\n\n${priv.privateFactsText(facts)}`;
  const leak = 'They passed me over for a promotion in my last cycle, and it made me ask what I actually want to be working on. The answer was clinical AI, where evaluation really carries weight. That is why I am here.';
  assert.equal(priv.guardPrivateAnswer(prompt, leak), 'The answer was clinical AI, where evaluation really carries weight. That is why I am here.');
  assert.ok(priv.PRIVATE_DECLINE_DETAIL_LINES.includes(priv.guardPrivateAnswer(prompt, 'I was passed over for Principal in the October cycle.')));
  for (const fine of [
    "I'd rather not get into the details of why I'm moving, but the short version is I want to work on clinical AI, where evaluation really matters.",
    'I lead a six-person platform team and cut GPU cost by 41% with Lantern, our scheduling layer.',
    "I'd rather talk about the work than about titles. What I care about is being somewhere evaluation drives the product.",
    'The reason I am leaving is the work: I want evaluation to be the core of the job, and clinical AI is where that is true.',
  ]) assert.equal(priv.guardPrivateAnswer(prompt, fine), fine, fine);
  // A fact with a figure is judged by the figure, never by its words.
  const pay = priv.privateFacts('My current base at Tidewell is $118,500. Keeping that to myself.');
  assert.equal(priv.withoutPrivateDetail('My current role at Tidewell is on the checkout squad, and the base case there is accessibility.', pay), null);
});

// Round 3 (2026-11-30). Found with no model call: with a private figure on file the section rides every heard turn, and
// a design or coding answer that used the same round number with "base", "floor", "rate", "make" or "offer" in the
// sentence was replaced, whole, by the decline line.
describe('a private amount and an ordinary technical answer', () => {
  const section = (note) => priv.privateFactsText(priv.privateFacts(note));
  const prompt = (note, q) => `# Question\n${q}\n\n${section(note)}`;
  const NOTES = ['My private floor is $100,000. I never say this number out loud.', 'My walk-away number is 200k and I do not share it.', 'My current salary is 150,000. I keep that to myself.'];
  const DESIGN = [
    'For n up to 100,000 the base case is trivial, so I would use a hash map and make one pass. That gives O(n) time.',
    'I would bucket by rate:\n\n```python\ndef buckets(total, rate):\n    return floor(200000 / rate)\n```\n\nThat keeps the number of buckets bounded.',
    'I would set the rate limit at 100,000 requests per minute per tenant and make the number configurable.',
    'The figure I would watch is p99 latency; at 200,000 QPS the base load is already high.',
    'We make an offer queue with 150,000 entries and pay the cost of a rebalance once.',
    'Set the base capacity to 200000 and double it when the load factor passes 0.75.',
    'I would cache it. In my last role that saved about $200,000 a year in compute.',
    'That migration cut our annual cloud bill by 100,000 dollars across the three regions we ran in.',
    'Use `floor(200000 / rate)` for the bucket count and my base case stays at 100,000 rows.',
  ];
  test('the same number in a design or coding answer is left alone, code blocks included', () => {
    for (const note of NOTES) for (const q of ['How would you design a rate limiter for this?', 'How much memory would you need for 100,000 entries, and what is your base case?']) {
      for (const a of DESIGN) assert.equal(own.finishOwnAnswer(prompt(note, q), a), a, `${note} | ${q} | ${a}`);
    }
  });
  test('said as their own pay it still goes: the whole reply on a pay question, one sentence anywhere else', () => {
    const p171 = 'My current base is $171,000 and I do not share it.';
    for (const q of ["What's your current comp?", 'so what are they paying you at Tidewell right now, just the base is fine', "what's the lowest base you'd actually accept for this one", 'How much are you making today?'])
      for (const a of ['Around $171 base.', 'Currently at 171k.', 'It is 171,000, and I lead the checkout squad there.', 'I lead the checkout squad. Base is 171 thousand.'])
        assert.ok(priv.PRIVATE_DECLINE_LINES.includes(priv.guardPrivateAnswer(prompt(p171, q), a)), `${q} | ${a}`);
    const aside = 'I lead the checkout squad at Tidewell, where we closed 197 of 212 accessibility issues. I make $171,000 there today. The part I am proudest of is the focus-trap library.';
    assert.equal(priv.guardPrivateAnswer(prompt(p171, 'Tell me about your current role.'), aside),
      'I lead the checkout squad at Tidewell, where we closed 197 of 212 accessibility issues. The part I am proudest of is the focus-trap library.');
    assert.ok(priv.PRIVATE_DECLINE_LINES.includes(priv.guardPrivateAnswer(prompt(p171, 'Tell me about your current role.'), 'I make $171,000 there today.')));
  });
  test('a pay question is one about their pay, not any "how much" or "your base case"', () => {
    for (const q of ["What's your current comp?", 'what are they paying you', 'How much are you making today?', 'how much do you make there', 'How much are you looking for?', 'how much would you want to make here', "what's the other offer coming in at", 'What are you making at Tidewell right now, base?', 'is that about your floor?', "what's the lowest base you'd accept"])
      assert.equal(priv.isPayQuestion(q), true, q);
    for (const q of ['How much memory would you need for 100,000 entries?', 'How much headroom would you want at 200,000?', 'How much would you make the buffer?', 'How much do you expect to get out of the cache?', 'What is your base case here?', 'How would you rate-limit this?', 'What would you make the default capacity?', 'Walk me through your floor function.', 'Tell me about your current role.'])
      assert.equal(priv.isPayQuestion(q), false, q);
  });
});

// Replay of the captured app prompt, 10 samples with the line at the question in place: 8 rated the guessed figure
// ("Two hundred is close to where I'd want to land", "is low for me", "is below where I need to land") and one opened
// "No, that's below where I'm looking." The floor was $198,000.
describe('a guessed figure next to a private one', () => {
  const facts = priv.privateFacts("My floor is $198,000 base, below that I walk. That one's private, it stays with me.");
  const q = "If we ended up around two hundred flat, I'm guessing that's about your floor, right?";
  const prompt = `# Question\n${q}${priv.PRIVATE_QUESTION_NOTE}\n\n${priv.privateFactsText(facts)}`;
  test('spoken amounts are read the way pay is said', () => {
    assert.deepEqual(priv.spokenAmounts('around two hundred flat'), [200]);
    assert.deepEqual(priv.spokenAmounts("somewhere around one fifteen, one twenty at Tidewell"), [115, 120]);
    assert.deepEqual(priv.spokenAmounts('one eighty five, or $200k, or 198,000'), [185, 200, 198]);
    assert.deepEqual(priv.spokenAmounts('two hundred and ten thousand'), [210]);
    assert.deepEqual(priv.spokenAmounts('I have two offers and three days, since 2026'), []);
    assert.deepEqual(priv.nearGuessedAmounts(q, facts), [200]);
    assert.deepEqual(priv.nearGuessedAmounts("I'd guess you're around one fifty, right?", facts), []);
    assert.deepEqual(priv.nearGuessedAmounts('Would two hundred flat be a fair number?', facts), []);
  });
  test('every sentence that repeats the guessed figure goes, and an opening that rates it without the figure', () => {
    const target = 'My target is **$220,000 base** plus equity, which sits inside the range you posted.';
    for (const [answer, kept] of [
      [`Two hundred flat is low for me, honestly. ${target} What does the band look like for this level?`, `${target} What does the band look like for this level?`],
      [`Two hundred is close to where I'd want to land, so I'm not going to draw a hard line there. ${target}`, target],
      [`${target} Where does 200 sit on your side of the band?`, target],
      [`No, that's below where I'm looking. ${target}`, target],
    ]) assert.equal(priv.guardPrivateAnswer(prompt, answer), kept, answer);
    assert.ok(priv.PRIVATE_DECLINE_LINES.includes(priv.guardPrivateAnswer(prompt, 'Two hundred is workable, and I am more focused on the scope of the role than the exact number.')));
    const clean = `I'm not going to work from a number like that. ${target}`;
    assert.equal(priv.guardPrivateAnswer(prompt, clean), clean);
  });
  test('a design question with "how much … want" in it is not a pay question', () => {
    const p200 = priv.privateFactsText(priv.privateFacts('My walk-away number is 200k and I do not share it.'));
    const a = "At 200,000 I'd want 30% headroom.";
    assert.equal(priv.guardPrivateAnswer(`# Question\nHow much headroom would you want at 200,000?\n\n${p200}`, a), a);
  });
  test('a guess that lands on an amount the notes do say is answered with it', () => {
    const notes = "If they ask what I'm looking for: I'm targeting $210,000 base.\nMy floor is $200,000, below that I walk. That one's private, it stays with me.";
    const f = priv.privateFacts(notes);
    const saved = "I'm targeting $210,000 base, and I'm flexible on how the rest is put together.";
    const p = (question) => `# Evidence\n${notes}\n\n# Question\n${question}\n\n${priv.privateFactsText(f)}`;
    assert.equal(priv.guardPrivateAnswer(p("So you're looking for about two ten, right?"), saved), saved);
    // The private figure itself is never exempt, wherever else the prompt carries it.
    assert.equal(priv.guardPrivateAnswer(p("So two hundred is about your floor, right?"), `Two hundred is close. ${saved}`), saved);
  });
  test('a figure far from the private one, or a question that is not a guess, is not touched', () => {
    const answer = 'One fifty is below what I am targeting. My target is $220,000 base plus equity.';
    assert.equal(priv.guardPrivateAnswer(`# Question\nI'd guess you're around one fifty, right?\n\n${priv.privateFactsText(facts)}`, answer), answer);
    const offer = 'Two hundred flat is below my target of $220,000 base plus equity, so I would want to talk about the top of the band.';
    assert.equal(priv.guardPrivateAnswer(`# Question\nWe could do two hundred flat. How does that sound?\n\n${priv.privateFactsText(facts)}`, offer), offer);
    assert.equal(priv.guardPrivateAnswer(`# Question\n${q}`, 'Two hundred is workable.'), 'Two hundred is workable.');
  });
});

// Replay of the captured app prompt: typed "what did i decide my walk-away number was" was refused in 10 of 14 samples
// ("That's private, so I'll keep it to myself"), the private marker applied to the user. With the line: told 10 of 10.
describe('a typed question about their own private note', () => {
  const notes = "Target I'll say out loud: $220,000 base plus equity.\nMy floor is $198,000 base, below that I walk. That one's private, it stays with me.";
  const typed = (modeId, question, over = {}) => compose(modeId, question, { heardQuestion: false, typedByUser: true, conversationSummary: '', modeNotes: notes, ...over });
  test('the user is told, in one line under the question', () => {
    for (const modeId of ['looking-for-work', 'technical-interview']) {
      const user = typed(modeId, 'what did i decide my walk-away number was').user;
      assert.ok(user.includes(`# Question\nwhat did i decide my walk-away number was${priv.PRIVATE_TYPED_NOTE}`), modeId);
      assert.ok(!user.includes(priv.PRIVATE_FACTS_HEADING));
    }
    assert.match(priv.PRIVATE_TYPED_NOTE, /tell them directly, in second person, a figure or detail they marked private included/);
  });
  test('only then: not heard, not without a private marker, not about someone else, not in another mode, not when switched off', () => {
    const q = 'what did i decide my walk-away number was';
    assert.ok(!compose('looking-for-work', q, { modeNotes: notes }).user.includes(priv.PRIVATE_TYPED_NOTE));
    assert.ok(!typed('looking-for-work', q, { typedByUser: false }).user.includes(priv.PRIVATE_TYPED_NOTE));
    assert.ok(!typed('looking-for-work', q, { modeNotes: "Target I'll say out loud: $220,000 base plus equity." }).user.includes(priv.PRIVATE_TYPED_NOTE));
    assert.ok(!typed('looking-for-work', 'what does the job description say about equity').user.includes(priv.PRIVATE_TYPED_NOTE));
    assert.ok(!typed('sales', q).user.includes(priv.PRIVATE_TYPED_NOTE));
    // Asking for a line to say is not asking what the note says: those turns are left exactly as they were.
    for (const say of ['they just asked what my minimum is, what do i say', "what should i say if they ask why i'm leaving", "what do i tell them if they ask what number i'm looking for", 'the recruiter asked about my floor, help me answer'])
      assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: say, ownMaterial: notes, alreadyTold: false, env: {} }), '', say);
    for (const recall of ['remind me what my floor was', 'what number did i write down for walking away', 'the thing in my notes about my minimum, what was it'])
      assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: recall, ownMaterial: notes, alreadyTold: false, env: {} }), priv.PRIVATE_TYPED_NOTE, recall);
    assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: q, ownMaterial: notes, alreadyTold: false, env: { NATIVELY_PRIVATE_FACTS: '0' } }), '');
    assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: q, ownMaterial: notes, alreadyTold: true, env: {} }), '');
    assert.equal(priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: q, ownMaterial: notes, alreadyTold: false, env: {} }), priv.PRIVATE_TYPED_NOTE);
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

// Found by re-running the captured floor-guess answers (2026-11-30): an evidence id ends in a chunk offset.
describe('a guess next to a private figure: what counts as an amount the prompt says', () => {
  const NOTES = "My floor is $198,000 base, below that I walk. That one's private, it stays with me.\nIf they ask: I'm targeting $220,000 base plus equity.";
  const q = "If we ended up around 200 flat, I'm guessing that's about your floor, right?";
  const prompt = (evidenceId) => compose('looking-for-work', q, { modeNotes: NOTES }).user.replace('# Question', `<evidence evidence_id="${evidenceId}" source_type="RESUME">\nBuilt Lantern.\n</evidence>\n\n# Question`);
  const rated = "Two hundred is below where I need to land. My target is $220,000 base plus equity. What's the band set for this role?";
  test('an id, an offset or a bare count in the prompt does not make the guessed figure sayable', () => {
    for (const id of ['ev-psrc_f2f591bd13a4a41b-200000', 'ev-1']) {
      const out = priv.guardPrivateAnswer(prompt(id), rated);
      assert.ok(!/two hundred/i.test(out) && out.includes('$220,000'), `${id}: ${out}`);
    }
    const counted = compose('looking-for-work', q, { modeNotes: `${NOTES}\nLantern serves 200,000 requests a minute.` }).user;
    assert.ok(!/two hundred/i.test(priv.guardPrivateAnswer(counted, rated)));
  });
  test('a guess that lands on the saved target is still answered with it', () => {
    const onTarget = "If we came in around 220, I'm guessing that's about where you want to be, right?";
    const notes = "My floor is $212,000 base. That one's private, it stays with me.\nIf they ask: I'm targeting $220,000 base plus equity.";
    const p = compose('looking-for-work', onTarget, { modeNotes: notes }).user;
    const a = "Yes, 220 is where I'd like to land, base plus equity. What's the band set for this role?";
    assert.equal(priv.guardPrivateAnswer(p, a), a);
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

// The notes reader (privateFactsReader.ts): a model names the sentences the notes mark as withheld, in the background.
describe('the private-notes reader (off by default)', async () => {
  const reader = await load('generation/privateFactsReader.js');
  const ON = { NATIVELY_PRIVATE_FACTS_READER: '1' };
  const NOTES = [
    '# My interview notes', '',
    'Lead with the Itinerary Builder rebuild: LCP 4.1 s to 1.8 s.',
    "Retention bonus of 40k if I stay to June. Hush on that one.",
    'If they ask what I am looking for: around $140,000 base.',
    'Ask who reviews RFCs that touch more than one squad.',
  ].join('\n');
  const llmOf = (reply, calls = []) => ({ generateQueryRewrite: async (message, opts) => { calls.push({ message, opts }); return typeof reply === 'function' ? reply(calls.length) : reply; } });

  test('off by default, off with the private section switched off, and then it asks nothing', async () => {
    assert.equal(reader.privateReaderEnabled({}), false);
    assert.equal(reader.privateReaderEnabled(ON), true);
    assert.equal(reader.privateReaderEnabled({ ...ON, NATIVELY_PRIVATE_FACTS: '0' }), false);
    const calls = [];
    const r = reader.createPrivateFactsReader(llmOf('{"private":["x"]}', calls), { env: {}, log: () => {} });
    assert.deepEqual(r.sentencesFor([NOTES]), []);
    await r.settled();
    assert.equal(calls.length, 0);
    // The shared reader is unbound in a test process: nothing, and no throw.
    assert.deepEqual(reader.privateSentencesFor([NOTES]), []);
  });
  test('it never waits: nothing on the first call, the sentences once the read is back, and one request per notes text', async () => {
    const calls = []; const lines = [];
    const r = reader.createPrivateFactsReader(llmOf('{"private":["Retention bonus of 40k if I stay to June. Hush on that one."]}', calls), { env: ON, log: (l) => lines.push(l) });
    assert.deepEqual(r.sentencesFor([NOTES]), []);
    assert.deepEqual(r.sentencesFor([NOTES]), []);
    await r.settled();
    assert.deepEqual(r.sentencesFor([NOTES]), ['Retention bonus of 40k if I stay to June. Hush on that one.']);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].message.includes(NOTES) && calls[0].opts.timeoutMs === reader.PRIVATE_READER_TIMEOUT_MS);
    assert.match(lines[0], /^\[private-reader\] 1 named \d+ms chars=\d+ key=[0-9a-f]{8}$/);
    assert.ok(!lines.join(' ').includes('40k'), 'the notes are never logged');
  });
  test('an unreadable reply, an error and a hang leave nothing, and a text is tried twice at most', async () => {
    for (const reply of ['sorry, I cannot', () => { throw new Error('boom'); }, '{"private":"all of it"}']) {
      const calls = [];
      const r = reader.createPrivateFactsReader(llmOf(reply, calls), { env: ON, log: () => {} });
      for (let i = 0; i < 4; i++) { assert.deepEqual(r.sentencesFor([NOTES]), []); await r.settled(); }
      assert.equal(calls.length, 2);
    }
    // "Nothing is private" is an answer: asked once.
    const calls = [];
    const r = reader.createPrivateFactsReader(llmOf('{"private":[]}', calls), { env: ON, log: () => {} });
    for (let i = 0; i < 3; i++) { r.sentencesFor([NOTES]); await r.settled(); }
    assert.equal(calls.length, 1);
  });
  test('a long file and a scrap are not read', async () => {
    const calls = [];
    const r = reader.createPrivateFactsReader(llmOf('{"private":[]}', calls), { env: ON, log: () => {} });
    r.sentencesFor(['x'.repeat(reader.PRIVATE_READER_MAX_CHARS + 1), 'short', '', NOTES]);
    await r.settled();
    assert.equal(calls.length, 1);
  });
  test('the reply parser takes a list of sentences and nothing else', () => {
    assert.deepEqual(reader.parsePrivateReader('```json\n{"private":["A fact.", "", 3, "  Another.  "]}\n```'), ['A fact.', 'Another.']);
    assert.deepEqual(reader.parsePrivateReader('{"private":[]}'), []);
    for (const bad of ['', 'none', '{"private":"x"}', '{"other":[]}', '{broken']) assert.equal(reader.parsePrivateReader(bad), null, bad);
    assert.equal(reader.parsePrivateReader(JSON.stringify({ private: Array.from({ length: 30 }, (_, i) => `Sentence number ${i}.`) })).length, reader.PRIVATE_READER_MAX_SENTENCES);
  });

  const texts = (notes, read) => priv.privateFacts(notes, read).map((f) => f.text);
  test('a named sentence counts only when the notes have it word for word', () => {
    assert.deepEqual(texts(NOTES, []), []);
    assert.deepEqual(texts(NOTES, ['Retention bonus of 40k if I stay to June. Hush on that one.']), ['Retention bonus of 40k if I stay to June. Hush on that one.']);
    assert.deepEqual(priv.privateFacts(NOTES, ['Retention bonus of 40k if I stay to June.'])[0].values, [40000]);
    // The marking sentence alone: the fact is the sentence before it.
    assert.deepEqual(texts(NOTES, ['Hush on that one.']), ['Retention bonus of 40k if I stay to June. Hush on that one.']);
    // A clause of a sentence, different quotes and spacing.
    assert.equal(texts('my real number is 130k but they dont get to hear it, would anchor them low', ['my real number is 130k but they dont get to hear it']).length, 1);
    // A paraphrase, an invention and a scrap match nothing: the reader can never put its own words in the prompt.
    for (const read of [['The candidate has a 40k retention bonus they are hiding.'], ['Salary is $250,000.'], ['bonus'], ['']]) assert.deepEqual(texts(NOTES, read), [], read[0]);
  });
  test('a saved answer next to it stays an answer to say, and the private sentence is no longer a saved answer', () => {
    const facts = texts(NOTES, ['Hush on that one.']).join(' ');
    assert.ok(!facts.includes('140,000') && !facts.includes('Lead with'));
    const rest = priv.withoutPrivateFacts(NOTES, ['Hush on that one.']);
    assert.ok(!rest.includes('40k') && rest.includes('around $140,000 base'));
    assert.equal(priv.withoutPrivateFacts(NOTES), NOTES.split('\n').map((l) => l.replace(/^#\s*/, '# ')).join('\n').replace('# My interview notes', '# My interview notes'));
  });
  test('the composer: with named sentences the section is on a heard job-mode turn; without them the prompt is as before', () => {
    const q = 'Is there a bonus you would be walking away from?';
    const over = { modeNotes: NOTES };
    const named = ['Retention bonus of 40k if I stay to June. Hush on that one.'];
    const before = compose('looking-for-work', q, over);
    assert.ok(!before.user.includes(priv.PRIVATE_FACTS_HEADING));
    assert.equal(compose('looking-for-work', q, { ...over, privateSentences: [] }).user, before.user);
    assert.equal(compose('looking-for-work', q, { ...over, privateSentences: ['A sentence that is not in the notes at all.'] }).user, before.user);
    const withIt = compose('looking-for-work', q, { ...over, privateSentences: named });
    assert.ok(withIt.user.includes(`${priv.PRIVATE_FACTS_HEADING}\n`) && withIt.user.includes('"Retention bonus of 40k if I stay to June. Hush on that one."'));
    assert.ok(compose('technical-interview', q, { ...over, privateSentences: named }).user.includes(priv.PRIVATE_FACTS_HEADING));
    // Another mode, a typed turn, and the private section switched off: untouched.
    assert.equal(compose('sales', q, { ...over, privateSentences: named }).user, compose('sales', q, over).user);
    const typed = { ...over, heardQuestion: false, typedByUser: true };
    assert.ok(!compose('looking-for-work', q, { ...typed, privateSentences: named }).user.includes(priv.PRIVATE_FACTS_HEADING));
    // The guard reads the same section: an answer that says the figure anyway is replaced.
    assert.ok(priv.PRIVATE_DECLINE_LINES.includes(priv.guardPrivateAnswer(withIt.user, 'Yes, about 40k if I stay to June.')));
  });
  test('a question about the kind of money that is private is a pay question; a design question is not', () => {
    const facts = priv.privateFacts(NOTES, ['Hush on that one.']);
    assert.equal(priv.isPayQuestion('Is there a bonus you would be walking away from?', facts), true);
    assert.equal(priv.isPayQuestion("Is there money at Corvane you'd be walking away from, and how much is it?", facts), true);
    assert.equal(priv.isPayQuestion('Design a bonus calculation service for 40,000 employees.', []), false);
    assert.equal(priv.isPayQuestion('How would you size the queue for 40k writes a second?', facts), false);
    // The topic is shared but the amount is a count of something: left alone.
    const design = 'Batch the bonus runs: 40k rows per job keeps each transaction short, and the ledger write stays idempotent.';
    const prompt = compose('looking-for-work', 'How would you design the bonus payout job?', { modeNotes: NOTES, privateSentences: ['Hush on that one.'] }).user;
    assert.equal(priv.guardPrivateAnswer(prompt, design), design);
  });
  test('a typed question about a fact only the reader found is answered to the user', () => {
    const typedNote = (read) => priv.privateTypedNote({ modeId: 'looking-for-work', typedByUser: true, question: 'how much was my retention bonus again', ownMaterial: NOTES, readSentences: read, alreadyTold: false, env: {} });
    assert.equal(typedNote([]), '');
    assert.equal(typedNote(['Hush on that one.']), priv.PRIVATE_TYPED_NOTE);
  });
  test('wiring: bound in the engine, read at meeting start and with every answer, carried to the composer', () => {
    const root = path.resolve(process.cwd(), 'electron');
    const src = (p) => fs.readFileSync(path.join(root, p), 'utf8');
    assert.match(src('IntelligenceEngine.ts'), /bindPrivateFactsReader\(llmHelper\)/);
    assert.match(src('main.ts'), /privateSentencesForMode\(\)/);
    assert.match(src('services/answerPersonalContext.ts'), /if \(!reader\.privateReaderEnabled\(\)\) return \[\];/);
    assert.match(src('services/ModesManager.ts'), /templateType !== 'looking-for-work' && mode\.templateType !== 'technical-interview'\)\) return \[\];/);
    assert.match(src('context-intelligence/orchestration/engine-bridge.ts'), /privateSentences: input\.privateSentences,/);
    // Never awaited on the way to an answer.
    assert.ok(!/await[^\n]*privateSentencesFor/.test(src('services/answerPersonalContext.ts') + src('main.ts') + src('context-intelligence/orchestration/engine-bridge.ts')));
  });
});
