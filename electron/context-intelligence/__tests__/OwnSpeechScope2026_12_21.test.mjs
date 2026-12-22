// What was said aloud in the whole meeting (ComposeInput.ownSpeech: typed "did I tell him the price?", typed
// write-ups) is transcript data. With the transcript provider scope denied it must not reach the prompt, the denial
// must be reported, and when it does go out the transcript scope must be declared (2026-12-21 review).
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.NATIVELY_TEST_USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'v3-ownspeech-'));
const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence');
const { buildV3Prompt } = await import(pathToFileURL(path.join(base, 'orchestration/engine-bridge.js')).href);
const { CONTEXT_INTELLIGENCE_V3_ENV_KEY } = await import(pathToFileURL(path.join(base, 'contracts/flag.js')).href);
const { DENY_PROVIDER_SCOPES_ENV } = await import(pathToFileURL(path.join(base, 'policies/provider-scope-policy.js')).href);
process.env[CONTEXT_INTELLIGENCE_V3_ENV_KEY] = '1';

const SECRET = 'four hundred and twelve thousand';
const SPEECH = `[INTERVIEWER]: What would the price be?\n[ME]: For all three sites it comes to ${SECRET} a year.`;
const turn = (n) => buildV3Prompt({
  surface: 'manual-chat', pathTag: 'ipc', question: 'did i tell him the price', modeTemplateType: 'sales',
  requestId: `own-${n}`, requestSequence: n, scope: { userId: 'local', sessionId: `own-${n}` }, ownSpeech: SPEECH,
});
afterEach(() => { delete process.env[DENY_PROVIDER_SCOPES_ENV]; });

describe('the meeting speech honours the transcript scope', () => {
  test('allowed: it reaches the prompt and transcript is declared (the control)', async () => {
    const t = await turn(1);
    assert.match(t.user, new RegExp(SECRET), 'control: without a denial the feature must work');
    assert.ok([...t.packedDataScopes].includes('transcript'));
  });
  test('transcript denied: it does not reach the prompt, and the denial is reported', async () => {
    process.env[DENY_PROVIDER_SCOPES_ENV] = 'transcript';
    const t = await turn(2);
    assert.ok(!new RegExp(SECRET).test(t.user), 'the user\'s spoken lines left the device with the transcript scope off');
    assert.ok([...t.withheldDataScopes].includes('transcript'));
    assert.ok(![...t.packedDataScopes].includes('transcript'));
  });
});
