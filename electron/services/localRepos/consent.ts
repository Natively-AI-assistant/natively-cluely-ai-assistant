// electron/services/localRepos/consent.ts
//
// What the user chose for local Git folders: which folders each mode reads, and
// which AI providers may be given code from them. Everything is off until the
// user picks something, and anything unreadable counts as "nothing allowed".
//
// A small JSON file in userData, like the per-mode Answer policy: two lists do
// not justify a database migration. Read from disk on every call, so a provider
// the user has just switched off is refused on the very next request whichever
// bundle asks; the file is a few hundred bytes.

import * as path from 'path';
import { readTextFileSync, writeFileAtomicSync } from '../outputs/atomicFile';

export const MAX_LOCAL_REPOS = 24;
const FILE_NAME = 'local-repos.json';

export interface LocalRepoChoices {
  /** Folders by mode id. */
  folders: Record<string, string[]>;
  /** Providers that may be given the code, as providerKey() names them. */
  providers: string[];
}

/** The hosted and local providers an answer can come from, and the names the user knows them by. */
export const PROVIDER_NAMES: Readonly<Record<string, string>> = Object.freeze({
  natively: 'Natively API',
  gemini: 'Google Gemini',
  openai: 'OpenAI',
  claude: 'Claude',
  groq: 'Groq',
  deepseek: 'DeepSeek',
  nvidia_nim: 'NVIDIA NIM',
  openrouter: 'OpenRouter',
  fluxion: 'Sidrune',
  agentrouter: 'AgentRouter',
  litellm: 'LiteLLM',
  ninerouter: '9Router',
  opencode: 'OpenCode',
  codex: 'Codex',
  antigravity: 'Google Antigravity',
  ollama: 'Ollama',
});

/** Other names the transport uses for the same provider. */
const SAME_PROVIDER: Readonly<Record<string, string>> = Object.freeze({
  'codex-cli': 'codex',
  gemini_flash: 'gemini',
});

const CUSTOM_LABELS = new Set(['custom', 'curl', 'custom_provider', 'custom_curl']);

/**
 * The name consent is stored under. A custom endpoint is allowed one by one, by
 * its own id: one of them can be a model on this computer and the next a public
 * gateway. null for a provider nobody here knows, which is never allowed.
 */
export function providerKey(label: string, customId?: string | null): string | null {
  if (CUSTOM_LABELS.has(label)) return customId ? `custom:${customId}` : null;
  const key = SAME_PROVIDER[label] ?? label;
  return Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, key) ? key : null;
}

function filePath(): string {
  // The variable every test harness in this repo isolates itself with.
  const dir = process.env.NATIVELY_TEST_USERDATA
    || (require('electron') as typeof import('electron')).app.getPath('userData');
  return path.join(dir, FILE_NAME);
}

const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string' && v.length > 0))] : []);

/** Throws when the file is there and could not be read, so a save never overwrites choices it did not see. */
function load(): LocalRepoChoices {
  const file = readTextFileSync(filePath());
  let raw: { folders?: Record<string, unknown>; providers?: unknown } | null = null;
  try {
    if (file.state === 'read') raw = JSON.parse(file.text);
  } catch { /* not JSON: nothing is allowed until the user chooses again */ }
  const folders: Record<string, string[]> = {};
  for (const [modeId, list] of Object.entries(raw?.folders ?? {})) {
    const kept = strings(list).filter((folder) => path.isAbsolute(folder)).slice(0, MAX_LOCAL_REPOS);
    if (kept.length) folders[modeId] = kept;
  }
  return { folders, providers: strings(raw?.providers) };
}

export function readLocalRepoChoices(): LocalRepoChoices {
  try { return load(); } catch { return { folders: {}, providers: [] }; }
}

/** Throws when the choice could not be saved, so the caller never shows it as saved. */
function update(change: (choices: LocalRepoChoices) => void): LocalRepoChoices {
  const choices = load();
  change(choices);
  writeFileAtomicSync(filePath(), JSON.stringify(choices, null, 2));
  return choices;
}

export function setLocalRepoFolders(modeId: string, folders: readonly string[]): LocalRepoChoices {
  return update((choices) => {
    if (folders.length) choices.folders[modeId] = [...new Set(folders)].slice(0, MAX_LOCAL_REPOS);
    else delete choices.folders[modeId];
  });
}

export function setLocalRepoProvider(key: string, allowed: boolean): LocalRepoChoices {
  return update((choices) => {
    choices.providers = allowed ? [...new Set([...choices.providers, key])] : choices.providers.filter((p) => p !== key);
  });
}

/** A deleted mode takes its folder list with it. */
export function forgetLocalReposForMode(modeId: string): void {
  if (readLocalRepoChoices().folders[modeId]) setLocalRepoFolders(modeId, []);
}

export function localRepoFolders(modeId: string | null | undefined): string[] {
  return modeId ? readLocalRepoChoices().folders[modeId] ?? [] : [];
}

/** May this provider be given code from the user's folders? Fails closed. */
export function localReposAllowedFor(key: string | null): boolean {
  return key !== null && readLocalRepoChoices().providers.includes(key);
}
