// A standing "no tables" in the Real-time prompt holds for a table the app would
// add on its own (2026-12-18).
//
// Found live on macOS: with the Real-time prompt "Never answer as a table.", a
// comparison question ("Compare SQL and NoSQL databases across schema, scaling,
// consistency and typical use cases.") still got the contextual comparison-table
// contract, which tells the model to answer with a Markdown table. The model
// followed the user, but the two instructions contradicted each other. The
// standing-instruction check knew only "no tables", "never use tables" and a few
// more; "never answer as a table", "avoid tables", "don't answer in a table",
// "do not format answers as tables" and the like passed it.
//
// What holds now:
//   - a standing rule against tables, in any of the common wordings, stops a
//     table the turn did not ask for (the contextual comparison table);
//   - it stops tables only: a system design still gets its diagram ("No
//     tables." used to stop every visual, diagrams and charts included);
//   - the same wordings said of diagrams, charts or visuals ("Avoid charts.",
//     "Never answer as a diagram.") stop every visual, as "No diagrams." does;
//   - a rule at the top of a long Real-time prompt is read (the instructions
//     were read by their last 2,400 characters, as a turn is);
//   - a table asked for in the turn itself still wins ("Put that in a table."),
//     as the resolver already decides for every standing "no diagram";
//   - what is not a rule against tables leaves the table alone: "Don't avoid
//     tables.", "No problem using a table.", "Don't hesitate to use a table.",
//     a third party's habit ("The recruiter never answers in a table.").
//
// Pure: no platform branches.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveDiagramRequest } from '../diagramRequest.mjs';

const resolve = (question, extra = {}) => resolveDiagramRequest({ question, featureEnabled: true, answerType: 'general_meeting_answer', ...extra });

const COMPARISONS = [
  'Compare SQL and NoSQL databases across schema, scaling, consistency and typical use cases.',
  'Compare Kafka, RabbitMQ and SQS across ordering, throughput, delivery guarantees and operations.',
];
const MODES = ['general', 'sales', 'looking-for-work'];

const BANS = [
  'Never answer as a table.',
  'Never answer in a table.',
  "Don't answer in a table.",
  'Don\u2019t answer in a table.',
  'Do not answer with tables or bullet points.',
  'Avoid tables.',
  'Please avoid tables.',
  'Avoid using tables.',
  'Avoid tabular answers.',
  'Do not format answers as tables.',
  "Don't format your answer as a table.",
  'Never put answers in a table.',
  "Don't put things in tables.",
  "Don't respond with tables.",
  'Never present comparisons as tables.',
  "Don't use table format.",
  'Answers should never be tables.',
  'Responses must not be in a table.',
  'Tables are not allowed.',
  'No markdown tables.',
  'No tables.',
  'Never use tables.',
  'Don\u2019t use tables.',
  'Keep it conversational. Never answer as a table.',
  'Never answer as a table unless I ask for one.',
  'NEVER ANSWER AS A TABLE.',
];

const NOT_BANS = [
  "Don't avoid tables.",
  'Never avoid tables.',
  'No need to avoid tables.',
  'No problem using a table.',
  "Don't hesitate to use a table.",
  'Feel free to use tables.',
  'Use a table for comparisons.',
  'Tables are fine.',
  'The recruiter never answers in a table.',
  "The interviewer doesn't use tables.",
  'Our team avoids tables in docs.',
  'Never answer in more than 100 words.',
  'Avoid jargon.',
];

describe('a standing rule against tables stops the comparison table the turn did not ask for', () => {
  test('the contextual comparison table is there without a rule (the baseline this guards)', () => {
    for (const mode of MODES) for (const q of COMPARISONS) {
      const r = resolve(q, { mode });
      assert.equal(r.enabled, true, `${mode}: ${q}`);
      assert.equal(r.view, 'matrix', `${mode}: ${q}`);
    }
  });

  for (const rule of BANS) {
    test(`"${rule}"`, () => {
      for (const mode of MODES) for (const q of COMPARISONS) {
        const r = resolve(q, { mode, userInstructions: rule });
        assert.equal(r.enabled, false, `${mode}: ${q} -> ${r.view} ${r.reason}`);
      }
    });
  }

  test('a rule at the top of a long Real-time prompt still holds', () => {
    const filler = Array.from({ length: 80 }, (_, i) => `Mention project ${i} only when it is relevant to the question.`).join(' ');
    assert.ok(filler.length > 4000);
    assert.equal(resolve(COMPARISONS[0], { mode: 'general', userInstructions: `Never answer as a table. ${filler}` }).enabled, false);
  });

  test('the rule is found anywhere in the Real-time prompt, beside other sentences', () => {
    const prompt = 'Speak as me, in the first person. Keep answers short and plain.\nNever answer as a table.\nUse British spelling.';
    assert.equal(resolve(COMPARISONS[0], { mode: 'general', userInstructions: prompt }).enabled, false);
  });
});

