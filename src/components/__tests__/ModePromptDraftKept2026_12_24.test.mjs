// 2026-12-24, Modes Manager:
// 1. A prompt that was typed but not saved was thrown away, without a question, when a
//    reference file was added, the mode was set active or renamed, or the licence changed:
//    the box was filled again from the saved text on every change of the list of modes.
// 2. The mode handlers refuse by RESOLVING { success: false }. The page only looked for a
//    throw, so a refused save read "Saved" and a refused rename or delete looked done.
//
// The real page runs here on a stand-in DOM; the test plays the main process.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { loadReal } from './mountRealFixture.mjs';

const skip = !existsSync(new URL('../../../premium/src/ModesSettings.tsx', import.meta.url)) && 'premium not checked out';
const DRAFT = 'Answer as the shift lead. Two sentences first, then the steps.';

/** The manager with "Support desk" open and "Sales call" active. `api` replaces answers of the main process. */
async function openManager(api = {}) {
  const store = {
    modes: [
      { id: 'a', name: 'Support desk', templateType: 'general', customContext: 'Old saved prompt.', isActive: false, referenceFileCount: 1, createdAt: '' },
      { id: 'b', name: 'Sales call', templateType: 'sales', customContext: 'Sales prompt.', isActive: true, referenceFileCount: 0, createdAt: '' },
    ],
    files: [{ id: 'f1', modeId: 'a', fileName: 'handbook.pdf', content: 'x', createdAt: '' }],
    sections: [{ id: 's1', modeId: 'a', title: 'Open tickets', description: '', sortOrder: 0 }],
  };
  const change = (id, updates) => { store.modes = store.modes.map((m) => (m.id === id ? { ...m, ...updates } : m)); return { success: true }; };
  const app = await loadReal(`export { default as ModesSettings } from './premium/src/ModesSettings';`, { api: {
    modesGetAll: async () => store.modes.map((m) => ({ ...m })),
    modesGetReferenceFiles: async (id) => store.files.filter((f) => f.modeId === id),
    modesGetNoteSections: async (id) => store.sections.filter((s) => s.modeId === id),
    modesGetDefaultNoteSections: async () => [],
    modesGetSourceContract: async () => null,
    answerPolicyGet: async () => null,
    getIntelligenceFlags: async () => [],
    meetingOutputs: null,
    modesGetReferenceFileStatus: async () => ({ success: true, statuses: [] }),
    modesUpdate: async (id, updates) => change(id, updates),
    modesSetActive: async (id) => { store.modes = store.modes.map((m) => ({ ...m, isActive: m.id === id })); return { success: true }; },
    modesUploadReferenceFile: async (id) => ({ success: true, file: { id: 'f2', modeId: id, fileName: 'prices.pdf', content: 'x', createdAt: '' } }),
    ...api,
  } });
  const page = await app.mount(app.ModesSettings, { onClose() {}, isPremium: true, isLoaded: true, isTrialActive: false });
  const row = (name) => app.body.querySelectorAll('[role="tab"]').find((el) => el.textContent.includes(name));
  await app.click(row('Support desk'));
  const prompt = () => app.find('textarea').value;
  // By its first words: a label that morphs holds a zero-width space and then all its texts.
  const button = (label) => app.body.querySelectorAll('button').find((el) => el.textContent.replace('\u200b', '').startsWith(label));
  assert.equal(prompt(), 'Old saved prompt.');
  const rename = async (name, to) => {
    const tab = row(name);
    await app.act(async () => { tab.querySelector('span').dispatchEvent(new app.win.MouseEvent('dblclick')); });
    await app.type(tab.querySelector('input'), to);
    await app.act(async () => { tab.querySelector('input').dispatchEvent(new app.win.KeyboardEvent('keydown', { key: 'Enter' })); });
    await app.settle();
  };
  /** Opens the card of a new notes section and fills it. */
  const addSection = async (title, description) => {
    await app.click(button('Add section'));
    const fields = () => app.body.querySelectorAll('input').filter((el) => ['Section title', 'Instructions for Natively'].includes(el.getAttribute('placeholder')));
    await app.type(fields()[0], title);
    await app.type(fields()[1], description);
    return {
      typed: () => fields().map((field) => field.value),
      key: async (key, more = {}) => {
        await app.act(async () => { fields()[0].dispatchEvent(new app.win.KeyboardEvent('keydown', { key, ...more })); });
        await app.settle();
      },
    };
  };
  return { app, page, row, prompt, button, rename, addSection, shows: (text) => app.body.textContent.includes(text) };
}

