// 2026-12-24: things the Settings overlay got wrong while it was open, or after it was closed
// at the wrong moment. It stays mounted from the app's start, closed, which is what several of
// these came from.
//
// The real overlay runs here on a stand-in DOM; the test plays the main process.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openSettings } from './settingsOverlayFixture.mjs';

describe('a licence or key that changes while Settings is open', () => {
  // They pressed Upgrade, paid in the browser and came back: Settings was open all the time.
  for (const event of ['onLicenseStatusChanged', 'onCredentialsChanged']) {
    test(`Auto Answer is no longer asked to be paid for by sharing (${event})`, async () => {
      let access = { available: true, allowed: false, basis: 'none', uploads: false, consent: null, enabled: false };
      const { app, page, close } = await openSettings('general', { getAutoAnswerAccess: async () => access });
      const press = () => app.click(app.find('[role="switch"]', 'Auto Answer'));
      const asksToShare = () => app.body.textContent.includes('Share and turn on');
      await press();
      assert.equal(asksToShare(), true, 'free: share or upgrade');
      await app.click(app.find('button', 'Not now'), 900); // it pours away first
      assert.equal(asksToShare(), false, 'the card is closed again');

      access = { ...access, allowed: true, basis: 'pro' };
      await app.emit(event, { isPremium: true });
      await app.settle();
      await press();
      assert.equal(asksToShare(), false, 'paid: no');

      await close();
      const reads = () => app.callsTo('getAutoAnswerAccess').length + app.callsTo('getStoredCredentials').length;
      const before = reads();
      await app.emit(event, { isPremium: true });
      assert.equal(reads(), before, 'nothing is read while Settings is closed');
      await page.unmount();
    });
  }

  test('the speech provider main switched to is shown', async () => {
    let creds = { sttProvider: 'none', sttModels: {} };
    const { app, page } = await openSettings('audio', { getStoredCredentials: async () => creds });
    assert.equal(!!app.find('input', 'Region'), false);
    creds = { sttProvider: 'azure', hasAzureKey: true, sttModels: {} };
    await app.emit('onCredentialsChanged');
    await app.settle();
    assert.ok(app.find('input', 'Region'), 'the page moved to Azure');
    await page.unmount();
  });
});

test('Check for updates works again after Settings was closed during a check', async () => {
  const { app, page, open, close } = await openSettings('general', { checkForUpdates: () => new Promise(() => {}) });
  const press = () => app.click(app.body.querySelectorAll('button').find((el) => /^Check/.test(el.textContent)));
  await press();
  await close();
  await app.emit('onUpdateNotAvailable', {}); // nobody is listening: Settings is closed
  await open();
  await press();
  assert.equal(app.callsTo('checkForUpdates').length, 2);
  await page.unmount();
});

describe('Test Connection asks main for NVIDIA NIM too', () => {
  for (const [why, stored, typed, sent] of [['a saved key', true, '', '__USE_STORED__'], ['a typed key', false, 'typed-key', 'typed-key']]) {
    test(why, async () => {
      const { app, page } = await openSettings('audio', {
        getStoredCredentials: async () => ({ sttProvider: 'nvidia_nim', hasNvidiaNimKey: stored, sttModels: {} }),
        testSttConnection: async () => ({ success: true }),
      });
      if (typed) await app.type(app.find('input', 'API Key') ?? app.body.querySelectorAll('input').find((el) => el.type === 'password'), typed);
      await app.click(app.body.querySelectorAll('button').find((el) => el.textContent.includes('Test Connection')));
      assert.deepEqual(app.callsTo('testSttConnection'), [['nvidia_nim', sent, undefined]]);
      await page.unmount();
    });
  }
});

test('only an English-only Deepgram model says that it transcribes English only', async () => {
  // Malayalam is what makes Nova-3 leave a language out: that is not "English only".
  const languages = {
    auto: { label: 'Auto', bcp47: 'auto', iso639: 'auto', group: 'Auto' },
    'english-us': { label: 'English (US)', bcp47: 'en-US', iso639: 'en', group: 'English' },
    german: { label: 'German', bcp47: 'de-DE', iso639: 'de', group: 'German' },
    malayalam: { label: 'Malayalam', bcp47: 'ml-IN', iso639: 'ml', group: 'Malayalam' },
  };
  for (const [model, englishOnly] of [['nova-3', false], ['nova-2', false], ['nova-3-medical', true], ['nova-2-meeting', true]]) {
    const { app, page } = await openSettings('audio', {
      getStoredCredentials: async () => ({ sttProvider: 'deepgram', hasDeepgramKey: true, sttModels: { deepgram: model } }),
      getRecognitionLanguages: async () => languages,
    });
    assert.equal(app.body.textContent.includes('This model transcribes English only.'), englishOnly, model);
    await page.unmount();
  }
});

describe('Test Sound', () => {
  /** The system's outputs by their own ids; the browser has ids of its own for the same devices. */
  const outputs = [{ id: 'hdmi-uid', name: 'Meeting Room TV' }, { id: 'speaker-uid', name: 'Desk Speakers' }];
  const inBrowser = (suffix) => [
    { kind: 'audiooutput', deviceId: 'default', label: `Default - Desk Speakers${suffix}` },
    { kind: 'audioinput', deviceId: 'b0', label: 'Desk Speakers' },
    { kind: 'audiooutput', deviceId: 'b1', label: 'Meeting Room TV' },
    { kind: 'audiooutput', deviceId: 'b2', label: `Desk Speakers${suffix}` },
  ];

  async function pressTestSound({ picked, devices }) {
    const contexts = [];
    class AudioContext {
      state = 'running'; currentTime = 0; destination = {}; sink = 'default'; closed = false;
      constructor() { contexts.push(this); }
      async setSinkId(id) { if (!devices.some((d) => d.deviceId === id)) throw new Error('NotFoundError'); this.sink = id; }
      createOscillator() { this.tone = { connect() {}, frequency: { setValueAtTime() {} }, start() {}, stop() {} }; return this.tone; }
      createGain() { return { connect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }; }
      async close() { this.closed = true; }
    }
    const { app, page } = await openSettings('audio', { getOutputDevices: async () => outputs }, { window: { AudioContext } });
    app.win.navigator.mediaDevices = { enumerateDevices: async () => devices };
    if (picked) app.win.localStorage.setItem('preferredOutputDeviceId', picked);
    await app.click(app.find('button', 'Test Sound'));
    contexts[0].tone.onended?.();
    await page.unmount();
    return contexts;
  }

  test('plays on the output that was picked', async () => {
    for (const suffix of ['', ' (Built-in)', ' (1b1c:0a2b)']) {
      const [context] = await pressTestSound({ picked: 'speaker-uid', devices: inBrowser(suffix) });
      assert.equal(context.sink, 'b2', `named "Desk Speakers${suffix}" by the browser`);
    }
  });

  test('plays on the default when none was picked, or the browser does not have it', async () => {
    assert.equal((await pressTestSound({ devices: inBrowser('') }))[0].sink, 'default');
    assert.equal((await pressTestSound({ picked: 'speaker-uid', devices: [] }))[0].sink, 'default');
  });

  test('gives its audio context back when the tone ends', async () => {
    const contexts = await pressTestSound({ devices: [] });
    assert.deepEqual(contexts.map((c) => c.closed), [true]);
  });
});
