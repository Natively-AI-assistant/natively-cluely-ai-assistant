// Fewer calls and tokens for the same notes (2026-12-13, GitHub discussion #840).
// A 7,157-token meeting cost five calls. Measured on the 2026-09 benchmark
// corpus, the extraction reply was the bulk of the cost and time, a third of it
// JSON the app could derive or never read; the overview and the Summary were two
// calls that each sent the notes; and a chunk was sized for the Natively API's
// router whichever model wrote the notes. This file pins:
//   - the lean extraction reply (same findings; speaker, time, quote and confidence all kept),
//   - one finishing call for overview + Summary + title, each part checked as before,
//   - no repair call when nothing came back, and miscounted brackets or a trailing
//     comma are put right in code instead of costing a repair call,
//   - a larger chunk only when asked for and only for the user's own capable model,
//   - the switches.
//
// Pure modules and mocked model calls; no Electron window, database or network.
// Nothing here branches on the platform, so the same assertions hold on macOS
// and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../../..');
const dist = (rel) => pathToFileURL(path.resolve(root, 'dist-electron/electron', rel)).href;

const { ChunkSummaryGenerator, buildChunkPrompt, adoptStraySections } = await import(dist('services/meeting/ChunkSummaryGenerator.js'));
const { TranscriptNormalizer } = await import(dist('services/meeting/TranscriptNormalizer.js'));
const { TranscriptChunker } = await import(dist('services/meeting/TranscriptChunker.js'));
const { SummaryPolisher } = await import(dist('services/meeting/SummaryPolisher.js'));
const { MeetingContextAssembler } = await import(dist('services/meeting/MeetingContextAssembler.js'));
const { generateStructured, extractJsonObject, repairJsonStructure } = await import(dist('services/meeting/generateStructured.js'));
const { MeetingSummarySchemaValidator } = await import(dist('services/meeting/MeetingSummarySchemaValidator.js'));
const { chunkDensityTarget, densityScaleForChunk } = await import(dist('services/meeting/meetingNotesContext.js'));
const { isIntelligenceFlagEnabled } = await import(dist('intelligence/intelligenceFlags.js'));
const { LLMHelper, NOTES_OWN_MODEL_CHUNK_TOKENS } = await import(dist('LLMHelper.js'));

const T0 = 1_700_000_000_000;
const LINES = [
  ['Me', 'Thanks for joining. I want to settle the Halvorsen rollout date today.'],
  ['Priya', 'We agreed to ship the Halvorsen rollout on the ninth of March, not the second.'],
  ['Me', 'Good. Priya, can you send the migration checklist to Tomas by Friday?'],
  ['Priya', 'Yes, I will send the migration checklist to Tomas by Friday.'],
  ['Tomas', 'One risk: the billing export still fails for accounts with two currencies.'],
];
const rawMeeting = (lines = LINES, gapMs = 20_000) => lines.map(([speaker, text], i) => ({ speaker, text, timestamp: T0 + i * gapMs }));
const normalize = (raw) => new TranscriptNormalizer().normalize(raw);

/** A meeting of `n` distinct lines, about 30 tokens each. */
function longMeeting(n) {
  return Array.from({ length: n }, (_, i) => [i % 2 ? 'Priya' : 'Me', `Point ${i}: the ${['ledger', 'rollout', 'billing', 'checklist'][i % 4]} review covered item number ${i} in detail and nobody objected to it.`]);
}

function recordingLlm(reply) {
  const calls = [];
  return {
    calls,
    generateMeetingSummary: async (system, context, _groq, opts) => {
      calls.push({ system, context, opts });
      return typeof reply === 'function' ? reply(system, context, calls.length) : reply;
    },
  };
}

