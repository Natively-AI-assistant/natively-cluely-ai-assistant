// Guards the provider-visibility feature: switching a provider off, narrowing
// which of its models reach the picker, and the runtime reconciliation that moves
// the active model when either filter hides it.
//
// Source-inspection style, matching CredentialStorage.test.mjs — ipcHandlers'
// modelAvailable()/providerFamily() are closures over AppState and can't be
// instantiated here, but the invariants that break are structural: filter
// ordering, family-classification ordering, and the two filter surfaces
// (main-process routing vs renderer picker) agreeing on family names.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const IPC = 'electron/ipcHandlers.ts';
const CM = 'electron/services/CredentialsManager.ts';
const SETTINGS = 'src/components/settings/AIProvidersSettings.tsx';

function modelAvailableSource() {
    const src = read(IPC);
    const start = src.indexOf('      const modelAvailable = (modelId: string): boolean => {');
    assert.ok(start >= 0, 'modelAvailable() should exist in ipcHandlers');
    // Anchor on the CALL, not the whole line. The line has already grown a guard
    // clause once ('!_isRetiredGroqId(defaultModel) && ...', 2026-08-23) and
    // pinning the exact text made this suite red for a change that did not touch
    // the invariant it guards.
    const end = src.indexOf('modelAvailable(defaultModel)', start);
    assert.ok(end > start, 'modelAvailable() should be followed by the defaultModel check');
    return src.slice(start, end);
}

test('modelAvailable() applies the visibility filters BEFORE the credential arms', () => {
    const body = modelAvailableSource();
    const disabledAt = body.indexOf('getDisabledProviders');
    const allowListAt = body.indexOf('getCloudEnabledModels');
    const firstCredentialAt = body.indexOf('getNativelyApiKey');

    assert.ok(disabledAt >= 0, 'should consult disabledProviders');
    assert.ok(allowListAt >= 0, 'should consult the per-provider allow-list');
    // Ordering is the invariant: a provider the user switched off must be rejected
    // even when its credential is present. Checking credentials first would return
    // true before the filters ever ran.
    assert.ok(
        disabledAt < firstCredentialAt,
        'the disabled-provider check must precede the credential checks',
    );
    assert.ok(
        allowListAt < firstCredentialAt,
        'the enabled-models check must precede the credential checks',
    );
});

test('an empty allow-list means "all models allowed" — no sentinel model id is ever stored', () => {
    const body = modelAvailableSource();
    // Only a POPULATED list filters. This is what keeps "disable every model"
    // out of persisted state: hiding a provider entirely is disabledProviders'
    // job, so no magic id (e.g. '_none_') is needed or written.
    // allowListId is modelId, except the bare `codex-cli` entry, which is checked
    // as the Codex default model it runs (OptInModelAllowList pins that mapping).
    assert.match(body, /enabledForFamily\.length > 0 && !enabledForFamily\.includes\(allowListId\)/);
    assert.doesNotMatch(read(IPC), /_none_/, 'no sentinel model id in the main process');
    assert.doesNotMatch(read(SETTINGS), /_none_/, 'no sentinel model id in the renderer');
    assert.doesNotMatch(read(CM), /_none_/, 'no sentinel model id in persisted state');
});

test('providerFamily() resolves custom-provider ids last, by identity', () => {
    const src = read(IPC);
    const start = src.indexOf('      const providerFamily = (modelId: string): string => {');
    assert.ok(start >= 0, 'providerFamily() should exist');
    const body = src.slice(start, src.indexOf("        return 'unknown';", start));

    // Custom provider ids are arbitrary strings, so the identity lookup has to be
    // the final check — otherwise a custom id that happens to start with a
    // built-in prefix would be misclassified, and (worse) built-in ids could be
    // captured by a custom provider that reused the id.
    const customAt = body.indexOf("return 'custom'");
    assert.ok(customAt >= 0, "should classify saved custom providers as 'custom'");
    for (const builtin of ['natively', 'codex-cli', 'litellm', 'ollama', 'gemini', 'groq', 'openai', 'claude', 'deepseek']) {
        assert.ok(
            body.indexOf(`return '${builtin}'`) < customAt,
            `built-in family '${builtin}' must be classified before the custom identity lookup`,
        );
    }
});

