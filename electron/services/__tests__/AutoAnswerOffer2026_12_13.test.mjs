// The Auto Answer offer card after a purchase or the own-keys choice (Evin 2026-12-13).
// electron/services/autoAnswerOffer.ts and its wiring in main.ts / ipcHandlers.ts.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { offerForEvent, offerState, acceptPlan, keyFingerprint, acceptedKeyCounts } = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/autoAnswerOffer.js')).href);
const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
const ipc = fs.readFileSync(path.join(root, 'electron/ipcHandlers.ts'), 'utf8');

const PRO = { allowed: true, basis: 'pro', uploads: false };
const PRO_SHARING = { allowed: true, basis: 'pro', uploads: true };
const NONE = { allowed: false, basis: 'none', uploads: false };
const SHARING = { allowed: true, basis: 'sharing', uploads: true };
const st = (over) => offerState({ pending: null, available: true, autoAnswerEnabled: false, access: NONE, ...over });
const method = (sig) => { const at = main.indexOf(sig); assert.ok(at > 0, sig); return main.slice(at, main.indexOf('\n  }\n', at)); };

describe('which card', () => {
  test('a key or licence queues the paid card; own keys queue the free card', () => {
    assert.equal(offerForEvent('natively_key_activated'), 'paid');
    assert.equal(offerForEvent('pro_licence_activated'), 'paid');
    assert.equal(offerForEvent('own_keys_chosen'), 'free');
  });

  test('paid: shown with Auto Answer off, and with it already on (the trial switched it on) while not sharing', () => {
    assert.deepEqual(st({ pending: 'paid', access: PRO }), { show: 'paid', moot: false });
    assert.deepEqual(st({ pending: 'paid', access: PRO, autoAnswerEnabled: true }), { show: 'paid', moot: false });
  });

  test('paid, already sharing but off: shown, to switch it on (the card shows no share box then)', () => {
    assert.deepEqual(st({ pending: 'paid', access: PRO_SHARING }), { show: 'paid', moot: false });
  });

  test('paid: moot once on and sharing; waits while paid access is not confirmed yet', () => {
    assert.deepEqual(st({ pending: 'paid', access: PRO_SHARING, autoAnswerEnabled: true }), { show: null, moot: true });
    assert.deepEqual(st({ pending: 'paid', access: NONE }), { show: null, moot: false }, 'never the sharing card for a buyer');
  });

  test('free: shown until Auto Answer is allowed, then moot', () => {
    assert.deepEqual(st({ pending: 'free', access: NONE }), { show: 'free', moot: false });
    assert.deepEqual(st({ pending: 'free', access: SHARING }), { show: null, moot: true });
    assert.deepEqual(st({ pending: 'free', access: PRO }), { show: null, moot: true });
  });

  test('nothing pending, junk, or no Auto Answer in this build: no card', () => {
    assert.deepEqual(st({ pending: null, access: PRO }), { show: null, moot: false });
    assert.deepEqual(st({ pending: 'other' }), { show: null, moot: true });
    assert.deepEqual(st({ pending: 'free', available: false }), { show: null, moot: false });
  });
});

