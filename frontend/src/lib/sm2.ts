import { addDaysLocal, getLocalDateString } from './dateUtils';
import type { MistakeItem } from '../types';

/**
 * Normalize question text and generate a deterministic hash so repeated mistakes
 * on the exact same question deduplicate cleanly instead of spamming duplicate rows.
 */
export function hashQuestionContent(text: string): string {
  const normalized = (text || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  // Dual 32-bit FNV-1a hashes combined into a 16-char hex fingerprint
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < normalized.length; i += 1) {
    const c = normalized.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `q_${part1}${part2}`;
}

export type SM2Rating = 'forgot' | 'hard' | 'good' | 'easy';

/**
 * Simplified SM-2 Spaced Repetition update.
 * Quality mapping: forgot=1, hard=3, good=4, easy=5.
 */
export function calculateNextSM2(
  item: Pick<MistakeItem, 'easeFactor' | 'intervalDays' | 'repetitions'>,
  rating: SM2Rating,
  todayStr = getLocalDateString()
): {
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  nextReviewAt: string;
} {
  const qualityMap: Record<SM2Rating, number> = {
    forgot: 1,
    hard: 3,
    good: 4,
    easy: 5,
  };
  const q = qualityMap[rating];

  let easeFactor = item.easeFactor || 2.5;
  let repetitions = item.repetitions || 0;
  let intervalDays = item.intervalDays || 1;

  if (q < 3) {
    repetitions = 0;
    intervalDays = 1;
  } else {
    repetitions += 1;
    if (repetitions === 1) {
      intervalDays = 1;
    } else if (repetitions === 2) {
      intervalDays = 3;
    } else {
      intervalDays = Math.max(1, Math.round(intervalDays * easeFactor));
    }
  }

  easeFactor = easeFactor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  easeFactor = Math.max(1.3, Math.round(easeFactor * 100) / 100);

  return {
    easeFactor,
    intervalDays,
    repetitions,
    nextReviewAt: addDaysLocal(todayStr, intervalDays),
  };
}
