import type { CleanLessonRecord, TextbookIndex } from '../../types';

const DB_NAME = 'studysgk_textbook_cache';
const DB_VERSION = 2;
const STORE_NAME = 'toc_indexes';
const CLEAN_STORE_NAME = 'clean_notebooks';

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'sha256' });
        }
        if (!db.objectStoreNames.contains(CLEAN_STORE_NAME)) {
          db.createObjectStore(CLEAN_STORE_NAME, { keyPath: 'textbookKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getCachedTextbookIndex(sha256: string): Promise<TextbookIndex | null> {
  if (!sha256) return null;
  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(sha256);
      req.onsuccess = () => {
        const rec = req.result as { sha256: string; index: TextbookIndex } | undefined;
        resolve(rec?.index || null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveCachedTextbookIndex(
  sha256: string,
  index: TextbookIndex
): Promise<void> {
  if (!sha256) return;
  const db = await openCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({ sha256, index, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getCachedCleanLessons(
  textbookKey: string
): Promise<Record<string, CleanLessonRecord> | null> {
  if (!textbookKey) return null;
  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(CLEAN_STORE_NAME)) {
        resolve(null);
        return;
      }
      const tx = db.transaction(CLEAN_STORE_NAME, 'readonly');
      const store = tx.objectStore(CLEAN_STORE_NAME);
      const req = store.get(textbookKey);
      req.onsuccess = () => {
        const rec = req.result as
          | { textbookKey: string; lessonsMap?: Record<string, CleanLessonRecord> }
          | undefined;
        resolve(rec?.lessonsMap || null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveCachedCleanLessons(
  textbookKey: string,
  lessonsMap: Record<string, CleanLessonRecord>
): Promise<void> {
  if (!textbookKey) return;
  const db = await openCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(CLEAN_STORE_NAME)) {
        resolve();
        return;
      }
      const tx = db.transaction(CLEAN_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CLEAN_STORE_NAME);
      store.put({ textbookKey, lessonsMap, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function upsertCachedCleanLesson(
  textbookKey: string,
  lesson: CleanLessonRecord
): Promise<void> {
  if (!textbookKey) return;
  const existing = (await getCachedCleanLessons(textbookKey)) || {};
  existing[lesson.id] = lesson;
  await saveCachedCleanLessons(textbookKey, existing);
}
