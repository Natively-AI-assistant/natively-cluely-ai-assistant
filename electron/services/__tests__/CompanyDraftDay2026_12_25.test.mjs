// The prompt that describes a company from its meetings gave each meeting the UTC day: one at 16:30 in
// Los Angeles was dated the next day, one at 09:15 in Sydney the day before (2026-12-25). The exports
// had the same flaw: LocalDays2026_12_24.
//
// The zone is set through TZ, and each test first checks that it is in use. Run on macOS only so far.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { buildCompanyDraftContext } = require(path.join(REPO, 'dist-electron/electron/services/organise/companyDescription.js'));

const zoneBefore = process.env.TZ;
after(() => { if (zoneBefore === undefined) delete process.env.TZ; else process.env.TZ = zoneBefore; });

const context = (date) => buildCompanyDraftContext({ name: 'Acme', domain: 'acme.com' }, [{ title: 'Weekly sync', date, detailedSummary: { overview: 'Acme builds launch software.' } }]);

for (const [zone, evening, morningAfter] of [
    // Local time of the two meetings: 23 December 16:30, 24 December 09:15.
    ['America/Los_Angeles', '2026-12-24T00:30:00.000Z', '2026-12-24T17:15:00.000Z'],
    ['Australia/Sydney', '2026-12-23T05:30:00.000Z', '2026-12-23T22:15:00.000Z'],
]) {
    test(`${zone}: the prompt names the day the meeting was held on`, () => {
        process.env.TZ = zone;
        assert.deepEqual([new Date(evening).getDate(), new Date(evening).getHours(), new Date(morningAfter).getDate()], [23, 16, 24], 'the zone is in use');
        assert.match(context(evening), /Meeting "Weekly sync" \(2026-12-23\):/);
        assert.match(context(morningAfter), /Meeting "Weekly sync" \(2026-12-24\):/);
    });
}

test('a meeting without a readable date still counts', () => {
    assert.match(context(''), /Meeting "Weekly sync" \(\):\nOverview: Acme builds launch software\./);
});
