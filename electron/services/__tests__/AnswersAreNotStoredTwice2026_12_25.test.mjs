// Up to twenty sentences of each answer on the older chat path went into the table assistant_claims, with a
// row about its sources in turn_context_contracts. Nothing read them, nothing limited them, and neither
// deleting a meeting nor "Clear all data" removed them (2026-12-25).
//
// The real chat handler and the real database. No platform branch in this code.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, stub } from './ipcHandlersHarness.mjs';

const ANSWER = 'My current salary at Contoso is 92,000 euros. I left Fabrikam after the reorganisation in March because my manager was replaced. I have a second offer from Northwind for 105,000 euros. I could start on the first of February.';
const answer = () => (async function* () { yield ANSWER; })();
const llm = stub({
  streamChat: answer, streamChatWithOutcome: () => ({ stream: answer(), outcome: { truncated: false } }),
  answeredBy: () => ({ route: 'natively', provider: 'natively', model: 'natively' }),
  performanceIdentity: undefined, textTurn: undefined, // optional on the real one; the stand-in would answer undefined for them
  isUsingOllama: () => false, isUsingCodexCli: () => false, getCodexSelectionAuthError: () => null, selectionStaysOnDevice: () => false,
});
const kept = [];
const im = stub({
  getContextEpoch: () => 0, getFormattedContext: () => '', getLastAssistantMessage: () => null, getCurrentMeetingTranscript: () => [],
  conversationSessionId: () => 'c', addAssistantMessage: (text) => kept.push(text),
});
const overlay = { id: 9, isDestroyed: () => false, isVisible: () => true, webContents: { id: 9, isDestroyed: () => false, send: () => {} } };
const h = loadHandlers({ inside: ['DatabaseManager'], appState: {
  getIntelligenceManager: () => im, processingHelper: { getLLMHelper: () => llm }, getMainWindow: () => overlay,
  withFormulaScreenshot: async (_d, paths) => paths, formulaTextFor: (d) => d, takePhoneChatImages: () => [],
  getWindowHelper: () => stub({ getOverlayWindow: () => overlay, getLauncherWindow: () => overlay }),
} });
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

const { DatabaseManager } = h.inside;
const stored = () => ['assistant_claims', 'turn_context_contracts'].map((t) => DatabaseManager.getInstance().getDb().prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);

test('an answer is not stored a second time, sentence by sentence', async () => {
  process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = '0';
  await h.windowOf(61).invoke('gemini-chat-stream', 'What are your salary expectations?', undefined, undefined, { surface: 'live' });
  assert.deepEqual(kept, [ANSWER], 'the answer was given and is in the conversation');
  assert.deepEqual(stored(), [0, 0]);
});

test('the rows stored before go the next time the app opens its database, and nothing else does', () => {
  const db = DatabaseManager.getInstance().getDb();
  db.exec(`INSERT INTO assistant_claims (claim_id, turn_id, claim_text, source_owner) VALUES ('c', 't', 'My current salary is 92,000 euros.', 'mixed');
           INSERT INTO turn_context_contracts (turn_id, surface, answer_shape, source_owner) VALUES ('t', 'manual_chat', 'x', 'mixed');
           INSERT INTO meetings (id, title) VALUES ('m', 'Kept')`);
  DatabaseManager.getInstance().close();
  DatabaseManager.instance = undefined;
  assert.deepEqual(stored(), [0, 0]);
  assert.equal(DatabaseManager.getInstance().getDb().prepare("SELECT title FROM meetings WHERE id = 'm'").get().title, 'Kept');
});
