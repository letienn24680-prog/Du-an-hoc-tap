import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  CleanLessonRecord,
  StudySnippet,
  TextbookIndex,
  TheoryBlock,
} from '../../types';
import { normalizeVietnameseText, renderPageToJpegBase64 } from './pdfUtils';

const ROMAN_VALUES: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
  xi: 11,
  xii: 12,
  xiii: 13,
  xiv: 14,
  xv: 15,
  xvi: 16,
  xvii: 17,
  xviii: 18,
  xix: 19,
  xx: 20,
};

function extractNumericOrder(title: string, fallback: number): [number, number] {
  const norm = (title || '').normalize('NFC').trim().toLowerCase();
  const match =
    norm.match(/(?:chương|chủ\s*đề|phần|bài|tiết|unit|lesson|chapter)\s+(\d+|[ivxlcdm]+)\b/i) ||
    norm.match(/^\s*(\d+|[ivxlcdm]+)\s*[.:)\-]/i);
  if (match) {
    const token = match[1].toLowerCase();
    if (/^\d+$/.test(token)) {
      return [Number(token), fallback];
    }
    if (token in ROMAN_VALUES) {
      return [ROMAN_VALUES[token], fallback];
    }
  }
  return [10_000 + fallback, fallback];
}

/**
 * Strictly sort lessons by numeric (chapter_index, lesson_index) — NEVER alphabetically by string title.
 */
export function sortCleanLessons(lessons: CleanLessonRecord[]): CleanLessonRecord[] {
  return [...lessons].sort((a, b) => {
    if (a.chapter_index !== b.chapter_index) {
      return a.chapter_index - b.chapter_index;
    }
    return a.lesson_index - b.lesson_index;
  });
}

/**
 * Strictly sort theory blocks by integer section_index ascending.
 */
export function sortTheoryBlocks(blocks: TheoryBlock[]): TheoryBlock[] {
  return [...blocks].sort((a, b) => a.section_index - b.section_index);
}

/**
 * Detect STEM subjects whose PDFs frequently contain complex math/physics/chemistry notation.
 */
export function isStemSubject(subject: string): boolean {
  const low = (subject || '').normalize('NFC').toLowerCase();
  return /(toán|vật\s*l[íý]|hóa\s*học|sinh\s*học|tin\s*học)/.test(low);
}

/**
 * Detect broken math glyphs in extracted PDF text (replacement chars, Private Use Area glyphs, boxes, or broken vertical fractions).
 */
export function detectBrokenMathGlyphs(text: string): boolean {
  if (!text) return false;
  if (/[\uFFFD\uE000-\uF8FF□▯■]/.test(text)) {
    return true;
  }
  // Common sign of vertical PDF fraction splitting: single-letter tokens isolated around slash/equal chains
  if (/\n\s*[a-zA-Z0-9]\s*\n\s*[─—_]+\s*\n\s*[a-zA-Z0-9]/.test(text)) {
    return true;
  }
  return false;
}

const EXCLUDED_THEORY_TOC_PATTERNS: RegExp[] = [
  /bài\s+tập\s+cuối\s+chương/i,
  /ôn\s+tập\s+chương/i,
  /bài\s+tập\s+ôn\s+tập/i,
  /hoạt\s+động\s+thực\s+hành\s+(?:và\s+)?trải\s+nghiệm/i,
  /bai\s+tap\s+cuoi\s+chuong/i,
  /on\s+tap\s+chuong/i,
  /bai\s+tap\s+on\s+tap/i,
  /hoat\s+dong\s+thuc\s+hanh\s+(?:va\s+)?trai\s+nghiem/i,
];

/**
 * Pure filter: strictly hides chapter-end exercise / chapter review / experiential sections
 * from theory lesson lists across /textbook and SelfStudyTopicSelector.
 */
