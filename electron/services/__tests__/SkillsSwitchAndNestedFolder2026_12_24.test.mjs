// Three things Settings > Skills said that were not so (2026-12-24).
//
//  1. "Use in every answer" on the built-in skill (26,037 characters) said yes
//     and sent nothing: together these skills may take 16,000.
//  2. A skill deeper in a folder (a whole repository dropped on the page) said
//     "installed", was written where it is never looked for, and could not be
//     installed a second time.
//  3. A description written as `description: >-` was shown as ">-".
//
// The real SkillsManager and uploader in a temp profile. The paths go through
// node:path; the one case that is Windows only in practice (temp folder on
// another drive) is made by a rename that fails as it does there.
//
// Run: npm run build:electron && node --test electron/services/__tests__/SkillsSwitchAndNestedFolder2026_12_24.test.mjs

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-honest-'));
after(() => fs.rmSync(profile, { recursive: true, force: true }));
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { isReady: () => true, getPath: () => profile }, shell: { openPath: async () => '' } },
};
const dist = (p) => require(path.resolve(__dirname, '../../../dist-electron/electron/services', p));
const manager = dist('SkillsManager.js').SkillsManager.getInstance();
const { uploadSkill } = dist('skills/SkillUploader.js');
const skillsRoot = manager.getSkillsDir();

const BUILTIN = 'humanize-ai-text';
const listed = (id) => manager.listSkills().find((s) => s.id === id);
const md = (name, body, description = 'What it is for.') => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
const add = (name, chars) => {
  fs.mkdirSync(path.join(skillsRoot, name), { recursive: true });
  fs.writeFileSync(path.join(skillsRoot, name, 'SKILL.md'), md(name, 'Be kind. '.repeat(chars / 9)));
};
const upload = (files) => uploadSkill(
  { kind: 'folder', files: Object.entries(files).map(([p, text]) => ({ path: p, contentBase64: Buffer.from(text).toString('base64') })) },
  { existingIds: new Set(manager.listSkills().map((s) => s.id)), skillsRoot, autoInstall: true },
);

describe('"Use in every answer"', () => {
  test('a skill over the limit is refused with the reason, and stays off', () => {
    const { success, error } = manager.setSkillAlwaysOn(BUILTIN, true);
    assert.equal(success, false);
    assert.match(error, /26,037 characters.*16,000.*\/humanize-ai-text/);
    assert.equal(listed(BUILTIN).alwaysOn, false);
  });

  test('one that is on since before the update is shown off, as it is not sent', () => {
    const state = path.join(skillsRoot, '.skills-state.json');
    fs.writeFileSync(state, JSON.stringify({ disabledFolders: [], alwaysOnFolders: ['humanize-text'] }));
    assert.equal(manager.getAlwaysOnPromptBlock(), '');
    assert.equal(listed(BUILTIN).alwaysOn, false);
    assert.equal(manager.setSkillAlwaysOn(BUILTIN, true).success, false, 'and says why when switched on again');
    fs.rmSync(state);
  });

  test('two that only fit alone: the second is refused, the first keeps its place', () => {
    add('b-first', 9_000);
    add('a-second', 9_000); // earlier in the list
    assert.equal(manager.setSkillAlwaysOn('b-first', true).success, true);
    const { success, error } = manager.setSkillAlwaysOn('a-second', true);
    assert.equal(success, false);
    assert.match(error, /already switched on/);
    assert.match(manager.getAlwaysOnPromptBlock(), /id="b-first"/);
    assert.equal(listed('b-first').alwaysOn, true);
    assert.equal(manager.setSkillAlwaysOn('b-first', false).success, true);
    assert.equal(manager.setSkillAlwaysOn('a-second', true).success, true);
    assert.match(manager.getAlwaysOnPromptBlock(), /id="a-second"/);
  });

  // It was shown off and came back into every answer when another skill made room (2026-12-29).
  test('one shown off because its file grew stays off until it is switched on again', () => {
    assert.equal(manager.setSkillAlwaysOn('a-second', false).success, true);
    add('c-large', 9_000);
    add('d-grows', 3_000);
    assert.equal(manager.setSkillAlwaysOn('c-large', true).success, true);
    assert.equal(manager.setSkillAlwaysOn('d-grows', true).success, true);
    add('d-grows', 9_000);
    assert.equal(listed('d-grows').alwaysOn, false);
    assert.equal(listed('c-large').alwaysOn, true);
    assert.equal(manager.setSkillAlwaysOn('c-large', false).success, true);
    assert.equal(manager.getAlwaysOnPromptBlock(), '');
    assert.equal(listed('d-grows').alwaysOn, false);
    assert.equal(manager.setSkillAlwaysOn('d-grows', true).success, true);
    assert.match(manager.getAlwaysOnPromptBlock(), /id="d-grows"/);
    assert.equal(manager.setSkillAlwaysOn('d-grows', false).success, true);
  });

  test('a disabled skill keeps its switch, also while there is no room for it', () => {
    add('e-disabled', 9_000);
    assert.equal(manager.setSkillAlwaysOn('e-disabled', true).success, true);
    assert.equal(manager.setSkillEnabled('e-disabled', false).success, true);
    assert.equal(manager.setSkillAlwaysOn('c-large', true).success, true);
    assert.equal(listed('e-disabled').alwaysOn, true);
    assert.equal(manager.setSkillAlwaysOn('c-large', false).success, true);
    assert.equal(manager.setSkillEnabled('e-disabled', true).success, true);
    assert.match(manager.getAlwaysOnPromptBlock(), /id="e-disabled"/);
    assert.equal(manager.setSkillAlwaysOn('e-disabled', false).success, true);
  });
});

