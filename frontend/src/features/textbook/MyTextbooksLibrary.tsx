import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cloud,
  Loader2,
  PlayCircle,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useCheckpointStore } from '../../store/useCheckpointStore';

export interface ResumeBookTarget {
  lessonId?: string | null;
  pdfPage?: number | null;
}

export interface LibraryTextbookItem {
  id: string;
  title: string;
  original_filename?: string | null;
  subject: string;
  book_series?: string | null;
  grade?: string | null;
  storage_path?: string | null;
  index_status?: string | null;
  error_message?: string | null;
  page_count?: number | null;
  created_at?: string;
  progressPercent: number;
  learnedLessonsCount: number;
  totalLessonsCount: number;
  resumeCheckpoint?: {
    subtitle: string;
    progressPercent: number;
    lessonId?: string | null;
    pdfPage?: number | null;
  } | null;
}

export interface MyTextbooksLibraryProps {
  userId: string;
  refreshTrigger?: number;
  onOpenBook: (textbookId: string, resumeCheckpoint?: ResumeBookTarget) => void;
}

/**
 * Pure helper: returns true when at least one textbook is still being indexed in background.
 */
export function hasProcessingTextbooks(
  books: Array<{ index_status?: string | null }>
): boolean {
  return books.some((b) => b.index_status === 'processing');
}

