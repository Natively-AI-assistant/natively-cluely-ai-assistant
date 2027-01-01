export const WINDOWS_EXCEPTIONS: Readonly<Record<number, string>>;
export const MACH_EXCEPTIONS: Readonly<Record<number, string>>;
export const DUMP_WITHOUT_CRASH: string;
export const ANNOTATION_ALLOW: Readonly<Record<string, RegExp>>;

export interface MinidumpSummary {
  process: 'browser' | 'renderer' | 'gpu' | 'utility' | 'crashpad' | 'other' | 'unknown';
  os: 'darwin' | 'win32' | 'other';
  cpu: 'arm64' | 'x64' | 'ia32' | 'other';
  exception: string;
  detail: string | null;
  near_null: boolean | null;
  module: string | null;
  offset: string | null;
  frames: string[];
  frame_method: 'fp' | 'scan' | null;
  thread: string | null;
  crashed_at: string | null;
  process_age_sec: number | null;
  annotations: Record<string, string>;
}

export function moduleBasename(name: string): string;
export function summarizeMinidump(buf: Buffer): MinidumpSummary | null;