describe('consent: only the main button of the card the user saw; paid only with the box ticked', () => {
  test('the main button', () => {
    assert.deepEqual(acceptPlan('paid', 'paid', true), { ok: true, recordConsent: true, turnOn: true });
    assert.deepEqual(acceptPlan('paid', 'paid', false), { ok: true, recordConsent: false, turnOn: true });
    assert.deepEqual(acceptPlan('paid', 'paid', 'yes'), { ok: true, recordConsent: false, turnOn: true }, 'only a real true counts');
    assert.deepEqual(acceptPlan('free', 'free', false), { ok: true, recordConsent: true, turnOn: true }, 'the free button IS share and turn on');
  });

  test('the card changed under the click, or none is waiting: nothing recorded', () => {
    assert.deepEqual(acceptPlan('paid', 'free', false), { ok: false, error: 'offer_changed' }, 'an unticked paid card never becomes consent');
    assert.deepEqual(acceptPlan('free', 'paid', true), { ok: false, error: 'offer_changed' });
    assert.deepEqual(acceptPlan('paid', null, true), { ok: false, error: 'no_offer' });
    assert.deepEqual(acceptPlan(undefined, 'free', true), { ok: false, error: 'offer_changed' });
  });

  test('close, not now and never record nothing and switch nothing on', () => {
    for (const sig of ['public closeAutoAnswerOffer(never: boolean): void {', 'private clearAutoAnswerOffer(): void {', 'public getAutoAnswerOffer()']) {
      assert.doesNotMatch(method(sig), /setAutoAnswerTrainingConsent|setAutoAnswerEnabled/, sig);
    }
    const note = method('public noteAutoAnswerOffer(');
    assert.doesNotMatch(note, /setAutoAnswerTrainingConsent|setAutoAnswerEnabled\(true/, 'queuing a card never agrees or switches on');
    assert.match(method('public closeAutoAnswerOffer(never: boolean): void {'), /if \(never\) this\.clearAutoAnswerOffer\(\);/);
  });

  test('accept records consent only as acceptPlan says, before switching on', () => {
    const body = method('public acceptAutoAnswerOffer(shown: unknown, share: unknown)');
    assert.match(body, /const plan = acceptPlan\(shown, this\.getAutoAnswerOffer\(\), share\);\s*if \(!plan\.ok\) return \{ success: false, error: plan\.error \};\s*if \(plan\.recordConsent && !this\.setAutoAnswerTrainingConsent\(true\)\)/);
    assert.equal([...body.matchAll(/setAutoAnswerTrainingConsent\(/g)].length, 1);
  });

  test('IPC passes the shown card and only a real true for share and never', () => {
    assert.match(ipc, /'auto-answer:offer-accept', async \(_, shown: unknown, share: unknown\) => appState\.acceptAutoAnswerOffer\(shown, share === true\)\)/);
    assert.match(ipc, /'auto-answer:offer-close', async \(_, never: unknown\) => \{ appState\.closeAutoAnswerOffer\(never === true\);/);
  });
});

describe('any accepted Natively API key counts as paid for Auto Answer', () => {
  test('the fingerprint counts only while that key is still saved', () => {
    const fp = keyFingerprint('natively_sk_abc');
    assert.equal(fp.length, 24);
    assert.ok(!fp.includes('abc'));
    assert.equal(acceptedKeyCounts(fp, ['natively_sk_abc', undefined]), true);
    assert.equal(acceptedKeyCounts(fp, [undefined, 'natively_sk_abc']), true, 'held as the pack key');
    assert.equal(acceptedKeyCounts(fp, ['natively_sk_other']), false, 'replaced');
    assert.equal(acceptedKeyCounts(fp, [undefined, '']), false, 'removed');
    assert.equal(acceptedKeyCounts(null, ['natively_sk_abc']), false);
    assert.equal(acceptedKeyCounts('x', ['natively_sk_abc']), false);
  });

  test('remembered only for a key the server accepted, not the trial sentinel; read by the access check', () => {
    assert.match(ipc, /if \(apiKey && !keyRejection && apiKey !== TRIAL_SENTINEL_KEY\) \{[\s\S]{0,80}try \{\s*if \(keyAuthenticated\) appState\.rememberAcceptedNativelyKey\?\.\(apiKey\);\s*appState\.noteAutoAnswerOffer\?\.\('natively_key_activated'\);\s*\} catch/, 'never a blocker for the save');
    assert.match(ipc, /keyAuthenticated = !!result\.success \|\| \(!result\.keyRejected && \/does not include Natively Pro\/i\.test\(result\.error \|\| ''\)\);/, 'a network or 5xx verdict never counts');
    assert.match(method('public getAutoAnswerAccess(): AutoAnswerAccess {'), /if \(!proOrTrial\) proOrTrial = this\.acceptedNativelyKeyPresent\(\);/);
  });
});

describe('triggers', () => {
  test('a Pro licence, own keys', () => {
    assert.match(ipc, /settleExpiredTrial\('licence activated'\);[\s\S]{0,200}if \(isPremiumNow\) \{ try \{ appState\.noteAutoAnswerOffer\?\.\('pro_licence_activated'\); \} catch/);
    assert.match(ipc, /win\.webContents\.send\('trial-ended', \{ choice: 'byok' \}\);[\s\S]{0,300}try \{ appState\.noteAutoAnswerOffer\?\.\('own_keys_chosen'\); \} catch/);
  });
});

describe('the key check keeps the fingerprint in step with the server', () => {
  const usage = ipc.slice(ipc.indexOf("safeHandle('get-natively-usage'"), ipc.indexOf("safeHandle('get-natively-upgrade-link'"));
  test('a usage answer vouches for the key (keys saved before this update count from their next check)', () => {
    assert.match(usage, /askLicenceIf\(\{ ok: true, plan: data\?\.plan \}\);[\s\S]{0,300}try \{ appState\.rememberAcceptedNativelyKey\?\.\(key\); \} catch/);
  });
  test('a 401/403 (refused, lapsed) forgets it; other errors change nothing', () => {
    assert.match(usage, /if \(res\.status === 401 \|\| res\.status === 403\) \{\s*_usageCache\.delete\(key\);[\s\S]{0,150}try \{ appState\.forgetAcceptedNativelyKey\?\.\(key\); \} catch/);
    assert.equal([...usage.matchAll(/forgetAcceptedNativelyKey/g)].length, 1);
    assert.equal([...usage.matchAll(/rememberAcceptedNativelyKey/g)].length, 1);
  });
  test('forget clears only the fingerprint of the refused key', () => {
    assert.match(method('public forgetAcceptedNativelyKey(key: string): void {'), /if \(sm\.get\('autoAnswerAcceptedKeyFingerprint'\) === keyFingerprint\(key\)\) sm\.set\('autoAnswerAcceptedKeyFingerprint', null\);/);
  });
});

describe('the card in the renderer: only the main button accepts', () => {
  const card = fs.readFileSync(path.join(root, 'premium/src/AutoAnswerOfferCard.tsx'), 'utf8');
  test('acceptAutoAnswerOffer is called once, from accept(), wired only to the main buttons', () => {
    assert.equal([...card.matchAll(/acceptAutoAnswerOffer/g)].length, 1);
    assert.match(card, /const accept = async \(\) => \{[\s\S]*?acceptAutoAnswerOffer\?\.\(kind, kind === 'paid' && !sharingOn \? share : false\)/);
    assert.equal([...card.matchAll(/accept\(\)/g)].length, 2, 'onTurnOn (paid) and onShare (free)');
    assert.match(card, /onTurnOn=\{\(\) => \{ void accept\(\); \}\}/);
    assert.match(card, /onShare=\{\(\) => \{ void accept\(\); \}\}/);
  });
  test('every other exit is later(): close, Escape, backdrop, Not now, See Pro plans', () => {
    assert.match(card, /onOpenChange=\{\(next: boolean\) => \{ if \(!next\) later\(\); \}\}/);
    assert.match(card, /onUpgrade=\{\(\) => \{ later\(\); onUpgrade\(\); \}\}/);
    const later = card.slice(card.indexOf('const later = () => {'), card.indexOf('};', card.indexOf('const later = () => {')));
    assert.doesNotMatch(later, /accept/);
    assert.match(later, /closeAutoAnswerOffer\?\.\(false\)/);
  });
  test('the share box starts ticked (Evin 2026-12-13)', () => {
    assert.match(card, /const \[share, setShare\] = useState\(true\);/);
  });
});