export const MyTextbooksLibrary: React.FC<MyTextbooksLibraryProps> = ({
  userId,
  refreshTrigger = 0,
  onOpenBook,
}) => {
  const fetchCheckpoints = useCheckpointStore((s) => s.fetchCheckpoints);
  const resetCheckpoint = useCheckpointStore((s) => s.resetCheckpoint);

  const [books, setBooks] = useState<LibraryTextbookItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadBooks = useCallback(
    async (silent = false) => {
      const sb = supabase;
      if (!sb || !userId) {
        setBooks([]);
        return;
      }

      if (!silent) setLoading(true);
      try {
        type RawRow = Omit<
          LibraryTextbookItem,
          'progressPercent' | 'learnedLessonsCount' | 'totalLessonsCount' | 'resumeCheckpoint'
        >;

        const firstRes = await sb
          .from('textbooks')
          .select(
            'id, title, original_filename, subject, book_series, grade, storage_path, index_status, page_count, created_at'
          )
          .eq('user_id', userId)
          .order('created_at', { ascending: false });

        let rawBooks = (firstRes.data || []) as RawRow[];
        if (
          firstRes.error &&
          (firstRes.error.code === '42703' ||
            /original_filename/i.test(String(firstRes.error.message || '')))
        ) {
          const fallbackRes = await sb
            .from('textbooks')
            .select(
              'id, title, subject, book_series, grade, storage_path, index_status, page_count, created_at'
            )
            .eq('user_id', userId)
            .order('created_at', { ascending: false });
          rawBooks = (fallbackRes.data || []) as RawRow[];
        }

        if (rawBooks.length === 0) {
          setBooks([]);
          return;
        }

        const [lessonsRes, checkpointsRes] = await Promise.all([
          sb.from('clean_lessons').select('textbook_id, status').eq('user_id', userId),
          sb
            .from('learning_checkpoints')
            .select('item_id, item_type, subtitle, progress_percent, status, checkpoint_data, updated_at')
            .eq('user_id', userId)
            .in('item_type', ['textbook_pdf', 'clean_notebook'])
            .eq('status', 'in_progress')
            .order('updated_at', { ascending: false }),
        ]);

        const lessonStats = new Map<string, { done: number; total: number }>();
        (lessonsRes.data || []).forEach(
          (row: { textbook_id?: string; status?: string }) => {
            if (!row.textbook_id) return;
            const cur = lessonStats.get(row.textbook_id) || { done: 0, total: 0 };
            cur.total += 1;
            if (row.status === 'done') cur.done += 1;
            lessonStats.set(row.textbook_id, cur);
          }
        );

        const cpByBookId = new Map<string, LibraryTextbookItem['resumeCheckpoint']>();
        (checkpointsRes.data || []).forEach(
          (cp: {
            item_id?: string;
            subtitle?: string;
            progress_percent?: number;
            checkpoint_data?: {
              textbook_id?: string | null;
              lesson_id?: string | null;
              pdf_page?: number | null;
              printed_page_start?: number | null;
            } | null;
          }) => {
            const targetBookId = cp.checkpoint_data?.textbook_id || cp.item_id;
            if (!targetBookId || cpByBookId.has(targetBookId)) return;
            cpByBookId.set(targetBookId, {
              subtitle: cp.subtitle || 'Đang học dở',
              progressPercent: Number(cp.progress_percent) || 0,
              lessonId: cp.checkpoint_data?.lesson_id || null,
              pdfPage: cp.checkpoint_data?.pdf_page || null,
            });
          }
        );

        const enriched: LibraryTextbookItem[] = rawBooks.map((book) => {
          const stats = lessonStats.get(book.id) || { done: 0, total: 0 };
          const lessonPct =
            stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;
          const cp = cpByBookId.get(book.id) || null;
          const progressPercent = Math.max(lessonPct, cp?.progressPercent || 0);

          return {
            ...book,
            progressPercent,
            learnedLessonsCount: stats.done,
            totalLessonsCount: stats.total,
            resumeCheckpoint: cp,
          };
        });

        setBooks(enriched);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [userId]
  );

  useEffect(() => {
    void loadBooks(false);
  }, [loadBooks, refreshTrigger]);

  // Poll every 4 seconds automatically while any textbook is `processing`
  const isPollingNeeded = hasProcessingTextbooks(books);
  useEffect(() => {
    if (!isPollingNeeded || !supabase || !userId) return;
    const timer = window.setInterval(() => {
      void loadBooks(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [isPollingNeeded, userId, loadBooks]);

  const handleDeleteBook = async (book: LibraryTextbookItem) => {
    const sb = supabase;
    if (!sb) return;
    setDeletingId(book.id);
    try {
      if (book.storage_path) {
        await sb.storage.from('textbooks').remove([book.storage_path]);
      }
      await sb.from('textbooks').delete().eq('id', book.id).eq('user_id', userId);
      await Promise.all([
        resetCheckpoint('textbook_pdf', book.id),
        resetCheckpoint('clean_notebook', book.id),
      ]);
      void fetchCheckpoints();
      setBooks((prev) => prev.filter((item) => item.id !== book.id));
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cloud className="h-4 w-4 text-indigo-600" />
          <h3 className="text-sm font-bold text-slate-900">
            Sách giáo khoa của tài khoản này ({books.length})
          </h3>
          {isPollingNeeded && (
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Đang cập nhật mục lục mỗi 4s</span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => void loadBooks(false)}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          <span>Làm mới</span>
        </button>
      </div>

      {loading && books.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
          <span>Đang tải tủ sách cá nhân từ Cloud...</span>
        </div>
      ) : books.length === 0 ? (
        <p className="rounded-lg bg-slate-50 p-4 text-center text-xs text-slate-500">
          Tài khoản này chưa có sách PDF nào. Hãy chọn hoặc kéo thả file SGK PDF ở khung phía trên.
        </p>
      ) : (
        <div className="space-y-3">
          {books.map((book) => {
            const isProcessing = book.index_status === 'processing';
            const isError = book.index_status === 'error';
            const resume = book.resumeCheckpoint;

            return (
              <div
                key={book.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-bold text-slate-900">
                      {book.original_filename || book.title}
                    </p>
                    {isProcessing ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>Đang lọc lý thuyết...</span>
                      </span>
                    ) : isError ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                        <AlertTriangle className="h-3 w-3" />
                        <span>Lỗi chỉ mục</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        <span>Sẵn sàng</span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700">
                      {book.subject}
                    </span>
                    {book.book_series && (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                        {book.book_series}
                      </span>
                    )}
                    {book.grade && (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-600">
                        Lớp {book.grade}
                      </span>
                    )}
                    {book.totalLessonsCount > 0 && (
                      <span className="font-medium text-slate-600">
                        • {book.learnedLessonsCount}/{book.totalLessonsCount} bài đã lọc
                      </span>
                    )}
                  </div>

                  {resume && (
                    <p className="truncate text-[11px] font-medium text-emerald-700">
                      Đang dừng ở: {resume.subtitle} ({book.progressPercent}%)
                    </p>
                  )}

                  <div className="flex items-center gap-2 pt-0.5">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full rounded-full bg-indigo-600 transition-all"
                        style={{ width: `${Math.min(100, book.progressPercent)}%` }}
                      />
                    </div>
                    <span className="shrink-0 text-[11px] font-semibold text-slate-600">
                      {book.progressPercent}%
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {resume ? (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenBook(book.id, {
                          lessonId: resume.lessonId,
                          pdfPage: resume.pdfPage,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
                    >
                      <PlayCircle className="h-3.5 w-3.5" />
                      <span>Học tiếp đoạn đang dừng</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenBook(book.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      <span>Mở học</span>
                    </button>
                  )}

                  {confirmDeleteId === book.id ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={deletingId === book.id}
                        onClick={() => void handleDeleteBook(book)}
                        className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                      >
                        {deletingId === book.id ? 'Đang xóa...' : 'Xác nhận xóa?'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                      >
                        Hủy
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(book.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Xóa sách</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
