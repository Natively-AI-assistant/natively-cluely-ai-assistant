// What the app writes into the prompt about a question, its notes and the time, where it said something untrue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const built = (file) => createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/context-intelligence', file));
const { rewriteMarkedText } = built('generation/markedNotes.js');
const { ownAnswerShapeSection } = built('generation/ownAnswerShape.js');
const { isSmallTalk } = built('generation/smallTalk.js');
const { windowCheckNote } = built('generation/windowCheck.js');
const { timeZoneNote } = built('generation/timeZoneCheck.js');
const { questionDateSumNote } = built('generation/questionDateSum.js');
const { questionDateRangeNote } = built('generation/questionDateRange.js');
const { appendTurn } = built('question/conversation-state.js');
const { buildV3Prompt } = built('orchestration/engine-bridge.js');

const file = (type, text, name = 'my notes.md') => `<evidence id="1" source_type="${type}" source_name="${name}">\n${text}\n</evidence>`;
const now = new Date(2027, 2, 11, 10, 0); // Thursday 11 March 2027, 10:00

test('"not released yet" is a fact of the notes and stays; what is not to be told is still marked', () => {
  for (const line of ['- iOS app (not released yet)', '- SAP connector (not released)', '- Offline mode (not out yet)', '- 24/7 phone support (not yet official)', '- Data export to Excel. Not out yet.']) {
    assert.equal(rewriteMarkedText(line).text, line);
  }
  assert.notEqual(rewriteMarkedText('- Discount up to 15% (internal only)').text, '- Discount up to 15% (internal only)');
  assert.notEqual(rewriteMarkedText('- New office in Porto (not announced yet)').text, '- New office in Porto (not announced yet)');
});

test('a word in a file is not the user\'s own answer', () => {
  const ask = { authorization: 'Do you need visa sponsorship?', other_processes: 'Are you interviewing anywhere else at the moment?', schedule: 'We are in the office three days a week. Does that work for you?', pay: 'What are your salary expectations?', relocation: 'Would you be willing to relocate?', notice_start: 'What is your notice period?' };
  const settled = (text, topic, type = 'REFERENCE_FILE') => /already speak to: /.test(ownAnswerShapeSection({ question: ask[topic], modeId: 'looking-for-work', heard: true, evidenceBlock: file(type, text), env: {} }));
  for (const [text, topic, type] of [
    ['Software Engineer, Visa Inc., Foster City', 'authorization', 'RESUME'], ['Integrated Visa and Mastercard payments', 'authorization', 'RESUME'], ['Analyst, Citizens Bank, Boston', 'authorization', 'RESUME'],
    ['Built the citizen portal of the city of Porto', 'authorization', 'RESUME'], ['Relocated 14 services to a new data centre', 'relocation', 'RESUME'], ['Northwind offers payroll software for small firms.', 'other_processes'],
    ['They compete with other companies like Adyen.', 'other_processes'], ['I moved our hybrid cloud to one provider in 2023.', 'schedule'], ['I led the on-site installation at 12 hospitals.', 'schedule'],
    ['The customer got no notice of the change.', 'notice_start'], ['I built the compensation module: bonus rules for 3,000 employees.', 'pay'],
  ]) assert.equal(settled(text, topic, type), false, text);
  for (const [text, topic, type] of [
    ['US citizen', 'authorization', 'RESUME'], ['Citizenship: Polish (EU)', 'authorization', 'RESUME'], ['H-1B visa holder', 'authorization', 'RESUME'], ['Skilled Worker visa until 2028', 'authorization', 'RESUME'],
    ['Right to work in the UK', 'authorization', 'RESUME'], ['Open to relocation', 'relocation', 'RESUME'], ['Willing to relocate to Berlin', 'relocation', 'RESUME'], ['I have one other offer, from Adyen, until Friday.', 'other_processes'],
    ['Hybrid is fine, max 2 office days.', 'schedule'], ['Notice period: 2 months', 'notice_start'], ['Salary: 95k minimum', 'pay'],
  ]) assert.equal(settled(text, topic, type), true, text);
});

