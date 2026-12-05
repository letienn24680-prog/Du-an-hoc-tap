export const STORAGE_KEYS = {
  SPLIT_RATIO: 'studysgk_split_ratio',
  SUBJECT_SERIES: 'studysgk_subject_series',
  TEXTBOOK_CART: 'studysgk_textbook_cart',
  EXAM_DRAFT: 'studysgk_exam_draft',
  TUTOR_HISTORY: 'studysgk_tutor_history',
  STUDIO_STATE: 'studysgk_studio_state',
  PROGRESS_ATTEMPTS: 'studysgk_progress_attempts',
  PROGRESS_MISTAKES: 'studysgk_progress_mistakes',
  PROGRESS_DATES: 'studysgk_progress_dates',
  GUEST_SYNC_DISMISSED: 'studysgk_guest_sync_dismissed',
  ACTIVE_SESSION: 'studysgk_active_session',
  LOCAL_ACCOUNTS: 'studysgk_local_accounts',
} as const;

export const PERSONAL_STORAGE_KEYS = [
  STORAGE_KEYS.TEXTBOOK_CART,
  STORAGE_KEYS.EXAM_DRAFT,
  STORAGE_KEYS.TUTOR_HISTORY,
  STORAGE_KEYS.STUDIO_STATE,
  STORAGE_KEYS.PROGRESS_ATTEMPTS,
  STORAGE_KEYS.PROGRESS_MISTAKES,
  STORAGE_KEYS.PROGRESS_DATES,
  STORAGE_KEYS.GUEST_SYNC_DISMISSED,
  STORAGE_KEYS.ACTIVE_SESSION,
];

export function readStorageJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeStorageJson<T>(key: string, value: T): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function removeStorageKey(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

/**
 * Purge all personal study data and active auth session cache on logout
 * to guarantee zero data leakage between user accounts on shared devices.
 * Preserves LOCAL_ACCOUNTS registry so users can sign back in cleanly.
 */
export function purgePersonalStorage(): void {
  try {
    for (const key of PERSONAL_STORAGE_KEYS) {
      window.localStorage.removeItem(key);
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      if (
        (key.startsWith('studysgk_') &&
          key !== STORAGE_KEYS.SPLIT_RATIO &&
          key !== STORAGE_KEYS.LOCAL_ACCOUNTS) ||
        key.startsWith('sb-')
      ) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((k) => window.localStorage.removeItem(k));
    window.sessionStorage.clear();
  } catch {
    // Ignore in restricted environments
  }
}