describe('lean extraction reply', () => {
  const chunk = () => new TranscriptChunker().chunk(normalize(rawMeeting()))[0];

  test('asks for a line time and a quote, not the speaker, and for one minified line', () => {
    const { systemPrompt, jsonShapeHint } = buildChunkPrompt({ chunk: chunk(), totalChunks: 1, lean: true });
    assert.match(jsonShapeHint, /"evidence":\[\{"t":0,"q":"short verbatim quote"\}\]/);
    for (const dropped of ['speakerName', 'timestampMs', 'sourceTimestampMs', 'importantQuotes', 'chunkIndex', 'timeRange']) {
      assert.ok(!jsonShapeHint.includes(dropped), `${dropped} is not asked for`);
    }
    for (const kept of ['"brief"', '"topics"', '"decisions"', '"actionItems"', '"openQuestions"', '"risks"', '"deadlines"', '"people"', '"modeSpecificFindings"', '"owner"', '"deadline"', '"party"', '"explicitness"', '"severity"', '"confidence":"high"']) {
      assert.ok(jsonShapeHint.includes(kept), `${kept} is still asked for`);
    }
    assert.ok(!jsonShapeHint.includes('\n'), 'the shape itself is one line');
    assert.match(systemPrompt, /minified on a single line/);
    assert.match(systemPrompt, /Mark confidence "high"\/"medium"\/"low"\./, 'every item still states its confidence');
    assert.match(systemPrompt, /"t" is that number \(125\)/);
  });

  test('off: the prompt and shape are what they were', () => {
    const before = buildChunkPrompt({ chunk: chunk(), totalChunks: 1 });
    assert.match(before.jsonShapeHint, /"speakerName": "speaker", "timestampMs": 0, "quote": "short verbatim quote"/);
    assert.match(before.jsonShapeHint, /"chunkIndex": 0/);
    assert.match(before.jsonShapeHint, /"importantQuotes"/);
    assert.match(before.systemPrompt, /Mark confidence "high"\/"medium"\/"low"\./);
    assert.ok(!before.systemPrompt.includes('minified'));
  });

  test('a lean reply becomes the same atoms: time on the clock, quote, and the speaker read from the line', async () => {
    const reply = JSON.stringify({
      brief: 'The Halvorsen rollout moved to the ninth of March.',
      topics: ['Halvorsen rollout'],
      decisions: [{ text: 'Ship the Halvorsen rollout on the ninth of March', confidence: 'high', evidence: [{ t: 20, q: 'ship the Halvorsen rollout on the ninth of March' }] }],
      actionItems: [{ text: 'Send the migration checklist to Tomas', owner: 'Priya', deadline: 'Friday', party: 'theirs', explicitness: 'explicit', confidence: 'medium', evidence: [{ t: 60, q: 'I will send the migration checklist to Tomas by Friday' }] }],
      openQuestions: [],
      risks: [{ text: 'Billing export fails for accounts with two currencies', severity: 'medium', evidence: [{ t: 80, q: 'the billing export still fails' }] }],
      deadlines: [], people: [{ name: 'Priya', mentions: 2 }],
      modeSpecificFindings: { 'Rollout': [{ text: 'Rollout date settled as the ninth of March', confidence: 'low', evidence: [{ t: 20, q: 'not the second' }] }] },
    });
    const llm = recordingLlm(reply);
    const atoms = await new ChunkSummaryGenerator(llm).generateAtoms({ chunk: chunk(), totalChunks: 1, lean: true });
    assert.equal(llm.calls.length, 1);
    assert.ok(atoms, 'the lean reply validates');

    const decision = atoms.decisions[0];
    assert.equal(decision.confidence, 'high');
    assert.equal(decision.evidence[0].speakerName, 'Priya', 'speaker comes from the cited line');
    assert.equal(decision.evidence[0].timestampMs, T0 + 20_000, 'the line time is on the clock');
    assert.match(decision.evidence[0].quote, /ninth of March/);

    assert.equal(decision.timestampMs, T0 + 20_000, 'the decision\'s own time comes from its quote');
    assert.equal(atoms.actionItems[0].sourceTimestampMs, T0 + 60_000, 'so does the action item\'s');

    assert.equal(atoms.actionItems[0].confidence, 'medium');
    assert.equal(atoms.actionItems[0].owner, 'Priya');
    assert.equal(atoms.actionItems[0].evidence[0].speakerName, 'Priya');
    assert.equal(atoms.risks[0].evidence[0].speakerName, 'Tomas');
    const finding = atoms.modeSpecificFindings.Rollout[0];
    assert.equal(finding.confidence, 'low');
    assert.equal(finding.evidence[0].speakerName, 'Priya');
    assert.equal(finding.evidence[0].timestampMs, T0 + 20_000);
  });

  test('a model that answers in the old shape is still read', async () => {
    const reply = JSON.stringify({
      chunkIndex: 0, brief: 'Rollout date settled.', topics: [],
      decisions: [{ text: 'Ship the Halvorsen rollout on the ninth of March', confidence: 'low', evidence: [{ speakerName: 'Priya', timestampMs: 20000, quote: 'ninth of March' }] }],
      actionItems: [], openQuestions: [], risks: [], deadlines: [], people: [], modeSpecificFindings: {},
    });
    const atoms = await new ChunkSummaryGenerator(recordingLlm(reply)).generateAtoms({ chunk: chunk(), totalChunks: 1, lean: true });
    assert.equal(atoms.decisions[0].confidence, 'low');
    assert.equal(atoms.decisions[0].evidence[0].speakerName, 'Priya');
    assert.equal(atoms.decisions[0].evidence[0].timestampMs, T0 + 20_000);
  });

  test('no forbidden field name is left anywhere in the lean prompt, whatever context it carries', () => {
    const sections = [{ title: 'Rollout', description: 'What was settled about the rollout' }];
    const contexts = [
      {},
      { modeNoteSections: sections, modeTemplateType: 'team-meet' },
      { notesContext: { userNotes: '- rollout date\n- billing export' } },
      { notesContext: { lastTimeBlock: 'LAST TIME (x):\n- Open: billing export' } },
      { notesContext: { meetingContextBlock: 'MEETING CONTEXT (x):\n- Calendar title: Rollout sync', vocabulary: ['Halvorsen'] }, meetingTotalChars: 90_000 },
    ];
    for (const extra of contexts) {
      const { systemPrompt, jsonShapeHint } = buildChunkPrompt({ chunk: chunk(), totalChunks: 1, lean: true, ...extra });
      for (const old of ['speakerName', 'timestampMs', 'sourceTimestampMs', 'importantQuotes', 'timeRange', 'chunkIndex']) {
        assert.ok(!systemPrompt.includes(old) && !jsonShapeHint.includes(old), `${old} with ${JSON.stringify(Object.keys(extra))}`);
      }
    }
  });

  test('a transcript saved without line times keeps the full reply: there is no line to read the speaker from', async () => {
    const untimed = new TranscriptChunker().chunk(normalize(LINES.map(([speaker, text]) => ({ speaker, text, timestamp: 0 }))))[0];
    const { jsonShapeHint, systemPrompt } = buildChunkPrompt({ chunk: untimed, totalChunks: 1, lean: true });
    assert.match(jsonShapeHint, /"speakerName": "speaker"/);
    assert.ok(!systemPrompt.includes('minified'));
    const reply = JSON.stringify({ brief: 'Rollout date settled.', topics: [], decisions: [{ text: 'Ship the Halvorsen rollout on the ninth of March', evidence: [{ speakerName: 'Priya', quote: 'ninth of March' }] }], actionItems: [], openQuestions: [], risks: [], deadlines: [], people: [], modeSpecificFindings: {} });
    const atoms = await new ChunkSummaryGenerator(recordingLlm(reply)).generateAtoms({ chunk: untimed, totalChunks: 1, lean: true });
    assert.equal(atoms.decisions[0].evidence[0].speakerName, 'Priya');
  });

  test('a chunk with chat lines: the evidence names its speaker, and nothing is taken from an Assistant line', async () => {
    const chat = new TranscriptChunker().chunk(normalize([
      { speaker: 'Priya', text: 'We agreed to ship the Halvorsen rollout on the ninth of March.', timestamp: T0 },
      { speaker: 'user', text: 'which database should we pick ?', timestamp: T0 + 20_000, origin: 'manual_chat' },
      { speaker: 'assistant', text: 'I recommend Postgres for the Halvorsen ledger.', timestamp: T0 + 22_000, origin: 'assistant', chatReply: true },
      { speaker: 'Priya', text: 'Tomas will send the migration checklist by Friday.', timestamp: T0 + 40_000 },
    ]))[0];
    assert.ok(chat.segments.some(s => s.chat === 'assistant_reply'), 'the fixture has an assistant reply line');
    const { jsonShapeHint, systemPrompt } = buildChunkPrompt({ chunk: chat, totalChunks: 1, lean: true });
    assert.match(jsonShapeHint, /\{"t":0,"s":"speaker","q":"short verbatim quote"\}/);
    assert.match(systemPrompt, /"s" is the speaker label of that line/);
    assert.match(systemPrompt, /Never take a decision, action item, deadline, owner, risk, person or quote from an "Assistant" line/);

    const reply = JSON.stringify({
      brief: 'Rollout date settled.', topics: [],
      decisions: [
        { text: 'Ship the Halvorsen rollout on the ninth of March', evidence: [{ t: 0, s: 'Priya', q: 'ship the Halvorsen rollout on the ninth of March' }] },
        { text: 'Use Postgres for the Halvorsen ledger', evidence: [{ t: 22, s: 'Assistant', q: 'I recommend Postgres' }] },
        // The model left the speaker out: it is read from the line the quote is on.
        { text: 'Pick Postgres', evidence: [{ t: 22, q: 'I recommend Postgres for the Halvorsen ledger' }] },
      ],
      actionItems: [], openQuestions: [], risks: [], deadlines: [], people: [], modeSpecificFindings: {},
    });
    const atoms = await new ChunkSummaryGenerator(recordingLlm(reply)).generateAtoms({ chunk: chat, totalChunks: 1, lean: true });
    assert.deepEqual(atoms.decisions.map(d => d.text), ['Ship the Halvorsen rollout on the ninth of March']);
  });

});

