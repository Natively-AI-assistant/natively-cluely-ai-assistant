// Run after dependencies are installed:
// npm run build:electron && node --test electron/services/__tests__/ChatResumeAttachment.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { jsPDF } from 'jspdf';
import { writeDocx, writePdf } from '../../../scripts/e2e/lib/docwriters.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildRoot = path.resolve(__dirname, '../../../dist-electron/electron/services');
const { readChatResumeAttachment } = await import(
  pathToFileURL(path.join(buildRoot, 'ChatResumeAttachment.js')).href
);
const { extractSafeDocumentText, SAFE_DOCUMENT_MAX_BYTES } = await import(
  pathToFileURL(path.join(buildRoot, 'SafeDocumentTextExtractor.js')).href
);

const resumeText = 'Synthetic Candidate\nSoftware engineer building reliable tools.\nExperience: shipped a fictional document editor.';

function fixtureDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'natively resume 简历 '));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function assertPrivateError(error, filePath, pattern) {
  assert.ok(error instanceof Error);
  assert.match(error.message, pattern);
  assert.ok(error.message.includes(path.basename(filePath)), 'identify only the selected basename');
  assert.ok(!error.message.includes(path.dirname(filePath)), 'do not disclose the containing directory');
  assert.equal(error.cause, undefined, 'do not attach the unsanitized parser error');
  return true;
}

test('returns only the Unicode basename and trimmed text, preserving internal whitespace', async (t) => {
  const filePath = path.join(fixtureDirectory(t), '候选人 résumé.TXT');
  const content = `${resumeText}\n\nSkills: TypeScript  and testing`;
  fs.writeFileSync(filePath, ` \t\r\n${content}\n\t `);

  assert.deepEqual(await readChatResumeAttachment(filePath), {
    fileName: path.basename(filePath),
    content,
  });
});

test('applies inclusive 50..200000 character limits after trimming without truncation', async (t) => {
  const directory = fixtureDirectory(t);
  for (const length of [49, 50, 200_000, 200_001]) {
    const filePath = path.join(directory, `boundary-${length}.txt`);
    const content = 'x'.repeat(length);
    fs.writeFileSync(filePath, ` \n${content}\n `);
    if (length === 49 || length === 200_001) {
      await assert.rejects(
        () => readChatResumeAttachment(filePath),
        (error) => assertPrivateError(error, filePath, length === 49 ? /at least 50/ : /exceeds 200000/),
      );
    } else {
      assert.deepEqual(await readChatResumeAttachment(filePath), {
        fileName: path.basename(filePath),
        content,
      });
    }
  }
});

test('reuses BOM decoding for UTF-8 and both UTF-16 byte orders', async (t) => {
  const directory = fixtureDirectory(t);
  const content = `${resumeText}\nLanguages: 中文 and français`;
  const utf16Le = Buffer.from(` \n${content}\n `, 'utf16le');
  const encodings = [
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(` \n${content}\n `)]),
    Buffer.concat([Buffer.from([0xff, 0xfe]), utf16Le]),
    Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(utf16Le).swap16()]),
  ];
  for (const [index, bytes] of encodings.entries()) {
    const filePath = path.join(directory, `encoded-${index}.txt`);
    fs.writeFileSync(filePath, bytes);
    assert.equal((await readChatResumeAttachment(filePath)).content, content);
  }
});

test('rejects broader extractor formats and legacy DOC before filesystem access', async (t) => {
  const directory = fixtureDirectory(t);
  for (const extension of ['.md', '.json', '.csv', '.html', '.ts', '.rtf', '.exe', '', '.txt.exe', '.DOC']) {
    // Deliberately absent: format rejection must precede extraction.
    const filePath = path.join(directory, `unsupported${extension}`);
    await assert.rejects(
      () => readChatResumeAttachment(filePath),
      (error) => assertPrivateError(
        error,
        filePath,
        extension === '.DOC' ? /Legacy \.doc.*Save it as \.docx/ : /Unsupported resume format.*\.txt, \.docx.*\.pdf/,
      ),
    );
  }
});

