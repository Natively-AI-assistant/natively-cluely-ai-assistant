// 2026-12-24: when a skill could not be installed, the reason was on the page for an instant
// only: the list is read again after every install, and a good read cleared any message. The
// preview was gone too, so it looked as if Install had done nothing.
//
// The real section runs here on a stand-in DOM; the test plays the main process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal, wait } from '../../__tests__/mountRealFixture.mjs';

const PREVIEW = { id: 'my-skill', name: 'My skill', description: 'd', instructionsPreview: 'x', referenceCount: 0, assetCount: 0, scriptCount: 0, otherCount: 0, totalBytes: 10, fileTree: ['SKILL.md'] };
const failed = (message) => ({ stage: 'failed', errors: [{ field: 'structure', code: 'install_failed', message }] });

/** A message that is taken away folds up first; until then its text is still in the page. */
const FOLDED = 1000;

async function openSkills(api) {
  const app = await loadReal(`export { SkillsSettings } from './src/components/settings/SkillsSettings';`, { api: {
    skillsRefresh: async () => { await wait(20); return []; },
    skillsPickFile: async () => ({ canceled: false, payload: { kind: 'file', filename: 'SKILL.md', contentBase64: 'YQ==' } }),
    skillsOpenFolder: async () => ({ success: true }),
    ...api,
  } });
  const page = await app.mount(app.SkillsSettings, {});
  await app.settle(100);
  return { app, page, message: () => app.body.querySelectorAll('[role="alert"]').map((el) => el.textContent).join() };
}

test('the reason a skill could not be installed stays on the page', async () => {
  const { app, page, message } = await openSkills({
    skillsUpload: async (_payload, { autoInstall }) => (autoInstall ? failed('The disk is full.') : { stage: 'validated', preview: PREVIEW }),
  });
  await app.click(app.find('button', 'Upload'), 100);
  await app.click(app.body.querySelectorAll('button').find((el) => el.textContent.startsWith('Install')), FOLDED);
  assert.equal(app.callsTo('skillsRefresh').length, 2, 'the list was read again');
  assert.equal(message(), "Couldn't add this skill. The disk is full.");
  await page.unmount();
});

test('and the reason a file was refused, though the window got its focus back from the file dialog', async () => {
  const { app, page, message } = await openSkills({ skillsUpload: async () => failed('The description is missing.') });
  await app.click(app.find('button', 'Open folder'), 100);
  await app.click(app.find('button', 'Upload'), 0);
  await app.act(async () => { app.win.dispatchEvent(new app.win.CustomEvent('focus')); });
  await app.settle(FOLDED);
  assert.equal(app.callsTo('skillsRefresh').length, 2, 'the list was read again');
  assert.equal(message(), "Couldn't add this skill. The description is missing.");
  await page.unmount();
});

test('a list that could not be read says so until it can', async () => {
  let readable = false;
  const { app, page, message } = await openSkills({ skillsRefresh: async () => { if (!readable) throw new Error('No access to the folder.'); return []; } });
  assert.equal(message(), 'No access to the folder.');
  await app.click(app.find('button', 'Open folder'), 100);
  readable = true;
  await app.act(async () => { app.win.dispatchEvent(new app.win.CustomEvent('focus')); });
  await app.settle(FOLDED);
  assert.equal(message(), '');
  await page.unmount();
});
