// Closes every SQLite connection a test file opened, then removes its folder.
//
// Each file under dist-electron is a bundle of its own, so each carries its own
// DatabaseManager: a test that loads VectorStore.js and DatabaseManager.js has two
// connections to one database, and only one of them within reach. macOS deletes
// open files, Windows refuses (EPERM). The app is one bundle with one connection.
//
// Import this BEFORE the first connection is made.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const Database = createRequire(import.meta.url)('better-sqlite3');
const opened = new Set();
for (const name of ['pragma', 'exec', 'prepare']) {
  const real = Database.prototype[name];
  Database.prototype[name] = function (...args) { opened.add(this); return real.apply(this, args); };
}

/** Close the connections to databases inside `dir`, whoever opened them. */
export function closeDatabases(dir) {
  const inside = path.resolve(dir) + path.sep;
  for (const db of opened) {
    if (!path.resolve(db.name).startsWith(inside)) continue;
    if (db.open) db.close();
    opened.delete(db);
  }
}

/** The end of a test with its own profile folder. */
export function removeProfile(dir) {
  closeDatabases(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}
