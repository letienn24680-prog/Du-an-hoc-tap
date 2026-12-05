import { describe, expect, it } from 'vitest';
import {
  buildCleanLessonTheorySnippets,
  buildLocalLessonSkeleton,
  detectBrokenMathGlyphs,
  isStemSubject,
  sortCleanLessons,
} from '../features/textbook/textbookCleanerEngine';
import type { CleanLessonRecord, TextbookIndex } from '../types';

describe('TextbookCleanerEngine utilities', () => {
  it('sorts Bài 2 before Bài 10 strictly by numeric (chapter_index, lesson_index)', () => {
    const sampleIndex: TextbookIndex = {
      book_title: 'Toán 12',
      subject: 'Toán 12',
      page_offset: 0,
      page_offset_evidence: '',
      num_pages: 120,
      chapters: [
        {
          id: 'ch1',
          title: 'Chương 1: Ứng dụng đạo hàm',
          lessons: [
            {
              id: 'ls10',
              title: 'Bài 10: Ứng dụng',
              sections: [
                {
                  id: 's10',
                  title: '1. Ứng dụng',
                  chapter_title: 'Chương 1: Ứng dụng đạo hàm',
                  lesson_title: 'Bài 10: Ứng dụng',
                  printed_page_start: 40,
                  printed_page_end: 42,
                  pdf_page_start: 40,
                  pdf_page_end: 42,
                },
              ],
            },
            {
              id: 'ls2',
              title: 'Bài 2: Cực trị',
              sections: [
                {
                  id: 's2',
                  title: '1. Cực trị',
                  chapter_title: 'Chương 1: Ứng dụng đạo hàm',
                  lesson_title: 'Bài 2: Cực trị',
                  printed_page_start: 12,
                  printed_page_end: 15,
                  pdf_page_start: 12,
                  pdf_page_end: 15,
                },
              ],
            },
          ],
        },
      ],
    };

    const skeleton = buildLocalLessonSkeleton(sampleIndex, 'pdf_test');
    expect(skeleton).toHaveLength(2);
    expect(skeleton[0].lesson_index).toBe(1);
    expect(skeleton[0].lesson_title).toContain('Bài 2');
    expect(skeleton[0].next_lesson_title).toBe('Bài 10: Ứng dụng');
    expect(skeleton[1].lesson_index).toBe(2);
    expect(skeleton[1].lesson_title).toContain('Bài 10');

    // Out-of-order async merge by keyed map keeps exact numeric sort
    const reversed: CleanLessonRecord[] = [skeleton[1], skeleton[0]];
    const resorted = sortCleanLessons(reversed);
    expect(resorted.map((r) => r.lesson_title)).toEqual([
      'Bài 2: Cực trị',
      'Bài 10: Ứng dụng',
    ]);
  });

  it('detects STEM subjects and broken math glyphs cleanly', () => {
    expect(isStemSubject('Toán 12 — Kết nối tri thức')).toBe(true);
    expect(isStemSubject('Vật lí 12 — Chân trời sáng tạo')).toBe(true);
    expect(isStemSubject('Ngữ văn 12 — Kết nối tri thức')).toBe(false);

    expect(detectBrokenMathGlyphs('Công thức □ bị lỗi font \uFFFD')).toBe(true);
    expect(detectBrokenMathGlyphs('Hàm số đồng biến trên khoảng K')).toBe(false);
  });

  it('builds clean theory/formula snippets strictly excluding extracted_exercises', () => {
    const lesson: CleanLessonRecord = {
      id: 'pdf_test__c001_l001',
      chapter_index: 1,
      chapter_title: 'Chương 1',
      lesson_index: 1,
      lesson_title: 'Bài 1: Tính đơn điệu',
      printed_page_start: 6,
      printed_page_end: 10,
      pdf_page_start: 6,
      pdf_page_end: 10,
      status: 'done',
      formula_cards: [
        {
          name: 'Điều kiện đồng biến',
          latex: "f'(x) > 0 \\; \\forall x \\in K",
          variables: [{ symbol: "f'(x)", meaning: 'Đạo hàm bậc nhất', unit: '' }],
          conditions: 'Hàm số có đạo hàm trên K',
          source_page: 7,
        },
      ],
      theory_blocks: [
        {
          section_index: 1,
          heading: 'Khái niệm đơn điệu',
          summary_points: ['Hàm số đồng biến khi x tăng thì y tăng.'],
          key_notes: ['Định lý: f\'(x) > 0 => đồng biến trên K.'],
          source_page: 6,
        },
      ],
      extracted_exercises: [
        {
          exercise_index: 1,
          exercise_type: 'bai_tap',
          title: 'Bài 1.1 SGK',
          content: 'BÀI TẬP RIÊNG KHÔNG ĐƯỢC LẪN VÀO LÝ THUYẾT',
          source_page: 10,
        },
      ],
    };

    const snippets = buildCleanLessonTheorySnippets(lesson, 'Toán 12');
    expect(snippets).toHaveLength(1);
    expect(snippets[0].text).toContain('Điều kiện đồng biến');
    expect(snippets[0].text).toContain('Khái niệm đơn điệu');
    expect(snippets[0].text).not.toContain('BÀI TẬP RIÊNG KHÔNG ĐƯỢC LẪN VÀO LÝ THUYẾT');
  });
});