describe('structured calls', () => {
  const base = { schemaName: 'T', systemPrompt: 's', jsonShapeHint: '{}', userContent: 'notes' };
  const needsX = (raw) => (raw && raw.x ? { ok: true, data: raw, errors: [], repaired: false } : { ok: false, errors: ['no x'], repaired: false });

  test('nothing came back: no repair call (it has nothing to repair and no transcript to redo it from)', async () => {
    const llm = recordingLlm('');
    const result = await generateStructured({ ...base, llmHelper: llm, validate: needsX });
    assert.equal(llm.calls.length, 1);
    assert.equal(result.ok, false);
  });

  test('a reply that fails validation is still repaired once', async () => {
    const llm = recordingLlm((_s, _c, n) => (n === 1 ? '{"y":1}' : '{"x":1}'));
    const result = await generateStructured({ ...base, llmHelper: llm, validate: needsX });
    assert.equal(llm.calls.length, 2);
    assert.equal(result.ok, true);
  });

  test('a trailing comma no longer voids the reply; a comma inside a string is untouched', () => {
    assert.deepEqual(extractJsonObject('{"title":"A, b",\n "overview":"Seats: 54, term 24 months.",\n}'), { title: 'A, b', overview: 'Seats: 54, term 24 months.' });
    assert.deepEqual(extractJsonObject('{"summary":["one,","two",],}'), { summary: ['one,', 'two'] });
    assert.deepEqual(extractJsonObject('{"q":"a \\"quoted, }\\" part",}'), { q: 'a "quoted, }" part' });
  });

  // The shapes of the miscounted brackets in the 2026-12-13 benchmark replies.
  test('miscounted closing brackets are put right without a repair call', async () => {
    const want = { brief: 'b', modeSpecificFindings: { S: [{ text: 'x', evidence: [{ t: 1, q: 'q ] } "' }] }] }, deadlines: [] };
    const finding = '{"text":"x","evidence":[{"t":1,"q":"q ] } \\""}]}';
    // "]" where the object's "}" belongs, then one closer too many.
    assert.deepEqual(extractJsonObject(`{"brief":"b","deadlines":[],"modeSpecificFindings":{"S":[${finding}]}]}`), { brief: 'b', deadlines: [], modeSpecificFindings: want.modeSpecificFindings });
    // The whole object closed early, with more of it still to come.
    assert.deepEqual(extractJsonObject(`{"brief":"b","modeSpecificFindings":{"S":[${finding}]}]},"deadlines":[]}`), want);
    // A closer too many at the very end, and one missing.
    assert.deepEqual(extractJsonObject(`{"brief":"b","modeSpecificFindings":{"S":[${finding}]},"deadlines":[]}}`), want);
    assert.deepEqual(extractJsonObject(`{"brief":"b","modeSpecificFindings":{"S":[${finding}]},"deadlines":[]} trailing words }`), null, 'text after the object is not JSON');
    assert.deepEqual(repairJsonStructure(`{"brief":"b","modeSpecificFindings":{"S":[${finding}]},"deadlines":[]`).slice(-2), ']}');
    // A reply cut off part-way is not completed: what is missing cannot be put back.
    assert.equal(extractJsonObject('{"a":[{"text":"x"},{"text":"cut off'), null);
    assert.equal(extractJsonObject('{"a":{"b":[{"text":"x"},{"text":"y"}'), null, 'more than one bracket left open');

    const llm = recordingLlm(`{"brief":"b","modeSpecificFindings":{"S":[${finding}]}]}`);
    const result = await generateStructured({ ...base, llmHelper: llm, validate: (raw) => ({ ok: !!raw?.modeSpecificFindings?.S, data: raw, errors: [], repaired: false }) });
    assert.equal(result.ok, true);
    assert.equal(llm.calls.length, 1, 'no repair call');
  });

  test('what is not a bracket slip still fails, and still goes to the repair call', () => {
    assert.equal(extractJsonObject('{"title": }'), null);
    assert.equal(extractJsonObject('{"t":70s,"q":"x"}'), null, 'an invalid value');
    assert.equal(extractJsonObject('{"text":"cut off in the middle of a str'), null, 'a reply cut off inside a string');
    assert.equal(extractJsonObject('{"text":"an "unescaped" quote"}'), null);
  });

  test('a section left at the top level of the reply goes back into the sections', () => {
    const reply = { brief: 'b', modeSpecificFindings: { 'Decisions made': [{ text: 'a' }] }, 'follow-up  needed': [{ text: 'c' }], 'Decisions made': [{ text: 'b' }], other: [{ text: 'not a section' }] };
    const out = adoptStraySections(reply, ['Decisions made', 'Follow-up needed']);
    assert.deepEqual(out.modeSpecificFindings, { 'Decisions made': [{ text: 'a' }, { text: 'b' }], 'follow-up  needed': [{ text: 'c' }] });
    assert.ok(!('follow-up  needed' in out) && 'other' in out);
    assert.equal(adoptStraySections(reply, []), reply, 'no mode sections: nothing is moved');
  });
});

