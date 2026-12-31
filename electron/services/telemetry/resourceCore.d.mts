export const MEMORY_HIGH_MB: number;
export const MEMORY_STEPS_MB: readonly number[];
export function breakdownFromMetrics(metrics: unknown): Record<string, number>;

export interface ResourceSummaryProps {
  mem_peak_mb?: number;
  mem_mean_mb?: number;
  cpu_peak_pct?: number;
  cpu_mean_pct?: number;
  samples: number;
  computer_cpu_peak_pct?: number;
  computer_cpu_mean_pct?: number;
  ram_free_min_gb?: number;
}

export function createResourceSummary(): {
  add(sample: { memMb: number; cpuPct: number; detail?: () => Record<string, unknown>; computer?: { cpuPct?: number; freeGb?: number } } | null | undefined): void;
  summary(): ResourceSummaryProps;
};

export function totalsFromMetrics(metrics: unknown): { memMb: number; cpuPct: number } | null;

export interface ResourceMonitor {
  sample(metrics: unknown): void;
  meetingStarted(): void;
  meetingEnded(): void;
  runEnded(): void;
}

export function createResourceMonitor(deps: {
  emit: (name: 'resource_summary' | 'memory_high', props: Record<string, unknown>) => void;
  about?: () => Record<string, unknown>;
  onHigh?: () => Record<string, unknown>;
  computer?: () => { cpuPct?: number; freeGb?: number };
  steps?: readonly number[];
}): ResourceMonitor;
