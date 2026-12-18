export const RENDERER_ERROR_MAX: number;
export const RENDERER_SOURCES: readonly ['boundary', 'onerror', 'unhandledrejection'];
export const RENDERER_WINDOWS: readonly string[];
export const PAYLOAD_LIMITS: { name: number; message: number; stack: number; componentStack: number };

export interface RendererPayload {
  source: 'boundary' | 'onerror' | 'unhandledrejection';
  name: string;
  message: string;
  stack: string;
  componentStack: string;
}

export function windowFromUrl(url: unknown): string | null;
export function stripQuotedText(text: unknown): string;
export function componentFrom(componentStack: unknown): string | undefined;
export function readRendererPayload(raw: unknown): RendererPayload | null;
export function rendererErrorProps(windowName: string, payload: RendererPayload): Record<string, string>;
export function createRendererErrorReporter(deps: {
  emit: (name: 'renderer_error', props: Record<string, unknown>) => void;
  max?: number;
}): { report(windowName: unknown, raw: unknown): void };
