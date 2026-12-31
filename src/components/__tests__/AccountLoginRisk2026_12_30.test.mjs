// Settings › AI Providers: the own-risk warning sits under the last account
// login (Codex), is always shown, and is translated in every language
// (2026-12-30). Renderer source only: nothing here depends on the OS.
//
// Run with: node --experimental-strip-types --test src/components/__tests__/AccountLoginRisk2026_12_30.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

test('the own-risk warning follows the Codex card and closes the login panel', async () => {
  const { ACCOUNT_LOGIN_RISK_EN } = await import(pathToFileURL(path.join(SRC, 'i18n.accountLoginRisk.ts')).href);
  assert.equal(ACCOUNT_LOGIN_RISK_EN.length, 1);
  const src = read('components/settings/AIProvidersSettings.tsx');
  const at = src.indexOf(`t('${ACCOUNT_LOGIN_RISK_EN[0]}')`);
  assert.ok(at > 0, 'the panel shows the exact sentence the table translates');
  const antigravity = src.indexOf('>Google Antigravity</h3>');
  const codex = src.indexOf('>OpenAI Codex</h3>');
  const nextPanel = src.indexOf("{activeTab === 'gateways' && (", codex);
  assert.ok(antigravity > 0 && antigravity < codex && codex < at && at < nextPanel, 'below both logins, in the same panel');
  // A direct child of the panel: closed card before it, no sign-in condition around it.
  assert.match(src.slice(codex, at), /\n {12}<\/div>\n\s*\{\/\*[^*]*\*\/\}\n {12}<div className="aip-inline-warn[^"]*" role="note">\n\s*<AlertCircle [^\n]*\/>\n\s*<span>\{$/);
});

test('every language has the warning, names both products, and is wired into i18n', async () => {
  const table = await import(pathToFileURL(path.join(SRC, 'i18n.accountLoginRisk.ts')).href);
  const i18n = read('i18n.tables.ts');
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) {
    const text = table[`ACCOUNT_LOGIN_RISK_${lang}`][table.ACCOUNT_LOGIN_RISK_EN[0]];
    for (const name of ['Antigravity', 'Codex', 'Natively']) assert.ok(text.includes(name), `${lang} names ${name}`);
    assert.ok(i18n.includes(`...ACCOUNT_LOGIN_RISK_${lang},`), `${lang} is spread into its dictionary`);
  }
});