describe('chunks', () => {
  const sizes = (chunks) => chunks.map(c => c.tokenEstimate);
  test('a short meeting is still one chunk; a larger target makes fewer chunks', () => {
    assert.equal(new TranscriptChunker().chunk(normalize(rawMeeting())).length, 1);
    const normalized = normalize(rawMeeting(longMeeting(238), 5_000));
    assert.equal(new TranscriptChunker().chunk(normalized).length, 3);
    assert.equal(new TranscriptChunker({ chunkTargetTokens: 9000 }).chunk(normalized).length, 1);
    assert.equal(new TranscriptChunker({ chunkTargetTokens: 6000 }).chunk(normalized).length, 2);
  });

  test('a larger chunk is asked for, and may keep, proportionally more', () => {
    assert.equal(densityScaleForChunk(undefined), 1);
    assert.equal(densityScaleForChunk(3000), 1);
    assert.equal(densityScaleForChunk(3300), 1, 'a chunk a line past the target is still a standard one');
    assert.equal(densityScaleForChunk(6000), 2);
    assert.equal(densityScaleForChunk(9000), 3);
    assert.deepEqual(chunkDensityTarget(40_000, 3000), chunkDensityTarget(40_000), 'a standard chunk reads as before');
    assert.notDeepEqual(chunkDensityTarget(40_000, 9000), chunkDensityTarget(40_000));

    const validator = new MeetingSummarySchemaValidator();
    const many = { brief: 'b', modeSpecificFindings: { S: Array.from({ length: 50 }, (_, i) => ({ text: `Finding number ${i} about the ledger review` })) }, decisions: Array.from({ length: 50 }, (_, i) => ({ text: `Decision number ${i} on the rollout` })) };
    const standard = validator.validateAndRepairAtoms(many, 0, {});
    assert.equal(standard.decisions.length, 20);
    assert.equal(standard.modeSpecificFindings.S.length, 20);
    const large = validator.validateAndRepairAtoms(many, 0, { maxPerList: 45 });
    assert.equal(large.decisions.length, 45);
    assert.equal(large.modeSpecificFindings.S.length, 45);
  });

  test('a larger chunk gets more time, capped at three minutes', async () => {
    const normalized = normalize(rawMeeting(longMeeting(238), 5_000));
    const reply = JSON.stringify({ brief: 'b', topics: [], decisions: [], actionItems: [], openQuestions: [], risks: [], deadlines: [], people: [], modeSpecificFindings: {} });
    const timeoutFor = async (target) => {
      const llm = recordingLlm(reply);
      await new ChunkSummaryGenerator(llm).generateAtoms({ chunk: new TranscriptChunker({ chunkTargetTokens: target }).chunk(normalized)[0], totalChunks: 1, lean: true, chunkTargetTokens: target });
      return llm.calls[0].opts.timeoutMs;
    };
    assert.equal(await timeoutFor(3000), 60_000);
    const large = await timeoutFor(9000);
    assert.ok(large > 120_000 && large <= 180_000, String(large));
  });
});

