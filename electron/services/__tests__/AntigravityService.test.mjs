import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');

const fakeElectron = { shell: { openExternal: async () => undefined } };
const originalModuleLoad = Module._load;
Module._load = function patchedModuleLoad(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalModuleLoad.call(this, request, parent, isMain);
};

async function loadService() {
  const built = path.join(root, 'dist-electron/electron/services/AntigravityService.js');
  assert.ok(fs.existsSync(built), `compiled AntigravityService is missing: ${built}`);
  return import(pathToFileURL(built).href);
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}


function requestCallback(pathname, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port: 51121,
      path: pathname,
      method,
      headers,
    }, response => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    request.once('error', reject);
    request.end();
  });
}

async function assertCallbackPortFree() {
  const probe = http.createServer();
  try {
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(51121, '127.0.0.1', resolve); });
  } finally { await new Promise(resolve => probe.close(resolve)); }
}

function storageWith(tokens, save = true) {
  let current = tokens ? { ...tokens } : null;
  return {
    getAntigravityOAuthTokens: () => current && { ...current },
    setAntigravityOAuthTokens: next => {
      if (!save) return false;
      current = { ...next };
      return true;
    },
    clearAntigravityOAuthTokens: () => {
      if (!save) return false;
      current = null;
      return true;
    },
    current: () => current && { ...current },
  };
}

function prepareService(mod, stored) {
  const service = mod.AntigravityService.getInstance();
  const oldGetter = service.getCredentialsManager;
  service.dispose();
  service.getCredentialsManager = () => stored;
  service.initialize();
  return { service, oldGetter };
}

function cleanupService(service, oldGetter) {
  try { service.signOut(); } catch { /* noop */ }
  service.dispose();
  service.getCredentialsManager = oldGetter;
}

async function waitForBrowserUrl(opened) {
  for (let i = 0; i < 100 && !opened.value; i += 1) await delay(10);
  assert.ok(opened.value, 'browser URL should be opened after the listener binds');
  return new URL(opened.value);
}

test('Antigravity pins the Voice-app OAuth contract', async () => {
  const mod = await loadService();
  assert.equal(mod.ANTIGRAVITY_CLIENT_ID, '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com');
  assert.equal(mod.ANTIGRAVITY_REDIRECT_URI, 'http://localhost:51121/oauth-callback');
  assert.equal(mod.ANTIGRAVITY_TOKEN_URL, 'https://oauth2.googleapis.com/token');
  assert.deepEqual(mod.ANTIGRAVITY_SCOPES, [
    'openid',
    ...['cloud-platform', 'userinfo.email', 'userinfo.profile', 'cclog', 'experimentsandconfigs']
      .map(scope => `https://www.googleapis.com/auth/${scope}`),
  ]);
});

test('Antigravity PKCE uses a 32-byte base64url verifier and S256 challenge', async () => {
  const mod = await loadService();
  const pkce = mod.generateAntigravityPkce();
  assert.equal(pkce.verifier.length, 43);
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]+$/);
  assert.equal(
    pkce.challenge,
    crypto.createHash('sha256').update(pkce.verifier).digest('base64url'),
  );
  const url = new URL(mod.buildAntigravityAuthorizationUrl(pkce));
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:51121/oauth-callback');
  assert.equal(url.searchParams.get('scope'), mod.ANTIGRAVITY_SCOPES.join(' '));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
});

test('Antigravity filters and orders only quota-bearing public models', async () => {
  const mod = await loadService();
  const models = mod.parseAntigravityModels({ models: {
    'gemini-3.6-flash-low': { displayName: 'Flash low', quotaInfo: { remainingFraction: 0.4 } },
    'gemini-3-flash': { displayName: 'Flash', quotaInfo: { remainingFraction: 0.4 } },
    'zeta-flash': { displayName: 'Zeta', quotaInfo: { remainingFraction: 0.4 } },
    'alpha-pro': { displayName: 'Alpha', quotaInfo: { remainingFraction: 0.4 } },
    'internal': { displayName: 'Internal', quotaInfo: { remainingFraction: 0.4 }, isInternal: true },
    'no-quota': { displayName: 'No quota', quotaInfo: { remainingFraction: 0 } },
    'gemini-3.5-flash': { displayName: 'Old', quotaInfo: { remainingFraction: 1 } },
    'foo-image': { displayName: 'Image', quotaInfo: { remainingFraction: 1 } },
    'flash-lite': { displayName: 'Flash Lite', quotaInfo: { remainingFraction: 1 } },
  } });
  assert.deepEqual(models.map(model => model.id), [
    'gemini-3.6-flash-low', 'gemini-3-flash', 'zeta-flash', 'alpha-pro',
  ]);
  assert.equal(mod.resolveAntigravityWireModel('gemini-3.8-flash-high'), 'gemini-3.8-flash-tiered');
  assert.equal(mod.resolveAntigravityWireModel('models/Gemini-3.7-flash-low'), 'gemini-3.7-flash-tiered');
  assert.equal(mod.resolveAntigravityWireModel('gemini-3.6-flash-low'), 'gemini-3.6-flash-tiered');
  assert.equal(mod.resolveAntigravityWireModel('gemini-3.1-pro-high'), 'gemini-pro-agent');
});

test('Antigravity User-Agent requests the Hub catalogue on macOS and Windows', async () => {
  const mod = await loadService();
  const v = mod.ANTIGRAVITY_CLIENT_VERSION;
  // Google withholds newer models (3.7/3.8 Flash) from the old 1.23.2 identity.
  assert.notEqual(v, '1.23.2');
  assert.equal(mod.buildAntigravityUserAgent('darwin', 'arm64'), `antigravity/hub/${v} darwin/arm64`);
  assert.equal(mod.buildAntigravityUserAgent('darwin', 'x64'), `antigravity/hub/${v} darwin/amd64`);
  // The IDE sends Go-style names; Node's win32/x64/ia32 are never on its wire.
  assert.equal(mod.buildAntigravityUserAgent('win32', 'x64'), `antigravity/hub/${v} windows/amd64`);
  assert.equal(mod.buildAntigravityUserAgent('win32', 'ia32'), `antigravity/hub/${v} windows/386`);
  assert.equal(mod.buildAntigravityUserAgent('win32', 'arm64'), `antigravity/hub/${v} windows/arm64`);
});

test('Antigravity keeps the labelled 3.7/3.8 Flash tiers and drops their unlabelled -tiered twins', async () => {
  const mod = await loadService();
  // Shape of the real 2026-09-25 catalogue: every family has an unlabelled
  // `-tiered` routing entry beside the labelled tiers the picker should show.
  const entry = (displayName) => ({ displayName, quotaInfo: { remainingFraction: 1 }, isInternal: false });
  const models = mod.parseAntigravityModels({ models: {
    'gemini-3.8-flash-high': entry('Gemini 3.8 Flash (High)'),
    'gemini-3.8-flash-low': entry('Gemini 3.8 Flash (Low)'),
    'gemini-3.8-flash-tiered': entry(''),
    'gemini-3.7-flash-medium': entry('Gemini 3.7 Flash (Medium)'),
    'gemini-3.7-flash-tiered': entry(''),
    'gemini-3.6-flash-low': entry('Gemini 3.6 Flash (Low)'),
  } }).map(model => model.id);
  assert.deepEqual(models, ['gemini-3.6-flash-low', 'gemini-3.7-flash-medium', 'gemini-3.8-flash-high', 'gemini-3.8-flash-low']);
  // Even when tieredModelIds point at a -tiered twin, its named tiers win: no duplicate.
  const pointed = mod.parseAntigravityModels({ tieredModelIds: { flash: ['gemini-3.8-flash-tiered'] }, models: {
    'gemini-3.8-flash-high': entry('Gemini 3.8 Flash (High)'),
    'gemini-3.8-flash-tiered': entry(''),
  } }).map(model => model.id);
  assert.deepEqual(pointed, ['gemini-3.8-flash-high']);
});

