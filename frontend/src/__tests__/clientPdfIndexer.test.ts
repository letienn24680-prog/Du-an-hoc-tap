import type { PDFDocumentProxy } from 'pdfjs-dist';
import { describe, expect, it, vi } from 'vitest';
import { computeVirtualizedPageRange } from '../features/textbook/TextbookViewer';
import {
  buildIndexFromOutline,
  extractAllPagesText,
  extractCleanLessonClientSide,
  parseVietnameseTextbookPages,
} from '../lib/clientPdfIndexer';
import { extractOutlineFileText } from '../lib/outlineFileExtractor';
import type { CleanLessonRecord } from '../types';

function createMockPdfDoc(pageLinesMap: Record<number, string[]>, numPages = 103): PDFDocumentProxy {
  const getPage = vi.fn(async (pageNumber: number) => {
    const lines = pageLinesMap[pageNumber] || [`Nội dung trang ${pageNumber}`, `${pageNumber}`];
    return {
      getTextContent: async () => ({
        items: lines.map((str, idx) => ({
          str,
          hasEOL: true,
          transform: [1, 0, 0, 1, 50, 760 - idx * 24],
        })),
      }),
    };
  });

  return {
    numPages,
    getPage,
    getOutline: async () => [],
  } as unknown as PDFDocumentProxy;
}

