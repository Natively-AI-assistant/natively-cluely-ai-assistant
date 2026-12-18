export const RENDERER_SEND_MAX: number;

export type RendererErrorSource = 'boundary' | 'onerror' | 'unhandledrejection';

export interface RendererErrorPayload {
  source: RendererErrorSource;
  name: string;
  message: string;
  stack: string;
  componentStack: string;
}

export type RendererErrorReport = (
  source: RendererErrorSource,
  err: unknown,
  extra?: { componentStack?: string; message?: string },
) => void;

export function createRendererErrorReport(deps: {
  send: (payload: RendererErrorPayload) => void;
  max?: number;
}): RendererErrorReport;

/** This window's reporter: to main through window.electronAPI.logErrorToMain. */
export const reportRendererError: RendererErrorReport;
