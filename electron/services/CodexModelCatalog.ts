/**
 * CodexModelCatalog — the Codex model list for the pickers.
 *
 * discoverCodexModelCatalog asks the ChatGPT Codex backend live when the user
 * has a usable sign-in (fetchCodexModelCatalog), and falls back to the
 * installed CLI's cache file described below, then to the built-in presets.
 *
 * The Codex CLI keeps the catalogue it fetched from the ChatGPT Codex backend
 * (the same backend CodexCliService calls) in `$CODEX_HOME/models_cache.json`,
 * refreshing it on its own schedule. Reading that file lets the model picker
 * offer exactly what the user's Codex installation offers, instead of a
 * hardcoded list that drifts as OpenAI adds and retires models (issue #558).
 *
 * readCodexModelCatalog reads the MODEL LIST only. The CLI's login in the same
 * directory (`auth.json`) is CodexCliAuth's business — read-only, never
 * refreshed. The live fetch sends that login only when the user has enabled
 * Codex in Natively (allowCodexCliCredential); Natively's own sign-in always.
 *
 * The catalogue is NOT proof a model works with a ChatGPT sign-in: live on
 * 2026-09-11 it listed gpt-5.4-mini, which the backend rejects for a ChatGPT
 * account. Models the backend has rejected that way are filtered out here.
 *
 * No catalogue (CLI never installed or never run, unreadable or corrupt file)
 * is the common case, not an error: callers fall back to the built-in presets.
 *
 * CODEX_HOME resolution matches the CLI's: `$CODEX_HOME` when set, otherwise
 * `<home>/.codex` — `~/.codex` on macOS, `%USERPROFILE%\.codex` on Windows.
 * A packaged macOS app launched from Finder/Dock does not inherit a CODEX_HOME
 * exported in a shell profile, so such a user gets the presets.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

export const CODEX_MODELS_CACHE_FILE = 'models_cache.json';
export const CODEX_MODELS_URL = 'https://chatgpt.com/backend-api/codex/models';
// The backend lists only the models the sent client_version supports: live on
// 2026-12-13, 0.175.0 omitted gpt-6.3-astra and 0.160.0 omitted the gpt-6.2
// models, while 0.177.1 (the Codex version current that day) listed them all.
export const DEFAULT_CODEX_CLIENT_VERSION = '0.177.1';
const CODEX_MODELS_TIMEOUT_MS = 10_000;
// Settings and the model picker both ask on open: one request per account a
// minute, shared while in flight. On a failed request the last good list for
// the same account is kept, so a network blip does not shrink the picker to the
// presets (and the Settings default-model repair does not then rewrite a saved
// model that only the live list offers).
const CODEX_MODELS_FRESH_MS = 60_000;
let liveCatalogCache: { key: string; at: number; catalog: CodexModelCatalog } | null = null;
const liveCatalogInFlight = new Map<string, Promise<CodexModelCatalog | null>>();

/** Test hook: forget the cached live catalogue. */
export function resetCodexModelCatalogCache(): void {
  liveCatalogCache = null;
  liveCatalogInFlight.clear();
}
const CLIENT_VERSION_RE = /^\d+\.\d+\.\d+/;

function compareClientVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * The client_version to send: NATIVELY_CODEX_CLIENT_VERSION when set, else the
 * newer of the default and the installed CLI's version (from its models cache),
 * so a current Codex install never sees fewer models live than in its cache.
 */
export function resolveCodexClientVersion(env: NodeJS.ProcessEnv = process.env, installedVersion?: string): string {
  const override = env.NATIVELY_CODEX_CLIENT_VERSION?.trim();
  if (override && CLIENT_VERSION_RE.test(override)) return override;
  const installed = installedVersion?.trim();
  if (installed && CLIENT_VERSION_RE.test(installed) && compareClientVersions(installed, DEFAULT_CODEX_CLIENT_VERSION) > 0) return installed;
  return DEFAULT_CODEX_CLIENT_VERSION;
}

export function buildCodexModelsUrl(clientVersion: string = resolveCodexClientVersion()): string {
  return `${CODEX_MODELS_URL}?client_version=${encodeURIComponent(clientVersion)}`;
}

/**
 * Models the ChatGPT Codex backend rejects for a ChatGPT account — the only
 * auth Natively has — each with the backend's own answer, "The '<id>' model is
 * not supported when using Codex with a ChatGPT account." spark from a captured
 * CLI error (CodexCliService.test.mjs); the next three from live requests on
 * 2026-09-11 (issue #558). gpt-5.4 / gpt-5.3-codex were the shipped defaults and
 * sit in real settings files, so they are remapped on load, not just hidden.
 * The last five from live requests on 2026-10-25: gpt-5.5 was the shipped
 * default until then and sits in real settings files the same way. The same
 * probe found gpt-6-astra, gpt-6-sol, gpt-6-luna, gpt-6.1-sol and the three
 * gpt-5.6 models answering.
 */
