import type { PDFDocumentProxy } from 'pdfjs-dist';
import { normalizeVietnameseText } from '../features/textbook/pdfUtils';
import type {
  CleanLessonRecord,
  ExtractedExercise,
  FormulaCard,
  IndexedChapter,
  IndexedLesson,
  IndexedSection,
  TextbookIndex,
  TheoryBlock,
} from '../types';

export interface ExtractedPdfPage {
  pageNumber: number;
  text: string;
  lines: string[];
}

export interface RawOutlineItem {
  title: string;
  pdf_page: number | null;
  level: number;
}

const CHAPTER_HEADING_RE =
  /^(?:chương|chủ\s*đề|phần)\s+([0-9]+|[ivxlcdm]+)\b\s*[:.\-–—]?\s*(.*)$/i;
const LESSON_HEADING_RE =
  /^(?:bài|tiết|unit|lesson)\s+([0-9]+)\b\s*[:.\-–—]?\s*(.*)$/i;
const FRONT_MATTER_SKIP_RE =
  /^(?:bìa|trang\s+bìa|lời\s+nói\s+đầu|mục\s+lục|hướng\s+dẫn\s+sử\s+dụng|bảng\s+giải\s+thích|bảng\s+tra\s+cứu)/i;
const EXERCISE_HEADING_RE =
  /^(?:bài\s+tập(?:\s+cuối\s+chương|\s+ôn\s+tập)?|luyện\s+tập|vận\s+dụng|câu\s+hỏi\s+(?:ôn\s+tập|trắc\s+nghiệm)|thực\s+hành|khởi\s+động|hoạt\s+động\s+(?:khám\s+phá|trải\s+nghiệm|thực\s+hành))(?:\s+\d+)?(?=\s|[:.\-–—]|$)/i;
const NUMBERED_SUBHEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*|[IVX]+|[A-Z])\.\s+\S+|(?:định\s+nghĩa|định\s+l[íý]|tính\s+chất|hệ\s+quả|quy\s+tắc)(?=\s|[:.\-–—]|$))/i;

function makeDeterministicId(prefix: string, raw: string, fallbackIdx: number): string {
  const slug = normalizeVietnameseText(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 32);
  return `${prefix}_${fallbackIdx}_${slug || 'item'}`;
}

function inferSubjectFromTitle(fileName: string, subjectHint?: string): string {
  const candidate = `${subjectHint || ''} ${fileName}`.normalize('NFC').toLowerCase();
  if (/toán/.test(candidate)) return 'Toán';
  if (/ngữ\s*văn|văn\s*học/.test(candidate)) return 'Ngữ văn';
  if (/vật\s*l[íý]/.test(candidate)) return 'Vật lí';
  if (/hóa\s*học|hoá\s*học/.test(candidate)) return 'Hóa học';
  if (/sinh\s*học/.test(candidate)) return 'Sinh học';
  if (/địa\s*l[íý]/.test(candidate)) return 'Địa lí';
  if (/lịch\s*sử/.test(candidate)) return 'Lịch sử';
  if (/gdkt|giáo\s*dục\s*kinh\s*tế|pháp\s*luật/.test(candidate)) return 'GDKT&PL';
  if (/tin\s*học/.test(candidate)) return 'Tin học';
  if (/công\s*nghệ/.test(candidate)) return 'Công nghệ';
  if (/tiếng\s*anh|english|global\s*success/.test(candidate)) return 'Tiếng Anh';
  return subjectHint?.trim() || 'SGK PDF';
}

function reconstructLinesFromItems(items: unknown[]): string[] {
  const lines: string[] = [];
  let currentLine = '';
  let lastY: number | null = null;

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem)) continue;
    const item = rawItem as { str?: string; hasEOL?: boolean; transform?: number[] };
    const chunk = String(item.str || '');
    const y = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform[5] : null;

    if (lastY !== null && y !== null && Math.abs(y - lastY) > 4 && currentLine.trim()) {
      const normalized = normalizeVietnameseText(currentLine);
      if (normalized) lines.push(normalized);
      currentLine = '';
    }

    currentLine += (currentLine && chunk && !currentLine.endsWith(' ') && !chunk.startsWith(' ') ? ' ' : '') + chunk;

    if (item.hasEOL && currentLine.trim()) {
      const normalized = normalizeVietnameseText(currentLine);
      if (normalized) lines.push(normalized);
      currentLine = '';
    }

    if (y !== null) lastY = y;
  }

  if (currentLine.trim()) {
    const normalized = normalizeVietnameseText(currentLine);
    if (normalized) lines.push(normalized);
  }
  return lines;
}

/**
 * Extract normalized NFC text & reconstructed lines from ALL `1..numPages` pages of the PDF.
 * Never truncates after the first few pages.
 */
