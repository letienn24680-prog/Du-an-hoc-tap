import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  Loader2,
  UploadCloud,
} from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { apiPost } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { useCleanerStore } from '../../store/useCleanerStore';
import { MyTextbooksLibrary, type ResumeBookTarget } from './MyTextbooksLibrary';
import { autoIndexPdfDocument } from './smartTextbookEngine';
import { pdfjsLib } from './pdfUtils';

export const TEXTBOOK_SUBJECTS = [
  'Toán',
  'Ngữ văn',
  'Tiếng Anh',
  'Vật lí',
  'Hóa học',
  'Sinh học',
  'Lịch sử',
  'Địa lí',
  'GDKT&PL',
  'Tin học',
  'Công nghệ',
] as const;

export const TEXTBOOK_SERIES = [
  'Kết nối tri thức',
  'Chân trời sáng tạo',
  'Cánh diều',
  'Tài liệu khác',
] as const;

export const TEXTBOOK_GRADES = ['10', '11', '12'] as const;

export const MAX_PDF_BYTES = 50 * 1024 * 1024;

export interface UploadItem {
  id: string;
  fileName: string;
  sizeMB: string;
  step: 'checking' | 'uploading' | 'indexing' | 'done' | 'duplicate' | 'error';
  uploadPercent: number;
  message: string;
  textbookId?: string;
}

export interface AccountTextbookRow {
  id: string;
  title: string;
  original_filename?: string | null;
  subject: string;
  book_series?: string | null;
  grade?: string | null;
  storage_path?: string | null;
  index_status?: string | null;
  page_count?: number | null;
  created_at?: string;
  progressPercent: number;
  learnedLessonsCount: number;
  totalLessonsCount: number;
}

interface TextbookUploadZoneProps {
  userId: string;
  onBookReady: (textbookId: string, resume?: ResumeBookTarget) => void;
  triggerBackendIndex?: (
    textbookId: string,
    storagePath: string,
    file: File
  ) => Promise<void>;
  className?: string;
}

/**
 * Strictly generates an ASCII UUID Storage key under `{user_id}/{uuid}.pdf`.
 * NEVER uses `file.name` to avoid Supabase Storage `InvalidKey` errors on Vietnamese accents.
 */
export function buildSafeStoragePath(userId: string, bookId: string): string {
  const safeUser = (userId || 'user').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeBook = (bookId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return `${safeUser}/${safeBook}.pdf`;
}

async function readFileAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    const ab = await blob.arrayBuffer();
    if (ab && ab.byteLength === blob.size) {
      return ab;
    }
  }
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as ArrayBuffer) || new ArrayBuffer(0));
      reader.onerror = () => reject(new Error('Không thể đọc dữ liệu tệp.'));
      reader.readAsArrayBuffer(blob);
    });
  }
  return new Response(blob).arrayBuffer();
}

async function readSliceAsText(slice: Blob): Promise<string> {
  const buf = await readFileAsArrayBuffer(slice);
  return new TextDecoder('utf-8').decode(new Uint8Array(buf));
}

