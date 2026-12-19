// The user's own name in their notes is the user (2026-12-19).
//
// A shared tracker lists everybody by name, the user too: "Venue and budget: Ingrid." Nothing in the prompt said that
// Ingrid is the user, so in four recordings of one Team meeting the answers spoke of the user as a colleague ("Ingrid
// has the venue and budget", "that's Ingrid's line on the tracker, so she's the one holding that date"), and in a
// replay one handed the user's own question to "Ingrid". On a replay of all 48 recorded prompts of that meeting, twice
// each way: the user named 0 of 96 with the line, 6 of 96 without; the tracker named aloud 0 and 4.
//
// One line at the question, heard or typed, and only when the notes give the name an item:
//   - an owner form ("Owner Ingrid.", "Ingrid owns it", "assigned to Ingrid"), or the name alone after a colon
//     ("Venue and budget: Ingrid.")
//   - not a name in running text: "Ingrid from Acme wants a discount" may be another Ingrid
//   - not a heading ("# Monday meeting, my notes (Ingrid)"): nothing went wrong with those
//   - the notes only, never the résumé or what was said
//   - NATIVELY_USER_NAMED_IN_NOTES=0 turns it off
// Known limit: a namesake alone after a colon ("Contact: Ingrid." for a customer called Ingrid) would also count.
// On the opening turn the line changes what goes wrong, not only how often: without it 12 to 14 of 16 openings spoke
// of the user by name; with it none did, and about 10 of 16 added a next step of their own ("I'll get that payment
// scheduled"). That comes from the mode text asking for a next step and is a separate change.
//
// String work only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/UserNamedInNotes2026_12_19.test.mjs
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

process.env.NATIVELY_TEST_USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'user-named-in-notes-'));
const require = createRequire(import.meta.url);
const dist = (p) => path.join(process.cwd(), 'dist-electron/electron', p);
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { isReady: () => true, getPath: () => process.env.NATIVELY_TEST_USERDATA, getVersion: () => '0.0.0-test' }, safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: { getAllWindows: () => [] } },
};
const { userNamedInNotesNote, notesGiveTheNameAnItem } = await import(pathToFileURL(dist('context-intelligence/generation/prompt-composer.js')).href);

const SWITCH = 'NATIVELY_USER_NAMED_IN_NOTES';
afterEach(() => { delete process.env[SWITCH]; delete process.env.NATIVELY_KNOWN_USER_NAME; });

const TRACKER = '# Customer day, tracker\n- Venue and budget: Ingrid. Deposit of 4,500 paid.\n- Catering. Owner Pavel.\n- Speakers: Dalia owns it.';

describe('the line', () => {
  test('says which name is the user, with the first name the app has', () => {
    assert.equal(userNamedInNotesNote(TRACKER, 'Ingrid Solberg'), '\n("Ingrid" in the notes is the user, never someone else: what is Ingrid\'s there is the user\'s own.)');
  });
  test('gives no sentence to say: nothing in it is quoted but the name', () => {
    const quoted = userNamedInNotesNote(TRACKER, 'Ingrid Solberg').match(/"[^"]+"/g);
    assert.deepEqual(quoted, ['"Ingrid"']);
  });
  test('nothing with the switch off', () => {
    process.env[SWITCH] = '0';
    assert.equal(userNamedInNotesNote(TRACKER, 'Ingrid Solberg'), '');
  });
  test('nothing when the app has no usable name', () => {
    for (const name of [undefined, '', 'ingrid@example.com', 'user 42']) assert.equal(userNamedInNotesNote(TRACKER, name), '', String(name));
  });
  test('nothing when the app is told not to use the name it has', () => {
    process.env.NATIVELY_KNOWN_USER_NAME = '0';
    assert.equal(userNamedInNotesNote(TRACKER, 'Ingrid Solberg'), '');
  });
  test('nothing for a colleague\'s name: the line is only ever about the user', () => {
    assert.equal(userNamedInNotesNote('- Venue and budget: Pavel.', 'Ingrid Solberg'), '');
  });
});

describe('what counts as the notes giving the name an item', () => {
  const yes = ['- Venue and budget: Ingrid.', '- Catering. Owner Ingrid.', '- Speakers: Ingrid owns it.', '- IT cabling: assigned to Ingrid.', '- On call this week: Ingrid.',
    '- Budget: Ingrid, then Pavel signs.', 'Venue: Ingrid'];
  for (const notes of yes) test(`yes: ${notes}`, () => assert.equal(notesGiveTheNameAnItem('Ingrid', notes), true));
  const no = ['# Monday meeting, my notes (Ingrid)\n- Orders last week: 412.', '# Sprint notes, Ingrid (payments team)', '- Ingrid from Acme wants a discount.', '- Call Ingrid back about the quote.',
    '- Venue: Ingridsholm Hall.', '- Venue and budget: Pavel.', '<evidence source_name="x: Ingrid.">\n- Budget: 100.', '- Contact: Ingrid Berg at the venue.', ''];
  for (const notes of no) test(`no: ${notes.replace(/\n/g, ' / ')}`, () => assert.equal(notesGiveTheNameAnItem('Ingrid', notes), false));
  test('no name, or one that is not a plain first name', () => {
    assert.equal(notesGiveTheNameAnItem(undefined, TRACKER), false);
    assert.equal(notesGiveTheNameAnItem('ingrid', '- Venue: ingrid.'), false);
  });
});

describe('where it sits in the code', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
  test('it is the last thing at the question, for a heard and a typed question alike, and reads the notes only', () => {
    assert.ok(src.includes('conversation: input.conversationSummary }))}${userNamedInNotesNote(generalOwnSide.notes, input.userName)}`),'));
  });
  test('no platform branch', () => {
    const body = src.slice(src.indexOf('export function notesGiveTheNameAnItem'), src.indexOf('export function namedAddresseeNote'));
    assert.ok(body.length > 100 && !/process\.platform|darwin|win32/.test(body));
    assert.ok(!src.includes('\b'), 'a word boundary written as a control character');
  });
});
