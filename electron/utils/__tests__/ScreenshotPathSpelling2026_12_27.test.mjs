// A screenshot in the app's own folder is accepted however that folder is spelled (2026-12-27).
//
// Direct Assist hands a screenshot on under the name the disk has for it. The
// check compared that letter by letter with app.getPath('userData'), so one
// folder with two names was two folders: on Windows the profile is "natively"
// on disk and "Natively" in the packaged app, a long user name also has a short
// one (C:\Users\RUNNER~1), and a profile can be moved to another drive with a
// junction. The screenshot was then refused
// when its text was to be kept, and later questions knew nothing of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { validateImagePath } = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/utils/curlUtils.js'));

function profile(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'natively-spelling-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'natively');
  fs.mkdirSync(path.join(dir, 'screenshots'), { recursive: true });
  const shot = path.join(dir, 'screenshots', 'one.png');
  fs.writeFileSync(shot, 'x');
  return { base, dir, shot };
}

test('a profile folder reached through a link: the screenshot under its real name is accepted', (t) => {
  const { base, dir, shot } = profile(t);
  const link = path.join(base, 'linked');
  fs.symlinkSync(dir, link, 'junction'); // the type counts on Windows only
  assert.deepEqual(validateImagePath(shot, link), { isValid: true });
  assert.deepEqual(validateImagePath(path.join(link, 'screenshots', 'one.png'), dir), { isValid: true });
});

test('a profile folder with other capitals than on disk: the screenshot is accepted', (t) => {
  const { base, shot } = profile(t);
  const other = path.join(base, 'Natively');
  if (!fs.existsSync(other)) return t.skip('this disk tells capitals apart: two folders');
  assert.deepEqual(validateImagePath(shot, other), { isValid: true });
});

test('a file outside is still refused: beside the profile, in a folder whose name starts the same, and one that is gone', (t) => {
  const { base, dir } = profile(t);
  const link = path.join(base, 'linked');
  fs.symlinkSync(dir, link, 'junction');
  fs.mkdirSync(path.join(base, 'natively-other'));
  for (const outside of [path.join(base, 'secret.png'), path.join(base, 'natively-other', 'secret.png')]) {
    fs.writeFileSync(outside, 'x');
    for (const userData of [dir, link]) assert.equal(validateImagePath(outside, userData).isValid, false, outside);
  }
  assert.equal(validateImagePath(path.join(base, 'gone.png'), link).isValid, false);
  assert.equal(validateImagePath(path.join(base, 'secret.png'), '').isValid, false, 'no profile folder known');
});