export function isTheoryLessonTitle(title: string): boolean {
  const normalized = (title || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  return !EXCLUDED_THEORY_TOC_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Deterministic client fallback skeleton builder matching the backend's numeric ordering and deterministic IDs.
 */
export function buildLocalLessonSkeleton(
  index: TextbookIndex,
  textbookKey: string
): CleanLessonRecord[] {
  const numPages = Math.max(1, index.num_pages || 100);
  const orderedChapters = index.chapters
    .filter((ch) => isTheoryLessonTitle(ch.title))
    .map((ch, idx) => ({ ch, orig: idx + 1, key: extractNumericOrder(ch.title, idx + 1) }))
    .sort((a, b) => (a.key[0] !== b.key[0] ? a.key[0] - b.key[0] : a.key[1] - b.key[1]));

  const flat: CleanLessonRecord[] = [];
  orderedChapters.forEach(({ ch }, cZeroIdx) => {
    const cIdx = cZeroIdx + 1;
    const orderedLessons = ch.lessons
      .filter((ls) => isTheoryLessonTitle(ls.title))
      .map((ls, idx) => ({ ls, orig: idx + 1, key: extractNumericOrder(ls.title, idx + 1) }))
      .sort((a, b) => (a.key[0] !== b.key[0] ? a.key[0] - b.key[0] : a.key[1] - b.key[1]));

    orderedLessons.forEach(({ ls }, lZeroIdx) => {
      const lIdx = lZeroIdx + 1;
      const secs = ls.sections || [];
      const pdfStart = secs.length
        ? Math.max(1, Math.min(...secs.map((s) => s.pdf_page_start)))
        : 1;
      const pdfEnd = secs.length
        ? Math.min(numPages, Math.max(pdfStart, ...secs.map((s) => s.pdf_page_end)))
        : Math.min(numPages, 3);
      const printedStart = secs.length
        ? Math.max(1, Math.min(...secs.map((s) => s.printed_page_start)))
        : Math.max(1, pdfStart - (index.page_offset || 0));
      const printedEnd = secs.length
        ? Math.max(printedStart, ...secs.map((s) => s.printed_page_end))
        : Math.max(printedStart, pdfEnd - (index.page_offset || 0));

      flat.push({
        id: `${textbookKey}__c${String(cIdx).padStart(3, '0')}_l${String(lIdx).padStart(3, '0')}`,
        chapter_index: cIdx,
        chapter_title: ch.title.normalize('NFC').trim() || `Chương ${cIdx}`,
        lesson_index: lIdx,
        lesson_title: ls.title.normalize('NFC').trim() || `Bài ${lIdx}`,
        next_lesson_title: null,
        printed_page_start: printedStart,
        printed_page_end: printedEnd,
        pdf_page_start: pdfStart,
        pdf_page_end: pdfEnd,
        status: 'pending',
        theory_blocks: [],
        formula_cards: [],
        extracted_exercises: [],
        error_message: null,
      });
    });
  });

  for (let i = 0; i < flat.length - 1; i += 1) {
    flat[i].next_lesson_title = flat[i + 1].lesson_title;
  }

  return sortCleanLessons(flat);
}

/**
 * Convert a cleaned lesson (ONLY theory_blocks + formula_cards, strictly excluding extracted_exercises)
 * into clean StudySnippet[] for ExamGenerator or FaceToFaceTutor.
 */
export function buildCleanLessonTheorySnippets(
  lesson: CleanLessonRecord,
  subject: string
): StudySnippet[] {
  const formulaLines = lesson.formula_cards.map((fc) => {
    const vars = fc.variables
      .map((v) => `${v.symbol}: ${v.meaning}${v.unit ? ` (${v.unit})` : ''}`)
      .join('; ');
    const cond = fc.conditions ? ` | Điều kiện: ${fc.conditions}` : '';
    return `- **${fc.name}** (Trang ${fc.source_page}): $$${fc.latex}$$${vars ? `\n  Ký hiệu: ${vars}` : ''}${cond}`;
  });

  const theoryLines = sortTheoryBlocks(lesson.theory_blocks).map((tb) => {
    const pts = tb.summary_points.map((p) => `  • ${p}`).join('\n');
    const notes = tb.key_notes.length
      ? `\n  Ghi chú trọng tâm: ${tb.key_notes.join(' | ')}`
      : '';
    return `### ${tb.section_index}. ${tb.heading} (Trang ${tb.source_page})\n${pts}${notes}`;
  });

  const sections: string[] = [];
  if (formulaLines.length > 0) {
    sections.push(`[CÔNG THỨC & QUY TẮC CỐT LÕI]\n${formulaLines.join('\n')}`);
  }
  if (theoryLines.length > 0) {
    sections.push(`[HỆ THỐNG LÝ THUYẾT SGK]\n${theoryLines.join('\n\n')}`);
  }

  const combined = sections.join('\n\n').trim();
  if (!combined) return [];

  return [
    {
      id: `clean_${lesson.id}`,
      sourceType: 'toc',
      subject,
      chapter: lesson.chapter_title,
      lesson: lesson.lesson_title,
      pageNumber: lesson.printed_page_start,
      text: combined,
      label: `${lesson.lesson_title} (Sổ tay sạch)`,
      createdAt: Date.now(),
    },
  ];
}

function reconstructPageLines(items: unknown[]): string {
  const lines: string[] = [];
  let buf = '';
  let lastY: number | null = null;

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem)) continue;
    const item = rawItem as { str?: string; hasEOL?: boolean; transform?: number[] };
    const chunk = String(item.str || '');
    const y = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform[5] : null;

    if (lastY !== null && y !== null && Math.abs(y - lastY) > 4 && buf.trim()) {
      const cleaned = normalizeVietnameseText(buf);
      if (cleaned) lines.push(cleaned);
      buf = '';
    }

    buf += (buf && chunk && !buf.endsWith(' ') && !chunk.startsWith(' ') ? ' ' : '') + chunk;

    if (item.hasEOL && buf.trim()) {
      const cleaned = normalizeVietnameseText(buf);
      if (cleaned) lines.push(cleaned);
      buf = '';
    }
    if (y !== null) lastY = y;
  }

  if (buf.trim()) {
    const cleaned = normalizeVietnameseText(buf);
    if (cleaned) lines.push(cleaned);
  }
  return lines.join('\n');
}

