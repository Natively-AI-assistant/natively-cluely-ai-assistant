/**
 * Reads the text of a PDF or Word file in a thread of its own (2026-12-28).
 *
 * pdf.js has no thread of its own in Node: it runs where it is called and only
 * awaits promises that are already settled, so the main process got no turn
 * until the last page was read. 600 pages: 3.3 s without one timer, and the
 * first document of a run also paid for loading the library there. Every window,
 * the shortcuts and the audio stood still meanwhile (main_freeze of 6.5 to 8.2 s
 * right after an upload, on macOS and Windows).
 *
 * The time limit is kept here for the same reason: a timer beside the parse
 * could not fire while it ran. Ending the thread also stops a Word file, which
 * mammoth cannot be asked to do.
 *
 * documentTextThread.js stays INSIDE app.asar, unlike the model workers: it
 * loads pdfjs-dist, pdf-parse and mammoth, which are only there. Worker threads
 * read from app.asar like the main thread does.
 */
import { Worker } from 'worker_threads';
import { resolveBundledScript } from '../rag/resolveRagWorker';

export interface DocumentTextRequest {
  filePath: string;
  extension: '.pdf' | '.docx';
  binary: Uint8Array;
  timeoutMs: number;
}

export interface DocumentText {
  content: string;
  pageCount?: number;
  extractedPageCount?: number;
}

export type DocumentThreadMessage =
  | { type: 'ready' }
  | { type: 'done'; text: DocumentText }
  | { type: 'failed'; message: string };

/** The thread did not start, so nothing was read yet: the caller may read the file itself. */
const threadUnavailable = (message: string): Error => Object.assign(new Error(message), { code: 'THREAD_UNAVAILABLE' });
export const isThreadUnavailable = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === 'THREAD_UNAVAILABLE';

export const readInThread = (
  request: DocumentTextRequest,
  opts: { script?: string } = {},
): Promise<DocumentText> =>
  new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      const script = opts.script ?? resolveBundledScript(__dirname, ['services', 'documentTextThread.js']);
      worker = new Worker(script, { workerData: request });
    } catch (error: any) {
      reject(threadUnavailable(error?.message || 'the document reader could not start'));
      return;
    }

    let started = false;
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
      void worker.terminate();
    };
    // Before 'ready' the fault is the thread's, after it the document's. A
    // document that ended the thread (out of memory) must not be read here.
    const fail = (message: string) => settle(() => reject(started ? new Error(message) : threadUnavailable(message)));

    const timer = setTimeout(() => {
      const label = request.extension === '.pdf' ? 'PDF parse' : 'DOCX parse';
      settle(() => reject(new Error(`${label} timed out after ${request.timeoutMs}ms`)));
    }, request.timeoutMs);

    worker.on('message', (message: DocumentThreadMessage) => {
      if (message?.type === 'ready') started = true;
      else if (message?.type === 'done') settle(() => resolve(message.text));
      else if (message?.type === 'failed') fail(message.message);
    });
    worker.on('error', (error: Error) => fail(error?.message || 'the document reader failed'));
    worker.on('exit', (code) => fail(`the document reader stopped (code ${code})`));
  });