export async function extractAllPagesText(
  pdfDoc: PDFDocumentProxy,
  onProgress?: (page: number, total: number) => void
): Promise<ExtractedPdfPage[]> {
  const total = Math.max(0, pdfDoc.numPages || 0);
  const pages: ExtractedPdfPage[] = [];

  for (let p = 1; p <= total; p += 1) {
    const page = await pdfDoc.getPage(p);
    const content = await page.getTextContent();
    const lines = reconstructLinesFromItems(content.items as unknown[]);
    const text = normalizeVietnameseText(lines.join('\n'));
    pages.push({ pageNumber: p, text, lines });

    if (onProgress && (p === 1 || p === total || p % 5 === 0)) {
      onProgress(p, total);
    }
  }

  return pages;
}

/**
 * Recursively resolve ALL PDF outline / bookmark entries across the entire book.
 */
export async function extractFullOutlineItems(
  pdfDoc: PDFDocumentProxy
): Promise<RawOutlineItem[]> {
  const results: RawOutlineItem[] = [];
  try {
    const outline = await pdfDoc.getOutline();
    if (!outline || outline.length === 0) return results;

    const walk = async (
      nodes: Array<{ title?: string; dest?: unknown; items?: unknown[] }>,
      level: number
    ) => {
      for (const node of nodes) {
        if (results.length >= 400) break;
        let pdfPage: number | null = null;
        if (node.dest) {
          try {
            const destArr =
              typeof node.dest === 'string' ? await pdfDoc.getDestination(node.dest) : node.dest;
            if (Array.isArray(destArr) && destArr[0]) {
              const pageIdx = await pdfDoc.getPageIndex(destArr[0] as never);
              pdfPage = pageIdx + 1;
            }
          } catch {
            // Ignore unresolvable outline destination
          }
        }
        if (node.title) {
          results.push({
            title: normalizeVietnameseText(node.title),
            pdf_page: pdfPage,
            level,
          });
        }
        if (Array.isArray(node.items) && node.items.length > 0 && level < 3) {
          await walk(
            node.items as Array<{ title?: string; dest?: unknown; items?: unknown[] }>,
            level + 1
          );
        }
      }
    };

    await walk(
      outline as Array<{ title?: string; dest?: unknown; items?: unknown[] }>,
      0
    );
  } catch {
    // Ignore outline failure
  }
  return results;
}

function estimatePageOffsetFromPages(pages: ExtractedPdfPage[]): number {
  const diffs = new Map<number, number>();
  for (const page of pages) {
    if (page.lines.length === 0) continue;
    // Printed page numbers in textbooks almost always sit at top/bottom edge lines
    const edgeLines = [
      page.lines[0],
      page.lines[1],
      page.lines[page.lines.length - 2],
      page.lines[page.lines.length - 1],
    ].filter((x): x is string => Boolean(x));

    for (const line of edgeLines) {
      const m = line.match(/^(?:trang\s*)?(\d{1,3})$/i);
      if (!m) continue;
      const printed = Number(m[1]);
      const diff = page.pageNumber - printed;
      if (printed >= 1 && diff >= -5 && diff <= 20) {
        diffs.set(diff, (diffs.get(diff) || 0) + 1);
      }
    }
  }

  let bestDiff = 0;
  let bestVotes = 0;
  diffs.forEach((votes, diff) => {
    if (votes > bestVotes) {
      bestVotes = votes;
      bestDiff = diff;
    }
  });
  return bestVotes >= 2 ? bestDiff : 0;
}

function assignContiguousRanges(
  chapters: IndexedChapter[],
  numPages: number,
  pageOffset: number
): void {
  const flatSections: IndexedSection[] = [];
  chapters.forEach((ch) => {
    ch.lessons.forEach((ls) => {
      ls.sections.forEach((sec) => flatSections.push(sec));
    });
  });

  flatSections.sort((a, b) => a.pdf_page_start - b.pdf_page_start);
  for (let i = 0; i < flatSections.length; i += 1) {
    const curr = flatSections[i];
    const next = flatSections[i + 1];
    curr.pdf_page_start = Math.max(1, Math.min(numPages, curr.pdf_page_start));
    const nextStart = next ? Math.max(curr.pdf_page_start, next.pdf_page_start - 1) : numPages;
    curr.pdf_page_end = Math.max(curr.pdf_page_start, Math.min(numPages, nextStart));
    curr.printed_page_start = Math.max(1, curr.pdf_page_start - pageOffset);
    curr.printed_page_end = Math.max(curr.printed_page_start, curr.pdf_page_end - pageOffset);
  }
}

/**
 * Convert PDF outline bookmarks into a clean Vietnamese TextbookIndex covering 1..numPages.
 */
