import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ExamGenerator } from '../features/exam/ExamGenerator';
import {
  buildExamSnippetsFromSections,
  buildFormulaSummaryMarkdown,
  buildLessonSectionItem,
  buildStudyContextFromSections,
  buildTheoryBlockSectionItem,
} from '../features/exam/SelfStudyTopicSelector';
import {
  apiPost,
  BACKEND_UNCONFIGURED_MESSAGE,
  isBackendOnlineMisconfigured,
  isLocalhostUrl,
} from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import { useSelfStudyStore } from '../store/useSelfStudyStore';
import { useTextbookStore } from '../store/useTextbookStore';
import { useTutorStore } from '../store/useTutorStore';
import type { CleanLessonRecord } from '../types';

const SAMPLE_CLEAN_LESSON: CleanLessonRecord = {
  id: 'lesson_tich_phan_1',
  textbook_id: '00000000-0000-4000-8000-000000000111',
  chapter_index: 4,
  chapter_title: 'Chương 4: Nguyên hàm. Tích phân',
  lesson_index: 3,
  lesson_title: 'Ứng dụng hình học của tích phân',
  printed_page_start: 20,
  printed_page_end: 26,
  pdf_page_start: 22,
  pdf_page_end: 28,
  status: 'done',
  theory_blocks: [
    {
      section_index: 1,
      heading: '1. Diện tích hình phẳng',
      summary_points: [
        'Diện tích hình phẳng giới hạn bởi y = f(x), trục hoành và x = a, x = b là $S = \\int_a^b |f(x)| dx$.',
      ],
      key_notes: ['Chia khoảng để khử dấu giá trị tuyệt đối trước khi tính tích phân.'],
      source_page: 21,
    },
    {
      section_index: 2,
      heading: '2. Thể tích khối tròn xoay',
      summary_points: ['Quay quanh trục Ox tạo nên khối có $V = \\pi \\int_a^b [f(x)]^2 dx$.'],
      key_notes: [],
      source_page: 23,
    },
  ],
  formula_cards: [
    {
      name: 'Công thức diện tích hình phẳng',
      latex: 'S = \\int_a^b |f(x) - g(x)| \\, dx',
      variables: [
        { symbol: 'f(x), g(x)', meaning: 'Hai hàm số liên tục trên [a; b]', unit: '' },
      ],
      conditions: 'Hàm liên tục trên đoạn [a; b]',
      source_page: 21,
    },
  ],
  extracted_exercises: [],
};

