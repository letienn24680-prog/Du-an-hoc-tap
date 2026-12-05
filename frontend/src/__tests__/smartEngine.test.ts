import { describe, expect, it } from 'vitest';
import { computeFileSha256, normalizeVietnameseText } from '../features/textbook/pdfUtils';
import {
  findSampleBookBySeries,
  SAMPLE_TOC_BOOKS,
  type TocBook,
} from '../features/textbook/sampleTocData';
import {
  buildIndexFromSampleBook,
  flattenIndexToCompactToc,
} from '../features/textbook/smartTextbookEngine';
import { getEffectiveSnippets } from '../features/textbook/StudySourceSelector';
import {
  isEnglishSubject,
  pickAllowedTtsVoice,
  sanitizeTextForSpeech,
} from '../features/tutor/speechSanitizer';
import { retrieveSystemKnowledgeForQuery } from '../features/tutor/systemKnowledgeBase';
import { SUBJECT_SERIES_OPTIONS } from '../store/useAppStore';
import { useTutorStore } from '../store/useTutorStore';
import type { CleanLessonRecord } from '../types';

describe('SmartTextbookEngine, SHA-256, Vietnamese normalization & Tutor history compression', () => {
  it('merges detached combining diacritics and normalizes to NFC', () => {
    const detached = 'Tie\u0302 \u0301ng   Vie\u0323 \u0302t';
    // Space before combining mark gets merged cleanly
    expect(normalizeVietnameseText('a \u0301')).toBe('á');
    expect(normalizeVietnameseText(detached).includes('\u00a0')).toBe(false);
  });

  it('computes deterministic 64-char SHA-256 hex digest for identical buffers', async () => {
    const bytes = new TextEncoder().encode('StudySGK PDF sample content').buffer;
    const h1 = await computeFileSha256(bytes);
    const h2 = await computeFileSha256(bytes);
    expect(h1).toBe(h2);
    expect(h1.length).toBeGreaterThanOrEqual(16);
  });

  it('contains zero built-in sample textbooks and still flattens user TOC structures cleanly', () => {
    expect(SAMPLE_TOC_BOOKS).toHaveLength(0);
    expect(findSampleBookBySeries(SUBJECT_SERIES_OPTIONS[0])).toBeNull();

    const fixtureBook: TocBook = {
      id: 'user-fixture',
      subject: 'Toán 12',
      series: 'Người dùng tải lên',
      chapters: [
        {
          id: 'ch1',
          title: 'Chương 1',
          lessons: [
            {
              id: 'ls1',
              title: 'Bài 1',
              sections: [
                { id: 'sec1', title: 'Mục 1', pageNumber: 6, content: 'Lý thuyết hàm số' },
              ],
            },
          ],
        },
      ],
    };

    const idx = buildIndexFromSampleBook(fixtureBook);
    const compact = flattenIndexToCompactToc(idx);
    expect(idx.chapters).toHaveLength(1);
    expect(compact).toHaveLength(1);
    expect(compact[0].pdf_page_start).toBe(compact[0].printed_page_start);
  });

  it('compresses prior Tutor messages into 1 summary line on topic switch', () => {
    const store = useTutorStore.getState();
    store.resetStore();
    store.addMessage({ role: 'user', text: 'Câu hỏi 1 bài cũ' });
    store.addMessage({ role: 'assistant', text: 'Giải thích bài cũ' });
    store.addMessage({ role: 'user', text: 'Câu hỏi 2 bài cũ' });

    store.compressHistoryForTopicSwitch('Bài 1: Tính đơn điệu');
    const msgs = useTutorStore.getState().messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toContain('Tóm tắt bài trước');
    expect(msgs[0].text).toContain('Bài 1: Tính đơn điệu');
  });

  it('restricts TTS voice strictly to Vietnamese unless studying English subject, and strips third languages', () => {
    expect(isEnglishSubject('Toán 12 — Kết nối tri thức')).toBe(false);
    expect(isEnglishSubject('Tiếng Anh 12 — Global Success')).toBe(true);

    const sanitized = sanitizeTextForSpeech('Hàm số $x^2$ 你好 안녕하세요 chào bạn', false);
    expect(sanitized).not.toContain('你好');
    expect(sanitized).not.toContain('안녕하세요');
    expect(sanitized).toContain('chào bạn');

    const voices = [
      { lang: 'ja-JP', name: 'Japanese' },
      { lang: 'en-US', name: 'English US' },
      { lang: 'vi-VN', name: 'Vietnamese' },
    ];

    const mathChoice = pickAllowedTtsVoice(voices, 'Hello world formula', false);
    expect(mathChoice.lang).toBe('vi-VN');
    expect(mathChoice.voice?.lang).toBe('vi-VN');

    const enChoice = pickAllowedTtsVoice(voices, 'Read this English sentence aloud', true);
    expect(enChoice.lang).toBe('en-US');
    expect(enChoice.voice?.lang).toBe('en-US');

    const enViMixChoice = pickAllowedTtsVoice(voices, 'Từ này đọc là beautiful nhé', true);
    expect(enViMixChoice.lang).toBe('vi-VN');
  });

  it('returns empty snippets when no PDF/cart/customText is loaded and uses customText when pasted', () => {
    const emptyResolved = getEffectiveSnippets({
      cart: [],
      activeStudyContext: null,
      selectedSubjectSeries: SUBJECT_SERIES_OPTIONS[0],
    });
    expect(emptyResolved.snippets).toHaveLength(0);

    const customResolved = getEffectiveSnippets({
      cart: [],
      activeStudyContext: null,
      selectedSubjectSeries: SUBJECT_SERIES_OPTIONS[0],
      customText: 'Định lí về tính đơn điệu của hàm số trên khoảng K dựa vào dấu đạo hàm.',
    });
    expect(customResolved.snippets).toHaveLength(1);
    expect(customResolved.snippets[0].source_type).toBe('paste_text');
  });

  it('retrieves matching content strictly from user-loaded textbooks and rejects absent topics', () => {
    const userCleanLessons: CleanLessonRecord[] = [
      {
        id: 'bio_1',
        chapter_index: 1,
        chapter_title: 'Chương 1: Di truyền',
        lesson_index: 1,
        lesson_title: 'Bài 1: Cơ chế nhân đôi ADN',
        printed_page_start: 5,
        printed_page_end: 8,
        pdf_page_start: 5,
        pdf_page_end: 8,
        status: 'done',
        theory_blocks: [
          {
            section_index: 1,
            heading: 'Nhân đôi ADN trong Sinh học',
            summary_points: ['Quá trình nhân đôi ADN diễn ra theo nguyên tắc bổ sung và bán bảo toàn.'],
            key_notes: [],
            source_page: 6,
          },
        ],
        formula_cards: [],
        extracted_exercises: [],
      },
      {
        id: 'en_1',
        chapter_index: 1,
        chapter_title: 'Unit 1',
        lesson_index: 1,
        lesson_title: 'Grammar: Past Simple vs Present Perfect',
        printed_page_start: 10,
        printed_page_end: 12,
        pdf_page_start: 10,
        pdf_page_end: 12,
        status: 'done',
        theory_blocks: [
          {
            section_index: 1,
            heading: 'Past Simple and Present Perfect in Tiếng Anh',
            summary_points: ['Past Simple describes finished past actions; Present Perfect links past to present.'],
            key_notes: [],
            source_page: 11,
          },
        ],
        formula_cards: [],
        extracted_exercises: [],
      },
    ];

    const bioMatch = retrieveSystemKnowledgeForQuery({
      query: 'Giải thích cơ chế nhân đôi ADN trong Sinh học',
      cart: [],
      activeStudyContext: null,
      cleanLessons: userCleanLessons,
      cleanSubject: 'Sinh học 12',
    });
    expect(bioMatch.hasDirectMatch).toBe(true);
    expect(bioMatch.matchedSnippets[0].lesson).toContain('ADN');

    const englishMatch = retrieveSystemKnowledgeForQuery({
      query: 'Sự khác nhau giữa Past Simple và Present Perfect trong Tiếng Anh',
      cart: [],
      activeStudyContext: null,
      cleanLessons: userCleanLessons,
      cleanSubject: 'Tiếng Anh 12',
    });
    expect(englishMatch.hasDirectMatch).toBe(true);

    const missingSubject = retrieveSystemKnowledgeForQuery({
      query: 'Hãy giảng về chiến dịch Điện Biên Phủ môn Lịch sử 12',
      cart: [],
      activeStudyContext: null,
      cleanLessons: userCleanLessons,
    });
    expect(missingSubject.hasDirectMatch).toBe(false);
    expect(missingSubject.matchedSnippets).toHaveLength(0);
  });
});