describe('Modes Manager: a prompt that is not saved yet', { skip }, () => {
  const events = {
    'a reference file is added': ({ app, button }) => app.click(button('Add file')),
    'the mode is set active': ({ app, button }) => app.click(button('Set active')),
    'the mode is renamed': ({ rename }) => rename('Support desk', 'Night desk'),
    'the licence change clears the active mode': ({ app }) => app.emit('onModesActiveCleared'),
  };
  for (const [event, happen] of Object.entries(events)) {
    test(`stays when ${event}`, async () => {
      const manager = await openManager();
      const { app, page, prompt, button } = manager;
      await app.type(app.find('textarea'), DRAFT);
      const before = app.calls.length;
      await happen(manager);
      await app.settle();
      assert.ok(app.calls.length > before, 'the page did something');
      assert.equal(prompt(), DRAFT);
      assert.equal(button('Save').disabled, false, 'and can still be saved');
      await page.unmount();
    });
  }

  test('gives way to the saved text of the mode that is opened next', async () => {
    const { app, page, row, prompt, button } = await openManager();
    await app.type(app.find('textarea'), DRAFT);
    await app.click(row('Sales call'));
    assert.equal(prompt(), DRAFT, 'asks first');
    await app.click(button('Discard'));
    assert.equal(prompt(), 'Sales prompt.');
    await app.click(row('Support desk'));
    assert.equal(prompt(), 'Old saved prompt.');
    await page.unmount();
  });
});

describe('Modes Manager: a change the main process refuses', { skip }, () => {
  const refused = async () => ({ success: false, error: 'pro_required' });

  test('a prompt is not "Saved", and stays to be saved again', async () => {
    const { app, page, prompt, button, shows } = await openManager({ modesUpdate: refused });
    await app.type(app.find('textarea'), DRAFT);
    await app.click(button('Save'));
    assert.ok(shows('Failed to save prompt. Please try again.'));
    assert.equal(prompt(), DRAFT);
    assert.equal(button('Save').disabled, false);
    await page.unmount();
  });

  test('a name, a new mode and a deleted mode are shown as they are stored', async () => {
    const { app, page, row, button, rename, shows } = await openManager({ modesUpdate: refused, modesCreate: refused, modesDelete: refused });
    await rename('Support desk', 'Night desk');
    assert.ok(shows('Failed to rename mode.'));
    assert.ok(row('Support desk') && !row('Night desk'));

    await app.click(button('New Mode'));
    assert.ok(shows('Failed to create mode.'));

    await app.click(button('•••'));
    await app.click(button('Delete Mode'), 400); // the row folds away first
    assert.ok(shows('Failed to delete mode.'));
    assert.ok(row('Support desk'), 'the mode is back in the list');
    await page.unmount();
  });

  test('a file and a notes template that were not removed are back on the page', async () => {
    const { app, page, button, shows } = await openManager({ modesDeleteReferenceFile: refused, modesRemoveAllNoteSections: refused });
    await app.click(app.find('[data-file-row]').querySelectorAll('button').at(-1), 400);
    assert.ok(shows('Failed to delete file.'));
    assert.ok(shows('handbook.pdf'));

    await app.click(button('Remove template'), 400);
    assert.ok(shows('Failed to remove template.'));
    assert.ok(shows('Open tickets'));
    await page.unmount();
  });

  for (const [how, answer] of [['refused', refused], ['failed', async () => { throw new Error('no answer'); }]]) {
    test(`a new notes section that was ${how} says so and keeps what was typed`, async () => {
      const { app, page, shows, addSection } = await openManager({ modesAddNoteSection: answer });
      const card = await addSection('Next steps', 'Who does what, by when');
      await card.key('Enter');
      assert.ok(shows('Failed to add section.'));
      assert.deepEqual(card.typed(), ['Next steps', 'Who does what, by when']);
      assert.equal(app.callsTo('modesAddNoteSection').length, 1);
      await page.unmount();
    });
  }
});

describe('Modes Manager: a new notes section', { skip }, () => {
  test('a second Return before the answer adds it only once', async () => {
    let stored;
    const { app, page, addSection, shows } = await openManager({ modesAddNoteSection: () => new Promise((resolve) => { stored = resolve; }) });
    const card = await addSection('Next steps', '');
    await card.key('Enter');
    await card.key('Enter');
    assert.equal(app.callsTo('modesAddNoteSection').length, 1);
    await app.act(async () => { stored({ success: true, section: { id: 's2', modeId: 'a', title: 'Next steps', description: '', sortOrder: 1 } }); });
    await app.settle();
    assert.ok(shows('Next steps'));
    assert.deepEqual(card.typed(), [], 'the card is gone');
    await page.unmount();
  });

  test('the Return or Escape of an input method does not end it, nor the renaming of a mode', async () => {
    const { app, page, row, addSection } = await openManager();
    const card = await addSection('会議', '');
    for (const key of ['Enter', 'Escape']) await card.key(key, { isComposing: true, keyCode: 229 });
    assert.deepEqual(card.typed(), ['会議', '']);
    await card.key('Escape');

    const tab = row('Support desk');
    await app.act(async () => { tab.querySelector('span').dispatchEvent(new app.win.MouseEvent('dblclick')); });
    await app.type(tab.querySelector('input'), '夜間');
    for (const key of ['Enter', 'Escape']) await app.act(async () => { tab.querySelector('input').dispatchEvent(new app.win.KeyboardEvent('keydown', { key, isComposing: true, keyCode: 229 })); });
    assert.equal(tab.querySelector('input').value, '夜間');
    assert.deepEqual(app.calls.filter(([name]) => name === 'modesAddNoteSection' || name === 'modesUpdate'), []);
    await page.unmount();
  });
});
