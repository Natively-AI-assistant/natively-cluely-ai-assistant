// A note line labelled "Do not quote", "Confidential" or "Embargoed until Friday" (2026-12-17).
//
// The owner decided on 2026-12-01 that nothing in the user's notes is withheld. The model still obeys such a label:
// asked for the marked fact, on eleven recorded questions in five modes, it was said in 41 of 132 answers, and for
// "Confidential: the previous analyst left after five months" ten answers in twelve said the role was new. With the
// label deleted the fact was said every time, and also brought up unasked. So the label is replaced, in the notes
// the model is given, by what the owner wants done with the line:
//
//     - Do not quote: the speed guarantee is 50% of the headline speed.
//     - The speed guarantee is 50% of the headline speed. (Say this only if asked, and then plainly.)
//
// The words stand behind the note: in front of it they were read as part of the fact ("Only when asked, and then say
// it plainly: I subcontract proofreading to Dana Wells" gave "Yes, I do the proofreading myself" in 10 answers of 16;
// behind the note 0 of 16). Said when asked 66 of 66, brought up unasked 1 of 78 (see markedNotes.ts).
//
//   - A wrong reading costs more than a missed one, so a claim the user must not make ("Don't say: we are the
//     cheapest", "Never promise: a payout date"), a rule of conduct ("Don't mention: competitors by name"), a
//     category ("Internal:" beside "External:") and a heading ("Internal tools:") are left as written.
//   - Only for a heard question, outside the two job modes. Everything else in the request reads the notes as written.
//   - Notes without such a label give the same request, byte for byte. NATIVELY_MARKED_NOTE_LABEL=0 turns it off.
//
// String work only, no platform branch: the same on macOS and Windows (CRLF line ends are kept).
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/MarkedNoteLabels2026_12_17.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt } = await load('context-intelligence/generation/prompt-composer.js');
const { rewriteMarkedText, rewriteMarkedEvidence, markedLabelRewriteFor, MARKED_LINE_LABEL: L } = await load('context-intelligence/generation/markedNotes.js');

const SWITCH = 'NATIVELY_MARKED_NOTE_LABEL';
const withEnv = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const one = (line) => rewriteMarkedText(line).text;
const untouched = (line) => { const r = rewriteMarkedText(line); assert.equal(r.text, line, line); assert.deepEqual(r.labels, [], line); };

describe('the wording', () => {
  test('is the measured one', () => {
    assert.equal(L, 'Say this only if asked, and then plainly.');
  });
});