describe('Self-Study Flow, Cross-Tab Persistence & Guards', () => {
  beforeEach(() => {
    useSelfStudyStore.getState().resetStore();
    useTextbookStore.getState().resetStore();
    useTutorStore.getState().resetStore();
    useAppStore.getState().navigateTo('exam', { replace: true });
  });

  it('detects localhost VITE_API_BASE_URL when running on https hosted domain', async () => {
    expect(isLocalhostUrl('http://localhost:8000')).toBe(true);
    expect(isLocalhostUrl('https://api.studysgk.vn')).toBe(false);

    expect(
      isBackendOnlineMisconfigured('http://localhost:8000', {
        protocol: 'https:',
        hostname: 'studysgk.vercel.app',
      })
    ).toBe(true);

    expect(
      isBackendOnlineMisconfigured('http://localhost:8000', {
        protocol: 'http:',
        hostname: 'localhost',
      })
    ).toBe(false);

    expect(
      isBackendOnlineMisconfigured('https://backend.studysgk.vn', {
        protocol: 'https:',
        hostname: 'studysgk.vercel.app',
      })
    ).toBe(false);

    // Simulate Vercel production HTTPS location while API_BASE_URL defaults to localhost
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        protocol: 'https:',
        hostname: 'studysgk.vercel.app',
      },
    });
    try {
      await expect(apiPost('/api/exam/generate', {})).rejects.toThrow(
        BACKEND_UNCONFIGURED_MESSAGE
      );
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('builds lesson, sub-block, formula whiteboard markdown, tutor context and exam snippets accurately', () => {
    const lessonItem = buildLessonSectionItem(SAMPLE_CLEAN_LESSON, {
      textbookId: SAMPLE_CLEAN_LESSON.textbook_id,
      textbookTitle: 'Toán 12 - Tập 2',
      subject: 'Toán 12',
    });
    const subBlockItem = buildTheoryBlockSectionItem(
      SAMPLE_CLEAN_LESSON,
      SAMPLE_CLEAN_LESSON.theory_blocks[0],
      { textbookId: SAMPLE_CLEAN_LESSON.textbook_id, subject: 'Toán 12' }
    );

    expect(lessonItem.contentText).toContain('Diện tích hình phẳng');
    expect(subBlockItem.label).toContain('1. Diện tích hình phẳng');

    const md = buildFormulaSummaryMarkdown([lessonItem]);
    expect(md).toContain('Công thức diện tích hình phẳng');
    expect(md).toContain('$$S = \\int_a^b |f(x) - g(x)| \\, dx$$');

    const ctx = buildStudyContextFromSections([subBlockItem], 'oral_quiz', 2);
    expect(ctx.revision).toBe(3);
    expect(ctx.triggeredBy).toBe('self_study');
    expect(ctx.tutorStyle).toBe('oral_quiz');
    expect(ctx.formulaSummaryMarkdown).toContain('Công thức diện tích hình phẳng');

    const snippets = buildExamSnippetsFromSections([subBlockItem], 'Toán 12');
    expect(snippets).toHaveLength(1);
    expect(snippets[0].subject).toBe('Toán 12');
    expect(snippets[0].text).toContain('Diện tích hình phẳng');
  });

  it('preserves selectedStudySections & selectedStudyMode when switching between /exam and /tutor and wipes on logout', async () => {
    const lessonItem = buildLessonSectionItem(SAMPLE_CLEAN_LESSON, { subject: 'Toán 12' });
    useSelfStudyStore.getState().addStudySection(lessonItem);
    useSelfStudyStore.getState().setSelectedStudyMode('tutor');

    useAppStore.getState().navigateTo('tutor');
    expect(useAppStore.getState().activeTab).toBe('tutor');
    expect(useSelfStudyStore.getState().selectedStudySections).toHaveLength(1);
    expect(useSelfStudyStore.getState().selectedStudyMode).toBe('tutor');

    useAppStore.getState().navigateTo('exam');
    expect(useAppStore.getState().activeTab).toBe('exam');
    expect(useSelfStudyStore.getState().selectedStudySections[0].id).toBe(lessonItem.id);

    await useAppStore.getState().logoutAndPurge();
    expect(useSelfStudyStore.getState().selectedStudySections).toHaveLength(0);
    expect(useSelfStudyStore.getState().selectedStudyMode).toBe('exam');
  });

  it('guards both Practice Exam and AI Tutor launch buttons when no section is selected, then launches Tutor cleanly when selected', () => {
    render(React.createElement(ExamGenerator));

    // Empty selection -> Practice Exam submit disabled + clear reminder message
    const examBtn = screen.getByRole('button', { name: /Tạo đề ôn tập ngay/i });
    expect((examBtn as HTMLButtonElement).disabled).toBe(true);
    expect(
      screen.getAllByText(/Vui lòng chọn ít nhất 1 bài\/mục kiến thức phía trên trước khi bắt đầu/i)
        .length
    ).toBeGreaterThan(0);

    // Switch to Option B (AI Tutor) -> Tutor launch disabled while empty
    fireEvent.click(screen.getByRole('button', { name: /Lựa chọn B — Học theo Gia sư AI/i }));
    const tutorBtn = screen.getByRole('button', { name: /Bắt đầu học với Gia sư AI ngay/i });
    expect((tutorBtn as HTMLButtonElement).disabled).toBe(true);

    // Add a custom section via Zustand -> button unlocks & switches to /tutor with whiteboard + activeStudyContext
    const lessonItem = buildLessonSectionItem(SAMPLE_CLEAN_LESSON, { subject: 'Toán 12' });
    act(() => {
      useSelfStudyStore.getState().addStudySection(lessonItem);
    });

    expect((tutorBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vấn đáp kiến thức/i }));
    fireEvent.click(tutorBtn);

    expect(useAppStore.getState().activeTab).toBe('tutor');
    const ctx = useTextbookStore.getState().activeStudyContext;
    expect(ctx).not.toBeNull();
    expect(ctx?.triggeredBy).toBe('self_study');
    expect(ctx?.tutorStyle).toBe('oral_quiz');
    expect(useTutorStore.getState().whiteboard.length).toBeGreaterThan(0);
  });
});
