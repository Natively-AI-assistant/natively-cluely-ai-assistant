// logs/telemetry.jsonl grew by about 15 lines per answer and was never cut (554,813 lines in one
// checkout). A full log becomes the one older copy, like natively_debug.log (2026-12-25).
//
// The real service in a temp folder. The held file is simulated, so the same assertions hold on macOS
// and Windows. No platform branches.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { TelemetryService } = require(path.join(REPO, 'dist-electron/electron/services/telemetry/TelemetryService.js'));

const MB = 1024 * 1024;
let userDataPath;
let log;
let older;
let svc;

beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-telemetry-'));
    log = path.join(userDataPath, 'logs', 'telemetry.jsonl');
    older = `${log}.1`;
    fs.mkdirSync(path.dirname(log));
    svc = new TelemetryService({ userDataPath });
});
afterEach(() => {
    mock.restoreAll();
    fs.rmSync(userDataPath, { recursive: true, force: true });
});

/** Whole lines of an earlier session, `bytes` in all or a little more. */
function fill(session, bytes) {
    const line = `${JSON.stringify({ name: 'meeting_start', session, properties: {} })}\n`;
    fs.writeFileSync(log, line.repeat(Math.ceil(bytes / line.length)));
}
const event = (sessionId) => svc.track({ name: 'app_start', sessionId, properties: { platform: 'x', release: '1' } });
/** Which sessions a file holds. Every line has to be whole. */
const sessions = (file) => [...new Set(fs.readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => { const r = JSON.parse(l); return r.session ?? r.sessionId; }))];

test('a full log becomes the older copy, whole lines only, and there is never more than one', () => {
    fill('first', 10 * MB);
    event('second');
    event('second');
    assert.deepEqual([sessions(log), sessions(older)], [['second'], ['first']]);
    fill('second', 10 * MB);
    event('third');
    assert.deepEqual([sessions(log), sessions(older)], [['third'], ['second']]);
    assert.deepEqual(fs.readdirSync(path.dirname(log)).sort(), ['telemetry.jsonl', 'telemetry.jsonl.1']);
});

test('a log that is not full is only added to', () => {
    fill('first', 9 * MB);
    event('first');
    assert.deepEqual(sessions(log), ['first']);
    assert.equal(fs.existsSync(older), false);
});

test('a full log held by another program is written on, and becomes the older copy later', () => {
    fill('first', 10 * MB);
    const held = mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('held'), { code: 'EPERM' }); });
    event('second');
    assert.deepEqual(sessions(log), ['first', 'second'], 'no event is lost');
    held.mock.restore();
    event('third');
    assert.deepEqual([sessions(log), sessions(older)], [['third'], ['first', 'second']]);
});
