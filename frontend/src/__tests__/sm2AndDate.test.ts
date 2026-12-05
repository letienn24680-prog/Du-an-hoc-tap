import { describe, expect, it } from 'vitest';
import { addDaysLocal, calculateStreak, getLocalDateString, safeDivide } from '../lib/dateUtils';
import { calculateNextSM2, hashQuestionContent } from '../lib/sm2';
import { useProgressStore } from '../store/useProgressStore';

describe('Dashboard math safety, timezone streak, and SM-2 deduplication', () => {
  it('safeDivide guards against zero, NaN, and Infinity', () => {
    expect(safeDivide(10, 0)).toBe(0);
    expect(safeDivide(0, 0)).toBe(0);
    expect(safeDivide(Number.NaN, 5)).toBe(0);
    expect(safeDivide(3, 4)).toBe(0.75);
  });

  it('computes local YYYY-MM-DD at 23:30 Asia/Ho_Chi_Minh without UTC day drift', () => {
    // 2026-12-04T23:30:00+07:00 == 2026-12-04T16:30:00Z, and 2026-12-05T00:15:00+07:00 == 2026-12-04T17:15:00Z
    const lateNight = new Date('2026-12-04T23:30:00+07:00');
    const afterMidnight = new Date('2026-12-05T00:15:00+07:00');
    expect(getLocalDateString(lateNight, 'Asia/Ho_Chi_Minh')).toBe('2026-12-04');
    expect(getLocalDateString(afterMidnight, 'Asia/Ho_Chi_Minh')).toBe('2026-12-05');
  });

  it('calculates consecutive streak ending today or yesterday', () => {
    const today = '2026-12-04';
    expect(calculateStreak(['2026-12-02', '2026-12-03', '2026-12-04'], today)).toBe(3);
    expect(calculateStreak(['2026-12-02', '2026-12-03'], today)).toBe(2);
    expect(calculateStreak(['2026-11-30'], today)).toBe(0);
  });

  it('hashes normalized questions identically and deduplicates MistakeBank entries', () => {
    const h1 = hashQuestionContent('  Tính  đạo hàm của   $y=x^2$ ');
    const h2 = hashQuestionContent('tính đạo hàm của $y=x^2$');
    expect(h1).toBe(h2);

    const store = useProgressStore.getState();
    store.resetStore();
    store.upsertMistake({
      sourceType: 'exam',
      subject: 'Toán 12',
      chapter: 'Chương 1',
      lesson: 'Bài 1',
      questionText: 'Tính đạo hàm $y=x^2$',
      questionData: { prompt: 'Tính đạo hàm $y=x^2$', correction: '2x' },
      userAnswerDisplay: 'x',
      correctAnswerDisplay: '2x',
      explanation: 'Áp dụng công thức lũy thừa.',
      sgkQuote: 'SGK Tr.6',
    });
    store.upsertMistake({
      sourceType: 'exam',
      subject: 'Toán 12',
      chapter: 'Chương 1',
      lesson: 'Bài 1',
      questionText: '  tính   đạo hàm $y=x^2$ ',
      questionData: { prompt: 'Tính đạo hàm $y=x^2$', correction: '2x' },
      userAnswerDisplay: 'x^2',
      correctAnswerDisplay: '2x',
      explanation: 'Áp dụng công thức lũy thừa.',
      sgkQuote: 'SGK Tr.6',
    });

    const mistakes = useProgressStore.getState().mistakes;
    expect(mistakes).toHaveLength(1);
    expect(mistakes[0].wrongCount).toBe(2);
    expect(mistakes[0].intervalDays).toBe(1);
  });

  it('updates SM-2 interval and easeFactor properly', () => {
    const r1 = calculateNextSM2({ easeFactor: 2.5, intervalDays: 1, repetitions: 0 }, 'good', '2026-12-04');
    expect(r1.intervalDays).toBe(1);
    expect(r1.nextReviewAt).toBe(addDaysLocal('2026-12-04', 1));

    const r2 = calculateNextSM2(r1, 'easy', '2026-12-05');
    expect(r2.intervalDays).toBe(3);
    expect(r2.nextReviewAt).toBe('2026-12-08');
  });
});
