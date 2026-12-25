// Settings > Connectors, two faults of 3.3.3 (found 2026-12-26).
//
// 1. A rule for one folder said "All meetings" once that folder was deleted, while it sent nothing.
// 2. "Add" did nothing, and said nothing, after the chosen Slack channel was removed.
//
// The real page in a fake DOM. No platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

const code = await bundle(`export { ConnectionsSettings } from './src/components/settings/ConnectionsSettings';`);

async function slackPage({ folders = [], rules = [], hooks: given } = {}) {
  let hooks = given ?? [{ id: 'a', label: '#general' }, { id: 'b', label: '#sales' }];
  const off = Object.fromEntries(['notion', 'hubspot', 'attio', 'affinity', 'salesforce', 'pipedrive', 'clearbit'].map((k) => [k, { connected: false }]));
  const asked = [];
  const app = start(code, { api: {
    meetingOutputs: {
      getConnections: async () => ({ secureStorage: true, pro: true, slack: { webhooks: hooks }, ...off, mcp: { enabled: false, running: false } }),
      oauthServices: async () => ({ slack: true }),
      removeSlackWebhook: async (id) => { hooks = hooks.filter((h) => h.id !== id); return { ok: true }; },
    },
    connectors: {
      listWebhooks: async () => [], listAutoSendRules: async () => rules, listFolders: async () => folders, getGmailStatus: async () => null,
      createAutoSendRule: async (rule) => { asked.push(rule); return { ok: true }; },
    },
  } });
  await app.show('ConnectionsSettings');
  await app.pass(400);
  await app.click(app.all('button').find((b) => /Slack/.test(b.textContent)));
  await app.pass(400);
  return { app, asked, titles: () => app.all('.settings-title').map((n) => n.textContent.trim()) };
}
const rule = (folderId) => ({ id: 'r', destination: { kind: 'slack', webhookId: 'a' }, folderId, enabled: true });

test('a rule says which meetings it sends: a folder, all of them, or a folder that is gone', async () => {
  for (const [folders, folderId, says, not] of [
    [[{ id: 'f1', name: 'Sales calls' }], 'f1', /Sales calls/, /All meetings|Deleted folder/],
    [[{ id: 'f1', name: 'Sales calls' }], null, /All meetings/, /Sales calls|Deleted folder/],
    [[], 'f1', /Deleted folder/, /All meetings|Sales calls/],
  ]) {
    const { app, titles } = await slackPage({ folders, rules: [rule(folderId)] });
    assert.ok(titles().some((t) => says.test(t)), titles().join(' | '));
    assert.ok(!titles().some((t) => not.test(t)), titles().join(' | '));
    await app.close();
  }
});

test('the chosen channel is removed: Add takes the one that is left, and the list says so', async () => {
  const { app, asked } = await slackPage({ hooks: [{ id: 'a', label: '#general' }, { id: 'b', label: '#sales' }, { id: 'c', label: '#news' }] });
  const where = () => app.all('[role="combobox"]').find((b) => b.getAttribute('aria-label') === 'Where');
  await app.click(where());
  await app.pass(100);
  await app.click(app.all('[role="option"]').find((o) => /#news/.test(o.textContent)));
  await app.pass(100);
  assert.match(where().textContent, /#news/);
  await app.click(app.button('Remove #news'));
  await app.pass(400);
  assert.match(where().textContent, /#general/);
  await app.click(app.button('Add'));
  await app.pass(400);
  assert.deepEqual(asked.map((r) => r.destination), [{ kind: 'slack', webhookId: 'a' }]);
  await app.close();
});