test('Antigravity request payload and SSE parser match the Code Assist wire shape', async () => {
  const mod = await loadService();
  const payload = mod.buildAntigravityRequestPayload({
    projectId: 'account-project',
    model: 'gemini-3.7-flash-low',
    systemPrompt: 'Use the existing Natively answer rules.',
    userPrompt: 'Answer this.',
    images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }],
    maxOutputTokens: 77,
  });
  assert.equal(payload.model, 'gemini-3.7-flash-tiered');
  assert.equal(payload.project, 'account-project');
  assert.match(payload.requestId, /^agent-[0-9a-f-]{36}$/);
  assert.equal(payload.requestType, 'agent');
  assert.equal(payload.request.contents[0].parts[0].text, 'System instruction: Use the existing Natively answer rules.');
  assert.deepEqual(payload.request.contents[1].parts[1].inlineData, { mimeType: 'image/png', data: 'aGVsbG8=' });
  assert.deepEqual(payload.request.generationConfig, {
    candidateCount: 1,
    maxOutputTokens: 77,
    temperature: 0.45,
    thinkingConfig: { thinkingLevel: 'low' },
  });
  // Bare models keep their compatible defaults. Explicit selections carry
  // their level through even if the wire model ID has no effort suffix.
  const thinking = (model) => mod.buildAntigravityRequestPayload({ projectId: 'p', model, userPrompt: 'q' })
    .request.generationConfig.thinkingConfig;
  assert.deepEqual(thinking('gemini-3.8-flash-high'), { thinkingLevel: 'high' });
  assert.deepEqual(thinking('gemini-3.6-flash-low'), { thinkingLevel: 'low' });
  assert.deepEqual(thinking('gemini-3.6-flash-tiered'), { thinkingLevel: 'minimal' });
  assert.deepEqual(thinking('gemini-4-hydrogen-high'), { thinkingLevel: 'high' });
  assert.deepEqual(thinking('gemini-3.1-pro-high'), { thinkingLevel: 'high' });
  assert.deepEqual(mod.parseAntigravityEvent(JSON.stringify({ response: {
    candidates: [{ content: { parts: [
      { text: 'Hello ' }, { thought: true, text: 'hidden' }, { text: 'world' },
    ] }, finishReason: 'STOP' }],
  } })), 'Hello world');
  assert.throws(() => mod.parseAntigravityEvent('{bad-json}'), /malformed streaming data/i);
});

test('Antigravity keeps models without quota fraction, resolves dynamic wire aliases, and resolves client version', async () => {
  const mod = await loadService();
  assert.notEqual(mod.ANTIGRAVITY_CLIENT_VERSION, '2.5.5');
  assert.equal(mod.resolveAntigravityClientVersion({ NATIVELY_ANTIGRAVITY_CLIENT_VERSION: '2.99.0' }, 'win32'), '2.99.0');
  assert.equal(mod.resolveAntigravityClientVersion({ NATIVELY_ANTIGRAVITY_CLIENT_VERSION: 'invalid' }, 'linux'), mod.DEFAULT_ANTIGRAVITY_CLIENT_VERSION);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-product-'));
  try {
    const productPath = path.join(tmpDir, 'Programs', 'Antigravity IDE', 'resources', 'app', 'product.json');
    fs.mkdirSync(path.dirname(productPath), { recursive: true });
    fs.writeFileSync(productPath, JSON.stringify({ ideVersion: '9.1.0' }));
    assert.equal(mod.resolveAntigravityClientVersion({ LOCALAPPDATA: tmpDir }, 'win32'), '9.1.0');
    const macProduct = path.join(tmpDir, 'Applications', 'Antigravity IDE.app', 'Contents', 'Resources', 'app', 'product.json');
    fs.mkdirSync(path.dirname(macProduct), { recursive: true });
    fs.writeFileSync(macProduct, JSON.stringify({ ideVersion: '9.2.0' }));
    assert.equal(mod.resolveAntigravityClientVersion({ HOME: tmpDir }, 'darwin'), '9.2.0');
    // An installed IDE older than the default never lowers the version sent.
    fs.writeFileSync(macProduct, JSON.stringify({ ideVersion: '1.0.0' }));
    assert.equal(mod.resolveAntigravityClientVersion({ HOME: tmpDir }, 'darwin'), mod.DEFAULT_ANTIGRAVITY_CLIENT_VERSION);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const catalog = {
    models: {
      'gemini-4-hydrogen-xhigh': { displayName: 'Gemini 4 Hydrogen (xHigh)', quotaInfo: { remainingFraction: null } },
      'gemini-4-hydrogen-high': { displayName: 'Gemini 4 Hydrogen (High)' },
      'gemini-4-hydrogen-medium': { displayName: 'Gemini 4 Hydrogen (Medium)', quotaInfo: {} },
      'gemini-4-hydrogen-tiered': { displayName: '' },
      'gemini-4-carbon': { displayName: 'Gemini 4 Carbon', model: 'models/gemini-4-carbon-agent', quotaInfo: { remainingFraction: 0.9 } },
      'gemini-4-carbon-agent': { displayName: '' },
      // An enum-style `model` is not a wire id and must not replace the key.
      'gemini-4-oxygen': { displayName: 'Gemini 4 Oxygen', model: 'MODEL_PLACEHOLDER_M12', quotaInfo: { remainingFraction: 0.5 } },
      // Measured rules win over anything the catalogue says.
      'gemini-3.8-flash-high': { displayName: 'Gemini 3.8 Flash (High)', model: 'gemini-4-carbon-agent', quotaInfo: { remainingFraction: 1 } },
      'claude-opus-5-5-high': { displayName: 'Claude Opus 5.5 (High)', quotaInfo: { remainingFraction: 0.8 } },
      'exhausted-model': { displayName: 'Exhausted', quotaInfo: { remainingFraction: 0 } },
    },
  };
  assert.deepEqual(mod.parseAntigravityModels(catalog).map(m => m.id), [
    'gemini-3.8-flash-high', 'claude-opus-5-5-high', 'gemini-4-carbon', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-xhigh', 'gemini-4-oxygen',
  ]);
  const wireMap = mod.parseAntigravityWireModelMap(catalog);
  assert.equal(mod.resolveAntigravityWireModel('gemini-4-hydrogen-xhigh', wireMap), 'gemini-4-hydrogen-tiered');
  assert.equal(mod.resolveAntigravityWireModel('gemini-4-hydrogen-high', wireMap), 'gemini-4-hydrogen-tiered');
  assert.equal(mod.resolveAntigravityWireModel('gemini-4-hydrogen-medium', wireMap), 'gemini-4-hydrogen-tiered');
  assert.equal(mod.resolveAntigravityWireModel('gemini-4-carbon', wireMap), 'gemini-4-carbon-agent');
  assert.equal(mod.resolveAntigravityWireModel('claude-opus-5-5-high', wireMap), 'claude-opus-5-5-high');
  assert.equal(mod.resolveAntigravityWireModel('gemini-4-oxygen', wireMap), 'gemini-4-oxygen');
  assert.equal(mod.resolveAntigravityWireModel('gemini-3.8-flash-high', wireMap), 'gemini-3.8-flash-tiered');
  assert.equal(
    mod.buildAntigravityRequestPayload({ projectId: 'p', model: 'claude-opus-5-5-high', userPrompt: 'q', wireAliases: wireMap })
      .request.generationConfig.thinkingConfig,
    undefined,
  );

  const stored = storageWith(validTokens());
  const { service, oldGetter } = prepareService(mod, stored);
  const oldFetch = globalThis.fetch;
  let streamedModel;
  globalThis.fetch = async (url, init) => {
    if (url.endsWith(':fetchAvailableModels')) return jsonResponse(catalog);
    streamedModel = JSON.parse(init.body).model;
    return jsonResponse(JSON.parse(answer));
  };
  let catalogFetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url.endsWith(':fetchAvailableModels')) catalogFetches += 1;
    return realFetch(url, init);
  };
  try {
    // Cold start: nothing fetched the catalogue yet, so the first stream does.
    assert.equal(await collect(service.stream({ model: 'gemini-4-hydrogen-high', userPrompt: 'Hi' })), 'answer');
    assert.equal(streamedModel, 'gemini-4-hydrogen-tiered');
    assert.equal(catalogFetches, 1);
    // Warm: no second catalogue fetch.
    assert.equal(await collect(service.stream({ model: 'gemini-4-hydrogen-xhigh', userPrompt: 'Hi' })), 'answer');
    assert.equal(streamedModel, 'gemini-4-hydrogen-tiered');
    assert.equal(catalogFetches, 1);
  } finally {
    cleanupService(service, oldGetter);
    globalThis.fetch = oldFetch;
  }
});

