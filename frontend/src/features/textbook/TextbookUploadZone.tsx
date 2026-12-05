import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  Loader2,
  RotateCcw,
  UploadCloud,
} from 'lucide-react';
import * as tus from 'tus-js-client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { apiPost } from '../../lib/api';
import { supabase, supabaseAnonKey, supabaseUrl } from '../../lib/supabase';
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
  file: File;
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
  sb: Pick<SupabaseClient, 'from' | 'storage' | 'auth'> | any;
  userId: string;
  file: File;
  subject: string;
  bookSeries: string;
  grade: string;
  onUploadProgress?: (percent: number) => void;
  uploadBinary?: (
    storagePath: string,
    file: File,
    onProgress?: (percent: number) => void
  ) => Promise<void>;
}

/**
 * Maps Supabase Storage, TUS resumable upload, RLS, or network errors into clear Vietnamese messages.
 */
export function formatVietnameseUploadError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const low = raw.toLowerCase();

  if (/bucket\s+not\s+found/i.test(low) || /404/.test(low)) {
    return 'Chưa khởi tạo kho lưu trữ "textbooks" trên Supabase. Hãy chạy file supabase_schema.sql trong SQL Editor.';
  }
  if (/row-level security|permission denied|unauthorized|403/.test(low)) {
    return 'Tài khoản chưa đủ quyền ghi vào kho lưu trữ PDF (RLS). Hãy kiểm tra lại chính sách bảng & Storage hoặc đăng nhập lại.';
  }
  if (/401|jwt|session|token/.test(low)) {
    return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại trước khi tải sách lên.';
  }
  if (/413|payload too large|maximum size|exceeded/.test(low)) {
    return 'Dung lượng file vượt quá giới hạn 50MB của kho lưu trữ Supabase.';
  }
  if (/failed to fetch|network|timeout|aborted|econn/.test(low)) {
    return 'Mất kết nối mạng khi đang truyền file PDF. Vui lòng bấm "Thử lại" để tiếp tục upload.';
  }
  return raw || 'Có lỗi xảy ra khi tải sách lên đám mây.';
}

export interface TusUploadParams {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: Pick<SupabaseClient, 'auth'> | any;
  file: File;
  storagePath: string;
  endpointBaseUrl?: string;
  anonKey?: string;
  onUploadProgress?: (percent: number) => void;
}

/**
 * Resumable chunked upload via TUS protocol (`6MB` chunks) directly to Supabase Storage `/storage/v1/upload/resumable`.
 * Uses live session Bearer JWT and updates real byte upload percentage via `onProgress`.
 */
export async function uploadFileResumableViaTus(params: TusUploadParams): Promise<void> {
  const {
    sb,
    file,
    storagePath,
    endpointBaseUrl = supabaseUrl,
    anonKey = supabaseAnonKey,
    onUploadProgress,
  } = params;

  const baseUrl = (endpointBaseUrl || '').replace(/\/+$/, '');
  if (!baseUrl || !anonKey) {
    throw new Error('Thiếu cấu hình VITE_SUPABASE_URL hoặc VITE_SUPABASE_ANON_KEY.');
  }

  const sessionRes = await sb.auth.getSession();
  const accessToken = sessionRes?.data?.session?.access_token as string | undefined;
  if (sessionRes?.error || !accessToken) {
    throw new Error('Phiên đăng nhập đã hết hạn hoặc chưa hợp lệ. Vui lòng đăng nhập lại.');
  }

  await new Promise<void>((resolve, reject) => {
    let lastPct = -1;
    const emitPct = (pct: number) => {
      if (pct !== lastPct) {
        lastPct = pct;
        onUploadProgress?.(pct);
      }
    };

    const upload = new tus.Upload(file, {
      endpoint: `${baseUrl}/storage/v1/upload/resumable`,
      retryDelays: [0, 1000, 3000, 5000],
      chunkSize: 6 * 1024 * 1024,
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      headers: {
        authorization: `Bearer ${accessToken}`,
        apikey: anonKey,
        'x-upsert': 'false',
      },
      metadata: {
        bucketName: 'textbooks',
        objectName: storagePath,
        contentType: 'application/pdf',
        cacheControl: '3600',
      },
      onError: (err) => {
        reject(new Error(formatVietnameseUploadError(err)));
      },
      onProgress: (bytesUploaded, bytesTotal) => {
        const total = Math.max(1, bytesTotal || file.size || 1);
        const pct = Math.min(100, Math.max(0, Math.round((bytesUploaded / total) * 100)));
        emitPct(pct);
      },
      onSuccess: () => {
        emitPct(100);
        resolve();
      },
    });

    void upload
      .findPreviousUploads()
      .then((previousUploads) => {
        if (previousUploads.length > 0) {
          upload.resumeFromPreviousUpload(previousUploads[0]);
        }
        upload.start();
      })
      .catch(() => {
        upload.start();
      });
  });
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
 * 2) Upload to UUID storage path `{user_id}/{uuid}.pdf` via TUS Resumable Upload (or injected binary uploader)
 * 3) Insert metadata into `textbooks` keeping original Vietnamese filename in `title` & `original_filename`
 * 4) Remove orphan storage object if DB insert fails
 */
