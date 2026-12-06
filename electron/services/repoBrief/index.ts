// The app's one RepoBriefManager and the live-answer hook (#781).
//
// Created at startup by initRepoBriefs() (main process). Answer paths only
// peek: a turn never creates the manager or touches the disk, so a test or a
// build without it composes exactly as before.

import * as path from 'path';
import { RepoBriefManager } from './RepoBriefManager';
import { RepoBriefStore } from './RepoBriefStore';
import { createRepoBriefClient } from './repoBriefClient';
import { buildRepoContext, rawGithubFetcher } from './repoBriefContext';
import { loginFromResume } from './githubRepoLinks';

// On globalThis, not a module variable: the build bundles each file with its
// own copy of this module, and every copy must see the one manager.
const SLOT = '__nativelyRepoBriefManager';
const slot = globalThis as unknown as Record<string, RepoBriefManager | null | undefined>;
const getInstance = (): RepoBriefManager | null => slot[SLOT] ?? null;
const setInstance = (m: RepoBriefManager | null): void => { slot[SLOT] = m; };

// May the briefs reach an answer right now? Pro (or the trial) AND Profile
// Intelligence switched on, as for the résumé and the job description
// (2026-12-07: ready briefs went on feeding answers after Pro ended, or with
// Profile Intelligence off). Set by initRepoBriefs; on globalThis for the
// same bundling reason as the manager. Unset (tests, a build that never wires
// it) leaves answers as they were.
const ALLOWED_SLOT = '__nativelyRepoBriefAnswersAllowed';
const allowedSlot = globalThis as unknown as Record<string, (() => boolean) | null | undefined>;
function answersAllowed(): boolean {
  const check = allowedSlot[ALLOWED_SLOT];
  if (typeof check !== 'function') return true;
  try { return check() === true; } catch { return false; }
}

/** Tests only: the Pro and Profile Intelligence check, or null for none. */
export function setRepoBriefAnswersAllowedForTests(check: (() => boolean) | null): void {
  allowedSlot[ALLOWED_SLOT] = check;
}

function userDataDir(): string {
  if (process.env.NATIVELY_TEST_USERDATA) return process.env.NATIVELY_TEST_USERDATA;
  const { app } = require('electron') as typeof import('electron');
  return app.getPath('userData');
}

/**
 * @param getProfile the résumé as Profile Intelligence holds it (getProfileData),
 *   read when a build starts so a résumé uploaded later still counts.
 * @param allowedInAnswers Pro or trial, and Profile Intelligence switched on:
 *   asked on every answer before any brief is read.
 */
export function initRepoBriefs(getProfile: () => any = () => null, allowedInAnswers?: () => boolean): RepoBriefManager {
  if (allowedInAnswers) allowedSlot[ALLOWED_SLOT] = allowedInAnswers;
  const existing = getInstance();
  if (existing) return existing;
  const { nativelyApiBase } = require('../nativelyApiBase') as typeof import('../nativelyApiBase');
  const client = createRepoBriefClient({
    baseUrl: nativelyApiBase(),
    getKey: () => {
      try {
        const { CredentialsManager } = require('../CredentialsManager') as typeof import('../CredentialsManager');
        return CredentialsManager.getInstance().getNativelyApiKey();
      } catch { return undefined; }
    },
    // Project Intel is Pro: the licence alone is enough (2026-12-07). Same
    // accessor as the Auto Answer model download; absent in the open-source build.
    // The trial includes Project Intel (2026-12-07); its token only while it runs.
    getTrialToken: () => {
      try {
        const { trialTimeIsUp } = require('../proAccess') as typeof import('../proAccess');
        if (trialTimeIsUp()) return null;
        const { CredentialsManager } = require('../CredentialsManager') as typeof import('../CredentialsManager');
        return CredentialsManager.getInstance().getTrialToken() ?? null;
      } catch { return null; }
    },
    getLicence: () => {
      try {
        const { LicenseManager } = require('../../../premium/electron/services/LicenseManager');
        return LicenseManager.getInstance().getProLicenceForDownload?.() ?? null;
      } catch { return null; }
    },
  });
  const instance = new RepoBriefManager({
    store: new RepoBriefStore(path.join(userDataDir(), 'repo-briefs')),
    client,
    getLogin: () => {
      try { return loginFromResume(getProfile()); } catch { return null; }
    },
  });
  setInstance(instance);
  void instance.kick();
  return instance;
}

export function peekRepoBriefManager(): RepoBriefManager | null {
  return getInstance();
}

/** Tests only. */
export function setRepoBriefManagerForTests(m: RepoBriefManager | null): void {
  setInstance(m);
}

/**
 * The repository context for one answer: '' unless the user has a brief ready
 * and the question is about that code. Never throws; the GitHub read for exact
 * lines gives up after `deadlineMs`.
 */
export async function repoContextForQuestion(
  question: string,
  opts: { sessionId?: string; isFollowUp?: boolean; deadlineMs?: number } = {},
): Promise<string> {
  try {
    const m = getInstance();
    if (!m || !question?.trim()) return '';
    if (!answersAllowed()) return '';
    const briefs = m.readyBriefs();
    if (!briefs.length) return '';
    return await buildRepoContext(question, briefs, {
      fetchLines: rawGithubFetcher(),
      fetchDeadlineMs: opts.deadlineMs ?? 1500,
      sessionId: opts.sessionId,
      isFollowUp: opts.isFollowUp,
    });
  } catch (e: any) {
    console.warn('[repoBrief] context for the answer failed:', e?.message);
    return '';
  }
}
