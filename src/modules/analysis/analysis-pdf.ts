import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { formatReportMarkdown } from './analysis-export';

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 48;
const TOP = PAGE_HEIGHT - MARGIN;
const BOTTOM = MARGIN;
const LINE_HEIGHT = 14;
const MAX_COLS = 90;
const LINES_PER_PAGE = Math.floor((TOP - BOTTOM) / LINE_HEIGHT);

const UNICODE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/[\u2018\u2019\u201A\u201B\u2032]/g, "'"],
  [/[\u201C\u201D\u201E\u201F\u2033]/g, '"'],
  [/[\u2013\u2014\u2212]/g, '-'],
  [/\u2026/g, '...'],
  [/\u00A0/g, ' '],
];

// Characters in WinAnsiEncoding outside Latin-1 (CP1252 extras).
const WIN_ANSI_EXTRA: Record<string, number> = {
  '\u20AC': 0x80,
  '\u201A': 0x82,
  '\u0192': 0x83,
  '\u201E': 0x84,
  '\u2026': 0x85,
  '\u2020': 0x86,
  '\u2021': 0x87,
  '\u02C6': 0x88,
  '\u2030': 0x89,
  '\u0160': 0x8A,
  '\u2039': 0x8B,
  '\u0152': 0x8C,
  '\u017D': 0x8E,
  '\u2018': 0x91,
  '\u2019': 0x92,
  '\u201C': 0x93,
  '\u201D': 0x94,
  '\u2022': 0x95,
  '\u2013': 0x96,
  '\u2014': 0x97,
  '\u02DC': 0x98,
  '\u2122': 0x99,
  '\u0161': 0x9A,
  '\u203A': 0x9B,
  '\u0153': 0x9C,
  '\u017E': 0x9E,
  '\u0178': 0x9F,
};

export interface PdfRenderResult {
  body: Buffer;
  warnings: string[];
}

function sanitizeToWinAnsi(text: string, unsupported: Set<string>): string {
  let result = text.normalize('NFC').replace(/[\r\n\t]+/g, ' ');
  for (const [pattern, replacement] of UNICODE_REPLACEMENTS) {
    result = result.replace(pattern, replacement);
  }
  let encoded = '';
  for (const char of result) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x20 && code <= 0x7E) {
      encoded += char;
    } else if (code < 0x20 || code === 0x7F) {
      encoded += ' ';
    } else if (code >= 0xA0 && code <= 0xFF) {
      // Latin-1 accents (é, ñ, ü, ç, ...) share WinAnsi code points.
      encoded += char;
    } else {
      const extra = WIN_ANSI_EXTRA[char];
      if (extra !== undefined) {
        encoded += String.fromCharCode(extra);
      } else {
        unsupported.add(char);
        encoded += '?';
      }
    }
  }
  return encoded;
}

function unescapeMarkdownForPdf(line: string): string {
  return line
    .replace(/\\([\\`*_{}\[\]()#!|~])/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function escapePdf(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapLine(line: string, width: number): string[] {
  const out: string[] = [];
  let remaining = line;
  while (remaining.length > width) {
    let cut = remaining.lastIndexOf(' ', width);
    if (cut <= 0) cut = width;
    out.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  out.push(remaining);
  return out;
}

function pageStream(lines: string[], pageNumber: number, pageCount: number): string {
  const ops = ['BT', `${LINE_HEIGHT} TL`, `1 0 0 1 ${MARGIN} ${TOP - 10} Tm`];
  for (const line of lines) {
    const isTable = line.startsWith('|');
    ops.push(`${isTable ? '/F2 8' : '/F1 10'} Tf`, `(${escapePdf(line)}) Tj T*`);
  }
  ops.push('ET');
  ops.push(`BT /F1 8 Tf ${MARGIN} 30 Td (Page ${pageNumber} of ${pageCount}) Tj ET`);
  return ops.join('\n');
}

export function formatReportPdfWithWarnings(report: AnalysisReportV1): PdfRenderResult {
  const unsupported = new Set<string>();
  const lines = formatReportMarkdown(report)
    .split('\n')
    .flatMap((line) => wrapLine(sanitizeToWinAnsi(unescapeMarkdownForPdf(line), unsupported), MAX_COLS));
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += LINES_PER_PAGE) {
    pages.push(lines.slice(i, i + LINES_PER_PAGE));
  }
  if (pages.length === 0) pages.push([]);

  const pageIds = pages.map((_, index) => 5 + index * 2);
  const objects: string[] = [''];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>';
  pages.forEach((pageLines, index) => {
    const pageId = 5 + index * 2;
    const contentId = pageId + 1;
    const stream = pageStream(pageLines, index + 1, pages.length);
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] `
      + `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });

  let pdf = '%PDF-1.4\n';
  let xrefRows = '';
  for (let id = 1; id < objects.length; id += 1) {
    xrefRows += `${pdf.length.toString().padStart(10, '0')} 00000 n \n`;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n${xrefRows}`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const warnings = unsupported.size > 0
    ? [`PDF_UNICODE_UNSUPPORTED: ${unsupported.size} character kind(s) outside WinAnsi replaced with ?.`]
    : [];
  return { body: Buffer.from(pdf, 'latin1'), warnings };
}

export function formatReportPdf(report: AnalysisReportV1): Buffer {
  return formatReportPdfWithWarnings(report).body;
}
