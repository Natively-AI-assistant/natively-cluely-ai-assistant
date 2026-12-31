// The check for invented claims on TYPED answers (2026-12-30, owner's decisions):
//  - with documents it rides on the answer's own prompt, as the pressed answer's check does since 2026-11-10, so the
//    provider reuses what the answer sent a second earlier instead of billing the documents twice;
//  - without documents it does not run, as on a press.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const cv = await import(pathToFileURL(path.join(process.cwd(), 'dist-electron/electron/llm/claimVerifier.js')).href);
const DOC = '<evidence source_type="REFERENCE_FILE" id="1">The Team plan costs $40.</evidence>\n\n# Question\nPrice?';
const TALK = '<evidence source_type="MEETING_TRANSCRIPT" id="1">[THEM]: hello</evidence>\n\n# Question\nPrice?';
const call = (over = {}, env = {}) => cv.claimVerifierTypedCall({ answerSystem: 'ANSWER SYSTEM', material: DOC, verifierSystem: 'VERIFY', draft: 'It is $40.', ...over }, env);

test('with documents: the call starts with exactly what the answer sent, the check comes after it', () => {
  const c = call();
  assert.equal(c.system, 'ANSWER SYSTEM');
  assert.ok(c.message.startsWith(`${DOC}\n\n---\n`));
  assert.ok(c.message.endsWith(cv.claimVerifierInlineMessage('VERIFY', 'It is $40.')));
});

test('a very long prompt is cut at the same place as before, the check stays whole', () => {
  const long = DOC + 'x'.repeat(cv.CLAIM_VERIFIER_MATERIAL_MAX_CHARS);
  const c = call({ material: long });
  assert.ok(c.message.startsWith(long.slice(0, cv.CLAIM_VERIFIER_MATERIAL_MAX_CHARS)));
  assert.ok(!c.message.includes(long));
  assert.ok(c.message.endsWith(cv.claimVerifierInlineMessage('VERIFY', 'It is $40.')));
});

test('the switch of the pressed check restores the old form here too', () => {
  const c = call({}, { NATIVELY_CLAIM_VERIFIER_SHARED_PREFIX: '0' });
  assert.equal(c.system, 'VERIFY');
  assert.equal(c.message, cv.claimVerifierStandaloneMessage(DOC, 'It is $40.'));
});

test('typed: runs with an attached document, not with only the conversation, not with nothing', () => {
  assert.equal(cv.claimVerifierRunsOnTyped(DOC, {}), true);
  assert.equal(cv.claimVerifierRunsOnTyped(TALK, {}), false);
  assert.equal(cv.claimVerifierRunsOnTyped('# Question\nPrice?', {}), false);
  assert.equal(cv.claimVerifierRunsOnTyped(TALK, { NATIVELY_CLAIM_VERIFIER_NO_DOCS: '1' }), true, 'for a comparison');
});

test('the typed answer path uses both', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'electron/ipcHandlers.ts'), 'utf8');
  const block = src.slice(src.indexOf('// CLAIM VERIFIER (2026-09-30): the typed surface'), src.indexOf('[ClaimVerifier] typed kind='));
  assert.ok(block.length > 500 && block.length < 6000);
  assert.match(block, /claimVerifierRunsOnTyped\(composed\.user\)/);
  assert.match(block, /claimVerifierTypedCall\(\{ answerSystem: v3SystemPrompt, material: composed\.user/);
  assert.doesNotMatch(block, /claimVerifierStandaloneMessage/);
});
