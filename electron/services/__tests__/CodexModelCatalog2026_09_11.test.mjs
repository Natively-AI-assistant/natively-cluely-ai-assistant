// Issue #558 — the Codex model picker was four hardcoded ids and the shipped
// defaults were gpt-5.4 / gpt-5.3-codex. Live on 2026-09-11, with a ChatGPT
// sign-in, the backend rejected three of the four presets and both defaults:
// "The '<id>' model is not supported when using Codex with a ChatGPT account." The picker now reads the installation's own
// catalogue — `$CODEX_HOME/models_cache.json`, which the CLI refreshes from the
// same backend Natively calls — and falls back to the built-in presets only
// when no catalogue exists (most users never install the CLI: Natively signs in
// to ChatGPT itself).
//
// Every OS-facing input (env, home dir, path flavour, file reader) is injected,
// so both the macOS and Windows resolution branches run on either host without
// touching process.platform.
//
// Run via: npm run build:electron && node --test electron/services/__tests__/CodexModelCatalog2026_09_11.test.mjs

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');

const catalogMod = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/CodexModelCatalog.js')).href);
const {
  resolveCodexHome,
  parseCodexModelsCache,
  readCodexModelCatalog,
  fetchCodexModelCatalog,
  discoverCodexModelCatalog,
  resolveCodexClientVersion,
  resolveCodexCatalogCredential,
  resetCodexModelCatalogCache,
  buildCodexModelsUrl,
  DEFAULT_CODEX_CLIENT_VERSION,
  CHATGPT_UNSUPPORTED_CODEX_MODELS,
  isChatGptUnsupportedCodexModel,
} = catalogMod;
const cliMod = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/CodexCliService.js')).href);
const { CodexCliService, chatGptCompatibleModel, DEFAULT_CODEX_CLI_CONFIG, CODEX_NOT_SIGNED_IN_MESSAGE, isCodexAuthError } = cliMod;
// src/utils/modelUtils.ts is imported for REAL (node >= 22.6 strips the types).
// file:// URL, not a bare path — a bare `C:\…` import throws on Windows.
const modelUtils = await import(pathToFileURL(path.join(root, 'src/utils/modelUtils.ts')).href);
const { CODEX_CLI_MODEL, CODEX_CLI_MODEL_PRESETS, codexModelOptions, getCodexCliModelDisplayName } = modelUtils;