export const CHATGPT_UNSUPPORTED_CODEX_MODELS: ReadonlySet<string> = new Set([
  'gpt-5.3-codex-spark',
  'gpt-5.3-codex',
  'gpt-5.4',
  'gpt-5.4-mini',
  'gpt-5.5',
  'gpt-5.5-codex',
  'gpt-6-terra',
  'gpt-6.1-luna',
  'gpt-6.1-terra',
]);

export function isChatGptUnsupportedCodexModel(modelId: string): boolean {
  return CHATGPT_UNSUPPORTED_CODEX_MODELS.has((modelId || '').trim().toLowerCase());
}

export interface CodexCatalogModel {
  id: string;
  name: string;
}

export interface CodexModelCatalog {
  /** 'codex-cli' = a real catalogue (live backend or the CLI's cache); 'unavailable' = use presets. */
  source: 'codex-cli' | 'unavailable';
  models: CodexCatalogModel[];
  /** When the catalogue was fetched (ISO string). */
  fetchedAt?: string;
  /** The client version it was fetched for. */
  clientVersion?: string;
}

type PathImpl = Pick<typeof path, 'join' | 'resolve'>;

export function resolveCodexHome(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  pathImpl: PathImpl = path,
): string {
  const override = env.CODEX_HOME?.trim();
  if (override) return pathImpl.resolve(override);
  return pathImpl.join(homeDir, '.codex');
}

/**
 * Parse the CLI's models_cache.json. Keeps the models the CLI itself shows in
 * its picker (`visibility: 'list'`), ordered by the CLI's `priority`. Returns
 * null when nothing usable is in the file.
 */
export function parseCodexModelsCache(raw: string): Omit<CodexModelCatalog, 'source'> | null {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || !Array.isArray(data.models)) return null;

  const listed = data.models
    .filter((m: any) => m && typeof m.slug === 'string' && m.slug.trim() && m.visibility === 'list'
      && !isChatGptUnsupportedCodexModel(m.slug))
    .map((m: any, index: number) => ({
      id: m.slug.trim() as string,
      name: (typeof m.display_name === 'string' && m.display_name.trim()) || (m.slug.trim() as string),
      priority: Number.isFinite(m.priority) ? (m.priority as number) : Number.MAX_SAFE_INTEGER,
      index,
    }))
    .sort((a: any, b: any) => a.priority - b.priority || a.index - b.index);
  if (listed.length === 0) return null;

  const seen = new Set<string>();
  const models: CodexCatalogModel[] = [];
  for (const m of listed) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    models.push({ id: m.id, name: m.name });
  }
  return {
    models,
    fetchedAt: typeof data.fetched_at === 'string' ? data.fetched_at : undefined,
    clientVersion: typeof data.client_version === 'string' ? data.client_version : undefined,
  };
}

export async function readCodexModelCatalog(opts: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  pathImpl?: PathImpl;
  readFile?: (filePath: string) => Promise<string>;
} = {}): Promise<CodexModelCatalog> {
  const pathImpl = opts.pathImpl ?? path;
  const codexHome = resolveCodexHome(opts.env ?? process.env, opts.homeDir ?? os.homedir(), pathImpl);
  const readFile = opts.readFile ?? ((p: string) => fs.promises.readFile(p, 'utf8'));
  try {
    const parsed = parseCodexModelsCache(await readFile(pathImpl.join(codexHome, CODEX_MODELS_CACHE_FILE)));
    if (parsed) return { source: 'codex-cli', ...parsed };
  } catch {
    // ENOENT (no CLI) is the normal case; EACCES/EISDIR etc. mean the same
    // thing to the picker — fall back to presets.
  }
  return { source: 'unavailable', models: [] };
}

export interface CodexCatalogCredential {
  source: 'natively' | 'codex-cli';
  accessToken: string;
  accountId?: string;
}

export interface DiscoverCodexModelCatalogOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  pathImpl?: PathImpl;
  readFile?: (filePath: string) => Promise<string>;
  getCredential?: () => Promise<CodexCatalogCredential | null>;
  refreshCredential?: () => Promise<CodexCatalogCredential | null>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Send the Codex CLI's `codex login` session too (only when Codex is enabled). Default false. */
  allowCodexCliCredential?: boolean;
  /** The installed CLI's version (from its models cache); raises the client_version sent. */
  installedClientVersion?: string;
  /** Clock for the live-catalogue cache (test hook). */
  now?: () => number;
  /** Test hook for the CLI session reader. */
  readCliAuth?: () => import('./CodexCliAuth').CodexCliAuthState;
}

