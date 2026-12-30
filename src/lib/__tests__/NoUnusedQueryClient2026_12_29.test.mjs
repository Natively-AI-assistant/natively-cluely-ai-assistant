// Three windows each wrapped their page in a query client that nothing in the app ever asked: about 24 KB of program text per window,
// and a listener for every change of visibility. A page that starts to ask one can have it back, in that page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const files = (dir) => fs.readdirSync(path.join(root, dir), { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => /\.(ts|tsx)$/.test(f) && !/__tests__/.test(f));

test('no window loads a query client while no part of the app asks one', () => {
  const premium = fs.existsSync(path.join(root, 'premium/src')) ? files('premium/src') : [];
  const users = [...files('src'), ...premium].filter((f) => /@tanstack\/react-query|\buse(Query|Mutation|InfiniteQuery|QueryClient)\(/.test(fs.readFileSync(path.join(root, f), 'utf8')));
  assert.deepEqual(users, []);
});

test('it is not installed for nothing either', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal({ ...pkg.dependencies, ...pkg.devDependencies }['@tanstack/react-query'], undefined);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'), /@tanstack\/(react-query|query-core)/);
});