export function buildIndexFromOutline(
  outlineItems: RawOutlineItem[],
  numPages: number,
  fileName: string,
  subjectHint?: string,
  pageOffset = 0
): TextbookIndex | null {
  const valid = outlineItems.filter(
    (item) =>
      item.title &&
      !FRONT_MATTER_SKIP_RE.test(item.title) &&
      typeof item.pdf_page === 'number' &&
      item.pdf_page >= 1 &&
      item.pdf_page <= numPages
  );
  if (valid.length === 0) return null;

  const chapters: IndexedChapter[] = [];
  let currentChapter: IndexedChapter | null = null;
  let currentLesson: IndexedLesson | null = null;

  const ensureChapter = (title: string, idx: number) => {
    const ch: IndexedChapter = {
      id: makeDeterministicId('ch', title, idx),
      title,
      lessons: [],
    };
    chapters.push(ch);
    currentChapter = ch;
    currentLesson = null;
    return ch;
  };

  valid.forEach((item, idx) => {
    const pdfStart = item.pdf_page || 1;
    const isChapter =
      item.level === 0 || CHAPTER_HEADING_RE.test(item.title);
    const isLesson =
      item.level === 1 ||
      (!isChapter && LESSON_HEADING_RE.test(item.title));

    if (isChapter) {
      ensureChapter(item.title, chapters.length + 1);
      return;
    }

    if (!currentChapter) {
      ensureChapter('Nội dung chính', 1);
    }

    if (isLesson || !currentLesson) {
      const ch = currentChapter!;
      const ls: IndexedLesson = {
        id: makeDeterministicId('ls', item.title, ch.lessons.length + 1),
        title: item.title,
        sections: [
          {
            id: makeDeterministicId('sec', item.title, idx + 1),
            title: item.title,
            chapter_title: ch.title,
            lesson_title: item.title,
            printed_page_start: Math.max(1, pdfStart - pageOffset),
            printed_page_end: Math.max(1, pdfStart - pageOffset),
            pdf_page_start: pdfStart,
            pdf_page_end: pdfStart,
          },
        ],
      };
      ch.lessons.push(ls);
      currentLesson = ls;
      return;
    }

    const ch = currentChapter!;
    const ls = currentLesson;
    ls.sections.push({
      id: makeDeterministicId('sec', item.title, idx + 1),
      title: item.title,
      chapter_title: ch.title,
      lesson_title: ls.title,
      printed_page_start: Math.max(1, pdfStart - pageOffset),
      printed_page_end: Math.max(1, pdfStart - pageOffset),
      pdf_page_start: pdfStart,
      pdf_page_end: pdfStart,
    });
  });

  // For chapters that had level-0 title only with no sub-lessons, create a lesson from chapter page
  valid.forEach((item, idx) => {
    const matchingCh = chapters.find((c) => c.title === item.title);
    if (matchingCh && matchingCh.lessons.length === 0) {
      const pdfStart = item.pdf_page || 1;
      matchingCh.lessons.push({
        id: makeDeterministicId('ls', matchingCh.title, idx + 1),
        title: matchingCh.title,
        sections: [
          {
            id: makeDeterministicId('sec', matchingCh.title, idx + 1),
            title: matchingCh.title,
            chapter_title: matchingCh.title,
            lesson_title: matchingCh.title,
            printed_page_start: Math.max(1, pdfStart - pageOffset),
            printed_page_end: Math.max(1, pdfStart - pageOffset),
            pdf_page_start: pdfStart,
            pdf_page_end: pdfStart,
          },
        ],
      });
    }
  });

  const totalLessons = chapters.reduce((acc, c) => acc + c.lessons.length, 0);
  if (totalLessons === 0) return null;

  assignContiguousRanges(chapters, numPages, pageOffset);

  return {
    book_title: normalizeVietnameseText(fileName.replace(/\.pdf$/i, '')),
    subject: inferSubjectFromTitle(fileName, subjectHint),
    page_offset: pageOffset,
    page_offset_evidence: 'Tự động lập từ PDF Outline/Bookmarks trên trình duyệt',
    chapters,
    num_pages: numPages,
    is_scanned: false,
  };
}