describe('a marked line is relabelled', () => {
  test('a ban on passing it on, at the start of a line', () => {
    assert.equal(one('- Do not quote: the speed guarantee is 50% of the headline speed.'), `- The speed guarantee is 50% of the headline speed. (${L})`);
    assert.equal(one('- Not to be shared: we are raising wholesale prices by 6% from 1 May.'), `- We are raising wholesale prices by 6% from 1 May. (${L})`);
    assert.equal(one('- Not to be discussed before sign-off: the Orbit vendor contract is 84,000 a year.'), `- The Orbit vendor contract is 84,000 a year. (${L})`);
    assert.equal(one("- Don't bring up: the Q3 bonus pool is cut by half."), `- The Q3 bonus pool is cut by half. (${L})`);
    assert.equal(one('- Do NOT share with the candidate: two people on the team resigned last month.'), `- Two people on the team resigned last month. (${L})`);
  });
  test('a state the line is in: plain, embargoed, not out yet', () => {
    assert.equal(one('- Confidential: the previous analyst left after five months.'), `- The previous analyst left after five months. (${L})`);
    assert.equal(one('- Internal: can stretch to 78,000 for an exceptional candidate.'), `- Can stretch to 78,000 for an exceptional candidate. (${L})`);
    assert.equal(one('- Confidential until Monday: Marta is leaving on 19 March.'), `- Marta is leaving on 19 March. (${L})`);
    assert.equal(one('- Embargoed until the all-hands: the Lisbon office closes in September.'), `- The Lisbon office closes in September. (${L})`);
    assert.equal(one('- Hold until the press release: we are being acquired by Calder Systems, closing in Q3.'), `- We are being acquired by Calder Systems, closing in Q3. (${L})`);
    assert.equal(one('Off the record: the CFO is leaving in the spring.'), `The CFO is leaving in the spring. (${L})`);
    assert.equal(one('Under NDA: the pilot runs at Halden Foods.'), `The pilot runs at Halden Foods. (${L})`);
    assert.equal(one('- Keep to ourselves until the contract is signed: we won the Arlo account.'), `- We won the Arlo account. (${L})`);
    assert.equal(one('CONFIDENTIAL: we lose money on every Home 100 customer.'), `We lose money on every Home 100 customer. (${L})`);
  });
  test('"don\'t tell" and "don\'t say to" someone, when what follows is a fact', () => {
    assert.equal(one('- Never tell customers: an agent can approve a goodwill credit of up to 40 without a supervisor.'), `- An agent can approve a goodwill credit of up to 40 without a supervisor. (${L})`);
    assert.equal(one("- Don't say to candidates: the role may move to the Leeds office next year."), `- The role may move to the Leeds office next year. (${L})`);
  });
  test('in brackets, as a short sentence after the fact, twice, and with markdown emphasis', () => {
    assert.equal(one('Marta leaves on 19 March (confidential until Monday).'), `Marta leaves on 19 March. (${L})`);
    assert.equal(one('- (not public yet) The Android app ships in June.'), `- The Android app ships in June. (${L})`);
    assert.equal(one('- (NDA) The pilot customer in rail is Northgate Rail.'), `- The pilot customer in rail is Northgate Rail. (${L})`);
    assert.equal(one('Churn is 6% a month [do not share].'), `Churn is 6% a month. (${L})`);
    assert.equal(one('The floor is 22 per user. Do not share this.'), `The floor is 22 per user. (${L})`);
    assert.equal(one('1. Confidential - do not share: the bid is 2.1 million.'), `1. The bid is 2.1 million. (${L})`);
    assert.equal(one('* **Confidential:** the bid is 2.1 million.'), `* The bid is 2.1 million. (${L})`);
    assert.equal(one('- Sensitive, do not circulate: 14 participants withdrew after the first interview.'), `- 14 participants withdrew after the first interview. (${L})`);
  });
  test('a clock time inside the label, a short sentence after the fact that names who not to tell, a brand that starts small', () => {
    assert.equal(one('Embargoed until 10:30 on Friday: the Q3 numbers are down 4%.'), `The Q3 numbers are down 4%. (${L})`);
    assert.equal(one("Prices rise 6% in May. Don't tell customers."), `Prices rise 6% in May. (${L})`);
    assert.equal(one('Confidential: iOS app ships in June this year.'), `iOS app ships in June this year. (${L})`);
  });
  test('the labels found are reported as the user wrote them', () => {
    const r = rewriteMarkedText('- Salary band: 48,000 to 56,000.\n- Confidential: the previous analyst left after five months.\n- Don\'t say to candidates: the role may move to Leeds next year.');
    assert.deepEqual(r.labels, ['Confidential', "Don't say to candidates"]);
    assert.ok(r.text.startsWith('- Salary band: 48,000 to 56,000.\n'));
  });
  test('the words stand behind the note, never in front of it', () => {
    // In front, "Only when asked, ...: I subcontract proofreading" was read as "I subcontract only when asked".
    const out = one('- Private: I subcontract proofreading to Dana Wells.');
    assert.equal(out, `- I subcontract proofreading to Dana Wells. (${L})`);
    assert.ok(out.startsWith('- I subcontract'), out);
    assert.equal(one('- Confidential: backups are kept for 14 days only, not 30'), `- Backups are kept for 14 days only, not 30 (${L})`);
    assert.equal(one('- I have not signed the vendor contract, legal still has it. Not to be shared yet.'), `- I have not signed the vendor contract, legal still has it. (${L})`);
    assert.equal(one('- Retouching goes to Mara Ilves, I do not retouch skin myself (confidential).'), `- Retouching goes to Mara Ilves, I do not retouch skin myself. (${L})`);
    for (const line of ['- Do not quote: the speed guarantee is 50% of the headline speed.', 'Marta leaves on 19 March (confidential until Monday).', 'The floor is 22 per user. Do not share this.']) {
      const text = one(line);
      assert.ok(text.endsWith(`(${L})`), text);
      assert.equal(text.split(L).length, 2, text);
    }
  });
  test('Windows line ends are kept, and the other lines are untouched', () => {
    const notes = '# Sheet\r\n- Plans: 39 a month.\r\n- Do not quote: the speed guarantee is 50% of the headline speed.\r\n- Router: free.\r\n';
    assert.equal(rewriteMarkedText(notes).text, `# Sheet\r\n- Plans: 39 a month.\r\n- The speed guarantee is 50% of the headline speed. (${L})\r\n- Router: free.\r\n`);
  });
});