// Shape of the file the Codex CLI writes (trimmed to the fields we read; the
// real file carries ~30 more per model).
const CACHE = JSON.stringify({
  fetched_at: '2026-08-15T08:21:05.413810Z',
  client_version: '0.148.0',
  models: [
    { slug: 'gpt-5.4-mini', display_name: 'GPT-5.4-Mini', visibility: 'list', priority: 23 },
    { slug: 'codex-auto-review', display_name: 'Codex Auto Review', visibility: 'hide', priority: 43 },
    { slug: 'gpt-5.6-terra', display_name: 'GPT-5.6-Terra', visibility: 'list', priority: 2 },
    { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6-Luna', visibility: 'list', priority: 7 },
    { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', priority: 5 },
  ],
});

describe('resolveCodexHome', () => {
  test('macOS: defaults to ~/.codex', () => {
    assert.equal(resolveCodexHome({}, '/Users/ana', path.posix), '/Users/ana/.codex');
  });

  test('Windows: defaults to %USERPROFILE%\\.codex', () => {
    assert.equal(resolveCodexHome({}, 'C:\\Users\\Ana Maria', path.win32), 'C:\\Users\\Ana Maria\\.codex');
  });

  test('CODEX_HOME wins on both platforms, surrounding whitespace ignored', () => {
    assert.equal(resolveCodexHome({ CODEX_HOME: '  /opt/codex ' }, '/Users/ana', path.posix), '/opt/codex');
    assert.equal(resolveCodexHome({ CODEX_HOME: 'D:\\tools\\codex' }, 'C:\\Users\\Ana', path.win32), 'D:\\tools\\codex');
  });

  test('a blank CODEX_HOME falls back to the home-dir default', () => {
    assert.equal(resolveCodexHome({ CODEX_HOME: '   ' }, '/Users/ana', path.posix), '/Users/ana/.codex');
  });
});

describe('parseCodexModelsCache', () => {
  test('keeps only models the CLI itself lists, in the CLI\'s priority order', () => {
    assert.deepEqual(parseCodexModelsCache(CACHE).models, [
      { id: 'gpt-5.6-terra', name: 'GPT-5.6-Terra' },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6-Luna' },
    ]);
  });

  test('drops listed models the backend rejects for a ChatGPT account', () => {
    // The real cache listed gpt-5.4-mini (visibility "list"); a live request with
    // a ChatGPT sign-in was refused. The catalogue alone is not proof of use.
    const ids = parseCodexModelsCache(CACHE).models.map((m) => m.id);
    assert.ok(!ids.includes('gpt-5.4-mini'));
    assert.ok(isChatGptUnsupportedCodexModel(' GPT-5.4-Mini '));
    // gpt-5.5 answered on 2026-09-11 and was refused on 2026-10-25.
    assert.ok(!ids.includes('gpt-5.5'));
    assert.ok(isChatGptUnsupportedCodexModel('gpt-5.5'));
    assert.ok(!isChatGptUnsupportedCodexModel('gpt-5.6-luna'));
  });

  test('carries fetched_at / client_version so the UI can say how old the list is', () => {
    const parsed = parseCodexModelsCache(CACHE);
    assert.equal(parsed.fetchedAt, '2026-08-15T08:21:05.413810Z');
    assert.equal(parsed.clientVersion, '0.148.0');
  });

  test('a model without display_name is named by its slug', () => {
    const raw = JSON.stringify({ models: [{ slug: 'gpt-9', visibility: 'list' }] });
    assert.deepEqual(parseCodexModelsCache(raw).models, [{ id: 'gpt-9', name: 'gpt-9' }]);
  });

  test('malformed or empty input yields null, never a throw', () => {
    assert.equal(parseCodexModelsCache('not json'), null);
    assert.equal(parseCodexModelsCache('{}'), null);
    assert.equal(parseCodexModelsCache(JSON.stringify({ models: [] })), null);
    assert.equal(parseCodexModelsCache(JSON.stringify({ models: [{ visibility: 'list' }, { slug: 'x', visibility: 'hide' }] })), null);
  });
});

describe('readCodexModelCatalog', () => {
  test('macOS: reads models_cache.json from the resolved Codex home', async () => {
    const reads = [];
    const catalog = await readCodexModelCatalog({
      env: {}, homeDir: '/Users/ana', pathImpl: path.posix,
      readFile: async (p) => { reads.push(p); return CACHE; },
    });
    assert.deepEqual(reads, ['/Users/ana/.codex/models_cache.json']);
    assert.equal(catalog.source, 'codex-cli');
    assert.equal(catalog.models[0].id, 'gpt-5.6-terra');
  });

  test('Windows: reads models_cache.json from %USERPROFILE%\\.codex', async () => {
    const reads = [];
    const catalog = await readCodexModelCatalog({
      env: {}, homeDir: 'C:\\Users\\Ana Maria', pathImpl: path.win32,
      readFile: async (p) => { reads.push(p); return CACHE; },
    });
    assert.deepEqual(reads, ['C:\\Users\\Ana Maria\\.codex\\models_cache.json']);
    assert.equal(catalog.source, 'codex-cli');
  });

  test('no CLI installed (ENOENT) is "unavailable", not an error', async () => {
    const catalog = await readCodexModelCatalog({
      env: {}, homeDir: '/Users/ana', pathImpl: path.posix,
      readFile: async () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; },
    });
    assert.equal(catalog.source, 'unavailable');
    assert.deepEqual(catalog.models, []);
  });

  test('an unreadable or corrupt cache is "unavailable" too', async () => {
    const corrupt = await readCodexModelCatalog({
      env: {}, homeDir: '/Users/ana', pathImpl: path.posix, readFile: async () => '{"models":',
    });
    assert.equal(corrupt.source, 'unavailable');
    const denied = await readCodexModelCatalog({
      env: {}, homeDir: '/Users/ana', pathImpl: path.posix,
      readFile: async () => { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; },
    });
    assert.equal(denied.source, 'unavailable');
  });
});

describe('codexModelOptions (renderer)', () => {
  test('uses the installed CLI\'s catalogue when one was found', () => {
    const catalogue = parseCodexModelsCache(CACHE).models;
    assert.deepEqual(codexModelOptions({ source: 'codex-cli', models: catalogue }), catalogue);
  });

  test('falls back to the built-in presets without a catalogue (CLI not installed, old preload)', () => {
    assert.deepEqual(codexModelOptions({ source: 'unavailable', models: [] }), CODEX_CLI_MODEL_PRESETS);
    assert.deepEqual(codexModelOptions(undefined), CODEX_CLI_MODEL_PRESETS);
    assert.deepEqual(codexModelOptions(null), CODEX_CLI_MODEL_PRESETS);
  });
});

describe('presets and defaults', () => {
  test('no preset, and not the default, is a model the ChatGPT backend rejects', () => {
    // The renderer preset list and the main-process deny list live in different
    // bundles; this is what keeps them apart.
    for (const m of CODEX_CLI_MODEL_PRESETS) assert.ok(!CHATGPT_UNSUPPORTED_CODEX_MODELS.has(m.id), m.id);
    assert.ok(!CHATGPT_UNSUPPORTED_CODEX_MODELS.has(DEFAULT_CODEX_CLI_CONFIG.model));
  });

  test('the shipped default is a preset, so the model list never opens on an unlisted id', () => {
    const ids = CODEX_CLI_MODEL_PRESETS.map((m) => m.id);
    assert.ok(ids.includes(DEFAULT_CODEX_CLI_CONFIG.model), DEFAULT_CODEX_CLI_CONFIG.model);
  });

  test('catalogue-era ids resolve to real names on surfaces without catalogue access', () => {
    assert.equal(getCodexCliModelDisplayName('codex-cli:gpt-5.6-terra'), 'GPT-5.6 Terra');
    assert.equal(getCodexCliModelDisplayName('codex-cli:gpt-5.6-luna'), 'GPT-5.6 Luna');
  });
});

describe('persisted ChatGPT-incompatible models', () => {
  test('persisted ChatGPT-rejected models are replaced by the defaults on load', () => {
    // main.ts used to fall back to spark for an unset fast model, gpt-5.4 /
    // gpt-5.3-codex were the shipped defaults, and the Settings card persists
    // the whole config on sign-in — all of them are sitting in real settings
    // files (the reporter's had fastModel gpt-5.4). Every call with them 400s.
    for (const id of CHATGPT_UNSUPPORTED_CODEX_MODELS) {
      const cfg = CodexCliService.normalizeConfig({ model: id, fastModel: id });
      assert.equal(cfg.model, DEFAULT_CODEX_CLI_CONFIG.model, id);
      // The retired fast model is dropped on load, not carried forward (2026-09-26).
      assert.equal('fastModel' in cfg, false, id);
    }
  });

  test('a saved gpt-5.5, the default before 2026-10-25, loads as gpt-5.6-luna', () => {
    // Every Codex call with it was refused: "The 'gpt-5.5' model is not
    // supported when using Codex with a ChatGPT account." (live, 2026-10-25).
    assert.equal(CodexCliService.normalizeConfig({ enabled: true, model: 'gpt-5.5' }).model, 'gpt-5.6-luna');
    assert.equal(DEFAULT_CODEX_CLI_CONFIG.model, 'gpt-5.6-luna');
  });

  test('a picked codex-cli:<rejected> runs the configured model instead (LLMHelper.getSelectedCodexCliModel)', () => {
    assert.equal(chatGptCompatibleModel('gpt-5.3-codex-spark', 'gpt-5.6-luna'), 'gpt-5.6-luna');
    assert.equal(chatGptCompatibleModel('GPT-5.4', 'gpt-5.6-luna'), 'gpt-5.6-luna');
    assert.equal(chatGptCompatibleModel('gpt-5.5', 'gpt-5.6-luna'), 'gpt-5.6-luna');
    assert.equal(chatGptCompatibleModel('', 'gpt-5.6-luna'), 'gpt-5.6-luna');
    assert.equal(chatGptCompatibleModel(' gpt-5.6-terra ', 'gpt-5.6-luna'), 'gpt-5.6-terra');
  });

  test('any other persisted model is kept as chosen, listed or not', () => {
    const cfg = CodexCliService.normalizeConfig({ model: 'gpt-5.6-luna' });
    assert.equal(cfg.model, 'gpt-5.6-luna');
  });

  test('startup restore has no model literals of its own — normalizeConfig owns the defaults', () => {
    // A second copy of the defaults in main.ts is how spark shipped as the
    // fast model while DEFAULT_CODEX_CLI_CONFIG said gpt-5.3-codex.
    const src = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    const start = src.indexOf('llmHelper.setCodexCliConfig({');
    assert.ok(start >= 0, 'startup setCodexCliConfig call not found');
    const block = src.slice(start, src.indexOf('});', start));
    assert.doesNotMatch(block, /['"]gpt-/);
  });
});

describe('wording', () => {
  test('the provider is not labelled as a local CLI transport', () => {
    assert.equal(CODEX_CLI_MODEL.name, 'OpenAI Codex');
    assert.doesNotMatch(CODEX_CLI_MODEL.desc, /local|cli/i);
  });

  test('the signed-out error names both ways in (Settings, or `codex login`) and still matches isCodexAuthError', () => {
    assert.match(CODEX_NOT_SIGNED_IN_MESSAGE, /^Not signed in to ChatGPT/);
    assert.match(CODEX_NOT_SIGNED_IN_MESSAGE, /codex login/);
    assert.ok(isCodexAuthError(new Error(CODEX_NOT_SIGNED_IN_MESSAGE)));
  });
});

describe('live Codex backend model discovery', () => {
  beforeEach(() => resetCodexModelCatalogCache());

  const LIVE_CATALOG = JSON.stringify({
    models: [
      { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2 Astra', visibility: 'list', priority: 1 },
      { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6 Luna', visibility: 'list', priority: 2 },
      { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', priority: 3 },
      { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hide', priority: 4 },
    ],
  });

  test('resolveCodexClientVersion and buildCodexModelsUrl support env overrides', () => {
    assert.equal(resolveCodexClientVersion({}), DEFAULT_CODEX_CLIENT_VERSION);
    assert.equal(resolveCodexClientVersion({ NATIVELY_CODEX_CLIENT_VERSION: '0.199.1' }), '0.199.1');
    assert.equal(resolveCodexClientVersion({ NATIVELY_CODEX_CLIENT_VERSION: 'bad-version' }), DEFAULT_CODEX_CLIENT_VERSION);
    assert.equal(
      buildCodexModelsUrl('0.199.1'),
      'https://chatgpt.com/backend-api/codex/models?client_version=0.199.1',
    );
  });

  test('fetchCodexModelCatalog sends Codex auth headers and filters unsupported models', async () => {
    let seenUrl = '';
    let seenHeaders = {};
    const catalog = await fetchCodexModelCatalog({
      env: {},
      getCredential: async () => ({ source: 'natively', accessToken: 'tok-1', accountId: 'acct-9' }),
      fetchImpl: async (url, init) => {
        seenUrl = String(url);
        seenHeaders = init?.headers || {};
        return new Response(LIVE_CATALOG, { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    assert.equal(seenUrl, buildCodexModelsUrl(DEFAULT_CODEX_CLIENT_VERSION));
    assert.equal(seenHeaders.Authorization, 'Bearer tok-1');
    assert.equal(seenHeaders.originator, 'codex_cli_rs');
    assert.equal(seenHeaders['chatgpt-account-id'], 'acct-9');
    assert.equal(catalog.source, 'codex-cli');
    assert.deepEqual(catalog.models, [
      { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
    ]);
  });

  test('fetchCodexModelCatalog refreshes once on 401 for natively OAuth, never for codex-cli', async () => {
    let refreshCount = 0;
    let calls = 0;
    const retried = await fetchCodexModelCatalog({
      getCredential: async () => ({ source: 'natively', accessToken: 'stale-tok', accountId: 'acct-1' }),
      refreshCredential: async () => {
        refreshCount += 1;
        return { source: 'natively', accessToken: 'fresh-tok', accountId: 'acct-1' };
      },
      fetchImpl: async (_url, init) => {
        calls += 1;
        if (calls === 1) return new Response('{}', { status: 401 });
        assert.equal(init?.headers?.Authorization, 'Bearer fresh-tok');
        return new Response(LIVE_CATALOG, { status: 200 });
      },
    });
    assert.equal(refreshCount, 1);
    assert.equal(calls, 2);
    assert.equal(retried.models[0].id, 'gpt-6.2-astra');

    let cliRefreshCount = 0;
    const cliResult = await fetchCodexModelCatalog({
      getCredential: async () => ({ source: 'codex-cli', accessToken: 'cli-tok' }),
      refreshCredential: async () => {
        cliRefreshCount += 1;
        return { source: 'natively', accessToken: 'nope' };
      },
      fetchImpl: async () => new Response('{}', { status: 401 }),
    });
    assert.equal(cliRefreshCount, 0);
    assert.equal(cliResult, null);
  });

  test('discoverCodexModelCatalog prefers live catalog and falls back to local cache then unavailable', async () => {
    const liveWins = await discoverCodexModelCatalog({
      env: {},
      homeDir: '/Users/ana',
      pathImpl: path.posix,
      readFile: async () => CACHE,
      getCredential: async () => ({ source: 'natively', accessToken: 'tok-1' }),
      fetchImpl: async () => new Response(LIVE_CATALOG, { status: 200 }),
    });
    assert.equal(liveWins.source, 'codex-cli');
    assert.equal(liveWins.models[0].id, 'gpt-6.2-astra');

    resetCodexModelCatalogCache(); // no earlier live list for this account
    const fallbackOnError = await discoverCodexModelCatalog({
      env: {},
      homeDir: '/Users/ana',
      pathImpl: path.posix,
      readFile: async () => CACHE,
      getCredential: async () => ({ source: 'natively', accessToken: 'tok-1' }),
      fetchImpl: async () => new Response('error', { status: 500 }),
    });
    assert.equal(fallbackOnError.source, 'codex-cli');
    assert.equal(fallbackOnError.models[0].id, 'gpt-5.6-terra');

    resetCodexModelCatalogCache(); // no earlier live list for this account
    const fallbackOnThrow = await discoverCodexModelCatalog({
      env: {},
      homeDir: '/Users/ana',
      pathImpl: path.posix,
      readFile: async () => CACHE,
      getCredential: async () => ({ source: 'natively', accessToken: 'tok-1' }),
      fetchImpl: async () => { throw new Error('offline'); },
    });
    assert.equal(fallbackOnThrow.source, 'codex-cli');
    assert.equal(fallbackOnThrow.models[0].id, 'gpt-5.6-terra');

    const bothUnavailable = await discoverCodexModelCatalog({
      env: {},
      homeDir: '/Users/ana',
      pathImpl: path.posix,
      readFile: async () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; },
      getCredential: async () => null,
      fetchImpl: async () => { throw new Error('should not be called'); },
    });
    assert.equal(bothUnavailable.source, 'unavailable');
    assert.deepEqual(bothUnavailable.models, []);
  });

  // Live on 2026-12-13 the backend listed fewer models for an older
  // client_version (0.175.0 omitted gpt-6.3-astra that 0.177.1 listed).
  test('an installed CLI newer than the default raises client_version, never lowers it', async () => {
    assert.equal(resolveCodexClientVersion({}, '9.0.0'), '9.0.0');
    assert.equal(resolveCodexClientVersion({}, '0.1.0'), DEFAULT_CODEX_CLIENT_VERSION);
    assert.equal(resolveCodexClientVersion({}, 'junk'), DEFAULT_CODEX_CLIENT_VERSION);
    assert.equal(resolveCodexClientVersion({ NATIVELY_CODEX_CLIENT_VERSION: '0.150.0' }, '9.0.0'), '0.150.0');

    let seenUrl = '';
    await discoverCodexModelCatalog({
      env: {},
      homeDir: '/Users/ana',
      pathImpl: path.posix,
      readFile: async () => CACHE.replace('"0.148.0"', '"9.1.2"'),
      getCredential: async () => ({ source: 'natively', accessToken: 'tok-1' }),
      fetchImpl: async (url) => { seenUrl = String(url); return new Response(LIVE_CATALOG, { status: 200 }); },
    });
    assert.equal(seenUrl, buildCodexModelsUrl('9.1.2'));
  });

  test('one request per account a minute, shared in flight; a failed request keeps the last good list', async () => {
    let t = 1_000_000;
    let calls = 0;
    let fail = false;
    const opts = {
      env: {},
      now: () => t,
      getCredential: async () => ({ source: 'natively', accessToken: 'tok-1', accountId: 'acct-1' }),
      fetchImpl: async () => {
        calls += 1;
        if (fail) throw new Error('offline');
        return new Response(LIVE_CATALOG, { status: 200 });
      },
    };
    const [a, b] = await Promise.all([fetchCodexModelCatalog(opts), fetchCodexModelCatalog(opts)]);
    assert.equal(calls, 1);
    assert.deepEqual(a, b);
    t += 30_000;
    await fetchCodexModelCatalog(opts);
    assert.equal(calls, 1, 'fresh for a minute');
    t += 31_000;
    fail = true;
    const stale = await fetchCodexModelCatalog(opts);
    assert.equal(calls, 2, 'asks again after a minute');
    assert.equal(stale.models[0].id, 'gpt-6.2-astra', 'keeps the last good list on failure');
    t += 61_000;
    const [s1, s2] = await Promise.all([fetchCodexModelCatalog(opts), fetchCodexModelCatalog(opts)]);
    assert.equal(calls, 3, 'one shared request');
    assert.equal(s2?.models[0].id, 'gpt-6.2-astra', 'a caller sharing a failed request also gets the last good list');
    assert.deepEqual(s1, s2);
    const otherAccount = await fetchCodexModelCatalog({ ...opts, getCredential: async () => ({ source: 'natively', accessToken: 'tok-2', accountId: 'acct-2' }) });
    assert.equal(otherAccount, null, 'never another account\'s list');
  });

  test('the codex login session is sent only when Codex is enabled in Natively', async () => {
    let reads = 0;
    const readCliAuth = () => { reads += 1; return { status: 'ok', accessToken: 'cli-tok', accountId: 'acct-2' }; };
    // The test profile has no Natively sign-in, so only the CLI branch can answer.
    assert.equal(await resolveCodexCatalogCredential({ readCliAuth }), null);
    assert.equal(await resolveCodexCatalogCredential({ allowCodexCliCredential: false, readCliAuth }), null);
    assert.equal(reads, 0);
    assert.deepEqual(
      await resolveCodexCatalogCredential({ allowCodexCliCredential: true, readCliAuth }),
      { source: 'codex-cli', accessToken: 'cli-tok', accountId: 'acct-2' },
    );
  });
});