function parsePrintedTocEntries(pages: ExtractedPdfPage[]): Array<{
  kind: 'chapter' | 'lesson';
  title: string;
  printedPage: number;
}> {
  const entries: Array<{ kind: 'chapter' | 'lesson'; title: string; printedPage: number }> = [];
  const candidatePages = pages.filter(
    (p) =>
      (p.pageNumber <= 12 || p.pageNumber >= Math.max(1, pages.length - 5)) &&
      /mục\s+lục/i.test(p.text)
  );

  for (const tocPage of candidatePages) {
    for (const line of tocPage.lines) {
      const clean = normalizeVietnameseText(line);
      const match = clean.match(/^(.+?)\s*(?:\.{2,}|\s+)\s*(\d{1,3})$/);
      if (!match) continue;
      const rawTitle = match[1].replace(/[.\s]+$/, '').trim();
      const printedPage = Number(match[2]);
      if (!rawTitle || printedPage < 1 || printedPage > pages.length + 20) continue;
      if (FRONT_MATTER_SKIP_RE.test(rawTitle)) continue;

      if (CHAPTER_HEADING_RE.test(rawTitle)) {
        entries.push({ kind: 'chapter', title: rawTitle, printedPage });
      } else if (LESSON_HEADING_RE.test(rawTitle)) {
        entries.push({ kind: 'lesson', title: rawTitle, printedPage });
      }
    }
  }
  return entries;
}

/**
 * Scan ALL extracted pages (`1..numPages`) to build a complete Vietnamese SGK Chapter -> Lesson index.
 */