describe('Client-side 100% PDF Indexer & 1..N PDF Virtualization', () => {
  it('extracts and indexes ALL 103 pages without truncating after page 2', async () => {
    const pageMap: Record<number, string[]> = {
      1: ['TOÁN 12 TẬP 2'],
      3: [
        'MỤC LỤC',
        'Chương IV. Nguyên hàm. Tích phân ....... 4',
        'Bài 1. Nguyên hàm ....................... 5',
        'Bài 2. Tích phân ........................ 18',
        'Chương V. Phương pháp tọa độ trong không gian ... 40',
        'Bài 1. Phương trình mặt phẳng ........... 42',
        'Bài 2. Phương trình đường thẳng ......... 65',
        'Bài 3. Phương trình mặt cầu ............. 85',
      ],
      6: ['Chương IV. Nguyên hàm. Tích phân', 'Bài 1. Nguyên hàm', '1'],
      7: ['Định nghĩa nguyên hàm', '2'],
      19: ['Bài 2. Tích phân', '18'],
      41: ['Chương V. Phương pháp tọa độ trong không gian', '40'],
      43: ['Bài 1. Phương trình mặt phẳng', '42'],
      66: ['Bài 2. Phương trình đường thẳng', '65'],
      86: ['Bài 3. Phương trình mặt cầu', '85'],
    };

    const mockPdf = createMockPdfDoc(pageMap, 103);
    const extracted = await extractAllPagesText(mockPdf);
    expect(extracted).toHaveLength(103);
    expect(mockPdf.getPage).toHaveBeenCalledTimes(103);
    expect(extracted[102].pageNumber).toBe(103);

    const index = parseVietnameseTextbookPages(extracted, 'Toan12-Tap2.pdf', 'Toán 12');
    expect(index.num_pages).toBe(103);
    expect(index.chapters).toHaveLength(2);
    expect(index.chapters[0].lessons).toHaveLength(2);
    expect(index.chapters[1].lessons).toHaveLength(3);

    // Ensure final lesson reaches all the way to page 103
    const lastCh = index.chapters[1];
    const lastSec = lastCh.lessons[lastCh.lessons.length - 1].sections[0];
    expect(lastSec.pdf_page_end).toBe(103);
  });

  it('builds contiguous Chapter -> Lesson tree from PDF Outline across 103 pages', () => {
    const idx = buildIndexFromOutline(
      [
        { title: 'Lời nói đầu', pdf_page: 2, level: 0 },
        { title: 'Chương 1: Khảo sát hàm số', pdf_page: 4, level: 0 },
        { title: 'Bài 1: Tính đơn điệu', pdf_page: 5, level: 1 },
        { title: 'Bài 2: Cực trị', pdf_page: 20, level: 1 },
        { title: 'Chủ đề 2: Vectơ trong không gian', pdf_page: 52, level: 0 },
        { title: 'Bài 3: Tích vô hướng', pdf_page: 55, level: 1 },
      ],
      103,
      'Toan12.pdf',
      'Toán',
      0
    );

    expect(idx).not.toBeNull();
    expect(idx!.chapters).toHaveLength(2);
    expect(idx!.chapters[0].lessons).toHaveLength(2);
    expect(idx!.chapters[1].lessons[0].sections[0].pdf_page_end).toBe(103);
  });

  it('extracts clean theory blocks, formulas, and separates exercises strictly in browser', async () => {
    const lesson: CleanLessonRecord = {
      id: 'c1_l1',
      chapter_index: 1,
      chapter_title: 'Chương 1: Nguyên hàm',
      lesson_index: 1,
      lesson_title: 'Bài 1: Khái niệm nguyên hàm',
      printed_page_start: 5,
      printed_page_end: 8,
      pdf_page_start: 6,
      pdf_page_end: 9,
      status: 'pending',
      theory_blocks: [],
      formula_cards: [],
      extracted_exercises: [],
    };

    const result = await extractCleanLessonClientSide({
      lesson,
      subject: 'Toán 12',
      pagesText: [
        {
          page_number: 6,
          text: [
            '1. Định nghĩa nguyên hàm',
            'Hàm số F(x) là một nguyên hàm của f(x) nếu F\'(x) = f(x).',
            'Chú ý: Nếu F(x) là một nguyên hàm thì F(x) + C cũng là nguyên hàm.',
            'Luyện tập 1',
            'Tìm một nguyên hàm của hàm số f(x) = 3x^2.',
            'Bài tập cuối chương I',
            'Câu 1: Tính nguyên hàm của sin(x).',
          ].join('\n'),
        },
      ],
    });

    expect(result.theory_blocks.length).toBeGreaterThanOrEqual(1);
    expect(result.theory_blocks[0].heading).toContain('1. Định nghĩa nguyên hàm');
    expect(result.theory_blocks[0].key_notes.some((n) => n.includes('Chú ý'))).toBe(true);
    expect(result.formula_cards.some((f) => f.latex.includes("F'(x) = f(x)"))).toBe(true);
    expect(result.extracted_exercises).toHaveLength(2);
    expect(result.extracted_exercises[1].exercise_type).toBe('bai_tap_cuoi_chuong');
  });

  it('computes ±2 overscan render range across full 103 pages without losing pages 3..103', () => {
    const nearStart = computeVirtualizedPageRange([1, 2], 1, 103, 2);
    expect(Array.from(nearStart).sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);

    const jumpedTo87 = computeVirtualizedPageRange([86, 87], 87, 103, 2);
    expect(jumpedTo87.has(84)).toBe(true);
    expect(jumpedTo87.has(87)).toBe(true);
    expect(jumpedTo87.has(89)).toBe(true);
    expect(jumpedTo87.has(1)).toBe(false);

    const nearEnd = computeVirtualizedPageRange([103], 103, 103, 2);
    expect(nearEnd.has(101)).toBe(true);
    expect(nearEnd.has(103)).toBe(true);
  });

  it('preserves 100% verbatim theory & examples without placeholders and rejects empty scanned pages cleanly', async () => {
    const lesson: CleanLessonRecord = {
      id: 'c1_l2',
      chapter_index: 1,
      chapter_title: 'Chương 1: Nguyên hàm',
      lesson_index: 2,
      lesson_title: 'Bài 2: Tích phân',
      printed_page_start: 10,
      printed_page_end: 14,
      pdf_page_start: 11,
      pdf_page_end: 15,
      status: 'pending',
      theory_blocks: [],
      formula_cards: [],
      extracted_exercises: [],
    };

    const longSentence =
      'Ví dụ 1: Tính tích phân từ 0 đến 2 của hàm số f(x) = 3x^2. Giải: Ta có nguyên hàm F(x) = x^3, do đó kết quả bằng 2^3 - 0^3 = 8.';
    const res = await extractCleanLessonClientSide({
      lesson,
      subject: 'Toán 12',
      pagesText: [
        {
          page_number: 11,
          text: `Bài 2: Tích phân\n1. Định nghĩa tích phân\n${longSentence}`,
        },
      ],
    });

    expect(res.theory_blocks[0].summary_points.join(' ')).toContain(longSentence);

    // Must throw explicit OCR guidance rather than producing a fake 1-line placeholder when empty
    await expect(
      extractCleanLessonClientSide({
        lesson,
        subject: 'Toán 12',
        pagesText: [],
      })
    ).rejects.toThrow(/scan|OCR|Lọc lại/i);

    const txtFile = new File(['Câu 1: Giải phương trình $2^x = 8$.'], 'de-cuong-on-tap.txt', {
      type: 'text/plain',
    });
    const extractedOutline = await extractOutlineFileText(txtFile);
    expect(extractedOutline.filename).toBe('de-cuong-on-tap.txt');
    expect(extractedOutline.extractedText).toContain('Giải phương trình $2^x = 8$');
  });
});