export async function extractLessonPagesPayload(params: {
  lesson: CleanLessonRecord;
  pdfDoc: PDFDocumentProxy | null;
  subject: string;
  isScannedPdf: boolean;
}): Promise<{
  pages_text: Array<{ page_number: number; text: string }>;
  pages_images: Array<{ page_number: number; image_base64: string }>;
}> {
  const { lesson, pdfDoc, subject, isScannedPdf } = params;

  if (!pdfDoc) {
    return {
      pages_text: [],
      pages_images: [],
    };
  }

  const numPages = pdfDoc.numPages;
  const start = Math.max(1, Math.min(numPages, lesson.pdf_page_start));
  const end = Math.min(numPages, Math.max(start, lesson.pdf_page_end), start + 11);

  const pagesText: Array<{ page_number: number; text: string }> = [];
  let brokenMathFound = false;
  let sparsePageFound = false;

  for (let p = start; p <= end; p += 1) {
    const page = await pdfDoc.getPage(p);
    const content = await page.getTextContent();
    const rawJoined = content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
    if (detectBrokenMathGlyphs(rawJoined)) {
      brokenMathFound = true;
    }
    const cleanText = reconstructPageLines(content.items as unknown[]);
    if (cleanText.length < 80) {
      sparsePageFound = true;
    }
    if (cleanText.length >= 10) {
      pagesText.push({ page_number: p, text: cleanText });
    }
  }

  const needsVision =
    isScannedPdf ||
    sparsePageFound ||
    isStemSubject(subject) ||
    brokenMathFound ||
    pagesText.length === 0;

  const pagesImages: Array<{ page_number: number; image_base64: string }> = [];
  if (needsVision) {
    const visionEnd = Math.min(end, start + 7);
    for (let p = start; p <= visionEnd; p += 1) {
      const img = await renderPageToJpegBase64(pdfDoc, p, 1200, 0.85);
      if (img) {
        pagesImages.push({ page_number: p, image_base64: img });
      }
    }
  }

  return { pages_text: pagesText, pages_images: pagesImages };
}