test('a question after the pleasantry gets the answer', () => {
  for (const heard of ['How was your flight? Now tell me about your experience with distributed systems.', 'How was the trip over? Now, could you explain how garbage collection works in Java?',
    'Excuse the background noise, we moved offices this morning. What made you apply for this role?', 'Hope the traffic this morning was fine? So first question, tell me about yourself.']) assert.equal(isSmallTalk(heard), false, heard);
  for (const heard of ['How was your flight?', 'How was the drive up this morning? It was so foggy here.', 'Did you catch the race on Sunday? What a finish!', 'Did anyone else get caught in that rain last night?']) assert.equal(isSmallTalk(heard), true, heard);
});

test('3:30 is the afternoon, unless it is said or written as the night', () => {
  const policy = file('REFERENCE_FILE', 'Cancellation: free up to 24 hours before the appointment, after that 50% of the price.');
  const note = (at) => windowCheckNote({ question: `My appointment is tomorrow at ${at}, can I still cancel for free?`, heard: true, material: policy, now });
  assert.equal(note('3:30'), note('3:30 pm'));
  assert.match(note('3:30'), /12 March 2027 at 15:30 is 29 hours and 30 minutes from now/);
  assert.match(note('03:30'), /at 03:30/);
  assert.match(note('3:30 in the morning'), /at 03:30/);
  assert.match(note('10:30'), /at 10:30/);
  assert.match(timeZoneNote({ question: 'We are in New York, so let us say 2:00 our time on Monday, what time is that for you?', heard: true, material: file('RESUME', 'Ana Horvat, Berlin', 'cv.pdf'), now }), /14:00 in New York is 19:00 in Berlin/);
});

test('asked when to order for a day, the days are counted back from it', () => {
  const desks = file('REFERENCE_FILE', 'Delivery of desks takes 10 working days from the order.');
  const sum = (question, material) => questionDateSumNote({ question, heard: true, material, now });
  for (const question of ['When do we have to order so that the desks are here by 20 April?', 'We need the desks by 20 April, when should we order?']) assert.match(sum(question, desks), /10 working days before Tuesday 20 April 2027 is Tuesday 6 April 2027/, question);
  const notice = file('REFERENCE_FILE', 'The notice period is 6 weeks.');
  assert.match(sum('If I want to leave on 30 June, when do I have to hand in my notice?', notice), /6 weeks before Wednesday 30 June 2027 is Wednesday 19 May 2027/);
  assert.match(sum('When will the desks arrive if we order on 15 March?', desks), /10 working days after Monday 15 March 2027 is Monday 29 March 2027/);
  const range = file('REFERENCE_FILE', 'Delivery of desks takes 10 to 14 days.');
  assert.equal(questionDateRangeNote({ question: 'When do we have to order so that the desks are here by 20 April?', heard: true, material: range, now }), '');
  assert.notEqual(questionDateRangeNote({ question: 'When will the desks arrive if we order today?', heard: true, material: range, now }), '');
});

test('a follow-up sees the whole of a long answer', () => {
  const mail = `Hi Priya,\n\n${'We agreed on the next step of the migration. '.repeat(60)}\n\nI will call you on Friday at 11.\n\nBest regards,\nMarta`;
  assert.ok(mail.length > 2_500);
  assert.equal(appendTurn([], 'Write a mail to Priya', mail)[0].a, mail);
  assert.equal(appendTurn([], 'q', 'x'.repeat(50_000))[0].a.length, 6_000);
});

test('with the language of the answers fixed, no line asks for English', async () => {
  const talk = `[INTERVIEWER]: Zdravo Amra, welcome! Thank you for taking the time to talk with us today about the role.\n[ME]: Thank you, I am happy to be here.\n[INTERVIEWER]: We will start with what you have done at your last job, and then I will tell you about the team.`;
  const prompt = async (answerLanguagePinned) => (await buildV3Prompt({
    surface: 'what-to-answer', questionSpeaker: 'other', questionSource: 'transcript', questionConfidence: 0.95, modeTemplateType: 'general',
    question: 'Zdravo Amra, what did you do at your last job?', scope: { sessionId: `s${Math.random()}` }, codeRepos: '', conversationSummary: talk, answerLanguagePinned,
  })).user;
  assert.match(await prompt(false), /This call is in English|answer in English/i);
  assert.doesNotMatch(await prompt(true), /This call is in English|Write the answer in English|answer in English/i);
});
