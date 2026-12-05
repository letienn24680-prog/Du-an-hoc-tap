import { describe, expect, it } from 'vitest';
import {
  buildMatrixPreviewRows,
  getMatrixSpec,
} from '../features/exam/examMatrixHelper';
import {
  fromCentipoints,
  gradeExam,
  gradeQuestion,
  scoreTrueFalseCount,
  validateShortAnswerChars,
} from '../features/exam/grading';
import type { ExamQuestion, GeneratedExam } from '../types';

describe('Exam grading (THPT 2025 standard)', () => {
  it('scores True/False progressively: 10% -> 25% -> 50% -> 100%', () => {
    expect(scoreTrueFalseCount(0)).toBe(0);
    expect(scoreTrueFalseCount(1)).toBe(0.1);
    expect(scoreTrueFalseCount(2)).toBe(0.25);
    expect(scoreTrueFalseCount(3)).toBe(0.5);
    expect(scoreTrueFalseCount(4)).toBe(1.0);
  });

  it('normalizes Short Answer comma vs dot decimals and tolerance', () => {
    const q: ExamQuestion = {
      id: 'q_sa',
      question_type: 'short_answer',
      cognitive_level: 'van_dung',
      prompt: 'Tính giá trị $m$',
      short_answer: '3.5',
      acceptable_answers: ['7/2'],
      numeric_tolerance: 0.01,
      explanation: 'Giải phương trình.',
      sgk_quote: 'SGK Toán 12',
    };

    expect(gradeQuestion(q, '  3,5  ').isFullyCorrect).toBe(true);
    expect(gradeQuestion(q, '3.5').isFullyCorrect).toBe(true);
    expect(gradeQuestion(q, '7/2').isFullyCorrect).toBe(true);
    expect(gradeQuestion(q, '3.505').isFullyCorrect).toBe(true);
    expect(gradeQuestion(q, '4.0').isFullyCorrect).toBe(false);
  });

  it('grades mixed MCQ, True/False, and Short Answer exam', () => {
    const exam: GeneratedExam = {
      id: 'ex1',
      title: 'Đề test',
      subject: 'Toán 12',
      chapter: 'Chương 1',
      createdAt: Date.now(),
      config: {
        questionCount: 3,
        questionTypes: ['mcq', 'true_false', 'short_answer'],
        difficultyPreset: 'balanced',
        cognitiveLevels: ['nhan_biet'],
        subject: 'Toán 12',
        chapter: 'Chương 1',
        timedMode: false,
        durationMinutes: 15,
      },
      questions: [
        {
          id: 'q1',
          question_type: 'mcq',
          cognitive_level: 'nhan_biet',
          prompt: 'Câu 1',
          options: ['A', 'B', 'C', 'D'],
          correct_option_index: 1,
          explanation: 'Vì B đúng',
          sgk_quote: 'Tr.6',
        },
        {
          id: 'q2',
          question_type: 'true_false',
          cognitive_level: 'thong_hieu',
          prompt: 'Câu 2',
          statements: [
            { key: 'a', text: 'Ý a', is_true: true },
            { key: 'b', text: 'Ý b', is_true: false },
            { key: 'c', text: 'Ý c', is_true: true },
            { key: 'd', text: 'Ý d', is_true: false },
          ],
          explanation: 'Giải thích',
          sgk_quote: 'Tr.7',
        },
        {
          id: 'q3',
          question_type: 'short_answer',
          cognitive_level: 'van_dung',
          prompt: 'Câu 3',
          short_answer: '2,5',
          explanation: 'Giải thích',
          sgk_quote: 'Tr.8',
        },
      ],
    };

    const res = gradeExam(
      exam,
      {
        q1: 1, // 1.0
        q2: { a: true, b: false, c: true, d: true }, // 3/4 correct => 0.5
        q3: '2.5', // 1.0
      },
      Date.now() - 5000
    );

    expect(res.totalScore).toBe(2.5);
    expect(res.maxScore).toBe(3);
    expect(res.correctCount).toBe(2);
  });

  it('prevents JS float drift (0.1 + 0.2 === 0.3), enforces <= 4 char Part III & Tin học track lock 10.00 max', () => {
    // 0.1 + 0.2 centipoint sum
    expect(fromCentipoints(10 + 20)).toBe(0.3);
    expect(validateShortAnswerChars('-1.5')).toEqual({ valid: true, normalized: '-1,5' });
    expect(validateShortAnswerChars('12345').valid).toBe(false);

    // Tin học QĐ 764: 2 common (2.0đ) + 2 cs (2.0đ) + 2 ict (2.0đ) -> selecting 'cs' locks out 'ict' for exact 4.00 max here
    const stmts = [
      { key: 'a' as const, text: 'A', is_true: true },
      { key: 'b' as const, text: 'B', is_true: false },
      { key: 'c' as const, text: 'C', is_true: true },
      { key: 'd' as const, text: 'D', is_true: false },
    ];
    const tinExam: GeneratedExam = {
      id: 'tin_test',
      title: 'Tin học',
      subject: 'Tin học',
      chapter: 'Tổng hợp',
      requiresTrackSelection: true,
      createdAt: Date.now(),
      config: {
        questionCount: 6,
        questionTypes: ['true_false'],
        difficultyPreset: 'balanced',
        cognitiveLevels: ['nhan_biet'],
        subject: 'Tin học',
        chapter: '',
        timedMode: false,
        durationMinutes: 50,
      },
      questions: [
        { id: 'c1', question_type: 'true_false', part: 'part_ii', track: 'common', points: 1, points_x100: 100, cognitive_level: 'nhan_biet', prompt: 'C1', statements: stmts, explanation: '', sgk_quote: '' },
        { id: 'c2', question_type: 'true_false', part: 'part_ii', track: 'common', points: 1, points_x100: 100, cognitive_level: 'nhan_biet', prompt: 'C2', statements: stmts, explanation: '', sgk_quote: '' },
        { id: 'cs1', question_type: 'true_false', part: 'part_ii', track: 'cs', points: 1, points_x100: 100, cognitive_level: 'thong_hieu', prompt: 'CS1', statements: stmts, explanation: '', sgk_quote: '' },
        { id: 'cs2', question_type: 'true_false', part: 'part_ii', track: 'cs', points: 1, points_x100: 100, cognitive_level: 'van_dung', prompt: 'CS2', statements: stmts, explanation: '', sgk_quote: '' },
        { id: 'ict1', question_type: 'true_false', part: 'part_ii', track: 'ict', points: 1, points_x100: 100, cognitive_level: 'thong_hieu', prompt: 'ICT1', statements: stmts, explanation: '', sgk_quote: '' },
        { id: 'ict2', question_type: 'true_false', part: 'part_ii', track: 'ict', points: 1, points_x100: 100, cognitive_level: 'van_dung', prompt: 'ICT2', statements: stmts, explanation: '', sgk_quote: '' },
      ],
    };

    const fullAns = { a: true, b: false, c: true, d: false };
    const graded = gradeExam(
      tinExam,
      { c1: fullAns, c2: fullAns, cs1: fullAns, cs2: fullAns, ict1: fullAns, ict2: fullAns },
      Date.now() - 1000,
      { selectedTinHocTrack: 'cs' }
    );
    expect(graded.totalScore).toBe(4);
    expect(graded.maxScore).toBe(4);
    expect(graded.totalQuestions).toBe(4);

    // Build Matrix Preview sums strictly to 1000 centipoints (10.00đ) across subjects
    const toanSpec = getMatrixSpec('toan', 'cuoi_ki_1', 'cv_7991');
    const vanSpec = getMatrixSpec('ngu_van', 'thi_thu_thpt_2026', 'qd_764');
    const engSpec = getMatrixSpec('tieng_anh', 'thi_thu_thpt_2026', 'qd_764');
    expect(buildMatrixPreviewRows(toanSpec, ['Chương 1', 'Chương 2']).grandTotalX100).toBe(1000);
    expect(buildMatrixPreviewRows(vanSpec, ['Đọc hiểu & Viết']).grandTotalX100).toBe(1000);
    expect(buildMatrixPreviewRows(engSpec, ['Unit 1', 'Unit 2']).grandTotalX100).toBe(1000);
  });
});