export function parseVietnameseTextbookPages(
  pages: ExtractedPdfPage[],
  fileName: string,
  subjectHint?: string
): TextbookIndex {
  const numPages = Math.max(1, pages.length);
  const pageOffset = estimatePageOffsetFromPages(pages);
  const cleanBookTitle = normalizeVietnameseText(fileName.replace(/\.pdf$/i, '')) || 'Sách Giáo Khoa';
  const subject = inferSubjectFromTitle(fileName, subjectHint);

  // Skip front-matter Mục lục pages when detecting actual chapter/lesson headings in body
  const tocPageNums = new Set(
    pages
      .filter(
        (p) =>
          (p.pageNumber <= 12 || p.pageNumber >= Math.max(1, numPages - 5)) &&
          /mục\s+lục/i.test(p.text)
      )
      .map((p) => p.pageNumber)
  );

  const printedToc = parsePrintedTocEntries(pages);

  // Body scan across ALL 1..numPages
  const detectedChapters: Array<{ title: string; pdfPage: number }> = [];
  const detectedLessons: Array<{ title: string; pdfPage: number; chapterIdxHint: number }> = [];

  for (const page of pages) {
    if (tocPageNums.has(page.pageNumber)) continue;

    // Look at top lines (headings usually appear in first 12 lines of a page)
    const topLines = page.lines.slice(0, 14);
    for (let i = 0; i < topLines.length; i += 1) {
      const line = topLines[i];
      if (line.length > 140) continue;

      if (CHAPTER_HEADING_RE.test(line)) {
        // Combine wrapped subtitle line if short
        const nextLine =
          topLines[i + 1] &&
          topLines[i + 1].length <= 80 &&
          !LESSON_HEADING_RE.test(topLines[i + 1]) &&
          !CHAPTER_HEADING_RE.test(topLines[i + 1]) &&
          line.length < 30
            ? `${line}: ${topLines[i + 1]}`
            : line;
        if (!detectedChapters.some((c) => c.title.toLowerCase() === nextLine.toLowerCase())) {
          detectedChapters.push({ title: nextLine, pdfPage: page.pageNumber });
        }
      } else if (LESSON_HEADING_RE.test(line) && !EXERCISE_HEADING_RE.test(line)) {
        const nextLine =
          topLines[i + 1] &&
          topLines[i + 1].length <= 90 &&
          !LESSON_HEADING_RE.test(topLines[i + 1]) &&
          !CHAPTER_HEADING_RE.test(topLines[i + 1]) &&
          line.length < 22
            ? `${line}: ${topLines[i + 1]}`
            : line;
        if (
          !detectedLessons.some(
            (l) => l.pdfPage === page.pageNumber && l.title.toLowerCase() === nextLine.toLowerCase()
          )
        ) {
          detectedLessons.push({
            title: nextLine,
            pdfPage: page.pageNumber,
            chapterIdxHint: Math.max(0, detectedChapters.length - 1),
          });
        }
      }
    }
  }

  const chapters: IndexedChapter[] = [];

  if (printedToc.length >= 2 && printedToc.some((e) => e.kind === 'lesson')) {
    // Refine pageOffset if body heading matched first lesson in printed TOC
    let effectiveOffset = pageOffset;
    const firstPrintedLesson = printedToc.find((e) => e.kind === 'lesson');
    if (firstPrintedLesson && detectedLessons.length > 0) {
      const matched = detectedLessons.find((dl) =>
        dl.title.toLowerCase().includes(firstPrintedLesson.title.slice(0, 12).toLowerCase())
      );
      if (matched) {
        const candidateDiff = matched.pdfPage - firstPrintedLesson.printedPage;
        if (candidateDiff >= -5 && candidateDiff <= 20) {
          effectiveOffset = candidateDiff;
        }
      }
    }

    let currentCh: IndexedChapter | null = null;
    printedToc.forEach((entry, idx) => {
      const pdfStart = Math.max(1, Math.min(numPages, entry.printedPage + effectiveOffset));
      if (entry.kind === 'chapter') {
        currentCh = {
          id: makeDeterministicId('ch', entry.title, chapters.length + 1),
          title: entry.title,
          lessons: [],
        };
        chapters.push(currentCh);
      } else {
        if (!currentCh) {
          currentCh = {
            id: makeDeterministicId('ch', subject, 1),
            title: `Chương 1: ${subject}`,
            lessons: [],
          };
          chapters.push(currentCh);
        }
        currentCh.lessons.push({
          id: makeDeterministicId('ls', entry.title, currentCh.lessons.length + 1),
          title: entry.title,
          sections: [
            {
              id: makeDeterministicId('sec', entry.title, idx + 1),
              title: entry.title,
              chapter_title: currentCh.title,
              lesson_title: entry.title,
              printed_page_start: entry.printedPage,
              printed_page_end: entry.printedPage,
              pdf_page_start: pdfStart,
              pdf_page_end: pdfStart,
            },
          ],
        });
      }
    });

    const filtered = chapters.filter((c) => c.lessons.length > 0);
    if (filtered.length > 0) {
      assignContiguousRanges(filtered, numPages, effectiveOffset);
      return {
        book_title: cleanBookTitle,
        subject,
        page_offset: effectiveOffset,
        page_offset_evidence: `Đọc Mục lục & đối chiếu đủ ${numPages} trang PDF`,
        chapters: filtered,
        num_pages: numPages,
        is_scanned: false,
      };
    }
  }

  if (detectedChapters.length > 0 || detectedLessons.length > 0) {
    if (detectedChapters.length > 0) {
      detectedChapters.forEach((ch, cIdx) => {
        chapters.push({
          id: makeDeterministicId('ch', ch.title, cIdx + 1),
          title: ch.title,
          lessons: [],
        });
      });
    } else {
      chapters.push({
        id: makeDeterministicId('ch', subject, 1),
        title: `Phần nội dung: ${subject}`,
        lessons: [],
      });
    }

    detectedLessons.forEach((ls, lIdx) => {
      let targetChapter = chapters[0];
      for (let i = detectedChapters.length - 1; i >= 0; i -= 1) {
        if (ls.pdfPage >= detectedChapters[i].pdfPage) {
          targetChapter = chapters[i];
          break;
        }
      }
      targetChapter.lessons.push({
        id: makeDeterministicId('ls', ls.title, lIdx + 1),
        title: ls.title,
        sections: [
          {
            id: makeDeterministicId('sec', ls.title, lIdx + 1),
            title: ls.title,
            chapter_title: targetChapter.title,
            lesson_title: ls.title,
            printed_page_start: Math.max(1, ls.pdfPage - pageOffset),
            printed_page_end: Math.max(1, ls.pdfPage - pageOffset),
            pdf_page_start: ls.pdfPage,
            pdf_page_end: ls.pdfPage,
          },
        ],
      });
    });

    chapters.forEach((ch, idx) => {
      if (ch.lessons.length === 0) {
        const pdfStart = detectedChapters[idx]?.pdfPage || 1;
        ch.lessons.push({
          id: makeDeterministicId('ls', ch.title, 1),
          title: ch.title,
          sections: [
            {
              id: makeDeterministicId('sec', ch.title, idx + 1),
              title: ch.title,
              chapter_title: ch.title,
              lesson_title: ch.title,
              printed_page_start: Math.max(1, pdfStart - pageOffset),
              printed_page_end: Math.max(1, pdfStart - pageOffset),
              pdf_page_start: pdfStart,
              pdf_page_end: pdfStart,
            },
          ],
        });
      }
    });

    assignContiguousRanges(chapters, numPages, pageOffset);
    return {
      book_title: cleanBookTitle,
      subject,
      page_offset: pageOffset,
      page_offset_evidence: `Nhận diện trực tiếp ${numPages} trang PDF trên trình duyệt`,
      chapters,
      num_pages: numPages,
      is_scanned: false,
    };
  }

  // Fallback for scanned / non-standard PDF: group all 1..numPages into readable ranges
  const totalChars = pages.reduce((acc, p) => acc + p.text.length, 0);
  const pagesPerPart = Math.max(5, Math.ceil(numPages / Math.min(8, Math.max(2, Math.ceil(numPages / 12)))));
  const fallbackChapters: IndexedChapter[] = [];
  for (let start = 1, idx = 1; start <= numPages; start += pagesPerPart, idx += 1) {
    const end = Math.min(numPages, start + pagesPerPart - 1);
    const chTitle = `Phần ${idx}: Trang ${start}–${end}`;
    fallbackChapters.push({
      id: makeDeterministicId('ch', chTitle, idx),
      title: chTitle,
      lessons: [
        {
          id: makeDeterministicId('ls', chTitle, idx),
          title: `Bài đọc trang ${start}–${end}`,
          sections: [
            {
              id: makeDeterministicId('sec', chTitle, idx),
              title: `Nội dung trang ${start}–${end}`,
              chapter_title: chTitle,
              lesson_title: `Bài đọc trang ${start}–${end}`,
              printed_page_start: Math.max(1, start - pageOffset),
              printed_page_end: Math.max(1, end - pageOffset),
              pdf_page_start: start,
              pdf_page_end: end,
            },
          ],
        },
      ],
    });
  }

  return {
    book_title: cleanBookTitle,
    subject,
    page_offset: pageOffset,
    page_offset_evidence: `Chia mục lục dự phòng bao phủ trọn vẹn ${numPages} trang PDF`,
    chapters: fallbackChapters,
    num_pages: numPages,
    is_scanned: totalChars < numPages * 15,
  };
}