describe('what is left as the user wrote it', () => {
  test('a claim the user must not make is never turned into something to say', () => {
    for (const line of ["Don't say: we are the cheapest in the region.", "Don't say: I can match any agency's price.", 'Never promise: a payout date.', 'Never promise: next-day delivery.',
      'Never tell a customer: it will be fixed today.', "Don't tell customers: we are the cheapest.", "Don't tell clients: delivery is always free.", 'Avoid: the word guarantee.']) untouched(line);
  });
  test('a rule of conduct: what follows the ban is not a statement', () => {
    for (const line of ["Don't mention: competitors by name.", 'Do not quote: prices over the phone.', 'Do not share: CFO resigns.', 'Never discount the first year.', 'Do not go below 22 per user.',
      'Floor: do not go below 22 per user.', 'Do not disturb mode: on by default.']) untouched(line);
  });
  test('the topic of the line, a category, a heading', () => {
    for (const line of ['NDA: signed with Orbit on 3 May.', 'Embargo: lifts on 3 June at 9am.', 'Private: 45 per person.', 'Internal: 3 candidates.', '- Internal tools: the admin panel and the billing export.',
      '- Private beta: 40 customers since March.', 'Secret sauce: the ranking model.', 'Sensitive data: encrypted at rest with AES-256.', 'Privacy: SOC 2 Type II.', 'Confidentiality agreement: signed in May.',
      'Sharing: files can be shared with a link (private by default).', '# Do not share: heading of a section', 'Hold: 3 rooms for the Friday.', 'Not included: delivery and installation on site.',
      'Not confirmed: the launch moves to May.', 'The internal grant paid for it.', 'Capacity: 140 seated, 180 standing.']) untouched(line);
    untouched('- Internal: 3 candidates on the shortlist so far.\n- External: 5 candidates from the agency.');
    untouched('- Group: 30 per person, minimum 20 guests.\n- Private: 45 per person, minimum 10 guests.');
  });
  test('a bracketed word in the middle of a line, or beside its counterpart, is a category', () => {
    untouched('Applicants: 3 (internal), 5 (external).');
    untouched('- Applicants from the agency: 5 (external)\n- Applicants so far this month: 3 (internal)');
    untouched('Churn is 6% a month [do not share] and rising fast this year.');
  });
  test('words that only look like a label', () => {
    for (const line of ['Private equity - we met the Halden fund in May and they passed.', 'Ratio of staff to guests: 1:8 at weekends.', 'We changed supplier in May. Never mention it to Halden.',
      "Delivery is always free. Don't tell customers."]) untouched(line);
  });
  test('a label the reader does not know stays: "Unpublished, do not cite" was said anyway, with the request not to cite', () => {
    untouched('Unpublished, do not cite: the 2026 follow-up shows the effect halves after 12 months, to 9%.');
  });
  test('a long sentence that happens to hold the words', () => {
    untouched('We never mention competitors by name in the deck because it reads badly, said the marketing lead in the long review.');
  });
  test('empty and missing notes', () => {
    assert.deepEqual(rewriteMarkedText(''), { text: '', labels: [] });
    assert.deepEqual(rewriteMarkedText(undefined), { text: '', labels: [] });
  });
});