/** Natively's own ChatGPT sign-in first; the CLI session only when allowed. */
export async function resolveCodexCatalogCredential(
  opts: Pick<DiscoverCodexModelCatalogOptions, 'allowCodexCliCredential' | 'readCliAuth'> = {},
): Promise<CodexCatalogCredential | null> {
  try {
    const { CodexOAuthService } = require('./CodexOAuthService') as typeof import('./CodexOAuthService');
    const oauth = CodexOAuthService.getInstance();
    if (oauth.getStatus().signedIn) {
      const accessToken = await oauth.getAccessToken();
      if (accessToken) {
        return {
          source: 'natively',
          accessToken,
          accountId: oauth.getCachedTokens()?.accountId,
        };
      }
    }
  } catch {
    // Fall through to read-only CLI session check.
  }

  if (!opts.allowCodexCliCredential) return null;
  try {
    const readCli = opts.readCliAuth
      ?? (require('./CodexCliAuth') as typeof import('./CodexCliAuth')).readCodexCliAuth;
    const cli = readCli();
    if (cli.status === 'ok') {
      return { source: 'codex-cli', accessToken: cli.accessToken, accountId: cli.accountId };
    }
  } catch {
    // No CLI session available.
  }
  return null;
}

async function defaultRefreshCodexCatalogCredential(): Promise<CodexCatalogCredential | null> {
  try {
    const { CodexOAuthService } = require('./CodexOAuthService') as typeof import('./CodexOAuthService');
    const refreshed = await CodexOAuthService.getInstance().refreshTokens();
    if (refreshed?.accessToken) {
      return {
        source: 'natively',
        accessToken: refreshed.accessToken,
        accountId: refreshed.accountId,
      };
    }
  } catch {
    // Token refresh failed; caller falls back to local cache or presets.
  }
  return null;
}

function buildCodexModelsHeaders(credential: CodexCatalogCredential): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${credential.accessToken}`,
    originator: 'codex_cli_rs',
  };
  if (credential.accountId) headers['chatgpt-account-id'] = credential.accountId;
  return headers;
}

/**
 * Fetch the live model list from ChatGPT's Codex backend using the signed-in
 * OAuth session (Natively's own sign-in first, then read-only CLI auth).
 * Returns null on sign-out, network failure, or empty response so callers can
 * fall back to `$CODEX_HOME/models_cache.json` and built-in presets.
 */
export async function fetchCodexModelCatalog(
  opts: DiscoverCodexModelCatalogOptions = {},
): Promise<CodexModelCatalog | null> {
  const getCredential = opts.getCredential ?? (() => resolveCodexCatalogCredential(opts));
  const refreshCredential = opts.refreshCredential ?? defaultRefreshCodexCatalogCredential;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;

  let credential: CodexCatalogCredential | null;
  try {
    credential = await getCredential();
  } catch {
    return null;
  }
  if (!credential?.accessToken) return null;

  const clientVersion = resolveCodexClientVersion(opts.env ?? process.env, opts.installedClientVersion);
  const url = buildCodexModelsUrl(clientVersion);
  const timeoutMs = opts.timeoutMs ?? CODEX_MODELS_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const key = `${credential.source}|${credential.accountId ?? ''}|${clientVersion}`;
  const cached = liveCatalogCache?.key === key ? liveCatalogCache : null;
  if (cached && now() - cached.at < CODEX_MODELS_FRESH_MS) return cached.catalog;
  const pending = liveCatalogInFlight.get(key);
  if (pending) return pending;

  const requestOnce = async (cred: CodexCatalogCredential): Promise<Response> => {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
    return fetchImpl(url, {
      method: 'GET',
      headers: buildCodexModelsHeaders(cred),
      signal,
    });
  };

  const firstCredential = credential;
  const request = (async (): Promise<CodexModelCatalog | null> => {
    try {
      let response = await requestOnce(firstCredential);
      if (response.status === 401 && firstCredential.source === 'natively') {
        try { await response.body?.cancel(); } catch { /* noop */ }
        const refreshed = await refreshCredential();
        if (!refreshed?.accessToken) return null;
        response = await requestOnce(refreshed);
      }
      if (!response.ok) return null;
      const raw = await response.text();
      const parsed = parseCodexModelsCache(raw);
      if (!parsed) return null;
      const catalog: CodexModelCatalog = {
        source: 'codex-cli',
        models: parsed.models,
        fetchedAt: parsed.fetchedAt ?? new Date().toISOString(),
        clientVersion: parsed.clientVersion ?? clientVersion,
      };
      liveCatalogCache = { key, at: now(), catalog };
      return catalog;
    } catch {
      return null;
    }
  })().then((catalog) => catalog ?? (liveCatalogCache?.key === key ? liveCatalogCache.catalog : null));
  // Callers sharing the request get the same answer, last good list included.
  liveCatalogInFlight.set(key, request);
  try {
    return await request;
  } finally {
    liveCatalogInFlight.delete(key);
  }
}

/**
 * Discover Codex models for the picker: live backend fetch when signed in,
 * falling back to `$CODEX_HOME/models_cache.json` and finally 'unavailable'
 * (which tells the renderer to use its built-in presets).
 */
export async function discoverCodexModelCatalog(
  opts: DiscoverCodexModelCatalogOptions = {},
): Promise<CodexModelCatalog> {
  const local = await readCodexModelCatalog(opts);
  const live = await fetchCodexModelCatalog({
    ...opts,
    installedClientVersion: opts.installedClientVersion ?? local.clientVersion,
  });
  return live ?? local;
}
