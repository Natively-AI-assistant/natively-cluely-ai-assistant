export const WATCHED_REFERENCE_FILE_PREFIX = 'ref_folder_';

export interface ReferenceFolderStatus {
  path: string;
  state: 'indexing' | 'ready' | 'unavailable' | 'paused';
  indexedCount: number;
  failedCount: number;
  lastSyncedAt: string | null;
}

export interface ReferenceFolderResult {
  success: boolean;
  status?: ReferenceFolderStatus | null;
  cancelled?: boolean;
  error?: string;
}

export interface ReferenceFolderStatusEvent {
  modeId: string;
  status: ReferenceFolderStatus | null;
}
