import { createHash } from 'node:crypto';
import type { ReferenceFolderStatus, ReferenceFolderStatusEvent } from '../../src/types/referenceFolder';
import {
  resolveReferenceFolder,
  scanReferenceFolder,
  verifyReferenceFolderEntry,
  watchReferenceFolder,
} from './ReferenceFolderScanner';

interface FolderRecord {
  modeId: string;
  rootPath: string;
}

interface FolderFileRecord {
  id: string;
  relativePath: string;
  fingerprint: string;
  contentSha256: string;
}

interface ExtractedFile {
  content: string;
  pageCount?: number;
  extractedPageCount?: number;
}

interface FolderStore {
  list(): FolderRecord[];
  get(modeId: string): string | null;
  attach(modeId: string, rootPath: string): void;
  disconnect(modeId: string): void;
  files(modeId: string): FolderFileRecord[];
  updateFingerprint(id: string, fingerprint: string): void;
  replace(file: ExtractedFile & {
    modeId: string;
    fileName: string;
    watchedSource: {
      rootPath: string;
      relativePath: string;
      fingerprint: string;
      contentSha256: string;
    };
  }): Promise<void>;
  remove(id: string): void;
}

interface FolderOptions {
  store: FolderStore;
  canSync(): boolean;
  accepts(filePath: string): boolean;
  extract(filePath: string): Promise<ExtractedFile>;
  onStatus(event: ReferenceFolderStatusEvent): void;
}

interface Attachment extends FolderRecord {
  status: ReferenceFolderStatus;
  stopWatching?: () => void;
}

const CHANGE_DELAY_MS = 350;
// Filesystem events are hints. Reconcile periodically for missed events,
// atomic saves, an unavailable root returning, and changes between launches.
const RECONCILE_INTERVAL_MS = 60_000;

