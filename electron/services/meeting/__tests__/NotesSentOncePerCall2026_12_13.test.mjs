// Notes sent once per call (2026-12-13, GitHub discussion #840). The polish,
// overview, naming and follow-up calls put the grounded notes in the system
// prompt AND passed them again as the call's context, which every provider
// rung sends after the system prompt. Each of those calls paid for the notes
// twice. The notes now travel only in the context, where the data-scope gate,
// the logged token estimate and the Groq size check read them.
//
// Pure modules only; no Electron, no database, no model calls (mocked helpers).
// Nothing here branches on the platform, so the same assertions hold on macOS
// and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../../..');
const dist = (rel) => pathToFileURL(path.resolve(root, 'dist-electron/electron', rel)).href;

const { SummaryPolisher } = await import(dist('services/meeting/SummaryPolisher.js'));
const { FollowUpDraftGenerator } = await import(dist('services/meeting/FollowUpDraftGenerator.js'));

// A string that appears in the notes and nowhere in any prompt's own wording.
const MARKER = 'Quillfeather ledger migration';

const PARAMS = {
  deterministicSummary: [`Adopt the ${MARKER} plan`],
  decisions: [{ text: `Adopt the ${MARKER} plan`, confidence: 'high' }],
  actionItems: [], risks: [], sections: [], mode: 'general',
  briefs: [`The group reviewed the ${MARKER}.`], topics: ['ledger'],
};

function occurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function recordingLlm(reply) {
  const calls = [];
  return {
    calls,
    generateMeetingSummary: async (system, context) => {
      calls.push({ system, context });
      return reply;
    },
  };
}

function assertNotesOnce(call) {
  assert.ok(call.context.includes(MARKER), 'the notes travel in the context');
  assert.equal(occurrences(call.system, MARKER), 0, 'the system prompt does not repeat the notes');
}

describe('each note call sends the notes once', () => {
  test('summary polish', async () => {
    const llm = recordingLlm(JSON.stringify({ summary: [`The group adopted the ${MARKER} plan.`] }));
    await new SummaryPolisher(llm).polish(PARAMS);
    assert.equal(llm.calls.length, 1);
    assertNotesOnce(llm.calls[0]);
  });

  test('overview polish, also with the meeting context', async () => {
    const llm = recordingLlm(JSON.stringify({ title: 'Ledger migration plan', overview: `The group reviewed the ${MARKER} and adopted the plan.` }));
    await new SummaryPolisher(llm).polishOverview(PARAMS);
    await new SummaryPolisher(llm).polishOverview({ ...PARAMS, notesContext: { meetingContextBlock: 'MEETING CONTEXT (x):\n- Calendar title: Ledger sync' } });
    assert.equal(llm.calls.length, 2);
    for (const call of llm.calls) assertNotesOnce(call);
    // The meeting context is instructions, not notes: it stays in the system prompt.
    assert.match(llm.calls[1].system, /MEETING CONTEXT \(x\)/);
  });

  test('meeting naming', async () => {
    const llm = recordingLlm(JSON.stringify({ title: 'Ledger migration plan' }));
    await new SummaryPolisher(llm).nameMeeting(PARAMS);
    assert.equal(llm.calls.length, 1);
    assertNotesOnce(llm.calls[0]);
  });

  test('follow-up draft', async () => {
    const llm = recordingLlm(JSON.stringify({ subject: 'Where we landed on the ledger', body: `Thanks all. We adopted the ${MARKER} plan.` }));
    await new FollowUpDraftGenerator(llm).generate({
      summary: { overview: 'x', decisions: [{ id: 'd1', text: `Adopt the ${MARKER} plan`, confidence: 'high' }], actionItems: [], openQuestions: [], tldr: [], whatChanged: [] },
      mode: 'sales',
    });
    assert.equal(llm.calls.length, 1);
    assertNotesOnce(llm.calls[0]);
  });
});
