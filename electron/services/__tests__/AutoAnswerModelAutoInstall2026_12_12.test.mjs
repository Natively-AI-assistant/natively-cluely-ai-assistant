/**
 * The Auto Answer model installs in the background for entitled users,
 * between meetings, never after a Remove (2026-12-12). Auto Answer decides
 * first now, so the decider's time is answer time: on-device ~0.06 s, the
 * cloud judge ~0.85 s, and on 3.3.1 29 of 58 active licences never clicked
 * Download. No platform branch: the installer chooses the platform's graph
 * and says 'unsupported' where there is none; both are injected here.
 */
import { test, describe } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const { AutoAnswerModelAutoInstall, autoInstallSwitchedOff, autoInstallForcedOn, removedByUserNow, backgroundDownloadEligibility, AUTO_INSTALL_MAX_ATTEMPTS, AUTO_INSTALL_RETRY_DELAYS_MS } = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/autoAnswerModelAutoInstall.js')).href);

const settle = () => new Promise((r) => setImmediate(r));

function rig(over = {}) {
    const calls = [];
    const logs = [];
    const retries = [];
    const world = { dev: false, eligibility: 'ok', meeting: false, removed: false, state: { state: 'available' }, ...over };
    let finish = null;
    const deps = {
        env: world.env || {},
        devBuild: () => world.dev,
        eligibility: () => world.eligibility,
        meetingActive: () => world.meeting,
        removedByUser: () => world.removed,
        status: () => world.state,
        install: (signal) => {
            calls.push(signal);
            return new Promise((resolve) => {
                finish = resolve;
                signal.addEventListener('abort', () => resolve({ state: 'error', retryable: true }), { once: true });
            });
        },
        retryLater: (reason, delayMs) => retries.push({ reason, delayMs }),
        log: (l) => logs.push(l),
    };
    const ai = new AutoAnswerModelAutoInstall(deps, world.maxAttempts ?? 2, world.maxCancels ?? 2);
    return { ai, deps, calls, logs, retries, world, done: (s) => finish(s) };
}

describe('when it starts', () => {
    test('model available, no meeting: it starts once, Auto Answer on or not (first launch, Evin 2026-12-13)', async () => {
        const r = rig();
        assert.equal(r.ai.maybeStart('launch'), true);
        assert.equal(r.ai.maybeStart('meeting_ended'), false, 'one run at a time');
        assert.equal(r.calls.length, 1);
        r.done({ state: 'installed' });
        await settle(); await settle();
        assert.equal(r.ai.running, false);
        r.world.state = { state: 'installed' };
        assert.equal(r.ai.maybeStart('launch'), false, 'installed: nothing to do');
    });

    for (const [name, over, why] of [
        ['during a meeting', { meeting: true }, 'meeting_active'],
        ['in a development run', { dev: true }, 'dev_build'],
        ['after the user removed it', { removed: true }, 'removed_by_user'],
        ['when not entitled (trial, no key)', { state: { state: 'not_entitled' } }, 'state_not_entitled'],
        ['on a machine with no graph', { state: { state: 'unsupported' } }, 'state_unsupported'],
        ['after a final error', { state: { state: 'error', retryable: false } }, 'state_error'],
        ['when switched off', { env: { NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL: 'off' } }, 'switched_off'],
    ]) {
        test(`never ${name}`, () => {
            const r = rig(over);
            assert.equal(r.ai.blockedBy(), why);
            assert.equal(r.ai.maybeStart('launch'), false);
            assert.equal(r.calls.length, 0);
        });
    }

    test('a retryable error is tried again', () => {
        const r = rig({ state: { state: 'error', retryable: true } });
        assert.equal(r.ai.maybeStart('meeting_ended'), true);
    });

    test('a dependency that throws reads as "do not start"', () => {
        const ai = new AutoAnswerModelAutoInstall({
            env: {}, eligibility: () => 'ok', meetingActive: () => { throw new Error('x'); },
            removedByUser: () => false, status: () => ({ state: 'available' }), install: () => Promise.resolve({ state: 'installed' }), log: () => {},
        });
        assert.equal(ai.blockedBy(), 'meeting_active');
        const ai2 = new AutoAnswerModelAutoInstall({
            env: {}, eligibility: () => 'ok', meetingActive: () => false,
            removedByUser: () => { throw new Error('store'); }, status: () => ({ state: 'available' }), install: () => Promise.resolve({ state: 'installed' }), log: () => {},
        });
        assert.equal(ai2.blockedBy(), 'removed_by_user');
    });

    test('a development run starts it only when switched on', () => {
        const r = rig({ dev: true, env: { NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL: 'on' } });
        assert.equal(r.ai.blockedBy(), null);
        assert.equal(autoInstallForcedOn({ NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL: ' ON ' }), true);
        assert.equal(autoInstallForcedOn({}), false);
        assert.equal(rig({ dev: true, env: { NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL: 'off' } }).ai.blockedBy(), 'switched_off');
    });

    test('the switch: only "off" turns it off', () => {
        assert.equal(autoInstallSwitchedOff({}), false);
        assert.equal(autoInstallSwitchedOff({ NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL: 'on' }), false);
        assert.equal(autoInstallSwitchedOff({ NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL: ' OFF ' }), true);
    });
});