describe('a skill inside a larger folder', () => {
  const repo = {
    'repo/README.md': '# The repository',
    'repo/skills/deep-skill/SKILL.md': md('deep-skill', 'Do it.'),
    'repo/skills/deep-skill/references/notes.md': 'Notes.',
  };

  test('is listed after the upload, with its own files and nothing around it', async () => {
    const out = await upload(repo);
    assert.equal(out.stage, 'installed', JSON.stringify(out.errors));
    assert.ok(listed('deep-skill'));
    assert.equal(manager.getSkill('deep-skill').instructions, 'Do it.');
    assert.deepEqual(fs.readdirSync(path.join(skillsRoot, 'deep-skill')).sort(), ['SKILL.md', 'references']);
    assert.deepEqual(out.preview.fileTree.length, 2, 'the preview counts what is installed');
    const again = await upload(repo);
    assert.equal(again.stage, 'failed', 'a second one is still refused');
  });

  test('one that an earlier version put in the wrong place can be installed', async () => {
    const lost = path.join(skillsRoot, 'lost-skill', 'skills', 'lost-skill');
    fs.mkdirSync(lost, { recursive: true });
    fs.writeFileSync(path.join(lost, 'SKILL.md'), 'old');
    fs.writeFileSync(path.join(skillsRoot, 'lost-skill', 'mine.txt'), 'kept');
    const out = await upload({ 'repo/skills/lost-skill/SKILL.md': md('lost-skill', 'New.') });
    assert.equal(out.stage, 'installed', JSON.stringify(out.errors));
    assert.equal(manager.getSkill('lost-skill').instructions, 'New.');
    assert.equal(fs.readFileSync(path.join(skillsRoot, 'lost-skill', 'mine.txt'), 'utf8'), 'kept', 'nothing in that folder is deleted');
  });

  test('the usual layouts are as they were', async () => {
    assert.equal((await upload({ 'flat-skill/SKILL.md': md('flat-skill', 'A.'), 'flat-skill/assets/x.md': 'x' })).stage, 'installed');
    assert.deepEqual(fs.readdirSync(path.join(skillsRoot, 'flat-skill')).sort(), ['SKILL.md', 'assets']);
    assert.equal((await upload({ 'SKILL.md': md('loose-skill', 'B.'), 'references/y.md': 'y' })).stage, 'installed');
    assert.deepEqual(fs.readdirSync(path.join(skillsRoot, 'loose-skill')).sort(), ['SKILL.md', 'references']);
    assert.ok(listed('flat-skill') && listed('loose-skill'));
    // No name in the file: the folder's.
    const out = await upload({ 'repo/tools/by-folder/SKILL.md': '---\ndescription: D.\n---\nC.' });
    assert.equal(out.skill?.id, 'by-folder');
    assert.ok(listed('by-folder'));
  });

  test('a temp folder on another drive', async (t) => {
    const crossDevice = Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
    t.mock.method(fsp, 'rename', async () => { throw crossDevice; });
    const out = await upload({ 'other-drive/SKILL.md': md('other-drive', 'D.') });
    assert.equal(out.stage, 'installed', JSON.stringify(out.errors));
    assert.ok(listed('other-drive'));
    t.mock.method(fsp, 'cp', async (_from, to) => { fs.mkdirSync(to, { recursive: true }); throw new Error('ENOSPC'); });
    const full = await upload({ 'disk-full/SKILL.md': md('disk-full', 'E.') });
    assert.equal(full.stage, 'failed');
    assert.equal(fs.existsSync(path.join(skillsRoot, 'disk-full')), false, 'no half of a skill stays');
  });
});

describe('descriptions over several lines', () => {
  const cases = {
    '>': 'One two. Three.', '>-': 'One two. Three.', '>+': 'One two. Three.', '>2': 'One two. Three.',
    '|': 'One\ntwo.\n\nThree.', '|-': 'One\ntwo.\n\nThree.',
  };
  for (const [mark, want] of Object.entries(cases)) {
    test(`description: ${mark}`, async () => {
      const name = `folded-${mark.replace('>', 'g').replace('|', 'p').replace('-', 'm').replace('+', 'k')}`;
      const out = await upload({ [`${name}/SKILL.md`]: `---\nname: ${name}\ndescription: ${mark}\n  One\n  two.\n\n  Three.\nlicense: MIT\n---\nBody.` });
      assert.equal(out.stage, 'installed', JSON.stringify(out.errors));
      const clean = (s) => (mark.startsWith('>') ? s.replace(/\s+/g, ' ') : s);
      assert.equal(clean(out.preview.description), want);
      assert.equal(clean(listed(name).description), want);
    });
  }
});