test('Antigravity parses the real 2026-12-13 catalogue shape: enum `model` fields and disabled entries', async () => {
  const mod = await loadService();
  // Field shapes from a live fetchAvailableModels call (same at UA 2.5.5, 2.7.0,
  // 2.28.1 and 2.38.0): every entry's `model` is an internal enum, Gemini 4 and
  // 3.8 exist only as unlabelled routing entries, and Claude comes back disabled.
  const q = { quotaInfo: { remainingFraction: 1, resetTime: '2026-12-14T00:00:00Z' } };
  const catalog = { tieredModelIds: { flash: ['gemini-3.8-flash-tiered'] }, imageGenerationModelIds: ['gemini-nano-banana-3'], models: {
    'gemini-nano-banana-3': { displayName: 'Nano Banana 3', model: 'MODEL_PLACEHOLDER_M470', ...q },
    'gemini-3-flash': { displayName: 'Gemini 3 Flash', model: 'MODEL_PLACEHOLDER_M18', ...q },
    'gemini-3.8-flash-tiered': { model: 'MODEL_PLACEHOLDER_M322', ...q },
    'gemini-4-hydrogen-sonar': { model: 'MODEL_PLACEHOLDER_M578', ...q },
    'gemini-2.5-flash': { displayName: 'Gemini 3.5 Flash Lite', model: 'MODEL_GOOGLE_GEMINI_2_5_FLASH', ...q },
    'claude-opus-5-5-disabled': { displayName: 'Claude Opus 5.5', model: 'MODEL_PLACEHOLDER_M538', disabled: true },
    'claude-sonnet-5-5-disabled': { displayName: 'Claude Sonnet 5.5', model: 'MODEL_PLACEHOLDER_M539', disabled: true },
  } };
  // gemini-2.5-flash is labelled "Flash Lite" and was already dropped for that.
  // The unnamed 3.8 Flash (named by tieredModelIds.flash) and Gemini 4 entries
  // are the only rows for those models here, so they are listed under generated
  // names; disabled Claude is not.
  assert.deepEqual(mod.parseAntigravityModels(catalog), [
    { id: 'gemini-3-flash', label: 'Gemini 3 Flash' },
    { id: 'gemini-3.8-flash-tiered', label: 'Gemini 3.8 Flash' },
    { id: 'gemini-4-hydrogen-sonar', label: 'Gemini 4 Hydrogen Sonar' },
  ]);
  // Nano Banana is an image generator: hidden even when the catalogue does not list it as one.
  assert.deepEqual(mod.parseAntigravityModels({ models: { 'gemini-nano-banana-4': { displayName: 'Nano Banana 4', ...q } } }), []);
  // An unnamed effort ID, and an older entry nothing points at, stay hidden.
  assert.deepEqual(mod.parseAntigravityModels({ models: {
    'gemini-3.8-flash-tiered': { ...q },
    'gemini-4-helium-high': { ...q },
    'tab_flash_lite_preview': { ...q },
  } }), []);
  // An exhausted or disabled unnamed entry is not listed either.
  assert.deepEqual(mod.parseAntigravityModels({ models: {
    'gemini-4-x': { quotaInfo: { remainingFraction: 0 } }, 'gemini-4-y': { disabled: true },
  } }), []);
  const wireMap = mod.parseAntigravityWireModelMap(catalog);
  assert.equal(wireMap.size, 0);
  // A saved legacy ID still routes with its compatible thinking level.
  const sent = (model) => mod.buildAntigravityRequestPayload({ projectId: 'p', model, userPrompt: 'q', wireAliases: wireMap });
  assert.equal(sent('gemini-3.8-flash-tiered').model, 'gemini-3.8-flash-tiered');
  assert.deepEqual(sent('gemini-3.8-flash-tiered').request.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.deepEqual(sent('gemini-4-hydrogen-sonar').request.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  for (const id of ['gemini-3-flash', 'gemini-2.5-flash', 'gemini-4-hydrogen-sonar']) {
    assert.equal(mod.buildAntigravityRequestPayload({ projectId: 'p', model: id, userPrompt: 'q', wireAliases: wireMap }).model, id);
  }
});

test('Antigravity lists and sends the advertised Helium and Hydrogen efforts', async () => {
  const mod = await loadService();
  const catalog = {
    defaultAgentModelId: 'gemini-helium-tiered-high',
    agentModelSorts: [{ groups: [{ modelIds: [
      'gemini-helium-high', 'gemini-helium-low', 'gemini-4-hydrogen-medium',
    ] }] }],
    groupedModels: {
      'gemini-helium': {
        displayName: 'Gemini Helium',
        supportedThinkingLevels: [
          { thinkingSuffix: 'low' }, { thinkingSuffix: 'medium' },
          { thinkingSuffix: 'high' }, { thinkingSuffix: 'xhigh', thinkingDisplayName: 'Extra High' },
          { thinkingSuffix: 'max' },
        ],
      },
      'gemini-4-hydrogen': {
        displayName: 'Gemini Hydrogen',
        supportedThinkingLevels: [{ thinkingSuffix: 'medium' }, { thinkingSuffix: 'high' }],
      },
      'gemini-3.8-flash': { displayName: 'Gemini 3.8 Flash', supportedThinkingLevels: [{ thinkingSuffix: 'high' }] },
    },
    models: {
      'gemini-helium-low': { quotaInfo: { remainingFraction: 0 } },
      'gemini-helium-medium': { disabled: true },
      'gemini-helium-high': { model: 'MODEL_PLACEHOLDER_M556' },
      'gemini-helium-xhigh': {},
      'gemini-helium-tiered-high': { displayName: 'Gemini Helium (High)' },
      'gemini-helium-tiered-xhigh': { displayName: 'Gemini Helium (XHigh)' },
      'gemini-4-hydrogen-high': { isInternal: true },
      'gemini-4-hydrogen-tiered-high': { displayName: 'Gemini Hydrogen (High)' },
      'gemini-4-hydrogen-sonar': {},
      'gemini-3.8-flash-high': {},
    },
  };
  assert.deepEqual(mod.parseAntigravityModels({ models: {
    'gemini-4-helium-high': { displayName: 'Gemini 4 Helium (High)' },
  } }), [
    { id: 'gemini-4-helium-high', label: 'Gemini 4 Helium (High)' },
  ]);
  const stored = storageWith(validTokens());
  const { service, oldGetter } = prepareService(mod, stored);
  let pickerAliases;
  const readPickerAliases = (_models, aliases) => { pickerAliases = aliases; };
  service.on('models-changed', readPickerAliases);
  const oldFetch = globalThis.fetch;
  const sent = [];
  let catalogueFetches = 0;
  globalThis.fetch = async (url, init) => {
    assert.match(new Headers(init.headers).get('user-agent'), /^antigravity\/hub\//);
    if (url.endsWith(':fetchAvailableModels')) {
      catalogueFetches++;
      return jsonResponse(catalog);
    }
    const { model, request } = JSON.parse(init.body);
    sent.push([model, request.generationConfig.thinkingConfig.thinkingLevel]);
    return jsonResponse(JSON.parse(answer));
  };
  try {
    // The first saved pick after restart needs the modern catalogue before routing.
    assert.equal(await collect(service.stream({ model: 'gemini-3.8-flash-high', userPrompt: 'Hi' })), 'answer');
    const models = await service.getModels();
    assert.deepEqual(models, [
      { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
      { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)' },
      { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
      { id: 'gemini-helium-xhigh', label: 'Gemini Helium (Extra High)' },
    ]);
    for (const { id } of [...models.slice(1), { id: 'gemini-4-hydrogen-sonar' }]) {
      assert.equal(await collect(service.stream({ model: id, userPrompt: 'Hi' })), 'answer');
    }
    assert.equal(catalogueFetches, 1);
    assert.deepEqual(pickerAliases, new Map([
      ['gemini-helium-tiered-high', 'gemini-helium-high'],
      ['gemini-helium-tiered-xhigh', 'gemini-helium-xhigh'],
    ]));
    assert.deepEqual(sent, [
      ['gemini-3.8-flash-high', 'high'],
      ['gemini-4-hydrogen-medium', 'medium'],
      ['gemini-helium-high', 'high'],
      ['gemini-helium-xhigh', 'xhigh'],
      ['gemini-4-hydrogen-sonar', 'low'],
    ]);
    catalog.models['gemini-4-hydrogen-high'] = {};
    assert.equal((await service.getModels(true)).find(({ id }) => id === 'gemini-4-hydrogen-high')?.label, 'Gemini Hydrogen (High)');
    assert.equal(pickerAliases.get('gemini-4-hydrogen-tiered-high'), 'gemini-4-hydrogen-high');
    assert.equal(catalogueFetches, 2);
  } finally {
    service.off('models-changed', readPickerAliases);
    cleanupService(service, oldGetter);
    globalThis.fetch = oldFetch;
  }
});

test('Antigravity moves picks saved by 3.3.3 to the Low row once Google groups the family', async () => {
  const mod = await loadService();
  const levels = ['low', 'high'].map(thinkingSuffix => ({ thinkingSuffix }));
  const catalog = {
    tieredModelIds: { flash: ['gemini-3.8-flash-tiered'] },
    groupedModels: {
      'gemini-4-hydrogen': { displayName: 'Gemini Hydrogen', supportedThinkingLevels: levels },
      'gemini-4-hydrogen-mini': { displayName: 'Gemini Hydrogen Mini', supportedThinkingLevels: levels },
    },
    models: {
      'gemini-4-hydrogen-low': {}, 'gemini-4-hydrogen-high': {}, 'gemini-4-hydrogen-sonar': {},
      'gemini-4-hydrogen-mini-low': {}, 'gemini-4-hydrogen-mini-high': {}, 'gemini-3.8-flash-tiered': {},
    },
  };
  const { service, oldGetter } = prepareService(mod, storageWith(validTokens()));
  let pickerAliases;
  const read = (_models, aliases) => { pickerAliases = aliases; };
  service.on('models-changed', read);
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse(catalog);
  try {
    // 3.8 Flash has no group, so its own row stays; every group keeps its rows.
    assert.deepEqual((await service.getModels(true)).map(({ label }) => label), [
      'Gemini 3.8 Flash', 'Gemini Hydrogen (Low)', 'Gemini Hydrogen (High)',
      'Gemini Hydrogen Mini (Low)', 'Gemini Hydrogen Mini (High)',
    ]);
    assert.deepEqual(pickerAliases, new Map([['gemini-4-hydrogen-sonar', 'gemini-4-hydrogen-low']]));
    catalog.groupedModels['gemini-3.8-flash'] = { displayName: 'Gemini 3.8 Flash', supportedThinkingLevels: levels };
    Object.assign(catalog.models, { 'gemini-3.8-flash-low': {}, 'gemini-3.8-flash-high': {} });
    assert.ok(!(await service.getModels(true)).some(({ id }) => id === 'gemini-3.8-flash-tiered'));
    assert.equal(pickerAliases.get('gemini-3.8-flash-tiered'), 'gemini-3.8-flash-low');
  } finally {
    service.off('models-changed', read);
    cleanupService(service, oldGetter);
    globalThis.fetch = oldFetch;
  }
});

test('Antigravity leaves room for the answer when a higher effort is picked', async () => {
  const mod = await loadService();
  const cap = (model, maxOutputTokens = 4000) => mod.buildAntigravityRequestPayload({ projectId: 'p', model, userPrompt: 'q', maxOutputTokens })
    .request.generationConfig.maxOutputTokens;
  for (const model of ['gemini-3-flash', 'gemini-helium-low', 'gemini-helium-minimal', 'claude-opus-5-5-high']) assert.equal(cap(model), 4000, model);
  for (const effort of ['medium', 'high', 'xhigh']) assert.equal(cap(`gemini-helium-${effort}`), 32_768, effort);
  assert.equal(cap('gemini-helium-high', 60_000), 60_000);
});

test('Antigravity uses provider display metadata for unrecognized IDs', async () => {
  const mod = await loadService();
  const catalog = {
    agentModelSorts: [{ groups: [{ modelIds: ['gemini-test-model', 'gemini-test-unnamed'] }] }],
    groupedModels: {
      'gemini-test-model': {
        displayName: 'Fixture Group',
        supportedThinkingLevels: [
          { thinkingSuffix: 'medium' },
          { thinkingSuffix: 'xhigh', thinkingDisplayName: 'Extra' },
        ],
      },
    },
    models: {
      'gemini-test-model': { displayName: 'Fixture Model' },
      'gemini-test-unnamed': {},
      'gemini-3.8-flash-fixture-high': { displayName: 'Fixture Prefix Model' },
    },
  };
  const models = mod.parseAntigravityModels(catalog);
  assert.deepEqual(models, [
    { id: 'gemini-3.8-flash-fixture-high', label: 'Fixture Prefix Model' },
    { id: 'gemini-test-model', label: 'Fixture Model' },
    { id: 'gemini-test-model-medium', label: 'Fixture Group (Medium)' },
    { id: 'gemini-test-model-xhigh', label: 'Fixture Group (Extra)' },
  ]);
  const wireAliases = mod.parseAntigravityWireModelMap(catalog);
  for (const [model, level] of [
    ['gemini-3.8-flash-fixture-high', 'high'],
    ['gemini-test-model-medium', 'medium'],
    ['gemini-test-model-xhigh', 'xhigh'],
  ]) {
    const payload = mod.buildAntigravityRequestPayload({ projectId: 'p', model, userPrompt: 'Hi', wireAliases });
    assert.equal(payload.model, model);
    assert.deepEqual(payload.request.generationConfig.thinkingConfig, { thinkingLevel: level });
  }
});

test('Antigravity refresh rotates tokens, deduplicates, and sends form headers', async () => {
  const mod = await loadService();
  const service = mod.AntigravityService.getInstance();
  const oldGetter = service.getCredentialsManager;
  const stored = storageWith({ accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: 0, projectId: 'p' });
  service.getCredentialsManager = () => stored;
  service.initialize();
  const originalFetch = globalThis.fetch;
  const calls = [];
  let release;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    await new Promise(resolve => { release = resolve; });
    return jsonResponse({ access_token: 'new-access', refresh_token: 'rotated-refresh', expires_in: 3600 });
  };
  try {
    const a = service.refreshTokens();
    const b = service.refreshTokens();
    await delay(5);
    assert.equal(calls.length, 1);
    release();
    const [nextA, nextB] = await Promise.all([a, b]);
    assert.equal(nextA.accessToken, 'new-access');
    assert.equal(nextB.refreshToken, 'rotated-refresh');
    assert.equal(stored.current().refreshToken, 'rotated-refresh');
    assert.equal(calls[0].url, mod.ANTIGRAVITY_TOKEN_URL);
    assert.equal(calls[0].init.headers['User-Agent'], mod.GOOGLE_API_USER_AGENT);
    const form = new URLSearchParams(calls[0].init.body);
    assert.equal(form.get('grant_type'), 'refresh_token');
    assert.equal(form.get('refresh_token'), 'old-refresh');
    assert.equal(form.get('client_id'), mod.ANTIGRAVITY_CLIENT_ID);
  } finally {
    globalThis.fetch = originalFetch;
    service.dispose();
    service.getCredentialsManager = oldGetter;
  }
});

test('Antigravity failed persistence and logout races never adopt new tokens', async () => {
  const mod = await loadService();
  const service = mod.AntigravityService.getInstance();
  const oldGetter = service.getCredentialsManager;
  const originalFetch = globalThis.fetch;
  const stored = storageWith({ accessToken: 'old', refreshToken: 'old-refresh', expiresAt: 0, projectId: 'p' }, false);
  service.getCredentialsManager = () => stored;
  service.initialize();
  globalThis.fetch = async () => jsonResponse({ access_token: 'new', refresh_token: 'new-refresh', expires_in: 3600 });
  await assert.rejects(service.refreshTokens(), error => error.code === 'storage');
  assert.equal(stored.current().accessToken, 'old');

  let release;
  const raceStorage = storageWith({ accessToken: 'old', refreshToken: 'old-refresh', expiresAt: 0, projectId: 'p' });
  service.getCredentialsManager = () => raceStorage;
  service.initialize();
  globalThis.fetch = async () => {
    await new Promise(resolve => { release = resolve; });
    return jsonResponse({ access_token: 'late', refresh_token: 'late-refresh', expires_in: 3600 });
  };
  const pending = service.refreshTokens();
  await delay(5);
  const signout = service.signOut();
  assert.equal(signout.success, true);
  release();
  await assert.rejects(pending, error => error.code === 'cancelled');
  assert.equal(service.getStatus().signedIn, false);
  assert.equal(raceStorage.current(), null);
  globalThis.fetch = originalFetch;
  service.dispose();
  service.getCredentialsManager = oldGetter;
});

test('Antigravity callback validates host/state and releases the fixed listener', async () => {
  const mod = await loadService();
  const electron = fakeElectron;
  const service = mod.AntigravityService.getInstance();
  const oldGetter = service.getCredentialsManager;
  const oldOpen = electron.shell.openExternal;
  const oldFetch = globalThis.fetch;
  const stored = storageWith(null);
  service.getCredentialsManager = () => stored;
  service.initialize();
  const opened = {};
  electron.shell.openExternal = async url => { opened.value = url; };
  globalThis.fetch = async (url) => {
    if (url === mod.ANTIGRAVITY_TOKEN_URL) return jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 });
    if (url.endsWith('/v1internal:loadCodeAssist')) return jsonResponse({ cloudaicompanionProject: 'project-from-google' });
    throw new Error(`unexpected URL ${url}`);
  };
  try {
    const login = service.startLogin();
    const state = (await waitForBrowserUrl(opened)).searchParams.get('state');
    assert.ok(state);
    assert.equal(await requestCallback(`/oauth-callback?code=wrong&state=${state}`, { host: 'evil.test' }), 400);
    assert.equal(await requestCallback(`http://evil.test/oauth-callback?code=wrong&state=${state}`, { host: 'localhost:51121' }), 400);
    assert.equal(await requestCallback('/oauth-callback?code=stale&state=old-attempt'), 400);
    assert.equal(await requestCallback('/oauth-callback?code=missing-state'), 400);
    assert.equal(service.getStatus().inProgress, true, 'unrelated callbacks must not consume the active login');
    assert.equal(await requestCallback(`/oauth-callback?code=auth-code&state=${state}`, { host: 'localhost:51121' }), 200);
    const tokens = await login;
    assert.equal(tokens.projectId, 'project-from-google');
    assert.equal(service.getStatus().signedIn, true);
    assert.equal(stored.current().projectId, 'project-from-google');
  } finally {
    service.signOut();
    service.dispose();
    service.getCredentialsManager = oldGetter;
    electron.shell.openExternal = oldOpen;
    globalThis.fetch = oldFetch;
  }
});

const validTokens = () => ({ accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3_600_000, projectId: 'p' });
const catalog = { models: { 'gemini-3-flash': { displayName: 'Flash', quotaInfo: { remainingFraction: 1 } } } };
const answer = JSON.stringify({ response: { candidates: [{ content: { parts: [{ text: 'answer' }] }, finishReason: 'STOP' }] } });
const collect = async stream => { let text = ''; for await (const chunk of stream) text += chunk; return text; };

test('failed disconnect preserves connected state until credentials are actually cleared', async () => {
  const mod = await loadService();
  const stored = storageWith(validTokens());
  const { service, oldGetter } = prepareService(mod, stored);
  const clear = stored.clearAntigravityOAuthTokens;
  stored.clearAntigravityOAuthTokens = () => false;
  try {
    assert.equal(service.signOut().success, false);
    assert.equal(service.getStatus().signedIn, true);
    assert.match(service.getStatus().error, /Disconnect failed/);
    assert.equal(await service.getAccessToken(), 'access');
    service.dispose();
    service.initialize();
    assert.equal(service.getStatus().signedIn, true, 'restart must agree with the failed disconnect status');
    stored.clearAntigravityOAuthTokens = clear;
    assert.equal(service.signOut().success, true);
    assert.equal(stored.current(), null);
    service.dispose();
    service.initialize();
    assert.equal(service.getStatus().signedIn, false, 'successful disconnect must survive restart');
  } finally { stored.clearAntigravityOAuthTokens = clear; cleanupService(service, oldGetter); }
});

test('only OAuth invalid_grant clears credentials; transient refresh and invalid expiry preserve them', async () => {
  const mod = await loadService();
  const oldFetch = globalThis.fetch;
  for (const [status, body, revoked] of [
    [503, { error: 'temporarily_unavailable', error_description: 'upstream session expired' }, false],
    [400, { error: 'invalid_client' }, false],
    [200, { access_token: 'new', expires_in: 0 }, false],
    [400, { error: 'invalid_grant' }, true],
  ]) {
    const stored = storageWith(validTokens());
    const { service, oldGetter } = prepareService(mod, stored);
    globalThis.fetch = async () => jsonResponse(body, status);
    try {
      await assert.rejects(service.refreshTokens(), error => error.code === (revoked ? 'auth_revoked' : 'token_refresh'));
      assert.equal(service.getStatus().signedIn, !revoked);
      assert.equal(stored.current()?.accessToken ?? null, revoked ? null : 'access');
    } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; }
  }
});

test('models and inference replay a 401 once with refreshed access; 403 retains the session', async () => {
  const mod = await loadService();
  const oldFetch = globalThis.fetch;
  for (const operation of ['models', 'stream']) {
    for (const status of [401, 403]) {
      const stored = storageWith(validTokens());
      const { service, oldGetter } = prepareService(mod, stored);
      let resourceCalls = 0;
      let refreshCalls = 0;
      globalThis.fetch = async (url, init) => {
        if (url === mod.ANTIGRAVITY_TOKEN_URL) {
          refreshCalls++;
          return jsonResponse({ access_token: 'refreshed', expires_in: 3600 });
        }
        resourceCalls++;
        assert.equal(init.headers.Authorization, `Bearer ${resourceCalls === 1 ? 'access' : 'refreshed'}`);
        if (resourceCalls === 1) return jsonResponse({ error: 'rejected' }, status);
        return operation === 'models' ? jsonResponse(catalog) : jsonResponse(JSON.parse(answer));
      };
      try {
        const pending = operation === 'models' ? service.getModels(true) : collect(service.stream({ model: 'gemini-3-flash', userPrompt: 'Question' }));
        if (status === 403) await assert.rejects(pending, error => error.status === 403);
        else assert.deepEqual(await pending, operation === 'models' ? [{ id: 'gemini-3-flash', label: 'Flash' }] : 'answer');
        assert.equal(resourceCalls, status === 401 ? 2 : 1);
        assert.equal(refreshCalls, status === 401 ? 1 : 0);
        assert.equal(stored.current().refreshToken, 'refresh', 'missing refresh token must retain the existing one');
        assert.equal(service.getStatus().signedIn, true);
      } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; }
    }
  }
});

