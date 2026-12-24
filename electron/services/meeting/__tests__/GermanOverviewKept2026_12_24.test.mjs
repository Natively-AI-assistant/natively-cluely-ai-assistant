// The check that keeps invented facts out of the overview read every capital in
// the middle of a sentence as a name (found 2026-12-24). German gives all nouns
// one, so a faithful German overview was thrown away nearly every time, its
// title often with it, and the user got the stitched-together fallback. "12,5",
// the way most of Europe writes 12.5, was "new" even with the notes saying it.
//
// Pure string checks; no platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const { checkOverviewReply, checkSummaryReply } = require(path.join(REPO, 'dist-electron/electron/services/meeting/SummaryPolisher.js'));

const check = (overview, notes, title = '') => checkOverviewReply({ overview, title }, notes, { maxWords: 180 });
const NOTES = '- Vertrag mit Contoso um zwei Jahre verlängern, Preis bleibt bei 1.300 Euro im Monat\n- Rabatt 12,5 %\n- Lena schickt die Unterlagen bis Freitag';

test('a German overview that says what the notes say is kept, with its title', () => {
    const overview = 'Das Team hat die Verlängerung des Vertrags mit Contoso besprochen. Der Monatspreis bleibt bei 1.300 Euro, und der Kunde erhält einen Nachlass von 12,5 %. Lena übernimmt den Versand der Dokumente bis Freitag.';
    assert.deepEqual(check(overview, NOTES, 'Vertragsverlängerung mit Contoso'), { status: 'accepted', overview, title: 'Vertragsverlängerung mit Contoso' });
    assert.equal(checkSummaryReply({ summary: ['Der Vertrag wird um zwei Jahre verlängert.', 'Den Versand der Dokumente übernimmt Lena.'] }, NOTES).ok, true);
});

test('invented facts in German are still caught', () => {
    for (const [overview, invented] of [
        ['Der Vertrag wird um zwei Jahre verlängert, mit einem Rabatt von 15 %.', '15'],
        ['Der Vertrag wird um zwei Jahre verlängert, und die Unterlagen kommen am Montag.', 'Montag'],
        ['Der Vertrag wird um zwei Jahre verlängert, und die Daten ziehen zu HubSpot um.', 'HubSpot'],
    ]) {
        const r = check(overview, NOTES);
        assert.equal(r.status, 'rejected', overview);
        assert.match(r.error, new RegExp(`: ${invented}$`));
    }
});

test('elsewhere a capital still tells a name', () => {
    for (const overview of [
        'The team agreed with Globex to renew the contract.',
        'Det er aftalt med Globex, at kontrakten bliver forlænget, og der er en rabat til dem.', // Danish, "der" and "dem" too
        'Het contract met Globex wordt verlengd, en er is ook nog een korting.',
        'O contrato com a Globex foi renovado por um ano, com um desconto das equipas.',
    ]) assert.match(check(overview, '- renew the contract').error ?? '', /Globex/, overview);
});

test('a decimal comma is a decimal point', () => {
    for (const [notes, overview] of [
        ['- Remise de 12,5 % accordée', 'Une remise de 12,5 % est accordée au client.'],
        ['- Descuento del 12,5 %', 'El cliente recibe un descuento del 12,5 %.'],
        ['- 12.5% discount', 'De klant krijgt een korting van 12,5 %.'],
    ]) assert.equal(check(overview, notes).status, 'accepted', overview);
    assert.match(check('Une remise de 1,25 % est accordée.', '- Remise de 12,5 %').error, /1,25/, 'another number stays another number');
});
