import { extname } from 'node:path';
import { normalize } from './chunk.js';

export const SUPPORTED_EXTENSIONS = [
  '.txt',
  '.md',
  '.markdown',
  '.pdf',
  '.docx',
  '.csv',
  '.json',
  '.html',
  '.htm',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
];

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.csv', '.json', '.html', '.htm']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export function isSupported(filename) {
  return SUPPORTED_EXTENSIONS.includes(extname(filename).toLowerCase());
}

export function isImage(filename) {
  return IMAGE_EXTENSIONS.has(extname(filename).toLowerCase());
}

/**
 * Extract plain text from an uploaded note. Throws UnsupportedFileError for
 * formats we cannot read so the API can answer with 415.
 */
export async function extractText({ buffer, filename, mimetype }) {
  const ext = extname(filename).toLowerCase();
  if (!isSupported(filename)) {
    throw new UnsupportedFileError(`Unsupported file type: ${ext || mimetype}`);
  }

  if (TEXT_EXTENSIONS.has(ext)) {
    const raw = buffer.toString('utf8').replace(/^\uFEFF/, '');
    if (ext === '.html' || ext === '.htm') return normalize(stripHtml(convertHtmlTables(raw)));
    return normalize(raw);
  }

  if (ext === '.pdf') return normalize(await extractPdf(buffer));
  if (ext === '.docx') return normalize(await extractDocx(buffer));

  // Images carry no text layer; their content arrives from the vision pass.
  if (IMAGE_EXTENSIONS.has(ext)) return '';

  throw new UnsupportedFileError(`Unsupported file type: ${ext}`);
}

async function extractPdf(buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    useSystemFonts: true,
    useWorkerFetch: false,
  });
  const doc = await task.promise;
  try {
    const pages = [];
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      let text = '';
      let prevY = null;
      let prevEndX = null;

      for (const item of content.items) {
        const str = item.str ?? '';
        const x = item.transform?.[4];
        const y = item.transform?.[5];

        if (prevY !== null && typeof y === 'number' && Math.abs(y - prevY) > 3 && !text.endsWith('\n')) {
          text += '\n';
          prevEndX = null;
        } else if (prevEndX !== null && typeof x === 'number' && x - prevEndX > 18 && str.trim()) {
          // Preserve horizontal column gaps in PDF tables.
          text += '\t';
        }

        text += str;
        if (item.hasEOL) {
          text += '\n';
          prevEndX = null;
        } else {
          if (!str.endsWith(' ')) text += ' ';
          if (typeof x === 'number') prevEndX = x + (item.width ?? 0);
        }
        if (typeof y === 'number') prevY = y;
      }

      pages.push(text.trim());
      page.cleanup();
    }
    return pages.join('\n\n');
  } finally {
    await task.destroy();
  }
}

async function extractDocx(buffer) {
  const { default: mammoth } = await import('mammoth');
  try {
    const { value: html } = await mammoth.convertToHtml({ buffer });
    if (html) return stripHtml(convertHtmlTables(html));
  } catch {
    // Fallback to raw text extraction for edge-case documents.
  }
  const { value } = await mammoth.extractRawText({ buffer });
  return value;
}

function convertHtmlTables(html) {
  return String(html).replace(/<table[\s\S]*?<\/table>/gi, (tableHtml) => {
    const rows = [...tableHtml.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) =>
      [...m[0].matchAll(/<(t[dh])[^>]*>([\s\S]*?)<\/\1>/gi)].map((c) =>
        stripHtml(c[2]).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim(),
      ),
    ).filter((r) => r.length > 0);

    if (!rows.length) return ' ';
    const cols = Math.max(...rows.map((r) => r.length));
    const pad = (row) => Array.from({ length: cols }, (_, i) => row[i] ?? '');
    const header = pad(rows[0]);
    const sep = header.map(() => '---');
    const body = rows.slice(1).map(pad);
    const lines = [
      `| ${header.join(' | ')} |`,
      `| ${sep.join(' | ')} |`,
      ...body.map((r) => `| ${r.join(' | ')} |`),
    ];
    return `\n\n${lines.join('\n')}\n\n`;
  });
}

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export class UnsupportedFileError extends Error {}