test('disconnect blocks requests queued before token acquisition and discards late model discovery', async () => {
  const mod = await loadService();
  const oldFetch = globalThis.fetch;
  for (const operation of ['models', 'stream', 'late-models']) {
    const stored = storageWith(validTokens());
    const { service, oldGetter } = prepareService(mod, stored);
    let calls = 0;
    let release;
    globalThis.fetch = async () => {
      calls++;
      await new Promise(resolve => { release = resolve; });
      return jsonResponse(catalog);
    };
    try {
      const pending = operation === 'stream' ? collect(service.stream({ model: 'gemini-3-flash', userPrompt: 'Q' })) : service.getModels(true);
      if (operation === 'late-models') await delay(5);
      service.signOut();
      release?.();
      await assert.rejects(pending, error => error.code === 'cancelled');
      assert.equal(calls, operation === 'late-models' ? 1 : 0);
      assert.equal(service.cachedModels, null);
      assert.equal(stored.current(), null);
    } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; }
  }
});

test('revocation during a 401 retry reports authentication failure instead of user cancellation', async () => {
  const mod = await loadService();
  const oldFetch = globalThis.fetch;
  for (const operation of ['models', 'stream']) {
    const { service, oldGetter } = prepareService(mod, storageWith(validTokens()));
    globalThis.fetch = async url => url === mod.ANTIGRAVITY_TOKEN_URL
      ? jsonResponse({ error: 'invalid_grant' }, 400) : jsonResponse({}, 401);
    try {
      const pending = operation === 'models' ? service.getModels(true) : collect(service.stream({ model: 'gemini-3-flash', userPrompt: 'Q' }));
      await assert.rejects(pending, error => error.code === 'auth_revoked');
      assert.equal(service.getStatus().signedIn, false);
    } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; }
  }
});