describe('one finishing call for the overview, the Summary and the title', () => {
  const NOTES = {
    deterministicSummary: ['Ship the Halvorsen rollout on the ninth of March'],
    decisions: [{ text: 'Ship the Halvorsen rollout on the ninth of March', confidence: 'high' }],
    actionItems: [{ text: 'Send the migration checklist to Tomas', owner: 'Priya', deadline: 'Friday', confidence: 'high' }],
    risks: [], sections: [], mode: 'general',
    briefs: ['The group settled the Halvorsen rollout date.'], topics: ['Halvorsen rollout'],
    totalTokensEstimate: 1200,
  };
  const OVERVIEW = 'The group settled the Halvorsen rollout date as the ninth of March. Priya will send the migration checklist to Tomas by Friday.';
  const SUMMARY = ['The group settled the Halvorsen rollout date.', 'The Halvorsen rollout ships on the ninth of March.'];

  test('one call, the notes sent once, all three parts kept', async () => {
    const llm = recordingLlm(JSON.stringify({ title: 'Halvorsen rollout date', overview: OVERVIEW, summary: SUMMARY }));
    const out = await new SummaryPolisher(llm).finish(NOTES);
    assert.equal(llm.calls.length, 1);
    assert.deepEqual(out, { summary: SUMMARY, overview: OVERVIEW, title: 'Halvorsen rollout date' });
    assert.ok(llm.calls[0].context.includes('Halvorsen rollout'));
    assert.ok(!llm.calls[0].system.includes('Halvorsen'), 'the system prompt does not repeat the notes');
    assert.match(llm.calls[0].system, /NOTES: the context that follows\./);
    assert.equal(llm.calls[0].opts.purpose, undefined, 'a writing call, not the extraction route');
  });

  test('a part that passed is kept when the other is repaired', async () => {
    const llm = recordingLlm((_s, _c, n) => (n === 1
      ? JSON.stringify({ title: 'Halvorsen rollout date', overview: OVERVIEW, summary: ['The Zephyrcorp merger was approved.'] })
      : JSON.stringify({ title: 'Something else entirely', overview: 'The Zephyrcorp merger closed on Tuesday for a large sum.', summary: SUMMARY })));
    const out = await new SummaryPolisher(llm).finish(NOTES);
    assert.equal(llm.calls.length, 2, 'one repair');
    assert.equal(out.overview, OVERVIEW, 'the overview that passed first is the one kept');
    assert.equal(out.title, 'Halvorsen rollout date');
    assert.deepEqual(out.summary, SUMMARY);
  });

  test('a part that never passes keeps its deterministic version (null), the other is still used', async () => {
    const llm = recordingLlm(JSON.stringify({ title: 'Halvorsen rollout date', overview: OVERVIEW, summary: ['The Zephyrcorp merger was approved.'] }));
    const out = await new SummaryPolisher(llm).finish(NOTES);
    assert.equal(llm.calls.length, 2);
    assert.equal(out.summary, null);
    assert.equal(out.overview, OVERVIEW);
    assert.equal(out.title, 'Halvorsen rollout date');
  });

  test('the Summary may not lean on the action items, as in its own call', async () => {
    const llm = recordingLlm(JSON.stringify({ title: 'Halvorsen rollout date', overview: OVERVIEW, summary: ['The Halvorsen rollout ships on the ninth of March.', 'Priya sends the migration checklist to Tomas by Friday.'] }));
    const out = await new SummaryPolisher(llm).finish(NOTES);
    assert.equal(out.summary, null, 'a next-step sentence is rejected');
    assert.equal(out.overview, OVERVIEW, 'the overview may mention it');
    assert.match(llm.calls[0].system, /must NOT contain a next-steps/);
  });

  test('nothing to say is an answer, not a failure: no repair call', async () => {
    const llm = recordingLlm(JSON.stringify({ title: '', overview: '', summary: [] }));
    const out = await new SummaryPolisher(llm).finish(NOTES);
    assert.equal(llm.calls.length, 1);
    assert.deepEqual(out, { summary: null, overview: null, title: null });
  });

  test('no deterministic Summary to rewrite: the overview call alone', async () => {
    const llm = recordingLlm(JSON.stringify({ title: 'Halvorsen rollout date', overview: OVERVIEW }));
    const out = await new SummaryPolisher(llm).finish({ ...NOTES, deterministicSummary: [] });
    assert.equal(llm.calls.length, 1);
    assert.match(llm.calls[0].system, /^Write an overview|overview/i);
    assert.equal(out.summary, null);
    assert.equal(out.overview, OVERVIEW);
  });
});