describe('meetings and the user', () => {
    test('a meeting cancels the download, and it is not counted as a failure', async () => {
        const r = rig({ maxCancels: 3 });
        r.ai.maybeStart('launch');
        r.ai.onMeetingStart();
        assert.equal(r.calls[0].aborted, true);
        await settle(); await settle();
        assert.equal(r.ai.running, false);
        assert.equal(r.ai.maybeStart('meeting_ended'), true, 'starts again after the meeting');
        r.done({ state: 'error', retryable: true });
        await settle(); await settle();
        assert.equal(r.ai.maybeStart('meeting_ended'), true, 'one real failure: still trying');
    });

    test('after two meeting cancels it waits for the next launch (no 151 MB pulled over and over)', async () => {
        const r = rig();
        for (let i = 0; i < 2; i++) {
            assert.equal(r.ai.maybeStart('meeting_ended'), true);
            r.ai.onMeetingStart();
            await settle(); await settle();
        }
        assert.equal(r.ai.blockedBy(), 'cancelled_too_often');
        assert.equal(r.calls.length, 2);
    });

    test('Remove is not counted as a meeting cancel', async () => {
        const r = rig();
        r.ai.maybeStart('launch');
        r.ai.cancel();
        await settle(); await settle();
        r.ai.maybeStart('launch');
        r.ai.cancel();
        await settle(); await settle();
        assert.equal(r.ai.blockedBy(), null);
    });

    test('two real failures and it stops trying this run', async () => {
        const r = rig();
        for (let i = 0; i < 2; i++) {
            assert.equal(r.ai.maybeStart('launch'), true);
            r.done({ state: 'error', retryable: true });
            await settle(); await settle();
        }
        assert.equal(r.ai.blockedBy(), 'gave_up');
    });

    test('a Settings download in the middle makes it the user\'s: a meeting no longer cancels it', () => {
        const r = rig();
        r.ai.maybeStart('launch');
        r.ai.userTookOver();
        r.ai.onMeetingStart();
        assert.equal(r.calls[0].aborted, false);
    });

    test('Remove stops a background download', () => {
        const r = rig();
        r.ai.maybeStart('launch');
        r.ai.cancel();
        assert.equal(r.calls[0].aborted, true);
    });
});