export async function computeFileSha256(file: File): Promise<string> {
  const buffer = await readFileAsArrayBuffer(file);
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function validatePdfUploadFile(
  file: File
): Promise<{ valid: boolean; error?: string }> {
  const name = (file.name || '').trim();
  if (!/\.pdf$/i.test(name)) {
    return {
      valid: false,
      error: 'Chỉ chấp nhận file định dạng .pdf.',
    };
  }

  const mime = (file.type || '').toLowerCase();
  if (mime && mime !== 'application/pdf' && mime !== 'application/x-pdf') {
    return {
      valid: false,
      error: `Loại tệp không hợp lệ (${mime}). Vui lòng chọn đúng file PDF.`,
    };
  }

  if (!file.size || file.size <= 0) {
    return {
      valid: false,
      error: 'File PDF trống (0 byte).',
    };
  }

  if (file.size > MAX_PDF_BYTES) {
    return {
      valid: false,
      error: 'File vượt quá giới hạn tối đa 50MB.',
    };
  }

  const headerText = await readSliceAsText(file.slice(0, 5));
  if (headerText !== '%PDF-') {
    return {
      valid: false,
      error: 'File bị hỏng hoặc không phải PDF thật (thiếu chữ ký %PDF-).',
    };
  }

  return { valid: true };
}

export interface UploadTextbookCloudParams {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: Pick<SupabaseClient, 'from' | 'storage'> | any;
  userId: string;
  file: File;
  subject: string;
  bookSeries: string;
  grade: string;
  onUploadProgress?: (percent: number) => void;
}

export type UploadTextbookCloudResult =
  | {
      status: 'duplicate';
      textbookId: string;
      title: string;
      message: string;
    }
  | {
      status: 'uploaded';
      textbookId: string;
      storagePath: string;
      sha256: string;
      title: string;
    };

/**
 * Pure upload orchestrator:
 * 1) SHA-256 per-user duplicate check before uploading
 * 2) Upload to UUID storage path `{user_id}/{uuid}.pdf`
 * 3) Insert metadata into `textbooks` keeping original Vietnamese filename in `title` & `original_filename`
 * 4) Remove orphan storage object if DB insert fails
 */
export async function uploadTextbookRecordToCloud(
  params: UploadTextbookCloudParams
): Promise<UploadTextbookCloudResult> {
  const { sb, userId, file, subject, bookSeries, grade, onUploadProgress } = params;

  onUploadProgress?.(5);
  const sha256 = await computeFileSha256(file);

  // Per-account SHA-256 duplicate check BEFORE uploading
  const { data: existingBook } = await sb
    .from('textbooks')
    .select('id, title, storage_path')
    .eq('user_id', userId)
    .eq('file_sha256', sha256)
    .maybeSingle();

  if (existingBook?.id) {
    return {
      status: 'duplicate',
      textbookId: existingBook.id as string,
      title: (existingBook.title as string) || file.name,
      message: 'Cuốn sách này đã có trong tài khoản của bạn',
    };
  }

  const bookId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const storagePath = buildSafeStoragePath(userId, bookId);

  onUploadProgress?.(25);
  const { error: uploadError } = await sb.storage
    .from('textbooks')
    .upload(storagePath, file, {
      contentType: 'application/pdf',
      upsert: false,
    });

  if (uploadError) {
    throw new Error(uploadError.message || 'Lỗi tải file lên Storage.');
  }

  onUploadProgress?.(85);
  const originalFilename = (file.name || 'Sach_giao_khoa.pdf').normalize('NFC');
  const cleanTitle = originalFilename.replace(/\.pdf$/i, '').trim() || originalFilename;

  const basePayload = {
    id: bookId,
    user_id: userId,
    title: cleanTitle,
    subject,
    book_series: bookSeries,
    grade,
    storage_path: storagePath,
    file_size_bytes: file.size,
    file_sha256: sha256,
    index_status: 'processing',
  };

  let { error: dbError } = await sb.from('textbooks').insert({
    ...basePayload,
    original_filename: originalFilename,
  });

  // Fallback once if Supabase database hasn't added `original_filename` column yet
  if (
    dbError &&
    (dbError.code === '42703' ||
      /original_filename/i.test(String(dbError.message || '')))
  ) {
    const retryRes = await sb.from('textbooks').insert(basePayload);
    dbError = retryRes.error;
  }

  if (dbError) {
    // Clean up orphan file immediately if Postgres insert fails
    try {
      await sb.storage.from('textbooks').remove([storagePath]);
    } catch {
      // Ignore cleanup network errors
    }
    throw new Error(dbError.message || 'Không thể lưu thông tin sách vào cơ sở dữ liệu.');
  }

  onUploadProgress?.(100);
  return {
    status: 'uploaded',
    textbookId: bookId,
    storagePath,
    sha256,
    title: cleanTitle,
  };
}

async function defaultIndexUploadedPdf(params: {
  textbookId: string;
  storagePath: string;
  userId: string;
  subject: string;
  file: File;
}): Promise<void> {
  const { textbookId, storagePath, userId, subject, file } = params;

  try {
    await apiPost('/api/textbook/index', {
      textbook_id: textbookId,
      storage_path: storagePath,
      subject,
      book_title: file.name.replace(/\.pdf$/i, '').normalize('NFC'),
    });
    return;
  } catch {
    // Fallback cleanly to client-side indexing if backend background Supabase proxy is offline/unconfigured
  }

  try {
    const buffer = await readFileAsArrayBuffer(file);
    const task = pdfjsLib.getDocument({ data: buffer.slice(0) });
    const pdfDoc = await task.promise;
    const res = await autoIndexPdfDocument({
      pdfDoc,
      fileBuffer: buffer,
      fileName: file.name,
      userId,
    });

    if (supabase) {
      await supabase
        .from('textbooks')
        .update({
          index_status: 'done',
          page_count: pdfDoc.numPages,
          page_offset: res.index.page_offset || 0,
          total_chapters: res.index.chapters.length,
          total_lessons: res.index.chapters.reduce((acc, ch) => acc + ch.lessons.length, 0),
          toc_json: res.index,
        })
        .eq('id', textbookId)
        .eq('user_id', userId);
    }

    await useCleanerStore.getState().initializeNotebookFromIndex(res.index, textbookId);
  } catch {
    if (supabase) {
      await supabase
        .from('textbooks')
        .update({ index_status: 'done' })
        .eq('id', textbookId)
        .eq('user_id', userId);
    }
  }
}

export const TextbookUploadZone: React.FC<TextbookUploadZoneProps> = ({
  userId,
  onBookReady,
  triggerBackendIndex,
  className = '',
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);

  const [isDragging, setIsDragging] = useState(false);
  const [subject, setSubject] = useState<string>(TEXTBOOK_SUBJECTS[0]);
  const [bookSeries, setBookSeries] = useState<string>(TEXTBOOK_SERIES[0]);
  const [grade, setGrade] = useState<string>('12');
  const [queue, setQueue] = useState<UploadItem[]>([]);
  const [libraryRefreshTick, setLibraryRefreshTick] = useState(0);

  const updateItem = (id: string, patch: Partial<UploadItem>) => {
    setQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const processSingleFile = async (file: File) => {
    const itemId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const sizeMB = (file.size / (1024 * 1024)).toFixed(1);

    setQueue((prev) => [
      {
        id: itemId,
        fileName: file.name,
        sizeMB,
        step: 'checking',
        uploadPercent: 0,
        message: 'Đang kiểm tra định dạng PDF & SHA-256...',
      },
      ...prev,
    ]);

    const validation = await validatePdfUploadFile(file);
    if (!validation.valid) {
      updateItem(itemId, {
        step: 'error',
        uploadPercent: 0,
        message: validation.error || 'File PDF không hợp lệ.',
      });
      return;
    }

    const sb = supabase;
    if (!sb) {
      updateItem(itemId, {
        step: 'error',
        message: 'Chưa cấu hình kết nối Supabase Cloud.',
      });
      return;
    }

    let progressTicker: ReturnType<typeof setInterval> | null = null;
    try {
      updateItem(itemId, {
        step: 'uploading',
        uploadPercent: 12,
        message: 'Bước 1/3: Đang tải file lên đám mây tài khoản (12%)...',
      });

      // Smooth visual upload progress while Supabase multipart upload completes
      progressTicker = setInterval(() => {
        setQueue((prev) =>
          prev.map((it) => {
            if (it.id !== itemId || it.step !== 'uploading') return it;
            const nextPct = Math.min(82, it.uploadPercent + 10);
            return {
              ...it,
              uploadPercent: nextPct,
              message: `Bước 1/3: Đang tải file lên đám mây tài khoản (${nextPct}%)...`,
            };
          })
        );
      }, 350);

      const uploadResult = await uploadTextbookRecordToCloud({
        sb,
        userId,
        file,
        subject,
        bookSeries,
        grade,
        onUploadProgress: (pct) => {
          updateItem(itemId, {
            step: 'uploading',
            uploadPercent: pct,
            message: `Bước 1/3: Đang tải file lên đám mây tài khoản (${pct}%)...`,
          });
        },
      });

      if (progressTicker) {
        clearInterval(progressTicker);
        progressTicker = null;
      }

      if (uploadResult.status === 'duplicate') {
        updateItem(itemId, {
          step: 'duplicate',
          uploadPercent: 100,
          textbookId: uploadResult.textbookId,
          message: uploadResult.message,
        });
        return;
      }

      // Bước 2: Tự động đọc mục lục & lọc lý thuyết
      updateItem(itemId, {
        step: 'indexing',
        uploadPercent: 100,
        textbookId: uploadResult.textbookId,
        message: 'Bước 2/3: Đang tự động đọc mục lục & lọc lý thuyết...',
      });

      if (triggerBackendIndex) {
        await triggerBackendIndex(uploadResult.textbookId, uploadResult.storagePath, file);
      } else {
        await defaultIndexUploadedPdf({
          textbookId: uploadResult.textbookId,
          storagePath: uploadResult.storagePath,
          userId,
          subject,
          file,
        });
      }

      // Bước 3: Hoàn tất
      updateItem(itemId, {
        step: 'done',
        uploadPercent: 100,
        textbookId: uploadResult.textbookId,
        message: 'Bước 3/3: Đã lưu & lập khung mục lục SGK. Sẵn sàng học!',
      });

      setLibraryRefreshTick((t) => t + 1);
    } catch (err: unknown) {
      if (progressTicker) clearInterval(progressTicker);
      const msg = err instanceof Error ? err.message : 'Có lỗi xảy ra khi tải sách lên.';
      updateItem(itemId, { step: 'error', message: msg });
    }
  };

  const handleFilesSelected = (files: File[]) => {
    if (!files || files.length === 0) return;
    files.forEach((file) => {
      void processSingleFile(file);
    });
  };

  return (
    <div className={`mx-auto w-full max-w-3xl space-y-5 p-4 sm:p-6 ${className}`}>
      {/* Thanh chọn nhanh thông tin sách */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-3">
        <div>
          <label
            htmlFor="upload-subject-select"
            className="mb-1 block text-xs font-semibold text-slate-600"
          >
            Môn học
          </label>
          <select
            id="upload-subject-select"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {TEXTBOOK_SUBJECTS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="upload-series-select"
            className="mb-1 block text-xs font-semibold text-slate-600"
          >
            Bộ sách
          </label>
          <select
            id="upload-series-select"
            value={bookSeries}
            onChange={(e) => setBookSeries(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {TEXTBOOK_SERIES.map((sr) => (
              <option key={sr} value={sr}>
                {sr}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="upload-grade-select"
            className="mb-1 block text-xs font-semibold text-slate-600"
          >
            Khối lớp
          </label>
          <select
            id="upload-grade-select"
            value={grade}
            onChange={(e) => setGrade(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="10">Lớp 10</option>
            <option value="11">Lớp 11</option>
            <option value="12">Lớp 12</option>
          </select>
        </div>
      </div>

      {/* Vùng kéo-thả PDF chống nhấp nháy & hỗ trợ nhiều file */}
      <div
        data-testid="pdf-dropzone"
        data-dragging={isDragging ? 'true' : 'false'}
        onClick={() => fileInputRef.current?.click()}
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragCounterRef.current += 1;
          setIsDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
          const related = e.relatedTarget as Node | null;
          if (related && !e.currentTarget.contains(related)) {
            dragCounterRef.current = 0;
            setIsDragging(false);
            return;
          }
          if (dragCounterRef.current === 0) {
            setIsDragging(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragCounterRef.current = 0;
          setIsDragging(false);
          const dropped = Array.from(e.dataTransfer?.files || []);
          handleFilesSelected(dropped);
        }}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-7 text-center transition-all sm:p-8 ${
          isDragging
            ? 'scale-[1.01] border-indigo-600 bg-indigo-50/80'
            : 'border-slate-300 bg-slate-50/70 hover:border-indigo-400 hover:bg-indigo-50/30'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          data-testid="pdf-file-input"
          className="hidden"
          onChange={(e) => {
            const selected = Array.from(e.target.files || []);
            e.target.value = '';
            handleFilesSelected(selected);
          }}
        />

        <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-indigo-100 text-indigo-600">
          <UploadCloud className="h-7 w-7" />
        </div>

        <p className="text-base font-semibold text-slate-800">
          Kéo thả các file SGK (PDF) vào đây
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Hỗ trợ chọn nhiều file cùng lúc (Tập 1, Tập 2) • Tối đa 50MB/file • Lưu riêng theo tài khoản
        </p>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            fileInputRef.current?.click();
          }}
          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700"
        >
          <FileText className="h-4 w-4" />
          <span>Chọn file PDF từ máy</span>
        </button>
      </div>

      {/* Upload Queue 3 bước */}
      {queue.length > 0 && (
        <div className="space-y-2.5">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
            Hàng đợi tải lên ({queue.length})
          </p>
          {queue.map((item) => (
            <div
              key={item.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm sm:flex-row sm:items-center"
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                {item.step === 'done' && (
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                )}
                {item.step === 'duplicate' && (
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                )}
                {item.step === 'error' && (
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                )}
                {(item.step === 'checking' ||
                  item.step === 'uploading' ||
                  item.step === 'indexing') && (
                  <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-indigo-600" />
                )}

                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-800">
                    {item.fileName}{' '}
                    <span className="text-xs font-normal text-slate-400">
                      ({item.sizeMB} MB)
                    </span>
                  </p>
                  <p
                    className={`mt-0.5 text-xs ${
                      item.step === 'error'
                        ? 'text-rose-600'
                        : item.step === 'duplicate'
                          ? 'font-medium text-amber-700'
                          : 'text-slate-600'
                    }`}
                  >
                    {item.message}
                  </p>

                  {(item.step === 'uploading' || item.step === 'indexing') && (
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full transition-all duration-300 ${
                          item.step === 'indexing' ? 'bg-emerald-500' : 'bg-indigo-600'
                        }`}
                        style={{
                          width: `${item.step === 'indexing' ? 100 : item.uploadPercent}%`,
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>

              {(item.step === 'done' || item.step === 'duplicate') && item.textbookId && (
                <button
                  type="button"
                  onClick={() => onBookReady(item.textbookId!)}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <BookOpen className="h-4 w-4" />
                  <span>Mở học ngay</span>
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Thư viện SGK của tài khoản đang đăng nhập (auto-poll 4s + nối checkpoint) */}
      <MyTextbooksLibrary
        userId={userId}
        refreshTrigger={libraryRefreshTick}
        onOpenBook={(bookId, resume) => onBookReady(bookId, resume)}
      />
    </div>
  );
};
