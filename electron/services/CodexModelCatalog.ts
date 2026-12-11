/**
 * CodexModelCatalog — the model list of the user's installed Codex CLI.
 *
 * The Codex CLI keeps the catalogue it fetched from the ChatGPT Codex backend
 * (the same backend CodexCliService calls) in `$CODEX_HOME/models_cache.json`,
 * refreshing it on its own schedule. Reading that file lets the model picker
 * offer exactly what the user's Codex installation offers, instead of a
 * hardcoded list that drifts as OpenAI adds and retires models (issue #558).
 *
 * This reads the MODEL LIST only. The CLI's login in the same directory
 * (`auth.json`) is CodexCliAuth's business — read-only, never refreshed.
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
export const DEFAULT_CODEX_CLIENT_VERSION = '0.175.0';
const CODEX_MODELS_TIMEOUT_MS = 10_000;

export function resolveCodexClientVersion(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NATIVELY_CODEX_CLIENT_VERSION?.trim();
  if (override && /^\d+\.\d+\.\d+/.test(override)) return override;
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
  /** 'codex-cli' = read from the installed CLI; 'unavailable' = use presets. */
  source: 'codex-cli' | 'unavailable';
  models: CodexCatalogModel[];
  /** When the CLI last fetched the catalogue (ISO string, from the file). */
  fetchedAt?: string;
  /** The CLI version that wrote the file. */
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
}

async function defaultGetCodexCatalogCredential(): Promise<CodexCatalogCredential | null> {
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

  try {
    const { readCodexCliAuth } = require('./CodexCliAuth') as typeof import('./CodexCliAuth');
    const cli = readCodexCliAuth();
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
  const getCredential = opts.getCredential ?? defaultGetCodexCatalogCredential;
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

  const clientVersion = resolveCodexClientVersion(opts.env ?? process.env);
  const url = buildCodexModelsUrl(clientVersion);
  const timeoutMs = opts.timeoutMs ?? CODEX_MODELS_TIMEOUT_MS;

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

  try {
    let response = await requestOnce(credential);
    if (response.status === 401 && credential.source === 'natively') {
      try { await response.body?.cancel(); } catch { /* noop */ }
      const refreshed = await refreshCredential();
      if (!refreshed?.accessToken) return null;
      response = await requestOnce(refreshed);
    }
    if (!response.ok) return null;
    const raw = await response.text();
    const parsed = parseCodexModelsCache(raw);
    if (!parsed) return null;
    return {
      source: 'codex-cli',
      models: parsed.models,
      fetchedAt: parsed.fetchedAt ?? new Date().toISOString(),
      clientVersion: parsed.clientVersion ?? clientVersion,
    };
  } catch {
    return null;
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
  const live = await fetchCodexModelCatalog(opts);
  if (live) return live;
  return readCodexModelCatalog(opts);
}