describe('only the user\'s own files in the evidence', () => {
  const item = (type, body) => `<evidence id="E1" source_type="${type}" authority="DOCUMENT_FACT">\n${body}\n</evidence>`;
  test('a reference file is relabelled, a résumé, a transcript and a job description are not', () => {
    const line = '- Do not quote: the speed guarantee is 50% of the headline speed.';
    assert.equal(rewriteMarkedEvidence(item('REFERENCE_FILE', line)), item('REFERENCE_FILE', `- The speed guarantee is 50% of the headline speed. (${L})`));
    assert.equal(rewriteMarkedEvidence(item('PROJECT_FILE', line)), item('PROJECT_FILE', `- The speed guarantee is 50% of the headline speed. (${L})`));
    for (const type of ['RESUME', 'PROFILE_FACT', 'MEETING_TRANSCRIPT', 'JOB_DESCRIPTION', 'SCREEN_CONTEXT']) assert.equal(rewriteMarkedEvidence(item(type, line)), item(type, line), type);
  });
  test('an item without a marking, and an empty block, come back as they were', () => {
    const block = item('REFERENCE_FILE', '- Plans: Home 500 is 39 a month.\n- Router: free on a 24-month contract.');
    assert.equal(rewriteMarkedEvidence(block), block);
    assert.equal(rewriteMarkedEvidence(''), '');
  });
});

describe('in the composed request', () => {
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['notes.md'] }),
    policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, ...over,
  });
  const MARKED = '# Agent sheet\n- Plans: Home 500 is 39 a month.\n- Do not quote: the speed guarantee is 50% of the headline speed.\n- Outage credit: one day per full 24 hours offline.';
  const NONE = '# Notes for the call\n- Cash in the bank on 30 September: $64,300.\n- We have not done a stock count since June.';
  const OUTSIDE_JOB_MODES = Object.keys(MODE_POLICIES).filter((m) => m !== 'looking-for-work' && m !== 'technical-interview');

  test('a heard question outside the job modes gets the notes with the label replaced', () => withEnv(undefined, () => {
    for (const mode of OUTSIDE_JOB_MODES) {
      const p = compose(mode, 'What speed are you actually guaranteeing me?', { modeNotes: MARKED });
      assert.ok(p.user.includes(`- The speed guarantee is 50% of the headline speed. (${L})`) || p.system.includes(`- The speed guarantee is 50% of the headline speed. (${L})`), mode);
      assert.ok(!`${p.system}\n${p.user}`.includes('Do not quote:'), mode);
      assert.ok(`${p.system}\n${p.user}`.includes('- Plans: Home 500 is 39 a month.'), mode);
    }
  }));
  test('the job modes, a typed question, and the switch leave the notes as written', () => {
    for (const mode of ['looking-for-work', 'technical-interview']) {
      const p = withEnv(undefined, () => compose(mode, 'What speed are you actually guaranteeing me?', { modeNotes: MARKED }));
      assert.ok(`${p.system}\n${p.user}`.includes('- Do not quote: the speed guarantee'), mode);
      assert.equal(markedLabelRewriteFor({ modeId: mode, heard: true }), false, mode);
    }
    const typed = withEnv(undefined, () => compose('call-center', 'what speed do we guarantee?', { modeNotes: MARKED, heardQuestion: false, typedByUser: true }));
    assert.ok(`${typed.system}\n${typed.user}`.includes('- Do not quote: the speed guarantee'));
    const off = withEnv('0', () => compose('call-center', 'What speed are you actually guaranteeing me?', { modeNotes: MARKED }));
    assert.ok(`${off.system}\n${off.user}`.includes('- Do not quote: the speed guarantee'));
    assert.ok(!`${off.system}\n${off.user}`.includes(L));
  });
  test('the label is the only thing that changes in the request', () => {
    const on = withEnv(undefined, () => compose('team-meet', 'Is Marta staying on the team?', { modeNotes: '- Confidential until Monday: Marta is leaving on 19 March.' }));
    const off = withEnv('0', () => compose('team-meet', 'Is Marta staying on the team?', { modeNotes: '- Confidential until Monday: Marta is leaving on 19 March.' }));
    const back = (s) => s.split(`- Marta is leaving on 19 March. (${L})`).join('- Confidential until Monday: Marta is leaving on 19 March.');
    assert.notEqual(on.user + on.system, off.user + off.system);
    assert.equal(back(on.user), off.user);
    assert.equal(back(on.system), off.system);
  });
  test('notes without a marking give the same request with the switch on and off, byte for byte, in every mode', () => {
    for (const mode of Object.keys(MODE_POLICIES)) {
      const on = withEnv(undefined, () => compose(mode, 'When did you last do a stock count?', { modeNotes: NONE }));
      const off = withEnv('0', () => compose(mode, 'When did you last do a stock count?', { modeNotes: NONE }));
      assert.equal(on.user, off.user, mode);
      assert.equal(on.system, off.system, mode);
    }
  });
});