export class ReferenceFolderService {
  private readonly attachments = new Map<string, Attachment>();
  private readonly pending = new Set<string>();
  private delay?: ReturnType<typeof setTimeout>;
  private interval?: ReturnType<typeof setInterval>;
  private running: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly options: FolderOptions) {}

  start(): void {
    if (this.interval || this.disposed) return;
    this.reconcile();
    this.interval = setInterval(() => this.reconcile(), RECONCILE_INTERVAL_MS);
    this.interval.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    if (this.interval) clearInterval(this.interval);
    if (this.delay) clearTimeout(this.delay);
    for (const attachment of this.attachments.values()) attachment.stopWatching?.();
    this.attachments.clear();
    this.pending.clear();
  }

  getStatus(modeId: string): ReferenceFolderStatus | null {
    const rootPath = this.options.store.get(modeId);
    if (!rootPath) return null;
    const attachment = this.getAttachment({ modeId, rootPath });
    if (!this.options.canSync() && attachment.status.state !== 'paused') {
      attachment.stopWatching?.();
      attachment.stopWatching = undefined;
      this.publish(attachment, { state: 'paused' });
    }
    return attachment.status;
  }

  async attach(modeId: string, selectedPath: string): Promise<ReferenceFolderStatus> {
    const rootPath = await resolveReferenceFolder(selectedPath);
    if (this.disposed || !this.options.canSync()) throw new Error('Reference folder indexing is unavailable.');
    this.options.store.attach(modeId, rootPath);
    const attachment = this.getAttachment({ modeId, rootPath });
    this.ensureWatcher(attachment);
    this.enqueue(attachment);
    return attachment.status;
  }

  refresh(modeId: string): ReferenceFolderStatus | null {
    const rootPath = this.options.store.get(modeId);
    if (!rootPath) return null;
    const attachment = this.getAttachment({ modeId, rootPath });
    this.ensureWatcher(attachment);
    this.enqueue(attachment);
    return attachment.status;
  }

  disconnect(modeId: string): void {
    this.options.store.disconnect(modeId);
    this.forgetAttachment(modeId);
    this.options.onStatus({ modeId, status: null });
  }

  forgetMode(modeId: string): void {
    this.forgetAttachment(modeId);
  }

  private reconcile(): void {
    if (this.disposed) return;
    try {
      const folders = this.options.store.list();
      const existing = new Set(folders.map(folder => folder.modeId));
      for (const modeId of this.attachments.keys()) {
        if (!existing.has(modeId)) this.forgetAttachment(modeId);
      }
      for (const folder of folders) {
        const attachment = this.getAttachment(folder);
        this.ensureWatcher(attachment);
        this.enqueue(attachment);
      }
    } catch {
      // A temporarily unavailable database must not stop the rest of startup.
      // The next periodic reconciliation will try again.
    }
  }

  private getAttachment(folder: FolderRecord): Attachment {
    const current = this.attachments.get(folder.modeId);
    if (current?.rootPath === folder.rootPath) return current;
    this.forgetAttachment(folder.modeId);
    const attachment: Attachment = {
      ...folder,
      status: {
        path: folder.rootPath,
        state: this.options.canSync() ? 'indexing' : 'paused',
        indexedCount: this.options.store.files(folder.modeId).length,
        failedCount: 0,
        lastSyncedAt: null,
      },
    };
    this.attachments.set(folder.modeId, attachment);
    return attachment;
  }

  private forgetAttachment(modeId: string): void {
    this.attachments.get(modeId)?.stopWatching?.();
    this.attachments.delete(modeId);
    this.pending.delete(modeId);
  }

  private ensureWatcher(attachment: Attachment): void {
    if (!this.options.canSync()) {
      attachment.stopWatching?.();
      attachment.stopWatching = undefined;
      return;
    }
    if (!attachment.stopWatching) {
      attachment.stopWatching = watchReferenceFolder(attachment.rootPath, () => this.enqueue(attachment));
    }
  }

  private publish(attachment: Attachment, update: Partial<ReferenceFolderStatus>): void {
    if (this.attachments.get(attachment.modeId) !== attachment) return;
    attachment.status = { ...attachment.status, ...update };
    this.options.onStatus({ modeId: attachment.modeId, status: attachment.status });
  }

  private isCurrent(attachment: Attachment): boolean {
    return !this.disposed
      && this.options.canSync()
      && this.attachments.get(attachment.modeId) === attachment
      && this.options.store.get(attachment.modeId) === attachment.rootPath;
  }

  private enqueue(attachment: Attachment): void {
    if (this.disposed || this.attachments.get(attachment.modeId) !== attachment) return;
    if (!this.options.canSync()) {
      if (attachment.status.state !== 'paused') this.publish(attachment, { state: 'paused' });
      return;
    }
    this.pending.add(attachment.modeId);
    if (attachment.status.state !== 'indexing') this.publish(attachment, { state: 'indexing' });
    this.scheduleDrain();
  }

  private scheduleDrain(): void {
    if (this.disposed || this.running || this.delay || !this.pending.size) return;
    this.delay = setTimeout(() => {
      this.delay = undefined;
      this.running = this.drain().finally(() => {
        this.running = null;
        this.scheduleDrain();
      });
    }, CHANGE_DELAY_MS);
    this.delay.unref?.();
  }

  private async drain(): Promise<void> {
    while (!this.disposed && this.pending.size > 0) {
      const modeId = this.pending.values().next().value;
      if (modeId === undefined) return;
      this.pending.delete(modeId);
      const attachment = this.attachments.get(modeId);
      if (!attachment) continue;
      try {
        if (this.isCurrent(attachment)) await this.sync(attachment);
        else if (!this.options.canSync()) this.publish(attachment, { state: 'paused' });
      } catch {
        attachment.stopWatching?.();
        attachment.stopWatching = undefined;
        this.publish(attachment, { state: 'unavailable' });
      }
    }
  }

  private async sync(attachment: Attachment): Promise<void> {
    const { modeId, rootPath } = attachment;
    const entries = await scanReferenceFolder(rootPath, this.options.accepts);
    if (!this.isCurrent(attachment)) return;
    const previous = new Map(this.options.store.files(modeId).map(file => [file.relativePath, file]));
    let failedCount = 0;
    for (const entry of entries) {
      if (!this.isCurrent(attachment)) return;
      const old = previous.get(entry.relativePath);
      previous.delete(entry.relativePath);
      if (old?.fingerprint === entry.fingerprint) continue;
      try {
        if (!await verifyReferenceFolderEntry(rootPath, entry) || !this.isCurrent(attachment)) {
          failedCount++;
          continue;
        }
        const extracted = await this.options.extract(entry.filePath);
        if (!await verifyReferenceFolderEntry(rootPath, entry) || !this.isCurrent(attachment)) {
          failedCount++;
          continue;
        }
        const contentSha256 = createHash('sha256').update(JSON.stringify([
          extracted.content, extracted.pageCount, extracted.extractedPageCount,
        ])).digest('hex');
        if (old?.contentSha256 === contentSha256) {
          this.options.store.updateFingerprint(old.id, entry.fingerprint);
        } else {
          await this.options.store.replace({
            ...extracted,
            modeId,
            fileName: entry.relativePath,
            watchedSource: { rootPath, relativePath: entry.relativePath, fingerprint: entry.fingerprint, contentSha256 },
          });
        }
      } catch {
        // Keep the prior usable copy when an individual file cannot be parsed.
        failedCount++;
      }
    }
    if (!this.isCurrent(attachment)) return;
    // Only a complete scan authorizes a deletion. A second scan avoids deleting
    // a file saved while the first set of documents was being processed.
    if (previous.size) {
      const current = new Set((await scanReferenceFolder(rootPath, this.options.accepts)).map(entry => entry.relativePath));
      if (!this.isCurrent(attachment)) return;
      for (const old of previous.values()) {
        if (!current.has(old.relativePath)) this.options.store.remove(old.id);
      }
    }
    this.publish(attachment, {
      state: this.pending.has(modeId) ? 'indexing' : 'ready',
      indexedCount: this.options.store.files(modeId).length,
      failedCount,
      ...(failedCount === 0 ? { lastSyncedAt: new Date().toISOString() } : {}),
    });
  }
}
