// electron/services/localRepos/localReposIpc.ts
//
// IPC for Settings > Retrieval > Local Git folders.
//
//   local-repos:get           the active mode's folders, and who may read them
//   local-repos:add           pick folders in the system dialog
//   local-repos:remove        stop using one folder
//   local-repos:set-provider  allow one AI provider, or stop allowing it
//
// The renderer never sends a folder to add: the only way in is the system
// dialog opened here, so a page cannot point the search at a folder by itself.

import { BrowserWindow, dialog } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppState } from '../../main';
import { forgetAnswersFromCode } from '../../context-intelligence/question/conversation-state-store';
import { nativePromptsBlocked } from '../stealthPromptGate';
import { ModesManager } from '../ModesManager';
import { MAX_LOCAL_REPOS, localRepoFolders, readLocalRepoChoices, setLocalRepoFolders, setLocalRepoProvider } from './consent';
import { localRepoModeKey } from './context';
import { findGit, realPath, runGit } from './git';
import { folderNames } from './search';

type SafeHandle = (channel: string, listener: (event: any, ...args: any[]) => Promise<any> | any) => void;

export type LocalReposProblem = 'no_git' | 'not_git' | 'not_trusted' | 'too_many' | 'undetectable' | 'not_saved' | 'mode_changed';

export interface LocalReposView {
  mode: string;
  /** Sent back with every change, so it is made to the list the user is looking at. */
  modeKey: string;
  gitFound: boolean;
  max: number;
  /** `missing`: moved, deleted, or no longer a checkout since it was picked. */
  folders: Array<{ path: string; name: string; missing: boolean }>;
  /** `current` is the provider of the selected model. */
  providers: Array<{ key: string; name: string; allowed: boolean; current: boolean }>;
}

export interface LocalReposChange { view: LocalReposView; problems: Array<{ folder: string; problem: LocalReposProblem }> }

/** The top folder of the checkout this folder is in, or why there is none. */
export async function checkoutOf(git: string, folder: string): Promise<{ root: string } | { problem: 'not_git' | 'not_trusted' }> {
  const result = await runGit(git, folder, ['rev-parse', '--show-toplevel'], { signal: AbortSignal.timeout(5000), maxBytes: 8192 });
  const root = result.out.toString('utf8').replace(/\r?\n$/, '');
  // A setting inside the folder (core.worktree) can name another one, which nobody picked.
  const down = root && path.relative(realPath(root), realPath(folder));
  if (result.code === 0 && root && !path.isAbsolute(down) && !down.split(path.sep).includes('..')) return { root: path.normalize(root) };
  return { problem: /dubious ownership/i.test(result.err) ? 'not_trusted' : 'not_git' };
}

export function registerLocalReposIpc(appState: AppState, safeHandle: SafeHandle): void {
  const activeMode = () => ModesManager.getInstance().getActiveModeInfo();
  const llmHelper = () => appState.processingHelper.getLLMHelper();

  const view = async (): Promise<LocalReposView> => {
    const mode = activeMode();
    const modeKey = localRepoModeKey(mode);
    const folders = localRepoFolders(modeKey);
    const names = folderNames(folders);
    const allowed = readLocalRepoChoices().providers;
    const current = llmHelper().selectedProviderKey();
    return {
      mode: mode?.name ?? 'General',
      modeKey,
      gitFound: await findGit() !== null,
      max: MAX_LOCAL_REPOS,
      folders: folders.map((folder, i) => ({ path: folder, name: names[i], missing: !fs.existsSync(path.join(folder, '.git')) })),
      providers: llmHelper().answerProviders().map((p) => ({ ...p, allowed: allowed.includes(p.key), current: p.key === current })),
    };
  };
  const done = async (problems: LocalReposChange['problems'] = []): Promise<LocalReposChange> => ({ view: await view(), problems });
  const failed = (problem: LocalReposProblem, folder = '') => done([{ folder, problem }]);

  safeHandle('local-repos:get', async () => view());

  safeHandle('local-repos:add', async (event, modeKey: unknown): Promise<LocalReposChange> => {
    if (typeof modeKey !== 'string' || modeKey !== localRepoModeKey(activeMode())) return failed('mode_changed');
    const git = await findGit();
    if (!git) return failed('no_git');
    // The folder dialog is a window of its own, which a screen share would show (stealthPromptGate.ts).
    if (nativePromptsBlocked(() => appState.getUndetectable())) return failed('undetectable');
    const options = { properties: ['openDirectory' as const, 'multiSelections' as const] };
    const parent = BrowserWindow.fromWebContents(event.sender);
    const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (picked.canceled) return done();

    const folders = localRepoFolders(modeKey);
    const problems: LocalReposChange['problems'] = [];
    const checked = await Promise.all(picked.filePaths.map(async (folder) => ({ folder, found: await checkoutOf(git, folder) })));
    for (const { folder, found } of checked) {
      if ('problem' in found) problems.push({ folder: path.basename(folder), problem: found.problem });
      else if (folders.includes(found.root)) continue;
      else if (folders.length >= MAX_LOCAL_REPOS) problems.push({ folder: path.basename(folder), problem: 'too_many' });
      else folders.push(found.root);
    }
    try {
      setLocalRepoFolders(modeKey, folders);
    } catch {
      return failed('not_saved');
    }
    return done(problems);
  });

  safeHandle('local-repos:remove', async (_event, modeKey: unknown, folder: unknown): Promise<LocalReposChange> => {
    if (typeof modeKey !== 'string' || modeKey !== localRepoModeKey(activeMode())) return failed('mode_changed');
    try {
      setLocalRepoFolders(modeKey, localRepoFolders(modeKey).filter((f) => f !== folder));
      forgetAnswersFromCode();
      appState.getIntelligenceManager?.()?.forgetAnswersFromCode();
    } catch {
      return failed('not_saved');
    }
    return done();
  });

  safeHandle('local-repos:set-provider', async (_event, key: unknown, allowed: unknown): Promise<LocalReposChange> => {
    // Only a provider on the list the user sees can be allowed; any can be taken off.
    if (typeof key !== 'string' || (allowed === true && !llmHelper().answerProviders().some((p) => p.key === key))) return done();
    try {
      setLocalRepoProvider(key, allowed === true);
    } catch {
      return failed('not_saved');
    }
    return done();
  });
}