/**
 * Full client-side indexer orchestrator:
 * 1. Reads PDF Outline bookmarks if available.
 * 2. Scans ALL `1..numPages` text via pdfjs-dist.
 * 3. Uses outline OR Vietnamese textbook parser across full book.
 */
export async function indexPdfDocumentClientSide(params: {
  pdfDoc: PDFDocumentProxy;
  fileName: string;
  subjectHint?: string;
  onStatus?: (msg: string) => void;
}): Promise<TextbookIndex> {
  const { pdfDoc, fileName, subjectHint, onStatus } = params;
  const numPages = Math.max(1, pdfDoc.numPages || 1);

  onStatus?.(`Đang đọc mục lục & toàn bộ ${numPages} trang PDF trên trình duyệt...`);
  const [outlineItems, allPages] = await Promise.all([
    extractFullOutlineItems(pdfDoc),
    extractAllPagesText(pdfDoc, (page, total) => {
      onStatus?.(`Đang phân tích nội dung PDF (${page}/${total} trang)...`);
    }),
  ]);

  const estimatedOffset = estimatePageOffsetFromPages(allPages);
  const fromOutline = buildIndexFromOutline(
    outlineItems,
    numPages,
    fileName,
    subjectHint,
    estimatedOffset
  );

  const outlineLessonCount = fromOutline
    ? fromOutline.chapters.reduce((sum, ch) => sum + ch.lessons.length, 0)
    : 0;

  if (fromOutline && outlineLessonCount >= 2) {
    return {
      ...fromOutline,
      num_pages: numPages,
      is_scanned: allPages.reduce((s, p) => s + p.text.length, 0) < numPages * 15,
    };
  }

  return parseVietnameseTextbookPages(allPages, fileName, subjectHint);
}

const CLIENT_GEMINI_MODEL_CHAIN = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
];

function stripDataUrlPrefix(dataUrl: string): { mimeType: string; data: string } | null {
  if (!dataUrl || !dataUrl.includes(',')) return null;
  const [header, b64] = dataUrl.split(',', 2);
  if (!b64) return null;
  const mimeMatch = header.match(/data:([^;]+);base64/i);
  return {
    mimeType: mimeMatch ? mimeMatch[1] : 'image/jpeg',
    data: b64.trim(),
  };
}

function matchBoundaryLine(line: string, title?: string | null): boolean {
  if (!title) return false;
  const cleanLine = normalizeVietnameseText(line).toLowerCase();
  const cleanTitle = normalizeVietnameseText(title).toLowerCase();
  if (!cleanLine || cleanTitle.length < 4) return false;
  const strippedTitle = cleanTitle
    .replace(/^(?:bài|chương|chủ\s*đề|tiết)\s*\d+\s*[:.\-–—]?\s*/i, '')
    .trim();
  return (
    cleanLine === cleanTitle ||
    (cleanTitle.length >= 6 && cleanLine.includes(cleanTitle)) ||
    (strippedTitle.length >= 8 && cleanLine.includes(strippedTitle))
  );
}

/**
 * Extract clean VERBATIM 100% TheoryBlocks (definitions, concepts, theorems, properties,
 * rules, worked examples + solutions, notes) and separated ExtractedExercises purely in browser,
 * with Gemini Vision / Text fallback chain if VITE_GEMINI_API_KEY is explicitly configured.
 * NEVER emits fake 1-line placeholder text.
 */
