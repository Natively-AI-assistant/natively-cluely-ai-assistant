// The two holiday pictures rest while nobody can see them move (Evin, 29 Dec 2026).
//
// - The launcher's snow and lights stand still while Settings, Modes or Profile
//   Intelligence covers them: 23 % of a core in the graphics process for flakes
//   behind a card. From the moment the card has landed until it starts to go.
// - The holiday card's picture stands still while another app has the focus: 36 %
//   of a core for a card nobody looks at.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bundle, start } from './mountInFakeDom.mjs';

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
let code;
before(async () => {
  code = await bundle(`
    import React from 'react';
    import { useLauncherCover } from './src/hooks/useLauncherCover';
    import { HolidaySaleToaster } from './src/components/onboarding/HolidaySaleToaster';
    const Panel = ({ name, shown, through }) => { const landed = useLauncherCover(name, shown, through); return <button data-name={name} onClick={landed} />; };
    export const Panels = ({ settings, manager, through }) => <div>
      <div id="launcher-container" />
      <Panel name="settings" shown={settings} through={through} /><Panel name="manager" shown={manager} />
    </div>;
    export const Sale = HolidaySaleToaster;
  `);
});

const panels = async (app, settings, manager, through = false) => { await app.show('Panels', { settings, manager, through }); await app.pass(20); };
const covered = (app) => app.find('#launcher-container').hasAttribute('data-covered');
const land = async (app, name) => { await app.click(app.find(`[data-name="${name}"]`)); await app.pass(20); };

test('the launcher is covered from the landing of a panel until it goes', async () => {
  const app = start(code);
  await panels(app, false, false);
  assert.equal(covered(app), false);
  await panels(app, true, false);
  assert.equal(covered(app), false, 'the card still pours out: the snow beside it is seen');
  await land(app, 'settings');
  assert.equal(covered(app), true);
  await panels(app, false, false);
  assert.equal(covered(app), false, 'it goes: the snow falls again at once');
  await panels(app, true, false);
  assert.equal(covered(app), false, 'the next opening waits for its own landing');
  await app.close();
});

test('Settings hands over to Modes: covered again once Modes has landed', async () => {
  const app = start(code);
  await panels(app, true, false);
  await land(app, 'settings');
  await panels(app, false, true);
  assert.equal(covered(app), false);
  await land(app, 'manager');
  assert.equal(covered(app), true);
  await panels(app, false, false);
  assert.equal(covered(app), false);
  await app.close();
});

test('Settings that lets the launcher show through covers nothing meanwhile', async () => {
  const app = start(code);
  await panels(app, true, false);
  await land(app, 'settings');
  await panels(app, true, false, true); // the overlay's opacity is being tried out
  assert.equal(covered(app), false);
  await panels(app, true, false, false);
  assert.equal(covered(app), true, 'and again when the panel is back, without a new landing');
  await app.close();
  assert.match(read('src/components/SettingsOverlay.tsx'), /useLauncherCover\('settings', isOpen, isPreviewingOpacity\)/);
});

test('all three panels say so, and the snow stands still under them', () => {
  assert.match(read('src/components/SettingsOverlay.tsx'), /onOpened=\{coversLauncher\}/);
  const app = read('src/App.tsx');
  assert.match(app, /const managerCoversLauncher = useLauncherCover\('manager', isManagerOpen\);/);
  assert.match(app, /onOpened=\{\(\) => \{ managerCoversLauncher\(\); managerDialogRef\.current\?\.focus\(\); \}\}/);
  assert.match(read('src/components/xmas/xmas.css'), /\[data-covered\] \.xmas-move,\s*\[data-xmas='still'\] \.xmas-move,/);
});

test('the holiday card moves only while Natively has the focus', () => {
  const card = read('src/components/onboarding/HolidaySaleToaster.tsx');
  assert.match(card, /const windowFocused = useWindowFocused\(isOpen\);/);
  assert.match(card, /running=\{visible && landed && windowFocused\}/);
});
