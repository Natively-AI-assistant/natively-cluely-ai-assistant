// "I have a key" on the Trial ended card (2026-12-26, Evin: yes).
//
// The card has no close and covers Settings too, so a buyer whose key came later
// (or who had closed "Paid? Your key is in your email.") had no place to put it.
// The link opens that same card. The REAL FreeTrialModal is drawn to markup, as in
// noticeLayout2026_12_21; how the key card opens is read from the source. The
// whole way, in the running app, was driven by hand. No platform input.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { removeTreeWithLinks } from '../../../electron/services/__tests__/isolatedDistTree.mjs';
import * as keyArrival from '../../lib/keyArrival.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const LINK = 'I have a key';

let card;
let dir;
before(async () => {
  const stubs = {
    name: 'stubs',
    setup(b) {
      b.onResolve({ filter: /\/ui\/GenieModal$/ }, () => ({ path: 'genie', namespace: 'stub' }));
      b.onResolve({ filter: /\/hooks\/useResolvedTheme$/ }, () => ({ path: 'theme', namespace: 'stub' }));
      b.onLoad({ filter: /^genie$/, namespace: 'stub' }, () => ({
        loader: 'tsx', resolveDir: ROOT,
        contents: `import React from 'react';
          export const GenieModal = ({ children }) => React.createElement('div', null, children);`,
      }));
      b.onLoad({ filter: /^theme$/, namespace: 'stub' }, () => ({ loader: 'ts', contents: `export const useResolvedTheme = () => 'dark';` }));
    },
  };
  const out = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { FreeTrialModal } from './src/components/trial/FreeTrialModal';
        export const html = (props) => renderToStaticMarkup(React.createElement(FreeTrialModal, { usage: null, onByok: async () => {}, ...props }));`,
      resolveDir: ROOT, loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', jsx: 'automatic',
    loader: { '.jpg': 'empty', '.webp': 'empty', '.png': 'empty', '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/server'], plugins: [stubs],
  });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-ended-key-'));
  const file = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  card = require(file).html;
});
after(() => removeTreeWithLinks(dir, ['node_modules']));

test('the ended card has the link, as a button; the options card of a running trial does not', () => {
  const ended = card({ onHaveKey() {} });
  assert.match(ended, /That was the trial\./);
  assert.match(ended, new RegExp(`<button type="button"[^>]*>${LINK}</button>`));
  assert.equal(ended.split(LINK).length - 1, 1, 'once');
  const running = card({ onHaveKey() {}, activeTrialExpiresAt: new Date(Date.now() + 600_000).toISOString() });
  assert.match(running, /Your options\./);
  assert.ok(!running.includes(LINK), 'it closes, and the key box is in the Settings behind it');
  assert.ok(!card({}).includes(LINK), 'no link that does nothing');
});

test('the link asks for the key card, which hears it until it goes', () => {
  const target = new EventTarget();
  let heard = 0;
  const stop = keyArrival.onKeyAsked(() => { heard++; }, target);
  keyArrival.askForKey(target);
  assert.equal(heard, 1);
  stop();
  keyArrival.askForKey(target);
  assert.equal(heard, 1);
});

test('App: only the ended card in the launcher gets it, and it stays open underneath', () => {
  const app = read('src/App.tsx');
  const ended = app.slice(app.indexOf('<FreeTrialModal'), app.indexOf('/>', app.indexOf('<FreeTrialModal')));
  assert.match(ended, /onHaveKey=\{\(\) => askForKey\(\)\}/, 'nothing else happens: closing the key card without a key leaves this one');
  assert.doesNotMatch(read('src/components/settings/NativelyApiSettings.tsx'), /onHaveKey/);
});

test('the key card: opens without a checkout, in the scene of the last one, over the ended card', () => {
  const c = read('src/components/KeyArrivalPrompt.tsx');
  const asked = c.slice(c.indexOf('onKeyAsked('), c.indexOf('onKeyAsked(') + 700);
  assert.match(asked, /funnelLastCheckout\?\.\(\)/);
  assert.match(asked, /keyCardOf\(last\?\.product\)/);
  assert.match(asked, /await ready\(/);
  assert.match(asked, /showNow\(/);
  // Someone who says they have a key is not offered "I haven't paid".
  assert.match(c, /done \|\| asked \? t\('Close'\) : t\("I haven't paid"\)/);
  // By the same way in as after a checkout: the slot, and the keyboard taken from the link.
  const h = read('src/hooks/useCheckoutReturn.ts');
  const now = h.slice(h.indexOf('const showNow'), h.indexOf('useEffect('));
  assert.match(now, /claimExternalCard\(slot, \{ force: true \}\)[\s\S]*focusBefore\.current\?\.blur\(\);\s*latest\.current\.show\(what\)/);
  assert.match(h, /return \{ closed, showNow \}/);
});
