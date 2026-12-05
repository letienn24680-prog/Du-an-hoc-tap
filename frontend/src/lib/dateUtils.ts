const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';

/**
 * Safe division guarding against zero/NaN/Infinity.
 */
export function safeDivide(numerator: number, denominator: number, fallback = 0): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return fallback;
  }
  const result = numerator / denominator;
  return Number.isFinite(result) ? result : fallback;
}

/**
 * Format a Date into YYYY-MM-DD in the user's local timezone (default Asia/Ho_Chi_Minh).
 * Avoids UTC off-by-one bugs at 23:00 local time.
 */
export function getLocalDateString(date: Date = new Date(), timeZone = DEFAULT_TIMEZONE): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(date);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Fallback below if ICU timezone is unavailable
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Add days to a YYYY-MM-DD local date string without UTC drift.
 */
export function addDaysLocal(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Calculate consecutive study day streak ending today or yesterday (local YYYY-MM-DD).
 */
export function calculateStreak(studyDates: string[], todayStr = getLocalDateString()): number {
  if (!studyDates.length) return 0;
  const uniqueSet = new Set(studyDates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
  if (uniqueSet.size === 0) return 0;

  const yesterdayStr = addDaysLocal(todayStr, -1);
  let cursor = uniqueSet.has(todayStr) ? todayStr : uniqueSet.has(yesterdayStr) ? yesterdayStr : '';
  if (!cursor) return 0;

  let streak = 0;
  while (uniqueSet.has(cursor)) {
    streak += 1;
    cursor = addDaysLocal(cursor, -1);
  }
  return streak;
}
