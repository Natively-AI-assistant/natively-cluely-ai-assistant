// The hash of a model file is reported once the file is closed (2026-12-27).
//
// It was reported at the last byte, with the file still open for a moment. What
// follows a hash is a rename (the finished download) or a delete (a damaged
// file), and Windows can refuse both while a file is open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const { sha256File } = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/services/extensions/ModelStore.js'));

test('the file is closed when its hash is there, and a file that is missing is an error', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-hash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'weights.bin');
  const body = crypto.randomBytes(200_000);
  fs.writeFileSync(file, body);

  const close = fs.close;
  let closed = 0;
  // A slow disk or a virus scanner: closing takes a moment.
  fs.close = (fd, done) => setTimeout(() => close(fd, (error) => { closed += 1; done?.(error); }), 40);
  t.after(() => { fs.close = close; });

  assert.equal(await sha256File(file), crypto.createHash('sha256').update(body).digest('hex'));
  assert.equal(closed, 1, 'still open');
  await assert.rejects(sha256File(path.join(dir, 'gone.bin')), { code: 'ENOENT' });
});