test('reconciliation installs nothing when every candidate is filtered out', () => {
    const src = read(IPC);
    const start = src.indexOf('      const next =', src.indexOf('const refreshRuntimeDefaultIfUnavailable ='));
    assert.ok(start >= 0, 'the replacement chain should route through modelAvailable()');
    assert.match(src.slice(src.indexOf('const antigravityFallback ='), start), /\.find\(modelAvailable\)/);
    const body = src.slice(start, src.indexOf('llmHelper.setModel(next, allProviders);', start));

    // Every candidate goes through modelAvailable(), so none of them can be a
    // provider the user just switched off...
    assert.doesNotMatch(
        body,
        /has\(cm\.get(Gemini|Openai|Claude|Groq|Deepseek|Natively)ApiKey\(\)\) \?/,
        'candidates must be tested with modelAvailable(), not raw key checks',
    );
    // ...and when they all fail we must return WITHOUT persisting a default.
    // Writing one back would re-activate the provider that was just disabled.
    const guard = body.indexOf('if (!next) {');
    const setDefault = body.indexOf('cm.setDefaultModel(next);');
    assert.ok(guard >= 0, 'should guard the no-available-model case');
    assert.ok(guard < setDefault, 'the guard must return before setDefaultModel');
    assert.match(body.slice(guard, setDefault), /return null;/);
});

test('the renderer picker and main-process routing agree on family names', () => {
    const ipcFamilies = new Set(
        [...modelAvailableSource().matchAll(/'([a-z_-]+)'/g)].map((m) => m[1]),
    );
    const ipcAll = new Set(
        [...read(IPC).matchAll(/return '([a-z_-]+)';/g)].map((m) => m[1]),
    );
    const rendererFamilies = new Set(
        [...read(SETTINGS).matchAll(/isProviderEnabled\('([a-z_-]+)'\)/g)].map((m) => m[1]),
    );

    // Every family the renderer hides must be one the main process can also
    // classify, or the picker and the router disagree: the model vanishes from
    // the list while routing still accepts it (or vice versa).
    for (const family of rendererFamilies) {
        assert.ok(
            ipcAll.has(family),
            `renderer filters on '${family}' but providerFamily() never returns it`,
        );
    }
    assert.ok(ipcFamilies.size > 0, 'sanity: parsed some ids out of modelAvailable()');
});

