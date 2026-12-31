// What the Windows compiler leaves beside a native module stays out of the app (2026-12-27).
//
// better-sqlite3 and keytar are compiled when a package is made. Visual Studio keeps its linker databases,
// import libraries and project files in the same folder, and build.files took them along: 27.8 MB of 933 in the
// Windows app, with folder names of the building computer in them. Nothing opens them on a user's PC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shipper } from './packageFilter.mjs';

const LEFT = [
  'node_modules/better-sqlite3/build/Release/better_sqlite3.iobj',
  'node_modules/better-sqlite3/build/Release/better_sqlite3.ipdb',
  'node_modules/better-sqlite3/build/Release/better_sqlite3.exp',
  'node_modules/better-sqlite3/build/Release/sqlite3.lib',
  'node_modules/better-sqlite3/build/better_sqlite3.vcxproj',
  'node_modules/better-sqlite3/build/better_sqlite3.vcxproj.filters',
  'node_modules/better-sqlite3/build/deps/Release/obj/sqlite3/sqlite3.tlog/CL.read.1.tlog',
  'node_modules/better-sqlite3/build/deps/Release/obj/sqlite3/sqlite3.tlog/sqlite3.lastbuildstate',
  'node_modules/better-sqlite3/build/deps/Release/obj/sqlite3/sqlite3.lib.recipe',
  'node_modules/keytar/build/Release/keytar.ipdb',
  'node_modules/keytar/build/Release/keytar.iobj',
  'node_modules/keytar/build/Release/keytar.pdb',
  'node_modules/keytar/build/Release/obj/keytar/keytar.tlog/link.command.1.tlog',
];
const NEEDED = [
  'node_modules/better-sqlite3/build/Release/better_sqlite3.node',
  'node_modules/better-sqlite3/lib/database.js',
  'node_modules/better-sqlite3/package.json',
  'node_modules/keytar/build/Release/keytar.node',
  'node_modules/keytar/lib/keytar.js',
];

test('Windows: compiler leftovers do not ship', () => {
  const ships = shipper('win32', 'x64');
  assert.deepEqual(LEFT.filter(ships), []);
});

for (const [platform, arch] of [['win32', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64']]) {
  test(`${platform} ${arch}: the modules themselves still ship`, () => {
    const ships = shipper(platform, arch);
    assert.deepEqual(NEEDED.filter((file) => !ships(file)), []);
  });
}
