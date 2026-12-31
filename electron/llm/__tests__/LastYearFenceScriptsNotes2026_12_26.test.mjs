// Four small rules around an answer that were wider than what they are for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const built = (file) => createRequire(import.meta.url)(path.join(root, 'dist-electron/electron', file));
const { fixLastYear, lastYearFixContext } = built('llm/lastYearFix.js');
const { detectStructuralCodeTemplate, detectSuppliedCodeTemplate } = built('llm/codingPromptSignals.js');
const { ExperienceStreamGate } = built('llm/experienceStreamGate.js');
const { liveRecipeContext } = built('llm/noteRecipes.js');
const { toolVerdictNotice } = built('context-intelligence/generation/prompt-composer.js');

test('a right "last year" stays, whatever the rest of the sentence counts', () => {
  const ctx = lastYearFixContext(`# Today\nIt is Friday 25 December 2026 where the user is.\n\nSales report\n2023: churn fell from 18% to 11%.\n2024: revenue was $4.2 million with 310 customers.\n2025: revenue was $5.1 million with 270 customers. We lost 40 customers.`);
  for (const said of [
    'Churn fell from 18% to 11% in 2023, and last year we lost 40 customers.', 'Churn fell from 18% to 11%, while last year revenue grew to $5.1 million.',
    'We cut churn from 18% to 11%, and last year we also opened a second office.', 'Last year we lost 40 customers, and in 2024 we made $4.2 million with 310 customers.',
    'Compared with 310 customers and $4.2 million in 2024, last year was slower.', 'Last year we had 270 customers, down from 310 the year before.',
  ]) assert.equal(fixLastYear(said, ctx).text, said);
  for (const [said, right] of [
    ['Last year revenue was $4.2 million with 310 customers.', 'In 2024 revenue was $4.2 million with 310 customers.'],
    ['Last year, revenue was $4.2 million with 310 customers.', 'In 2024, revenue was $4.2 million with 310 customers.'],
    ['We cut churn from 18% to 11%, and that was last year.', 'We cut churn from 18% to 11%, and that was in 2023.'],
    ['We cut churn from 18% to 11% and lost 40 customers last year.', 'We cut churn from 18% to 11% and lost 40 customers.'],
    ['We cut churn from 18%, which was far too much, to 11% last year.', 'We cut churn from 18%, which was far too much, to 11% in 2023.'],
  ]) assert.equal(fixLastYear(said, ctx).text, right);
});

test('a mail between code marks is no programming task, code is', () => {
  for (const q of ['Translate this into German: ```We will meet on Friday at 3 pm.```', 'Make this email friendlier:\n```\nHi Tom, the invoice is late. Please pay today.\n```',
    'Shorten:\n```text\nThe launch moves to May (see the plan).\n```', 'Is this sentence right? ```If you have time, let me know.```']) {
    assert.equal(detectStructuralCodeTemplate(q), false, q); assert.equal(detectSuppliedCodeTemplate(q), false, q);
  }
  for (const q of ['Fix this:\n```python\nx\n```', 'What is wrong?\n```\nx = 1\nprint(x)\n```', 'Complete it: ```class Solution { }```', 'Sort this input:\n```\n3 1 2\n5 4\n```', 'Why is it slow?\n```\nSELECT name FROM users\n```',
    '```js\nconst a = 1\n```', 'Explain ```foo(bar)```', '```\ndef twoSum\n```']) assert.equal(detectStructuralCodeTemplate(q), true, q);
});

test('an answer in Russian, Hindi or Chinese is shown while it is written', () => {
  const resume = 'Priya Nair, Senior Software Engineer\nBackend Engineer, Finlytics\n- Built services in Node.js and Kafka.\nSkills: Python, React';
  const shownAt = (question, answer) => {
    const notice = toolVerdictNotice(question, 'technical-interview', true, resume, '', true);
    const gate = new ExperienceStreamGate('technical-interview', question, `# Evidence\n<evidence source_type="RESUME">\n${resume}\n</evidence>\n# Question\n${question}${notice}`);
    assert.equal(gate.active, true);
    let shown = ''; let first = 1;
    [...answer].forEach((ch, i) => { const out = gate.push(ch); if (out && !shown) first = i / answer.length; shown += out; });
    shown += gate.flush();
    assert.equal(shown, answer);
    return first;
  };
  for (const answer of [
    'Yes, I built the event services at Finlytics with Kafka. They ran in Node.js. I also looked after the consumers there.',
    'Да, я использовал Kafka в Finlytics. Мы строили сервисы на Node.js. Я также отвечал за потребителей сообщений. Это был основной проект.',
    'हाँ, मैंने Finlytics में Kafka का उपयोग किया है। हमने Node.js में सेवाएँ बनाईं। मैं उपभोक्ताओं की देखभाल भी करता था।',
    '是的,我在 Finlytics 用过 Kafka。我们用 Node.js 构建服务。我也负责消费者部分。',
  ]) assert.ok(shownAt('Have you used Kafka?', answer) < 0.6, answer);
});

test('the newest of long typed notes reach a live recipe', () => {
  const line = (i) => `- ${i}. A point somebody made about the launch plan, budget and owners`;
  const notes = (n) => `${Array.from({ length: n }, (_, i) => line(i + 1)).join('\n')}\n- LAST: Ana sends the contract on Friday`;
  const said = [{ speaker: 'user', text: 'Hello' }];
  assert.ok(liveRecipeContext(said, notes(150)).includes(line(1)) && liveRecipeContext(said, notes(150)).includes('LAST: Ana'));
  const long = liveRecipeContext(said, notes(900));
  assert.ok(long.includes('LAST: Ana') && long.includes('(earlier part left out)') && long.length < 21_000);
});