test('disconnect aborts a stream after headers and never returns buffered stale text', async () => {
  const mod = await loadService();
  const { service, oldGetter } = prepareService(mod, storageWith(validTokens()));
  const oldFetch = globalThis.fetch;
  let requestSignal;
  globalThis.fetch = async (_url, init) => {
    requestSignal = init.signal;
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${answer}\n\n`));
      init.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
    } }));
  };
  try {
    const stream = service.stream({ model: 'gemini-3-flash', userPrompt: 'Q' });
    assert.equal((await stream.next()).value, 'answer');
    const pending = stream.next();
    service.signOut();
    await assert.rejects(pending, error => error.code === 'cancelled');
    assert.equal(requestSignal.aborted, true);
  } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; }
});

test('DNS resolution failures retry, other network and HTTP failures do not', async () => {
  const mod = await loadService();
  const oldFetch = globalThis.fetch;
  for (const failure of ['ENOTFOUND', 'ENETUNREACH', 'http']) {
    const { service, oldGetter } = prepareService(mod, storageWith(validTokens()));
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls > 1) return jsonResponse(catalog);
      if (failure === 'http') return jsonResponse({}, 503);
      throw new TypeError('fetch failed', { cause: { code: failure } });
    };
    try {
      if (failure === 'ENOTFOUND') assert.equal((await service.getModels(true)).length, 1);
      else await assert.rejects(service.getModels(true));
      assert.equal(calls, failure === 'ENOTFOUND' ? 2 : 1);
      assert.deepEqual([12, 4, 3, 2, 1].map(mod.dnsRetryDelayMillis), [250, 250, 500, 1000, 2000]);
    } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; }
  }
});

test('callback handles denial, missing code, cancellation and browser failure with cleanup', async () => {
  const mod = await loadService();
  const oldFetch = globalThis.fetch;
  const oldOpen = fakeElectron.shell.openExternal;
  for (const scenario of ['denied', 'missing-code', 'cancel', 'browser']) {
    const stored = storageWith(null);
    const { service, oldGetter } = prepareService(mod, stored);
    const opened = {};
    let networkCalls = 0;
    fakeElectron.shell.openExternal = async url => {
      opened.value = url;
      if (scenario === 'browser') throw new Error('browser unavailable');
    };
    globalThis.fetch = async () => { networkCalls++; throw new Error('unexpected exchange'); };
    try {
      const login = service.startLogin();
      const rejected = assert.rejects(login, error => error.code === (scenario === 'cancel' ? 'cancelled' : scenario === 'browser' ? 'browser' : 'callback'));
      const url = await waitForBrowserUrl(opened);
      const state = url.searchParams.get('state');
      if (scenario === 'cancel') service.cancelLogin();
      else if (scenario !== 'browser') {
        assert.equal(await requestCallback('/oauth-callback', {}, 'POST'), 405);
        const query = scenario === 'denied' ? `error=access_denied&state=${state}` : `state=${state}`;
        await requestCallback(`/oauth-callback?${query}`);
      }
      await rejected;
      assert.equal(networkCalls, 0);
      assert.equal(stored.current(), null);
      assert.equal(service.getStatus().inProgress, false);
      await assertCallbackPortFree();
    } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; fakeElectron.shell.openExternal = oldOpen; }
  }
});

test('busy callback port fails before opening the browser', async () => {
  const mod = await loadService();
  const { service, oldGetter } = prepareService(mod, storageWith(null));
  const blocker = http.createServer();
  const oldOpen = fakeElectron.shell.openExternal;
  let opened = false;
  fakeElectron.shell.openExternal = async () => { opened = true; };
  try {
    await new Promise((resolve, reject) => { blocker.once('error', reject); blocker.listen(51121, '127.0.0.1', resolve); });
    await assert.rejects(service.startLogin(), /port is busy/);
    assert.equal(opened, false);
  } finally {
    await new Promise(resolve => blocker.close(resolve));
    cleanupService(service, oldGetter);
    fakeElectron.shell.openExternal = oldOpen;
  }
});

test('OAuth exchange and onboarding use reference headers, PKCE verifier, selected tier and account project', async () => {
  const mod = await loadService();
  const stored = storageWith(null);
  const { service, oldGetter } = prepareService(mod, stored);
  const oldFetch = globalThis.fetch;
  const oldOpen = fakeElectron.shell.openExternal;
  const opened = {};
  let polls = 0;
  fakeElectron.shell.openExternal = async url => { opened.value = url; };
  globalThis.fetch = async (url, init) => {
    if (url === mod.ANTIGRAVITY_TOKEN_URL) {
      const form = new URLSearchParams(init.body);
      assert.equal(form.get('redirect_uri'), mod.ANTIGRAVITY_REDIRECT_URI);
      assert.equal(form.get('code'), 'code');
      assert.equal(form.get('client_secret'), mod.ANTIGRAVITY_CLIENT_SECRET);
      assert.equal(crypto.createHash('sha256').update(form.get('code_verifier')).digest('base64url'), new URL(opened.value).searchParams.get('code_challenge'));
      return jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 });
    }
    assert.equal(init.headers.Authorization, 'Bearer access');
    assert.equal(init.headers['User-Agent'], mod.GOOGLE_API_USER_AGENT);
    const body = JSON.parse(init.body);
    assert.equal(body.metadata.ideType, 'ANTIGRAVITY');
    if (url.endsWith(':loadCodeAssist')) return jsonResponse({ allowedTiers: [{ id: 'chosen-tier', isDefault: true }] });
    assert.ok(url.endsWith(':onboardUser'));
    assert.equal(body.tierId, 'chosen-tier');
    polls++;
    return jsonResponse(polls === 1 ? { done: false } : { done: true, response: { cloudaicompanionProject: { id: 'own-project' } } });
  };
  try {
    const login = service.startLogin();
    const url = await waitForBrowserUrl(opened);
    await requestCallback(`/oauth-callback?code=code&state=${url.searchParams.get('state')}`);
    assert.equal((await login).projectId, 'own-project');
    assert.equal(polls, 2);
    assert.equal(stored.current().projectId, 'own-project');
    await assertCallbackPortFree();
  } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; fakeElectron.shell.openExternal = oldOpen; }
});

test('Voice-app project fallback requires model access and preserves discovered projects', async () => {
  const mod = await loadService();
  const oldFetch = globalThis.fetch;
  const oldOpen = fakeElectron.shell.openExternal;
  const reason = 'This client is no longer supported for Gemini Code Assist for individuals.';
  for (const [projectId, modelStatus, modelBody, expectedProject] of [
    [null, 200, catalog, mod.ANTIGRAVITY_DEFAULT_PROJECT_ID],
    [null, 403, {}, null],
    [null, 200, { models: {} }, null],
    ['paid-project', 200, catalog, 'paid-project'],
  ]) {
    const stored = storageWith(null);
    const { service, oldGetter } = prepareService(mod, stored);
    const opened = {};
    let onboardCalls = 0;
    let modelCalls = 0;
    fakeElectron.shell.openExternal = async url => { opened.value = url; };
    globalThis.fetch = async (url, init) => {
      if (url === mod.ANTIGRAVITY_TOKEN_URL) return jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 });
      if (url.endsWith(':loadCodeAssist')) return jsonResponse({
        allowedTiers: [{ id: 'standard-tier', isDefault: true, userDefinedCloudaicompanionProject: true }],
        ineligibleTiers: [{ reasonCode: 'UNSUPPORTED_CLIENT', reasonMessage: reason }],
      });
      if (url.endsWith(':fetchAvailableModels')) {
        modelCalls++;
        assert.equal(JSON.parse(init.body).project, 'rising-fact-p41fc');
        assert.equal(init.headers.Authorization, 'Bearer access');
        assert.equal(init.headers['User-Agent'], mod.buildAntigravityUserAgent(process.platform, process.arch));
        return jsonResponse(modelBody, modelStatus);
      }
      assert.ok(url.endsWith(':onboardUser'));
      onboardCalls++;
      return jsonResponse({ done: true, response: { cloudaicompanionProject: projectId ? { id: projectId } : {} } });
    };
    try {
      const login = service.startLogin();
      const outcome = expectedProject ? login : assert.rejects(login);
      const url = await waitForBrowserUrl(opened);
      await requestCallback(`/oauth-callback?code=code&state=${url.searchParams.get('state')}`);
      await outcome;
      assert.equal(onboardCalls, 1);
      assert.equal(modelCalls, projectId ? 0 : 1);
      assert.equal(stored.current()?.projectId ?? null, expectedProject);
      assert.equal(service.getStatus().signedIn, Boolean(expectedProject));
      await assertCallbackPortFree();
    } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; fakeElectron.shell.openExternal = oldOpen; }
  }
});

// The Voice-app project fallback is for ONE condition: onboarding completed and
// the account has no project. responseJson stamps 'setup' on 401/403/429/5xx and
// invalid JSON too, and the fallback originally caught all of them — so signing
// in during a transient Google 500 adopted the shared project and saveToStorage
// PERSISTED it, pinning a user who owns a real Code Assist project to it forever
// (nothing re-runs discovery short of a sign-out).
test('a transient onboarding failure does NOT adopt the shared project', async () => {
  const mod = await loadService();
  const oldFetch = globalThis.fetch;
  const oldOpen = fakeElectron.shell.openExternal;
  for (const [label, status, body] of [
    ['500 Google unavailable', 500, {}],
    ['429 quota', 429, {}],
    ['401 rejected', 401, {}],
    ['invalid JSON', 200, null],
  ]) {
    const stored = storageWith(null);
    const { service, oldGetter } = prepareService(mod, stored);
    const opened = {};
    let modelCalls = 0;
    fakeElectron.shell.openExternal = async url => { opened.value = url; };
    globalThis.fetch = async (url) => {
      if (url === mod.ANTIGRAVITY_TOKEN_URL) return jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 });
      if (url.endsWith(':loadCodeAssist')) return jsonResponse({ allowedTiers: [{ id: 'standard-tier', isDefault: true }] });
      if (url.endsWith(':fetchAvailableModels')) { modelCalls++; return jsonResponse({}); }
      // onboardUser fails transiently.
      return body === null
        ? new Response('<html>502</html>', { status: 200, headers: { 'Content-Type': 'application/json' } })
        : jsonResponse(body, status);
    };
    try {
      const login = service.startLogin();
      const url = await waitForBrowserUrl(opened);
      const rejected = assert.rejects(login);
      await requestCallback(`/oauth-callback?code=code&state=${url.searchParams.get('state')}`);
      await rejected;
      assert.equal(modelCalls, 0, `${label}: the fallback must not even probe the shared project`);
      assert.equal(stored.current(), null, `${label}: nothing may be persisted`);
      assert.equal(service.getStatus().signedIn, false, `${label}: the session must not be adopted`);
      await assertCallbackPortFree();
    } finally { cleanupService(service, oldGetter); globalThis.fetch = oldFetch; fakeElectron.shell.openExternal = oldOpen; }
  }
});

test.after(() => { Module._load = originalModuleLoad; });

test('Antigravity 403 VALIDATION_REQUIRED becomes an in-app Verify account step with Google\'s own link', async () => {
  const mod = await loadService();
  const verifyUrl = 'https://accounts.google.com/v3/signin/continue?plt=TEST&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';
  // Shape of the live 403 measured 2026-12-13 on daily-cloudcode-pa and cloudcode-pa.
  const body = (url) => JSON.stringify({ error: { code: 403, message: 'Verify your account to continue.', status: 'PERMISSION_DENIED', details: [{
    '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'VALIDATION_REQUIRED', domain: 'cloudcode-pa.googleapis.com',
    metadata: { validation_url_link_text: 'Verify your account', validation_url: url, validation_error_message: 'Verify your account to continue.' },
  }] } });
  assert.deepEqual(mod.parseAntigravityVerification(body(verifyUrl)), { url: verifyUrl });
  // A link to any other host is dropped (the step still shows, with Google's sign-in home).
  assert.deepEqual(mod.parseAntigravityVerification(body('https://evil.example/verify')), {});
  assert.equal(mod.parseAntigravityVerification(JSON.stringify({ error: { code: 403, message: 'Forbidden' } })), null);
  assert.equal(mod.parseAntigravityVerification('not json'), null);

  const stored = storageWith(validTokens());
  const { service, oldGetter } = prepareService(mod, stored);
  const oldFetch = globalThis.fetch;
  const oldOpen = fakeElectron.shell.openExternal;
  const opened = [];
  fakeElectron.shell.openExternal = async (url) => { opened.push(url); };
  let verified = false;
  const statuses = [];
  service.on('status-changed', s => statuses.push(s));
  globalThis.fetch = async (url) => {
    if (url.endsWith(':fetchAvailableModels')) return jsonResponse({ models: {} });
    return verified ? jsonResponse(JSON.parse(answer)) : new Response(body(verifyUrl), { status: 403, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    await assert.rejects(collect(service.stream({ model: 'gemini-3-flash', userPrompt: 'Hi' })),
      e => e.code === 'verification_required' && e.message === mod.ANTIGRAVITY_VERIFY_MESSAGE);
    assert.equal(service.getStatus().verificationRequired, true);
    assert.equal(service.getStatus().error, mod.ANTIGRAVITY_VERIFY_MESSAGE);
    assert.equal(statuses.at(-1).verificationRequired, true);
    assert.deepEqual(await service.openVerification(), { success: true });
    assert.deepEqual(opened, [verifyUrl]);
    // Once Google answers, the step and its message go away.
    verified = true;
    assert.equal(await collect(service.stream({ model: 'gemini-3-flash', userPrompt: 'Hi' })), 'answer');
    assert.equal(service.getStatus().verificationRequired, undefined);
    assert.equal(service.getStatus().error, undefined);
    // A plain 403 keeps the old message and no verify step.
    verified = false;
    globalThis.fetch = async () => new Response('{"error":{"code":403,"message":"Forbidden"}}', { status: 403 });
    await assert.rejects(collect(service.stream({ model: 'gemini-3-flash', userPrompt: 'Hi' })), /not permitted to use Antigravity/);
    assert.equal(service.getStatus().verificationRequired, undefined);
  } finally {
    fakeElectron.shell.openExternal = oldOpen;
    globalThis.fetch = oldFetch;
    cleanupService(service, oldGetter);
  }
});

test('Antigravity verify step is wired: IPC channel, preload, types and the Settings card button', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  assert.match(read('electron/ipcHandlers.ts'), /safeHandle\('antigravity:open-verification', \(\) => antigravity\.openVerification\(\)\)/);
  assert.match(read('electron/preload.ts'), /antigravityOpenVerification: \(\) => ipcRenderer\.invoke\('antigravity:open-verification'\)/);
  for (const p of ['electron/preload.ts', 'src/types/electron.d.ts']) {
    assert.match(read(p), /antigravityOpenVerification: \(\) => Promise<\{ success: boolean; error\?: string \}>/);
    assert.match(read(p), /antigravityStatus: \(\) => Promise<\{[^}]*verificationRequired\?: boolean \}>/);
  }
  const card = read('src/components/settings/AIProvidersSettings.tsx');
  assert.match(card, /antigravityStatus\.verificationRequired \?/);
  assert.match(card, /window\.electronAPI\.antigravityOpenVerification\?\.\(\)/);
  assert.match(card, /t\('Verify account'\)/);
});

// The limit counts from the last piece: 60 s in all cut every answer that was still being written then (2026-12-26).
for (const [name, seconds, silentAfter, expected] of [
  ['an answer that is written for 75 s arrives whole', 75, Infinity, 75],
  ['an answer that falls silent is given up after 60 s', 75, 20, /timed out/],
]) {
  test(name, async (t) => {
    const mod = await loadService();
    const { service, oldGetter } = prepareService(mod, storageWith({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000, projectId: 'p' }));
    const oldFetch = globalThis.fetch;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let body;
    globalThis.fetch = async (_url, init) => new Response(new ReadableStream({
      start(controller) { body = controller; init.signal.addEventListener('abort', () => { try { controller.error(new DOMException('Aborted', 'AbortError')); } catch { /* closed */ } }, { once: true }); },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    try {
      const got = []; let failed = null;
      const reading = (async () => { for await (const piece of service.stream({ model: 'gemini-3-flash', userPrompt: 'Q' })) got.push(piece); })().catch((error) => { failed = error; });
      const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(setImmediate); };
      await settle();
      let second = 0;
      for (; second < 200 && !failed && got.length < seconds; second += 1) {
        t.mock.timers.tick(1000);
        await settle();
        if (second < silentAfter && !failed) body.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ response: { candidates: [{ content: { parts: [{ text: 'x' }] } }] } })}\n\n`));
        await settle();
      }
      if (typeof expected === 'number') { body.close(); await reading; assert.equal(failed, null); assert.equal(got.length, expected); }
      else { await reading; assert.match(String(failed?.message), expected); assert.equal(second, silentAfter + 60); }
    } finally {
      globalThis.fetch = oldFetch;
      cleanupService(service, oldGetter);
    }
  });
}