describe('the whole pipeline', () => {
  const extraction = JSON.stringify({
    brief: 'The group settled the Halvorsen rollout date as the ninth of March.',
    topics: ['Halvorsen rollout'],
    decisions: [{ text: 'Ship the Halvorsen rollout on the ninth of March', evidence: [{ t: 20, q: 'ship the Halvorsen rollout on the ninth of March' }] }],
    actionItems: [{ text: 'Send the migration checklist to Tomas', owner: 'Priya', deadline: 'Friday', party: 'theirs', explicitness: 'explicit', evidence: [{ t: 60, q: 'I will send the migration checklist to Tomas by Friday' }] }],
    openQuestions: [], risks: [{ text: 'Billing export fails for accounts with two currencies', severity: 'medium', evidence: [{ t: 80, q: 'the billing export still fails' }] }],
    deadlines: [], people: [],
    modeSpecificFindings: { 'Rollout': [{ text: 'Rollout date settled as the ninth of March', evidence: [{ t: 20, q: 'not the second' }] }, { text: 'Billing export fails for accounts with two currencies', evidence: [{ t: 80, q: 'the billing export still fails' }] }] },
  });
  const finish = JSON.stringify({ title: 'Halvorsen rollout date', overview: 'The group settled the Halvorsen rollout date as the ninth of March. The billing export fails for accounts with two currencies.', summary: ['The group settled the Halvorsen rollout date as the ninth of March.'] });
  const llmFor = () => recordingLlm((system) => (system.startsWith('Finish these meeting notes') ? finish
    : system.startsWith('Write an overview of the ENTIRE meeting') ? JSON.stringify({ title: 'Halvorsen rollout date', overview: JSON.parse(finish).overview })
      : system.includes('return an empty "summary" array') ? JSON.stringify({ summary: ['The group settled the Halvorsen rollout date as the ninth of March.'] })
        : extraction));
  const params = { transcript: rawMeeting(), title: 'Untitled Session', startedAtMs: T0, startedAtIso: new Date(T0).toISOString(), polishSummary: true };

  test('a short meeting is two calls with the new options, three without', async () => {
    const lean = llmFor();
    const a = await new MeetingContextAssembler(lean).assembleSummary({ ...params, leanExtraction: true, mergedPolish: true });
    assert.ok(a.summary, 'notes were written');
    assert.equal(lean.calls.length, 2);
    assert.equal(a.proposedTitle, 'Halvorsen rollout date');
    assert.match(a.summary.overview, /ninth of March/);
    const bullet = a.summary.sections.flatMap(s => s.bullets)[0];
    assert.equal(bullet.evidence[0].speakerName, 'Priya');
    assert.ok(bullet.evidence[0].quote);

    const before = llmFor();
    const b = await new MeetingContextAssembler(before).assembleSummary(params);
    assert.ok(b.summary);
    assert.equal(before.calls.length, 3);
  });

  test('the chunk target reaches the chunker', async () => {
    const long = { ...params, transcript: rawMeeting(longMeeting(238), 5_000) };
    const standard = llmFor();
    await new MeetingContextAssembler(standard).assembleSummary({ ...long, leanExtraction: true, mergedPolish: true });
    assert.equal(standard.calls.filter(c => c.opts?.purpose === 'extraction').length, 3);
    const large = llmFor();
    await new MeetingContextAssembler(large).assembleSummary({ ...long, leanExtraction: true, mergedPolish: true, chunkTargetTokens: 9000 });
    assert.equal(large.calls.filter(c => c.opts?.purpose === 'extraction').length, 1);
  });
});