describe('main wiring', () => {
    const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    const ipc = fs.readFileSync(path.join(root, 'electron/ipcHandlers.ts'), 'utf8');

    test('quiet moments start it; a meeting start cancels it', () => {
        assert.match(main, /this\.scheduleAutoAnswerModelInstall\('launch', 15_000\)/);
        assert.match(main, /devBuild: \(\) => !app\.isPackaged/);
        assert.doesNotMatch(main, /autoAnswerActive: \(\) => this\.isAutoAnswerActive\(\)/, 'Auto Answer need not be on');
        // ca37fedfe (12-17) put the shared Cohere copy's notice between these lines; the order is what matters.
        assert.match(main, /this\.isMeetingActive = false;[\s\S]{0,300}this\._meetingGeneration\+\+;\s*this\._isDraining = true;[\s\S]{0,120}this\.scheduleAutoAnswerModelInstall\('meeting_ended', 30_000\)/);
        assert.match(main, /this\.isMeetingActive = true;[\s\S]{0,400}this\._modelAutoInstall\?\.onMeetingStart\(\)/);
        assert.match(main, /else this\.scheduleAutoAnswerModelInstall\('auto_answer_enabled', 5_000\)/);
    });

    test('it reads the remembered Remove and the real installer, and installs through the shared path', () => {
        assert.match(main, /removedByUser: \(\) => \{[\s\S]{0,400}flag: settings\.get\('autoAnswerModelRemovedByUser'\)/);
        assert.match(main, /status: \(\) => this\.deciderInstaller\(\)\.status\(\)/);
        assert.match(main, /install: \(signal\) => this\.installAutoAnswerModel\(signal\)/);
        assert.match(main, /const result = await this\.deciderInstaller\(\)\.install\(send, signal\);\s*if \(result\.state === 'installed'\) \{\s*this\.deciderSavings\(\)\.markInstalled\(\);\s*this\.resetAutoAnswerDecider\(\);/);
    });

    test('Settings Download and Remove tell it', () => {
        assert.match(ipc, /'auto-answer-model:install', async \(\) => \{\s*appState\.noteAutoAnswerModelRequested\(\);\s*await appState\.installAutoAnswerModel\(\);/);
        assert.match(ipc, /'auto-answer-model:remove', async \(\) => \{[\s\S]{0,140}appState\.noteAutoAnswerModelRemoved\(\);/);
        assert.match(main, /noteAutoAnswerModelRequested\(\): void \{\s*try \{ SettingsManager\.getInstance\(\)\.set\('autoAnswerModelRemovedByUser', false\)/);
        assert.match(main, /noteAutoAnswerModelRemoved\(\): void \{\s*try \{ SettingsManager\.getInstance\(\)\.set\('autoAnswerModelRemovedByUser', true\)/);
    });
});

describe('a Remove made before the app recorded removals', () => {
  test('the saved flag decides once it exists', () => {
    assert.deepEqual(removedByUserNow({ flag: true, installed: false, removedAfterUse: false }), { removed: true, seed: false });
    assert.deepEqual(removedByUserNow({ flag: false, installed: false, removedAfterUse: true }), { removed: false, seed: false }, 'a later Download wins over old ledger days');
  });
  test('no flag, model gone, but it decided moments here: removed, and the answer is saved', () => {
    assert.deepEqual(removedByUserNow({ flag: undefined, installed: false, removedAfterUse: true }), { removed: true, seed: true });
  });
  test('no flag and never used here: not removed (a new user gets the install)', () => {
    assert.deepEqual(removedByUserNow({ flag: undefined, installed: false, removedAfterUse: false }), { removed: false, seed: false });
  });
  test('no flag but installed: not removed', () => {
    assert.deepEqual(removedByUserNow({ flag: undefined, installed: true, removedAfterUse: true }), { removed: false, seed: false });
  });
  test('the ledger: removed after use only when Remove cleared the install date and the model decided moments', async () => {
    const { DeciderSavingsLedger } = await import(pathToFileURL(path.join(root, 'dist-electron/premium/electron/autoAnswer/decider/deciderSavings.js')).href);
    const l = new DeciderSavingsLedger({ file: null });
    l.recordJudgeCall(1000);
    assert.equal(l.wasRemovedAfterUse(), false, 'never installed');
    l.markInstalled();
    l.recordLocalDecision();
    assert.equal(l.wasRemovedAfterUse(), false, 'installed (or outdated after an app update): install date kept');
    l.markRemoved();
    assert.equal(l.wasRemovedAfterUse(), true, 'Remove clears installedAt but keeps the days');
    const fresh = new DeciderSavingsLedger({ file: null });
    fresh.markInstalled(); fresh.markRemoved();
    assert.equal(fresh.wasRemovedAfterUse(), false, 'removed before it ever decided a moment: no evidence');
  });
  test('main.ts reads the ledger and saves the answer', () => {
    const src = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    const at = src.indexOf('removedByUser: () => {');
    assert.ok(at > 0, 'removedByUser is a function block');
    const block = src.slice(at, at + 900);
    assert.match(block, /wasRemovedAfterUse\?\.\(\)/);
    assert.match(block, /removedByUserNow\(/);
    assert.match(block, /if \(r\.seed\)[\s\S]{0,80}set\('autoAnswerModelRemovedByUser', true\)/);
  });
});

describe('trial users get the model too (Evin 2026-12-13)', () => {
  test('main.ts hands the installer the trial token, after an API key and a Pro licence', () => {
    const src = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    const at = src.indexOf('public deciderInstaller(): AutoAnswerModelInstaller {');
    assert.ok(at > 0);
    const block = src.slice(at, at + 2600);
    const key = block.indexOf("return { kind: 'api_key'");
    const pro = block.indexOf("return { kind: 'pro'");
    const trial = block.indexOf("return { kind: 'trial', key: token.trim() }");
    assert.ok(key > 0 && pro > key && trial > pro, 'order: API key, then Pro licence, then trial');
    assert.match(block, /getNativelyApiKey\(\) === TRIAL_SENTINEL_KEY[\s\S]{0,80}getTrialToken\(\)/);
  });

  test('any install comes last: install id now, signed install token at download time (Evin 2026-12-13)', () => {
    const src = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    const at = src.indexOf('public deciderInstaller(): AutoAnswerModelInstaller {');
    const block = src.slice(at, at + 3600);
    const trial = block.indexOf("return { kind: 'trial', key: token.trim() }");
    const install = block.indexOf("kind: 'install',");
    assert.ok(trial > 0 && install > trial, 'install after trial');
    assert.match(block, /getOrCreateInstallId\(\)[\s\S]{0,200}kind: 'install',\s*installId,\s*token: \(\) => require\('\.\/services\/FunnelTelemetry'\)\.funnelTelemetry\.installToken\(installId\)/);
  });
});


describe('who gets the background download (Evin 2026-12-13, second rule)', () => {
    test('paid, or a free sharer; never during a trial', () => {
        const e = (paid, trialActive, sharing) => backgroundDownloadEligibility({ paid, trialActive, sharing });
        assert.equal(e(true, false, false), 'ok', 'a licence or an accepted Natively key');
        assert.equal(e(true, true, false), 'ok', 'paid during a trial: paid wins');
        assert.equal(e(false, true, false), 'in_trial');
        assert.equal(e(false, true, true), 'in_trial', 'sharing during a trial still waits for the trial to end');
        assert.equal(e(false, false, true), 'ok', 'a free user who shares');
        assert.equal(e(false, false, false), 'not_entitled', 'free, not sharing: no model');
    });

    test('the installer starts only when eligible; missing or throwing means not entitled', async () => {
        for (const [eligibility, blocked] of [['in_trial', 'in_trial'], ['not_entitled', 'not_entitled'], ['ok', null]]) {
            const r = rig({ eligibility });
            assert.equal(r.ai.blockedBy(), blocked, eligibility);
        }
        const r = rig();
        r.deps.eligibility = () => { throw new Error('no licence store'); };
        assert.equal(r.ai.blockedBy(), 'not_entitled');
        delete r.deps.eligibility;
        assert.equal(r.ai.blockedBy(), 'not_entitled');
    });

    test('main wires it: licence or accepted key, trial clock, sharing; triggers after sharing, a key, a purchase', () => {
        const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
        assert.match(main, /eligibility: \(\) => this\.autoAnswerModelEligibility\(\),/);
        const at = main.indexOf('private autoAnswerModelEligibility()');
        const body = main.slice(at, main.indexOf('\n  }\n', at));
        assert.match(body, /paid = isLicencePremium\(\);\s*trialActive = !trialTimeIsUp\(\);/);
        assert.match(body, /if \(!paid\) paid = this\.acceptedNativelyKeyPresent\(\);/);
        assert.match(body, /sharing = this\.getAutoAnswerAccess\(\)\.uploads === true;/);
        assert.match(main, /if \(granted\) this\.scheduleAutoAnswerModelInstall\('sharing_on', 5_000\);/);
        assert.match(main, /this\.scheduleAutoAnswerModelInstall\('key_accepted', 5_000\);/);
        assert.match(main, /if \(kind === 'paid'\) this\.scheduleAutoAnswerModelInstall\('purchase', 5_000\);/);
    });

    test('the trial credential only while the trial runs, so an ended trial falls through to the install token', () => {
        const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
        assert.match(main, /if \(cm\.getNativelyApiKey\(\) === TRIAL_SENTINEL_KEY && !trialTimeIsUp\(\)\) \{/);
    });
});


test('the installer sends a key or licence only while it counts as paid, else the install token (review 2026-12-14)', () => {
    const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    assert.match(main, /key !== TRIAL_SENTINEL_KEY && this\.acceptedNativelyKeyPresent\(\)\) return \{ kind: 'api_key'/, 'a refused key falls through');
    assert.match(main, /const lic = isLicencePremium\(\) \? LicenseManager\.getInstance\(\)\.getProLicenceForDownload\?\.\(\) : null;/, 'a lapsed licence falls through');
});


describe('a failed or interrupted download tries again by itself (Evin 2026-12-18)', () => {
    test('defaults: six tries per run, waits of 1, 5, 15, 30 and 60 minutes', () => {
        assert.equal(AUTO_INSTALL_MAX_ATTEMPTS, 6);
        assert.deepEqual(AUTO_INSTALL_RETRY_DELAYS_MS, [60_000, 300_000, 900_000, 1_800_000, 3_600_000]);
    });

    test('each retryable failure schedules the next try, with a longer wait, until the run gives up', async () => {
        const r = rig({ maxAttempts: 6 });
        for (let i = 0; i < 6; i++) {
            assert.equal(r.ai.maybeStart(i === 0 ? 'launch' : `retry_${i}`), true, `try ${i + 1}`);
            r.done({ state: 'error', retryable: true });
            await settle(); await settle();
        }
        assert.deepEqual(r.retries.map((x) => x.delayMs), [60_000, 300_000, 900_000, 1_800_000, 3_600_000], 'five retries, none after the last');
        assert.deepEqual(r.retries.map((x) => x.reason), ['retry_1', 'retry_2', 'retry_3', 'retry_4', 'retry_5']);
        assert.equal(r.ai.blockedBy(), 'gave_up');
    });

    test('an interruption that throws (network gone) is retried too', async () => {
        const r = rig();
        r.deps.install = () => Promise.reject(new Error('socket hang up'));
        assert.equal(r.ai.maybeStart('launch'), true);
        await settle(); await settle();
        assert.deepEqual(r.retries.map((x) => x.delayMs), [60_000]);
    });

    test('no retry after success, a final error, a meeting cancel or a Remove', async () => {
        const ok = rig();
        ok.ai.maybeStart('launch'); ok.done({ state: 'installed' }); await settle(); await settle();
        const final = rig();
        final.ai.maybeStart('launch'); final.done({ state: 'error', retryable: false }); await settle(); await settle();
        const meeting = rig();
        meeting.ai.maybeStart('launch'); meeting.ai.onMeetingStart(); await settle(); await settle();
        const removed = rig();
        removed.ai.maybeStart('launch'); removed.ai.cancel(); await settle(); await settle();
        for (const r of [ok, final, meeting, removed]) assert.deepEqual(r.retries, []);
    });

    test('a retry that fires during a meeting waits: maybeStart re-checks, and the meeting end starts it', async () => {
        const r = rig();
        r.ai.maybeStart('launch'); r.done({ state: 'error', retryable: true }); await settle(); await settle();
        r.world.state = { state: 'error', retryable: true };
        r.world.meeting = true;
        assert.equal(r.ai.maybeStart(r.retries[0].reason), false);
        r.world.meeting = false;
        assert.equal(r.ai.maybeStart('meeting_ended'), true);
    });

    test('main wires the retry to the same quiet-moment timer', () => {
        const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
        assert.match(main, /retryLater: \(reason, delayMs\) => this\.scheduleAutoAnswerModelInstall\(reason, delayMs\),/);
    });
});

describe('an app update replaces the model (Evin 2026-12-18)', () => {
    test('a trial user with an earlier version gets the new one; a free non-sharer with one does not (cannot use it)', () => {
        const e = (o) => backgroundDownloadEligibility({ paid: false, trialActive: false, sharing: false, ...o });
        assert.equal(e({ trialActive: true, hadModel: true }), 'ok');
        assert.equal(e({ hadModel: true }), 'not_entitled', 'what free users get is unchanged');
        assert.equal(e({ hadModel: true, sharing: true }), 'ok');
        assert.equal(e({ trialActive: true }), 'in_trial', 'no earlier model: the trial rule stands');
        assert.equal(e({}), 'not_entitled');
    });

    test('main: the older download decides meanwhile, counts as had-model, and goes after the new one installs', () => {
        const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
        assert.match(main, /installedModelDir: \(\) => this\.deciderInstaller\(\)\.usableDir\?\.\(\) \?\? this\.deciderInstaller\(\)\.installedDir\(\),/);
        assert.match(main, /hadModel = inst\.hadEarlierModel \? inst\.hadEarlierModel\(\) : inst\.previousDir\?\.\(\) != null;[\s\S]{0,80}return backgroundDownloadEligibility\(\{ paid, trialActive, sharing, hadModel \}\);/);
        assert.match(main, /this\.resetAutoAnswerDecider\(\);[\s\S]{0,260}setTimeout\(\(\) => \{ try \{ this\.deciderInstaller\(\)\.pruneStale\?\.\(\); \} catch \{ \/\* next launch \*\/ \} \}, 5_000\);/);
        assert.match(main, /this\.scheduleAutoAnswerModelInstall\('launch', 15_000\);[\s\S]{0,200}this\.deciderInstaller\(\)\.pruneStale\?\.\(\)/);
        const ipc = fs.readFileSync(path.join(root, 'electron/ipcHandlers.ts'), 'utf8');
        assert.match(ipc, /const left = \(\) => installer\.usableDir\?\.\(\) \?\? installer\.installedDir\(\);/, 'Remove also removes an older copy');
    });

    test('the build without premium keeps the old interface (new methods optional)', () => {
        const src = fs.readFileSync(path.join(root, 'electron/premium/autoAnswer.ts'), 'utf8');
        assert.match(src, /previousDir\?\(\): string \| null;/);
        assert.match(src, /usableDir\?\(\): string \| null;/);
        assert.match(src, /pruneStale\?\(\): void;/);
        assert.match(src, /hadEarlierModel\?\(\): boolean;/);
        assert.match(src, /linkBudgetLeft\?\(\): boolean;/);
    });
});

describe('what is not retried (2026-12-18 review)', () => {
    test('the daily cap: no failed try and no timer; blocked until retryAt, then a quiet moment tries once more', async () => {
        let now = 1_000_000;
        const r = rig({ maxAttempts: 2 });
        r.deps.now = () => now;
        for (let i = 0; i < 3; i++) {
            if (i > 0) {
                assert.equal(r.ai.blockedBy(), 'daily_cap', 'waits for Retry-After');
                assert.equal(r.ai.maybeStart('meeting_ended'), false);
                now = r.world.state.retryAt; // the hour has passed (the app was left open overnight)
            }
            assert.equal(r.ai.maybeStart(i === 0 ? 'launch' : 'meeting_ended'), true, `quiet moment ${i + 1}`);
            const capped = { state: 'error', retryable: true, retryAt: now + 3_600_000 };
            r.done(capped);
            await settle(); await settle();
            r.world.state = capped;
        }
        assert.deepEqual(r.retries, [], 'no timer');
        assert.equal(r.ai.blockedBy(), 'daily_cap', 'not gave_up: three caps with maxAttempts 2 are no failed tries');
        assert.ok(r.logs.some((l) => /daily download limit/.test(l)));
    });

    test('a final error (a full disk, a locked folder) gets no timer, and the run stops there', async () => {
        const r = rig({ maxAttempts: 6 });
        r.ai.maybeStart('launch'); r.done({ state: 'error', retryable: false }); await settle(); await settle();
        assert.deepEqual(r.retries, []);
        r.world.state = { state: 'error', retryable: false };
        assert.equal(r.ai.blockedBy(), 'state_error');
    });

    test('no start once the background share of the day\'s link lists is used; a missing or throwing check allows it', () => {
        const r = rig();
        r.deps.linkBudgetLeft = () => false;
        assert.equal(r.ai.blockedBy(), 'link_budget_used');
        assert.equal(r.ai.maybeStart('retry_3'), false);
        r.world.state = { state: 'error', retryable: true };
        assert.equal(r.ai.blockedBy(), 'link_budget_used', 'also for a retry after an error');
        r.deps.linkBudgetLeft = () => { throw new Error('x'); };
        assert.equal(r.ai.blockedBy(), null);
        delete r.deps.linkBudgetLeft;
        assert.equal(r.ai.blockedBy(), null);
    });

    test('main wires the link budget and the clock', () => {
        const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
        assert.match(main, /linkBudgetLeft: \(\) => this\.deciderInstaller\(\)\.linkBudgetLeft\?\.\(\) !== false,/);
        assert.match(main, /now: \(\) => Date\.now\(\),/);
    });
});
