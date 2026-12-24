// A scanned PDF with a line stamped on every page (2026-12-24).
//
// A PDF of pictures is marked "no searchable text". With "Scanned with…" or a
// DocuSign line on each page it was indexed and shown as Indexed, although the
// file can answer nothing. No platform branch: string work only.
//
// Run: npm run build:electron && node --test electron/services/__tests__/ScannedPdfWithStamp2026_12_24.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { isPlaceholderOnlyContent: noText } = require(path.resolve(__dirname, '../../../dist-electron/electron/services/modes/ModeHybridRetriever.js'));

/** As SafeDocumentTextExtractor joins the pages. */
const pdf = (pages) => pages.map((text, i) => `[Page ${i + 1}]\n${text}`).join('\n\n');
const same = (n, text) => pdf(Array.from({ length: n }, (_, i) => (typeof text === 'function' ? text(i + 1) : text)));

describe('a scan has no text, with or without a stamp', () => {
  for (const [what, content] of Object.entries({
    'pictures only': same(12, ''),
    'the name of the app': same(12, 'Scanned with CamScanner'),
    'a signature service': same(9, 'DocuSign Envelope ID: 8A7B12C3-44D5-4E6F-9A8B-1C2D3E4F5A6B'),
    'page numbers': same(40, (n) => `Page ${n} of 40`),
    'a stamp and page numbers': same(12, (n) => `Scanned with CamScanner\n${n} / 12`),
    'a library download, a cover without it': pdf(['', ...Array(20).fill('This content downloaded from 129.97.0.1\nAll use subject to https://about.jstor.org/terms')]),
  })) test(what, () => assert.equal(noText(content), true));
});

describe('a document with text keeps it', () => {
  const invoice = 'TAX INVOICE No. 1182\nAcme Traders, Pune\nWidget A 40 x 125.00 = 5,000.00\nWidget B 12 x 80.00 = 960.00\nTotal 5,960.00 INR\nPayable within 30 days';
  for (const [what, content] of Object.entries({
    'an invoice in three copies': same(3, invoice),
    'and in five': same(5, `${invoice}\n${'Terms: goods once sold are not taken back. Interest of 18 % is charged after the due date. '.repeat(2)}`),
    'slides with a title each and a footer': same(8, (n) => `${['Growth', 'Churn', 'Pricing', 'Hiring', 'Roadmap', 'Risks', 'Budget', 'Next steps'][n - 1]}\nConfidential\n${n}`),
    'a scan with one page of real text': pdf([...Array(9).fill('Scanned with CamScanner'), 'The notice period is three months to the end of a quarter.\nScanned with CamScanner']),
    'twelve payslips': same(12, (n) => `Payslip ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][n - 1]}\nGross 5,${n}00.00\nNet 3,${n}00.00`),
    'text without pages': '# Notes\n- API: FastAPI',
    'nothing at all': '',
  })) test(what, () => assert.equal(noText(content), false));
});

test('a long document is judged quickly', () => {
  const long = same(3_000, (n) => `${`Section ${n} explains the delivery terms of region ${n % 7}. `.repeat(40)}\nConfidential`);
  noText(long);
  const start = performance.now();
  assert.equal(noText(long), false);
  assert.ok(performance.now() - start < 250, `${Math.round(performance.now() - start)} ms for ${long.length} characters`);
});