describe('which model gets a larger chunk (LLMHelper.notesChunkTargetTokens)', () => {
  // Object.create skips the constructor; the getters read these private fields.
  function helper(state = {}) {
    const h = Object.create(LLMHelper.prototype);
    const fields = {
      _client: null, _groqClient: null, _openaiClient: null, _claudeClient: null, _deepseekClient: null,
      isLocalOnlyMode: false, nativelyKey: null, currentModelId: 'natively',
      customProvider: null, activeCurlProvider: null, useOllama: false,
      isProviderDisabled: () => false,
      antigravityFallbackModel: () => null,
      isCodexAvailable: () => false,
      ...state,
    };
    for (const [k, v] of Object.entries(fields)) Object.defineProperty(h, k, { value: v, writable: true, configurable: true, enumerable: true });
    return h;
  }

  test('Natively writes the notes: the standard chunk', () => {
    assert.equal(helper({ nativelyKey: 'natively_sk_test' }).notesChunkTargetTokens(), undefined);
    assert.equal(helper({ nativelyKey: 'natively_sk_test', antigravityFallbackModel: () => 'gemini-3-flash' }).notesChunkTargetTokens(), undefined,
      'Natively is the Active Model, so it runs first even with a capable own model signed in');
  });

  test('the user\'s own capable model writes the notes: the larger chunk', () => {
    assert.equal(helper({ currentModelId: 'gpt-5.4', _openaiClient: {} }).notesChunkTargetTokens(), NOTES_OWN_MODEL_CHUNK_TOKENS);
    assert.equal(helper({ currentModelId: 'gpt-5.4', _openaiClient: {}, nativelyKey: 'natively_sk_test' }).notesChunkTargetTokens(), NOTES_OWN_MODEL_CHUNK_TOKENS,
      'a Natively key that is not the Active Model runs after the capable own model');
    assert.ok(NOTES_OWN_MODEL_CHUNK_TOKENS > 3000);
  });

  test('small, unknown and local models: the standard chunk', () => {
    assert.equal(helper({ currentModelId: 'llama3', useOllama: true }).notesChunkTargetTokens(), undefined);
    assert.equal(helper({ currentModelId: 'custom-qwen', customProvider: { id: 'x' } }).notesChunkTargetTokens(), undefined);
    assert.equal(helper({ currentModelId: 'some-unknown-model', _groqClient: {} }).notesChunkTargetTokens(), undefined);
  });

  test('a capable model that failed in the last ten minutes runs after Natively: the standard chunk', () => {
    const h = helper({ currentModelId: 'gpt-5.4', _openaiClient: {}, nativelyKey: 'natively_sk_test' });
    h.notesFailures().set('OpenAI', Date.now());
    assert.equal(h.notesChunkTargetTokens(), undefined);
    h.notesFailures().set('OpenAI', Date.now() - 11 * 60_000);
    assert.equal(h.notesChunkTargetTokens(), NOTES_OWN_MODEL_CHUNK_TOKENS);
  });
});

