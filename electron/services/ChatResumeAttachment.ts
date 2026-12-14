import * as path from 'path';
import { extractSafeDocumentText } from './SafeDocumentTextExtractor';

const RESUME_EXTENSIONS = new Set(['.txt', '.docx', '.pdf']);
const MIN_RESUME_CHARS = 50;
const MAX_RESUME_CHARS = 200_000;

// The IPC caller owns native file selection and authorization.
export async function readChatResumeAttachment(
  filePath: string,
): Promise<{ fileName: string; content: string }> {
  const fileName = path.basename(filePath);
  const extension = path.extname(fileName).toLowerCase();

  if (extension === '.doc') {
    throw new Error(`Legacy .doc resume "${fileName}" is not supported. Save it as .docx, .txt, or a text-based .pdf and try again.`);
  }
  if (!RESUME_EXTENSIONS.has(extension)) {
    throw new Error(`Unsupported resume format for "${fileName}". Choose a .txt, .docx, or text-based .pdf file.`);
  }

  const extracted = await extractSafeDocumentText(filePath).catch(() => {
    const guidance = extension === '.pdf'
      ? 'Export a text-based PDF or save the resume as .txt or .docx. OCR is not supported.'
      : extension === '.docx'
        ? 'Re-save the resume as a valid .docx or plain .txt file.'
        : 'Save the resume as a plain UTF-8 or UTF-16 .txt file.';
    // Parser and filesystem errors may contain the full path or document text.
    throw new Error(`Could not read resume "${fileName}". Choose a readable, non-empty file up to 50 MB. ${guidance}`);
  });

  if (extension === '.pdf' && extracted.extractedPageCount === 0) {
    throw new Error(`No readable text was found in resume "${fileName}". OCR is not supported. Export a text-based PDF or choose a .txt or .docx file.`);
  }

  const content = extracted.content.trim();
  if (content.length < MIN_RESUME_CHARS) {
    throw new Error(`Resume "${fileName}" must contain at least ${MIN_RESUME_CHARS} characters of text after trimming. Choose a more complete resume.`);
  }
  if (content.length > MAX_RESUME_CHARS) {
    throw new Error(`Resume "${fileName}" exceeds ${MAX_RESUME_CHARS} characters of text after trimming. Shorten the resume and try again.`);
  }

  return { fileName, content };
}
