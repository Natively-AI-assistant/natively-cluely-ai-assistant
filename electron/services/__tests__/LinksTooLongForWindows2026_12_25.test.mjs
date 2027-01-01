// Windows opens links of at most 2,081 characters (Electron, shell.openExternal); macOS names no
// limit. A long follow-up email was handed over anyway, and the page never heard that nothing had
// opened (until 2026-12-25). The page's side: LongFollowUpOpensOnWindows2026_12_25 (src/components).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, compiled } from './ipcHandlersHarness.mjs';

const h = loadHandlers();
const { tooLongToOpen } = h.require(compiled('utils/externalLink.js'));
h.start();
const launcher = h.windowOf(3);
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });

test('the limit is the one of Windows, to the character', () => {
  const link = (length) => 'https://mail.google.com/mail/?body='.padEnd(length, 'x');
  assert.deepEqual([2081, 2082].map((n) => tooLongToOpen(link(n), 'win32')), [false, true]);
  assert.deepEqual([2082, 100_000].map((n) => tooLongToOpen(link(n), 'darwin')), [false, false]);
});

test('the page is told whether a web page or an email opened', async () => {
  const opened = [];
  h.electron.shell.openExternal = async (url) => { opened.push(url); };
  const long = 'We move the launch. '.repeat(200);
  const opens = process.platform !== 'win32'; // this run's system; both are checked above
  assert.deepEqual(await launcher.invoke('open-external', 'https://mail.google.com/mail/?view=cm&body=hello'), { ok: true });
  assert.deepEqual(await launcher.invoke('open-external', `https://mail.google.com/mail/?view=cm&body=${encodeURIComponent(long)}`), { ok: opens });
  assert.equal((await launcher.invoke('open-mailto', { to: 'a@example.com', subject: 's', body: 'hello' })).success, true);
  assert.equal((await launcher.invoke('open-mailto', { to: 'a@example.com', subject: 's', body: long })).success, opens);
  assert.equal(opened.length, opens ? 4 : 2);
  h.electron.shell.openExternal = async () => { throw new Error('no handler'); };
  assert.deepEqual(await launcher.invoke('open-external', 'https://mail.google.com/mail/?view=cm'), { ok: false });
  assert.equal((await launcher.invoke('open-mailto', { to: 'a@example.com', subject: 's', body: 'hello' })).success, false);
});