describe('switches', () => {
  const withEnv = (env, value, fn) => {
    const before = process.env[env];
    try {
      if (value === undefined) delete process.env[env]; else process.env[env] = value;
      return fn();
    } finally {
      if (before === undefined) delete process.env[env]; else process.env[env] = before;
    }
  };

  test('the lean reply and the single finishing call are on, and off with their environment variable', () => {
    for (const [flag, env] of [['meetingNotesLeanExtraction', 'NATIVELY_NOTES_LEAN_EXTRACTION'], ['meetingNotesMergedPolish', 'NATIVELY_NOTES_MERGED_POLISH']]) {
      assert.equal(withEnv(env, undefined, () => isIntelligenceFlagEnabled(flag)), true, `${flag} default`);
      assert.equal(withEnv(env, '0', () => isIntelligenceFlagEnabled(flag)), false, `${env}=0`);
    }
  });

  test('larger chunks are off until asked for', () => {
    assert.equal(withEnv('NATIVELY_NOTES_LARGE_CHUNKS', undefined, () => isIntelligenceFlagEnabled('meetingNotesLargeChunks')), false);
    assert.equal(withEnv('NATIVELY_NOTES_LARGE_CHUNKS', '1', () => isIntelligenceFlagEnabled('meetingNotesLargeChunks')), true);
  });
});
