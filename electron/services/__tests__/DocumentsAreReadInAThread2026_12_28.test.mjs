// The app stood still while a document was read (production, 26 to 28 Dec 2026:
// main_freeze of 6.5 to 8.2 s right after modes:upload-reference-file,
// profile:upload-resume and profile:upload-jd, on macOS and Windows).
//
// pdf.js runs on the calling thread in Node and only ever awaits promises that
// are already settled, so a whole PDF is read without one turn of the event
// loop: 600 pages, 3.3 s, not one timer. Loading the library is part of it.
//
// Run with: npm run build:electron, then this file with electron --test.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const built = path.join(root, 'dist-electron/electron/services');
const { extractSafeDocumentText } = require(path.join(built, 'SafeDocumentTextExtractor.js'));

let dir;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively document text ü ')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** A plain PDF with `pages` pages of 50 lines. */
function writePdf(name, pages) {
  const parts = ['%PDF-1.4\n'];
  const offsets = [];
  let length = parts[0].length;
  const object = (n, body) => {
    offsets[n] = length;
    const text = `${n} 0 obj\n${body}\nendobj\n`;
    parts.push(text);
    length += text.length;
  };
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages} /Kids [${kids}] >>`);
  object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let p = 0; p < pages; p++) {
    const lines = Array.from({ length: 50 }, (_, l) => `(page ${p + 1} line ${l + 1} quarterly report on the river crossing) Tj T*`);
    const stream = `BT /F1 9 Tf 12 TL 40 800 Td\n${lines.join('\n')}\nET`;
    object(4 + p * 2, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + p * 2} 0 R >>`);
    object(5 + p * 2, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  const count = 4 + pages * 2;
  const xref = Array.from({ length: count - 1 }, (_, i) => `${String(offsets[i + 1]).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(`xref\n0 ${count}\n0000000000 65535 f \n${xref}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF`);
  const file = path.join(dir, name);
  fs.writeFileSync(file, parts.join(''), 'latin1');
  return file;
}

/** Runs `work` and says how much of its time the event loop got no turn in one piece. */
async function watched(work) {
  let last = performance.now();
  let longest = 0;
  const timer = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 10);
  const start = performance.now();
  try {
    const value = await work();
    longest = Math.max(longest, performance.now() - last);
    return { value, longest, took: performance.now() - start };
  } finally {
    clearInterval(timer);
  }
}

test('the app keeps answering while a long PDF is read', async () => {
  const file = writePdf('long report.pdf', 400);
  const { value, longest, took } = await watched(() => extractSafeDocumentText(file));
  assert.equal(value.pageCount, 400);
  assert.equal(value.extractedPageCount, 400);
  assert.match(value.content, /^\[Page 1\]\npage 1 line 1 quarterly report/);
  assert.match(value.content, /page 400 line 50 quarterly report/);
  assert.ok(longest < took / 2, `the event loop stood still for ${Math.round(longest)} of ${Math.round(took)} ms`);
});

test('a document the reader cannot read is refused with its own reason, and the next one is read', async () => {
  const broken = path.join(dir, 'broken.pdf');
  fs.writeFileSync(broken, 'this is not a PDF');
  await assert.rejects(() => extractSafeDocumentText(broken), /PDF/i);
  const notWord = path.join(dir, 'broken.docx');
  fs.writeFileSync(notWord, 'this is not a Word file');
  await assert.rejects(() => extractSafeDocumentText(notWord), (e) => e instanceof Error && e.message.length > 0);
  assert.equal((await extractSafeDocumentText(writePdf('short.pdf', 1))).pageCount, 1);
});

test('a reader that never answers is ended at the time limit', async () => {
  const { readInThread } = require(path.join(built, 'documentTextReader.js'));
  const script = path.join(dir, 'silent.js');
  fs.writeFileSync(script, `require('node:worker_threads').parentPort.postMessage({ type: 'ready' }); for (;;) {}`);
  const start = performance.now();
  await assert.rejects(
    () => readInThread({ filePath: 'x.docx', extension: '.docx', binary: new Uint8Array(1), timeoutMs: 300 }, { script }),
    /DOCX parse timed out after 300ms/,
  );
  assert.ok(performance.now() - start < 20_000);
});

test('without the thread the document is still read; a thread that dies while reading is not tried again here', async () => {
  const { readInThread, isThreadUnavailable } = require(path.join(built, 'documentTextReader.js'));
  const request = { filePath: 'x.pdf', extension: '.pdf', binary: new Uint8Array(1), timeoutMs: 20_000 };
  await assert.rejects(() => readInThread(request, { script: path.join(dir, 'not there.js') }), isThreadUnavailable);
  const dies = path.join(dir, 'dies.js');
  fs.writeFileSync(dies, `require('node:worker_threads').parentPort.postMessage({ type: 'ready' }); process.exit(3);`);
  await assert.rejects(() => readInThread(request, { script: dies }), (e) => !isThreadUnavailable(e) && /stopped/.test(e.message));

  const file = writePdf('read here.pdf', 2);
  const missing = (r) => readInThread(r, { script: path.join(dir, 'not there.js') });
  assert.equal((await extractSafeDocumentText(file, missing)).pageCount, 2);
  await assert.rejects(() => extractSafeDocumentText(file, (r) => readInThread(r, { script: dies })), /stopped/);
});

test('the thread\'s file ships, inside the package where the PDF library is', () => {
  const { PACKED_FILES } = require(path.join(root, 'scripts/lib/runtime-files.cjs'));
  assert.ok(PACKED_FILES.includes('dist-electron/electron/services/documentTextThread.js'));
});
