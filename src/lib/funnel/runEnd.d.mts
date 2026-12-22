export type RunEndHow = 'quit' | 'restart' | 'update' | 'os_shutdown' | 'signal' | 'crash' | 'vanished';

export interface RunEndProps {
  how: RunEndHow;
  minutes?: number;
  renderer_crashes?: number;
  gpu_crashes?: number;
  helper_crashes?: number;
  out_of_memory?: boolean;
  updated?: boolean;
  computer_restarted?: boolean;
  fatal_source?: string;
  error_name?: string;
  error_code?: string;
  started_up?: boolean;
  crash_where?: string;
  crash_file?: string;
  crash_line?: number;
  crash_col?: number;
  last_event?: string;
  startup_phase?: string;
  arch?: string;
  translated?: boolean;
  gpu_off?: boolean;
  local_stt?: boolean;
  local_rag?: boolean;
  local_router?: boolean;
  local_other?: boolean;
  rss_mb?: number;
  app_mb?: number;
  frozen?: boolean;
  freeze_sec?: number;
  os_version?: number;
  last_power?: 'suspend' | 'resume' | 'lock_screen' | 'unlock_screen';
  power_min?: number;
  windows_open?: number;
  audio_start?: 'system' | 'mic' | 'both';
  error_module?: string;
  load_error?: string;
}

export const FATAL_SOURCES: readonly string[];
export const ERROR_NAMES: readonly string[];
export const ERROR_CODES: readonly string[];
export const STARTUP_PHASES: readonly string[];
export const LAST_EVENTS: readonly string[];
export const CRASH_WHERE: readonly string[];
export const CRASH_FILES: readonly string[];
export const ARCHES: readonly string[];
export function toSnake(label: string): string;
export function stackFacts(stack: unknown): { where?: string; file?: string; line?: number; col?: number };
export function fatalErrorFacts(err: unknown, opts?: { fileExists?: (path: string) => boolean }): { name?: string; code?: string; where?: string; file?: string; line?: number; col?: number; module?: string; load?: string };

export const LOAD_MODULES: readonly string[];
export const LOAD_ERRORS: readonly string[];
export function loadFailureFacts(message: unknown, code: unknown, opts?: { fileExists?: (path: string) => boolean }): { module?: string; load?: string };
export function dlopenPathOf(message: string): string | null;
export function loadFailureFactsOf(err: unknown, opts?: { fileExists?: (path: string) => boolean }): { module?: string; load?: string };

export const STALE_MARKER_MS: number;
export const LOG_REACH_MS: number;

export function summarizeRunEnd(
  marker: unknown,
  currentVersion?: string,
  evidence?: {
    lastLogAt?: number | null;
    bootAt?: number | null;
    /** The freeze marker the run left (diagnostics/freezeWatch.ts takePreviousRunFreeze). */
    freeze?: { pid: number; runStartedAt: string; startedAt: string; lastSeenAt: string } | null;
  },
): { key: string; props: RunEndProps } | null;

export const POWER_EVENTS: readonly string[];
export const PROCESS_GONE_REASONS: readonly string[];
export const PROCESS_GONE_WINDOWS: readonly string[];
export const PROCESS_GONE_PER_RUN: number;
export function windowOfUrl(url: unknown): string;
export interface ProcessGoneProps {
  kind: 'renderer' | 'gpu' | 'helper';
  reason: string;
  window: string;
  in_meeting: boolean;
  minutes: number;
  nth: number;
}
export function processGoneProps(d: {
  kind: 'renderer' | 'gpu' | 'helper';
  reason: unknown;
  url?: string;
  startedAt: number;
  now: number;
  nth: number;
  inMeeting: boolean;
  quitting?: boolean;
}): ProcessGoneProps | null;