test('rejects empty, whitespace-only, binary, oversized, missing, and non-regular files privately', async (t) => {
  const directory = fixtureDirectory(t);
  const fixtures = [
    ['empty.txt', ''],
    ['whitespace.txt', ' \t\r\n'.repeat(100)],
    ['binary.txt', Buffer.from([0x53, 0x00, 0x01, 0x02])],
  ];
  for (const [name, bytes] of fixtures) {
    fs.writeFileSync(path.join(directory, name), bytes);
  }
  const oversized = path.join(directory, 'oversized.txt');
  fs.writeFileSync(oversized, '');
  fs.truncateSync(oversized, SAFE_DOCUMENT_MAX_BYTES + 1);
  fs.mkdirSync(path.join(directory, 'directory.txt'));

  for (const name of [...fixtures.map(([name]) => name), 'oversized.txt', 'missing.txt', 'directory.txt']) {
    const filePath = path.join(directory, name);
    await assert.rejects(
      () => readChatResumeAttachment(filePath),
      (error) => assertPrivateError(error, filePath, /Could not read resume.*readable, non-empty file up to 50 MB/),
    );
  }
});

test('never exposes underlying errors containing private paths or resume text', async (t) => {
  const filePath = path.join(fixtureDirectory(t), 'private.txt');
  fs.writeFileSync(filePath, resumeText);
  t.mock.method(fs.promises, 'readFile', async () => {
    throw new Error(`Synthetic read failure at ${filePath}: ${resumeText}`);
  });

  await assert.rejects(() => readChatResumeAttachment(filePath), (error) => {
    assertPrivateError(error, filePath, /Could not read resume.*UTF-8 or UTF-16/);
    assert.ok(!error.message.includes(resumeText));
    assert.ok(!error.message.includes('Synthetic read failure'));
    return true;
  });
});

test('extracts a generated DOCX through mammoth and trims its paragraph padding', async (t) => {
  const filePath = path.join(fixtureDirectory(t), 'résumé 简历.DOCX');
  const paragraphs = resumeText.split('\n');
  await writeDocx(filePath, paragraphs);

  assert.deepEqual(await readChatResumeAttachment(filePath), {
    fileName: path.basename(filePath),
    content: paragraphs.join('\n\n'),
  });
});

test('extracts a generated text PDF and retains page order and markers', async (t) => {
  const filePath = path.join(fixtureDirectory(t), 'résumé 简历.PDF');
  writePdf(filePath, [resumeText.split('\n')[0], ...Array.from(
    { length: 75 },
    (_, index) => `Synthetic experience item ${index + 1}: Built fictional tools.`,
  )]);

  const result = await readChatResumeAttachment(filePath);
  assert.deepEqual(Object.keys(result).sort(), ['content', 'fileName']);
  assert.equal(result.fileName, path.basename(filePath));
  assert.equal(result.content, result.content.trim());
  assert.match(result.content, /\[Page 1\]/);
  assert.match(result.content, /\[Page 2\]/);
  assert.match(result.content, /Synthetic Candidate/);
  assert.ok(result.content.indexOf('item 1:') < result.content.indexOf('item 75:'));
});

test('rejects textless PDFs even when page markers exceed the minimum content length', async (t) => {
  const filePath = path.join(fixtureDirectory(t), 'textless résumé.pdf');
  const document = new jsPDF();
  for (let page = 1; page < 8; page += 1) document.addPage();
  fs.writeFileSync(filePath, Buffer.from(document.output('arraybuffer')));

  const extracted = await extractSafeDocumentText(filePath);
  assert.equal(extracted.extractedPageCount, 0);
  assert.ok(extracted.content.trim().length >= 50, 'page markers alone would otherwise pass length validation');
  await assert.rejects(
    () => readChatResumeAttachment(filePath),
    (error) => assertPrivateError(error, filePath, /No readable text.*OCR is not supported.*text-based PDF/),
  );
});

test('gives actionable, sanitized errors for corrupt PDF and DOCX files', async (t) => {
  const directory = fixtureDirectory(t);
  for (const extension of ['.pdf', '.docx']) {
    const filePath = path.join(directory, `corrupt résumé${extension}`);
    fs.writeFileSync(filePath, 'Synthetic invalid document bytes.');
    await assert.rejects(
      () => readChatResumeAttachment(filePath),
      (error) => assertPrivateError(
        error,
        filePath,
        extension === '.pdf' ? /Could not read resume.*OCR is not supported/ : /Could not read resume.*Re-save.*valid \.docx/,
      ),
    );
  }
});
