// Looking for something in past meetings in Japanese, Chinese or Thai (wordsToFind), 2026-12-25.
//
// The search of AI assistants (MCP server), of the local API and of the launcher ("Search past meetings")
// cut what was typed at spaces only: "製品の発売日" had to stand in a line word for word, and "税" (tax), one
// letter long, was refused. The real functions, the real handler and database; no network, no platform branch.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, compiled } from './ipcHandlersHarness.mjs';

process.env.NATIVELY_GLOBAL_SEARCH_V2 = '1';
const h = loadHandlers({ inside: ['DatabaseManager'] });
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
const { runTool } = h.require(compiled('services/outputs/mcpServer.js'));
const { routeLocalApi } = h.require(compiled('services/outputs/localApi.js'));
const { wordsToFind } = h.require(compiled('utils/spokenWords.js'));

// [meeting, what was said, looked for]
const SAID = [
  ['english', 'We will launch the new product on the third of March, and the tax papers are due in May.', ['launch date of the product', 'tax']],
  ['japanese', '新しい製品の発売は三月三日で、税の書類は五月が締め切りです。', ['製品の発売日はいつですか', '税', '製品 発売日']],
  ['chinese', '新产品会在三月三日发布，文件五月之前要交，车在楼下。', ['产品什么时候发布', '车']],
  ['thai', 'เราจะเปิดตัวผลิตภัณฑ์ใหม่วันที่สามมีนาคม และเอกสารภาษีต้องส่งภายในเดือนพฤษภาคม', ['วันเปิดตัวผลิตภัณฑ์', 'ภาษี']],
  ['korean', '새 제품은 삼월 삼일에 출시하고 세금 서류는 오월까지 내야 합니다.', ['제품 출시 날짜', '세금']],
  // The same words as the Japanese one, further apart; and the phrase itself.
  ['japanese-other', '製品の説明は後で、発売の話もそのときにします。', []],
  ['japanese-phrase', '次に製品の発売日はいつですかと聞かれました。', []],
];
const db = h.inside.DatabaseManager.getInstance();
SAID.forEach(([id, text], i) => db.saveMeeting({
  id, title: `Weekly ${i}`, date: new Date(2026, 9, i + 1).toISOString(), duration: '10:00', summary: '', detailedSummary: { actionItems: [], keyPoints: [] },
  transcript: [{ speaker: 'interviewer', text: 'Good morning.', timestamp: 1_000 }, { speaker: 'interviewer', text, timestamp: 60_000 }],
}, Date.UTC(2026, 9, i + 1), 600_000));

const source = { listMeetings: (n) => db.getRecentMeetings(n), searchTranscript: (terms, limit) => db.searchTranscriptLines(terms, limit) };
const SEARCHES = {
  'an AI assistant': async (query) => JSON.parse(runTool(source, 'search_meetings', { query })).meetings.map((m) => m.id),
  'the local API': async (q) => routeLocalApi('/v1/search', new URLSearchParams({ q }), { source }).results.map((r) => r.id),
  'the launcher': async (query) => (await h.windowOf(1).invoke('search:global-meetings', { query })).results.map((r) => r.meetingId),
};

for (const [name, search] of Object.entries(SEARCHES)) {
  test(`${name}: a phrase finds the meeting by its words, in every language`, async () => {
    for (const [id, , queries] of SAID) {
      for (const query of queries) assert.ok((await search(query)).includes(id), `${id}: ${query}`);
    }
  });
  test(`${name}: a line with the phrase itself comes first`, async () => {
    const found = await search('製品の発売日はいつですか');
    assert.equal(found[0], 'japanese-phrase');
    assert.ok(found.includes('japanese') && found.includes('japanese-other'));
    assert.ok(!found.includes('chinese') && !found.includes('english'), found.join());
  });
}

test('what is typed with spaces is cut as before', () => {
  const before = (query) => query.toLowerCase().split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 1);
  for (const query of ['Launch date', '  a b  the THE cat ', 'c++ 50% a', 'Договор с Иваном', '제품 출시 날짜', 'उत्पाद लॉन्च', '', ' x ']) assert.deepEqual(wordsToFind(query), before(query), query);
  assert.deepEqual(wordsToFind('Q3の予算 x'), ['q3の予算', 'q3', '予算']);
  assert.deepEqual(wordsToFind('税'), ['税']);
  assert.throws(() => runTool(source, 'search_meetings', { query: 'x' }), /two or more letters/);
});