describe('what is not a rule against tables leaves the table alone', () => {
  for (const rule of NOT_BANS) {
    test(`"${rule}"`, () => {
      for (const mode of MODES) for (const q of COMPARISONS) {
        const r = resolve(q, { mode, userInstructions: rule });
        assert.equal(r.enabled, true, `${mode}: ${q} (${r.reason})`);
        assert.equal(r.view, 'matrix', `${mode}: ${q}`);
      }
    });
  }
});

describe('a table asked for in the turn still wins over the standing rule', () => {
  const ASKS = ['Put that in a table.', 'Can you show the options as a comparison table?', 'Compare SQL and NoSQL in a table.'];
  for (const rule of ['Never answer as a table.', 'Avoid tables.', 'No tables.']) {
    test(`"${rule}"`, () => {
      for (const q of ASKS) {
        const r = resolve(q, { mode: 'general', userInstructions: rule });
        assert.equal(r.enabled, true, q);
        assert.equal(r.view, 'matrix', q);
        assert.equal(r.explicit, true, q);
      }
    });
  }
});

describe('a rule against tables stops tables only', () => {
  const DESIGN = { answerType: 'system_design_answer', mode: 'technical-interview' };
  test('a system design keeps its diagram under a table-only rule', () => {
    assert.equal(resolve('Design a URL shortener', DESIGN).output, 'text-and-diagram');
    for (const rule of ['Never answer as a table.', 'Avoid tables.', 'No tables.', 'Never use tables.', 'No markdown tables.']) {
      const r = resolve('Design a URL shortener', { ...DESIGN, userInstructions: rule });
      assert.equal(r.enabled, true, rule);
      assert.equal(r.view, 'architecture', rule);
      assert.equal(r.output, 'text-and-diagram', rule);
    }
  });

  test('a rule against diagrams or every visual still stops them all', () => {
    for (const rule of ['No diagrams.', 'No diagrams or tables.', 'Never draw diagrams.', 'No visuals.', 'No charts or tables, ever.']) {
      // A system design under "no diagrams" is answered in words (output text-only).
      assert.equal(resolve('Design a URL shortener', { ...DESIGN, userInstructions: rule }).output, 'text-only', rule);
      assert.equal(resolve(COMPARISONS[0], { mode: 'general', userInstructions: rule }).enabled, false, rule);
    }
  });

  test('the wordings that now stop tables stop every visual when they name more than tables', () => {
    for (const rule of ['Avoid charts.', 'Avoid tables or charts.', 'Never answer as a diagram.', "Don't respond with tables and diagrams.", 'Please avoid visuals.', 'No mermaid diagrams.']) {
      assert.equal(resolve('Design a URL shortener', { ...DESIGN, userInstructions: rule }).output, 'text-only', rule);
      assert.equal(resolve(COMPARISONS[0], { mode: 'general', userInstructions: rule }).enabled, false, rule);
    }
  });

  test('a thing named after a visual is not a rule against one', () => {
    for (const rule of ['Avoid graph databases.', 'No table of contents.', 'Avoid table scans.', 'No charts in the deck yet, so do not cite them.']) {
      assert.equal(resolve('Design a URL shortener', { ...DESIGN, userInstructions: rule }).output, 'text-and-diagram', rule);
      assert.equal(resolve(COMPARISONS[0], { mode: 'general', userInstructions: rule }).view, 'matrix', rule);
    }
  });

  test('a chart the turn implies is left to the rules it already had', () => {
    const q = 'What would revenue look like at 5% monthly growth?';
    const base = resolve(q, { mode: 'sales' });
    const ruled = resolve(q, { mode: 'sales', userInstructions: 'Never answer as a table.' });
    assert.equal(ruled.enabled, base.enabled);
    assert.equal(ruled.view, base.view);
  });
});