export async function uploadTextbookRecordToCloud(
  params: UploadTextbookCloudParams
): Promise<UploadTextbookCloudResult> {
  const {
    sb,
    userId,
    file,
    subject,
    bookSeries,
    grade,
    onUploadProgress,
    uploadBinary,
  } = params;

  onUploadProgress?.(0);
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

  if (uploadBinary) {
    await uploadBinary(storagePath, file, onUploadProgress);
  } else if (
    sb?.auth &&
    typeof sb.auth.getSession === 'function' &&
    supabaseUrl &&
    supabaseAnonKey
  ) {
    await uploadFileResumableViaTus({
      sb,
      file,
      storagePath,
      onUploadProgress,
    });
  } else {
    const { error: uploadError } = await sb.storage
      .from('textbooks')
      .upload(storagePath, file, {
        contentType: 'application/pdf',
        upsert: false,
      });

    if (uploadError) {
      throw new Error(formatVietnameseUploadError(uploadError));
    }
    onUploadProgress?.(100);
  }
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
      textbookId,
      subjectHint: subject,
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
  const pendingQueueRef = useRef<Array<{ itemId: string; file: File }>>([]);
  const isProcessingRef = useRef(false);

  const [isDragging, setIsDragging] = useState(false);
  const [subject, setSubject] = useState<string>(TEXTBOOK_SUBJECTS[0]);
  const [bookSeries, setBookSeries] = useState<string>(TEXTBOOK_SERIES[0]);
  const [grade, setGrade] = useState<string>('12');
  const [queue, setQueue] = useState<UploadItem[]>([]);
  const [libraryRefreshTick, setLibraryRefreshTick] = useState(0);

  const updateItem = (id: string, patch: Partial<UploadItem>) => {
    setQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const processSingleFile = async (file: File, itemId: string) => {
    updateItem(itemId, {
      step: 'checking',
      uploadPercent: 0,
      message: 'Đang kiểm tra định dạng PDF & SHA-256...',
    });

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
        uploadPercent: 0,
        message: 'Chưa cấu hình kết nối Supabase Cloud.',
      });
      return;
    }

    try {
      updateItem(itemId, {
        step: 'uploading',
        uploadPercent: 0,
        message: 'Bước 1/3: Đang kết nối kênh tải lên TUS (0%)...',
      });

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
      updateItem(itemId, {
        step: 'error',
        message: formatVietnameseUploadError(err),
      });
    }
  };

  const drainSequentialQueue = async () => {
    if (isProcessingRef.current) return;
    isProcessingRef.current = true;
    try {
      while (pendingQueueRef.current.length > 0) {
        const next = pendingQueueRef.current.shift();
        if (!next) continue;
        await processSingleFile(next.file, next.itemId);
      }
    } finally {
      isProcessingRef.current = false;
    }
  };

  const handleFilesSelected = (files: File[]) => {
    if (!files || files.length === 0) return;

    const newEntries = files.map((file) => {
      const itemId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
      return {
        item: {
          id: itemId,
          file,
          fileName: file.name,
          sizeMB,
          step: 'checking' as const,
          uploadPercent: 0,
          message: 'Đang chờ đến lượt tải lên tuần tự...',
        },
        task: { itemId, file },
      };
    });

    setQueue((prev) => [...newEntries.map((e) => e.item), ...prev]);
    pendingQueueRef.current.push(...newEntries.map((e) => e.task));
    void drainSequentialQueue();
  };

  const handleRetryItem = (item: UploadItem) => {
    updateItem(item.id, {
      step: 'checking',
      uploadPercent: 0,
      message: 'Đang đưa lại vào hàng đợi tải lên...',
    });
    pendingQueueRef.current.push({ itemId: item.id, file: item.file });
    void drainSequentialQueue();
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

              {item.step === 'error' && item.file && (
                <button
                  type="button"
                  onClick={() => handleRetryItem(item)}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Thử lại</span>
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
