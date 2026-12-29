import type { MinidumpSummary } from './minidumpCore.mjs';

export interface DumpFile { name: string; path: string; size: number; mtimeMs: number }

export const MAX_REPORTS_PER_LAUNCH: number;
export const MAX_DUMP_BYTES: number;
export const MIN_DUMP_AGE_MS: number;
export const MAX_DUMP_AGE_MS: number;

export function dumpFolders(platform: NodeJS.Platform | string, crashDumpsDir: string): string[];
export function parseSeen(raw: string): Set<string>;
export function serializeSeen(seen: Set<string>): string;
export function pickDumps(files: DumpFile[], seen: Set<string>, nowMs: number): { report: DumpFile[]; skip: DumpFile[] };
export function crashSignature(summary: MinidumpSummary): string;
export function crashEventProps(
  summary: MinidumpSummary,
  nowMs: number,
  live?: { meeting: boolean; models: string[]; modelIds?: string[] } | null,
): Record<string, string | number | boolean | string[]>;
export function crashLogLine(summary: MinidumpSummary, fileName: string): string;
/** One of the processes this app starts itself, by the name it gave it. */
export function isOwnHelper(details: { name?: string } | null | undefined): boolean;
export function childGoneProps(
  details: { type?: string; reason?: string; exitCode?: number; name?: string } | null | undefined,
  live?: { meeting: boolean; modelIds?: string[]; lastEvents?: string[] } | null,
): { process: 'gpu' | 'utility' | 'other'; reason: string; exit_code: number; meeting: boolean; service?: string; model_ids?: string[]; last_events?: string[] } | null;
export function createRepeatGate(report?: readonly number[]): (
  props: { signature?: unknown; process?: unknown; service?: unknown; reason?: unknown },
) => number;
export const CRASH_SCAN_MAX_WAIT_MS: number;
export function crashScanDueAt(input: { now: number; delayMs: number; firstAskedAt: number; dueAt: number }): number;
