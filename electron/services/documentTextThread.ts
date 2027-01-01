/**
 * The thread behind documentTextReader.ts: reads one PDF or Word file, answers,
 * and is ended. Named without "Worker" because it is not unpacked from app.asar
 * (see documentTextReader.ts).
 */
import { parentPort, workerData } from 'worker_threads';
import { holdDrawingLibrary, type DocumentTextRequest, type DocumentThreadMessage } from './documentTextReader';
import { parseDocumentHere } from './SafeDocumentTextExtractor';

const answer = (message: DocumentThreadMessage) => parentPort?.postMessage(message);

if (parentPort) {
  holdDrawingLibrary((workerData as DocumentTextRequest).extension);
  answer({ type: 'ready' });
  parseDocumentHere(workerData as DocumentTextRequest).then(
    (text) => answer({ type: 'done', text }),
    (error: any) => answer({ type: 'failed', message: String(error?.message || error) }),
  );
}