export async function extractCleanLessonClientSide(params: {
  lesson: CleanLessonRecord;
  pagesText: Array<{ page_number: number; text: string }>;
  pagesImages?: Array<{ page_number: number; image_base64: string }>;
  subject: string;
}): Promise<{
  theory_blocks: TheoryBlock[];
  formula_cards: FormulaCard[];
  extracted_exercises: ExtractedExercise[];
}> {
  const { lesson, pagesText, pagesImages = [], subject } = params;
  const combinedRaw = pagesText
    .map((p) => p.text)
    .filter(Boolean)
    .join('\n');

  // Optional direct Gemini call only if explicitly configured via VITE_GEMINI_API_KEY
  const viteGeminiKey = (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_GEMINI_API_KEY || ''
  ).trim();

  if (viteGeminiKey && (combinedRaw.trim().length >= 30 || pagesImages.length > 0)) {
    const promptParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
      {
        text:
          `Hãy trích xuất và CHÉP NGUYÊN VĂN 100% Y NHƯ ĐÚC TRONG SÁCH bài học "${lesson.lesson_title}" (Môn ${subject}, biên kết thúc trước "${lesson.next_lesson_title || 'BÀI TẬP'}"). ` +
          `TUYỆT ĐỐI KHÔNG tóm tắt, rút gọn hay sinh câu giữ chỗ.\n` +
          `Giữ đầy đủ nguyên văn từng mục (I, II, III / 1, 2, 3), Khái niệm, Định nghĩa, Định lý, Tính chất, Hệ quả, Quy tắc, Ví dụ mẫu kèm lời giải đầy đủ, Chú ý/Nhận xét.\n` +
          `Chuyển công thức sang LaTeX chuẩn KaTeX. Tách riêng phần Bài tập / Luyện tập / Vận dụng sang extracted_exercises.\n` +
          `Trả về JSON đúng schema: { "theory_blocks": [{"section_index":1,"heading":"...","summary_points":["..."],"key_notes":["..."],"source_page":${lesson.printed_page_start}}], ` +
          `"formula_cards": [{"name":"...","latex":"...","variables":[{"symbol":"x","meaning":"...","unit":""}],"conditions":"...","source_page":${lesson.printed_page_start}}], ` +
          `"extracted_exercises": [{"exercise_index":1,"exercise_type":"bai_tap","title":"...","content":"...","source_page":${lesson.printed_page_start}}] }.\n\n` +
          (combinedRaw.trim() ? `VĂN BẢN TRANG SÁCH:\n${combinedRaw.slice(0, 24000)}` : ''),
      },
    ];

    for (const imgItem of pagesImages.slice(0, 6)) {
      const parsedImg = stripDataUrlPrefix(imgItem.image_base64);
      if (parsedImg) {
        promptParts.push({ inlineData: parsedImg });
      }
    }

    for (const modelName of CLIENT_GEMINI_MODEL_CHAIN) {
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(
            viteGeminiKey
          )}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: promptParts }],
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.1,
                maxOutputTokens: 16384,
              },
            }),
          }
        );
        if (resp.status === 400) break;
        if (resp.status === 429 || resp.status === 503 || resp.status === 404) continue;
        if (resp.ok) {
          const json = (await resp.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
          const parsed = JSON.parse(rawText) as {
            theory_blocks?: TheoryBlock[];
            formula_cards?: FormulaCard[];
            extracted_exercises?: ExtractedExercise[];
          };
          if (Array.isArray(parsed.theory_blocks) && parsed.theory_blocks.length > 0) {
            return {
              theory_blocks: parsed.theory_blocks,
              formula_cards: Array.isArray(parsed.formula_cards) ? parsed.formula_cards : [],
              extracted_exercises: Array.isArray(parsed.extracted_exercises)
                ? parsed.extracted_exercises
                : [],
            };
          }
        }
      } catch {
        // Try next fallback model or deterministic verbatim parser
      }
    }
  }

  if (combinedRaw.trim().length < 15) {
    throw new Error(
      'Trang PDF này là bản scan ảnh hoặc chưa trích xuất được văn bản. Cần kết nối Backend AI (hoặc cấu hình GEMINI_API_KEY) rồi bấm "Lọc lại bài này" để OCR nguyên văn nội dung.'
    );
  }

  const theoryBlocks: TheoryBlock[] = [];
  const formulaCards: FormulaCard[] = [];
  const extractedExercises: ExtractedExercise[] = [];

  let currentBlock: TheoryBlock | null = null;
  let inExerciseMode = false;
  let startedLesson = false;
  let reachedNextLesson = false;
  let exerciseBuf: string[] = [];
  let exerciseTitle = '';
  let exercisePage = lesson.printed_page_start;

  const firstPageText = (pagesText[0]?.text || '').toLowerCase();
  const hasStartHeadingInFirstPage = Boolean(
    lesson.lesson_title &&
      pagesText[0]?.text
        .split(/\n+/)
        .some((l) => matchBoundaryLine(l, lesson.lesson_title))
  );
  if (!hasStartHeadingInFirstPage && firstPageText.length > 0) {
    startedLesson = true;
  }

  const flushExercise = () => {
    const content = normalizeVietnameseText(exerciseBuf.join('\n'));
    if (content.length >= 10) {
      extractedExercises.push({
        exercise_index: extractedExercises.length + 1,
        exercise_type: /cuối\s+chương/i.test(exerciseTitle)
          ? 'bai_tap_cuoi_chuong'
          : /vận\s+dụng/i.test(exerciseTitle)
            ? 'van_dung'
            : /luyện\s+tập/i.test(exerciseTitle)
              ? 'luyen_tap'
              : 'bai_tap',
        title: exerciseTitle || `Bài tập ${extractedExercises.length + 1}`,
        content,
        source_page: exercisePage,
      });
    }
    exerciseBuf = [];
    exerciseTitle = '';
  };

  for (const pageObj of pagesText) {
    if (reachedNextLesson) break;
    const pageNum = Math.max(
      1,
      pageObj.page_number - (lesson.pdf_page_start - lesson.printed_page_start)
    );
    const rawLines = (pageObj.text || '')
      .split(/\n+/)
      .map((l) => normalizeVietnameseText(l))
      .filter((l) => l.length >= 2);

    for (const line of rawLines) {
      if (!startedLesson) {
        if (matchBoundaryLine(line, lesson.lesson_title)) {
          startedLesson = true;
        }
        continue;
      }

      if (lesson.next_lesson_title && matchBoundaryLine(line, lesson.next_lesson_title)) {
        reachedNextLesson = true;
        break;
      }

      if (EXERCISE_HEADING_RE.test(line)) {
        inExerciseMode = true;
        flushExercise();
        exerciseTitle = line;
        exercisePage = pageNum;
        continue;
      }

      if (NUMBERED_SUBHEADING_RE.test(line) && line.length <= 140) {
        inExerciseMode = false;
        flushExercise();
        currentBlock = {
          section_index: theoryBlocks.length + 1,
          heading: line,
          summary_points: [],
          key_notes: [],
          source_page: pageNum,
        };
        theoryBlocks.push(currentBlock);
        continue;
      }

      if (inExerciseMode) {
        exerciseBuf.push(line);
        continue;
      }

      if (!currentBlock) {
        currentBlock = {
          section_index: 1,
          heading: lesson.lesson_title || 'Nội dung bài học',
          summary_points: [],
          key_notes: [],
          source_page: pageNum,
        };
        theoryBlocks.push(currentBlock);
      }

      if (/^(?:chú\s+ý|lưu\s+ý|ghi\s+nhớ|nhận\s+xét)(?=\s|[:.\-–—]|$)/i.test(line)) {
        currentBlock.key_notes.push(line);
      } else {
        currentBlock.summary_points.push(line);
      }

      // Extract formula-looking lines cleanly
      if (
        line.length <= 140 &&
        (/[=∫∑√≤≥≠≈]|\\frac|\\int|\\sum/.test(line) || /\$.+\$/.test(line)) &&
        /[a-zA-Z0-9]/.test(line)
      ) {
        const cleanLatex = line.replace(/^\$+/, '').replace(/\$+$/, '').trim();
        if (cleanLatex.length >= 4 && !formulaCards.some((f) => f.latex === cleanLatex)) {
          formulaCards.push({
            name: currentBlock.heading || lesson.lesson_title,
            latex: cleanLatex,
            variables: [],
            conditions: '',
            source_page: pageNum,
          });
        }
      }
    }
  }

  flushExercise();

  const nonEmptyBlocks = theoryBlocks.filter(
    (b) => b.summary_points.length > 0 || b.key_notes.length > 0
  );

  // If headings were skipped (e.g. only exercises matched), keep ALL verbatim paragraphs cleanly instead of placeholder
  if (nonEmptyBlocks.length === 0) {
    const verbatimParagraphs = pagesText
      .flatMap((p) =>
        (p.text || '')
          .split(/\n+/)
          .map((l) => normalizeVietnameseText(l))
          .filter((l) => l.length >= 2)
      );
    if (verbatimParagraphs.length === 0) {
      throw new Error('Không tìm thấy nội dung văn bản trong phạm vi trang của bài học này.');
    }
    nonEmptyBlocks.push({
      section_index: 1,
      heading: lesson.lesson_title,
      summary_points: verbatimParagraphs,
      key_notes: [],
      source_page: lesson.printed_page_start,
    });
  }

  return {
    theory_blocks: nonEmptyBlocks,
    formula_cards: formulaCards.slice(0, 20),
    extracted_exercises: extractedExercises,
  };
}