test('every provider with a UI toggle is a family the main process can classify', () => {
    const settings = read(SETTINGS);
    // The five cloud providers are rendered from a table now, so their toggles call
    // handleToggleProvider(id, ...) with a VARIABLE — the literals only remain for the
    // bespoke cards. Read both sources, or this silently stops covering the cloud five.
    // `[a-z_-]+`, NOT `[a-z-]+`. The narrower class silently skipped every
    // family with an underscore, so `nvidia_nim` was invisible to this guard for
    // its whole life — the table already held SIX providers while the count
    // below asserted five and passed. Both sides are widened together; narrowing
    // either one again re-opens the hole.
    const fromLiterals = [...settings.matchAll(/handleToggleProvider\('([a-z_-]+)'/g)].map(m => m[1]);
    const tableMatch = settings.match(/export const CLOUD_PROVIDERS = \[([\s\S]*?)\n\];/);
    assert.ok(tableMatch, 'CLOUD_PROVIDERS table should exist — the cloud cards render from it');
    const fromTable = [...tableMatch[1].matchAll(/id:\s*'([a-z_-]+)'/g)].map(m => m[1]);

    const toggled = new Set([...fromLiterals, ...fromTable]);
    const ipcAll = new Set(
        [...read(IPC).matchAll(/return '([a-z_-]+)';/g)].map((m) => m[1]),
    );

    // The MEMBERSHIP, not a bare count. This assertion has been wrong twice: it
    // read `=== 5` against a six-row table (the underscore bug above), then
    // `=== 7` needed a hand-edit the moment an eighth card landed. A number
    // records how many providers there were, which is not the thing worth
    // pinning — the set records WHICH, so a silently dropped card names itself
    // in the diff instead of showing up as "expected 8, got 7".
    assert.deepEqual(
        [...fromTable].sort(),
        ['agentrouter', 'claude', 'deepseek', 'fluxion', 'gemini', 'groq', 'nvidia_nim', 'openai', 'opencode', 'openrouter'],
        'CLOUD_PROVIDERS membership changed — every id here must also be a '
        + "`return '<family>';` in ipcHandlers.ts providerFamily(), which the "
        + 'assertions below check.',
    );
    // Still named explicitly: the gateway-shaped providers are exactly the ones
    // the old regex could not see, and these three are the ones whose
    // misclassification would bill a request to the WRONG VENDOR'S KEY. Fluxion
    // is the sharpest case — it resells the real vendors, so its ids are not
    // look-alikes but byte-identical to Anthropic's and OpenAI's own.
    // AgentRouter (2026-09-30) is the same reseller shape as Fluxion, and
    // OpenCode (2026-11-19) is the widest of them: its catalogue is the vendors'
    // own ids across four protocols.
    for (const required of ['nvidia_nim', 'openrouter', 'fluxion', 'agentrouter', 'opencode']) {
        assert.ok(fromTable.includes(required), `${required} should be a cloud provider card`);
    }
    assert.ok(toggled.size >= 9, `expected at least 9 toggleable families, got ${toggled.size}`);
    for (const family of toggled) {
        assert.ok(
            ipcAll.has(family),
            `Settings can switch '${family}' off but providerFamily() never returns it, ` +
            'so routing would keep treating its models as available',
        );
    }
});

test('CredentialsManager persists both filters and documents the empty-list contract', () => {
    const src = read(CM);
    assert.match(src, /disabledProviders\?: string\[\];/);
    assert.match(src, /cloudEnabledModels\?: Record<string, string\[\]>;/);
    assert.match(src, /public getDisabledProviders\(\): string\[\]/);
    // boolean since 2026-12-24: a refused write is told to the panel, not reported as done.
    assert.match(src, /public setDisabledProviders\(providers: string\[\]\): boolean/);
    assert.match(src, /public getCloudEnabledModels\(provider: string\): string\[\]/);
    assert.match(src, /public setCloudEnabledModels\(provider: string, models: string\[\]\): boolean/);
    // Both getters must default to an empty array rather than undefined, so
    // callers can treat "absent" and "no filter" identically.
    assert.match(src, /return this\.credentials\.disabledProviders \|\| \[\];/);
    assert.match(src, /return this\.credentials\.cloudEnabledModels\?\.\[provider\] \|\| \[\];/);
});

test('LiteLLM model discovery is cache-first and never probes an unconfigured proxy', () => {
    const src = read(IPC);
    const start = src.indexOf('  const discoverLitellmModels = async');
    assert.ok(start >= 0, 'discoverLitellmModels() should exist');
    const discover = src.slice(start, src.indexOf("  safeHandle('get-available-litellm-models'", start));

    // With no proxy configured we must not fall back to localhost:4000 — that
    // burned a connection attempt on every model-picker open.
    assert.match(discover, /if \(!configuredURL\) return \[\];/);
    assert.match(discover, /cm\.setLitellmModels\(models\)/, 'a successful discovery should populate the cache');

    const handlerStart = src.indexOf("  safeHandle('get-available-litellm-models'");
    const handler = src.slice(handlerStart, src.indexOf('  safeHandle(', handlerStart + 10));
    // Cache first. The cold-start fetch is the fallback, not the default path:
    // this handler feeds ModelSelectorWindow (the overlay dropdown), which must
    // not block on a network round-trip once a cache exists.
    const cachedAt = handler.indexOf('getLitellmModels()');
    const fetchAt = handler.indexOf('discoverLitellmModels');
    assert.ok(cachedAt >= 0 && fetchAt >= 0, 'should read cache and be able to discover');
    assert.ok(cachedAt < fetchAt, 'the cache must be consulted before any network call');
});

test('the LiteLLM model cache is dropped when its proxy changes or is removed', () => {
    const src = read(IPC);
    const start = src.indexOf("  safeHandle('set-litellm-config'");
    assert.ok(start >= 0);
    const body = src.slice(start, start + 4000);
    // A cache belongs to one proxy. Keeping it after the URL changes (or the
    // proxy is removed) leaves models in the picker with nothing behind them.
    assert.match(body, /if \(!newUrl\.trim\(\) \|\| prevUrl !== newUrl\) \{\s*\n\s*cm\.setLitellmModels\(\[\]\);/);
});

test('no native confirm() survives in the AI Providers settings surface', () => {
    for (const file of [SETTINGS, 'src/components/settings/ProviderCard.tsx']) {
        const src = read(file);
        // Native confirm() wedges Chromium's input-focus and pointer-event
        // subsystem on Windows after the modal closes. Comments may mention it;
        // calls may not.
        const calls = [...src.matchAll(/(^|[^.\w'"`])confirm\s*\(/gm)].filter((m) => {
            const lineStart = src.lastIndexOf('\n', m.index) + 1;
            const line = src.slice(lineStart, src.indexOf('\n', m.index));
            return !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*');
        });
        assert.equal(calls.length, 0, `${file} must not call native confirm() (found ${calls.length})`);
    }
});

test('AIP_CSS contains no stray backticks', () => {
    // AIP_CSS is a template literal, so a backtick anywhere inside it — including in a
    // comment quoting a class name — terminates the string and produces a cascade of
    // misleading syntax errors far from the real cause. This has happened twice.
    const src = read(SETTINGS);
    const start = src.indexOf('const AIP_CSS = `');
    assert.ok(start >= 0, 'AIP_CSS should exist');
    const body = src.slice(start + 'const AIP_CSS = `'.length);
    const end = body.indexOf('`;');
    assert.ok(end > 0, 'AIP_CSS should be terminated');
    assert.equal(
        body.slice(0, end).includes('`'), false,
        'A backtick inside AIP_CSS terminates the template literal. Quote class names with "double quotes" in CSS comments.',
    );
});
