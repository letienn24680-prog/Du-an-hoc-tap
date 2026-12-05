import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  ChevronLeft,
  ZoomIn,
  ZoomOut,
  FileUp,
  Highlighter,
  Crop,
  ClipboardPaste,
  Plus,
  Sparkles,
  MessageCircle,
  Network,
  AlertTriangle,
  ListTree,
  X,
  Lock,
  Loader2,
  CheckCircle2,
  BookMarked,
  PanelLeft,
} from 'lucide-react';
import { registerTrackedObjectUrl } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { useAppStore } from '../../store/useAppStore';
import { useCheckpointStore } from '../../store/useCheckpointStore';
import { useCleanerStore } from '../../store/useCleanerStore';
import { useStudioStore } from '../../store/useStudioStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import { useAutoCheckpoint } from '../resume/useAutoCheckpoint';
import { TextbookCleanExplorer } from './TextbookCleanExplorer';
import { TextbookUploadZone, uploadTextbookRecordToCloud } from './TextbookUploadZone';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';
import { KnowledgeCart } from './KnowledgeCart';
import { PdfPageCanvas, type PdfSelectionMode } from './PdfPageCanvas';
import { PdfThumbnailStrip } from './PdfThumbnailStrip';
import {
  fileToDataUrl,
  normalizeVietnameseText,
  pdfjsLib,
  validateUploadedFile,
} from './pdfUtils';
import { autoIndexPdfDocument } from './smartTextbookEngine';
import type { TextbookIndex } from '../../types';

type SourceTab = 'pdf' | 'paste';

interface StoredTextbookRow {
  id: string;
  title: string;
  subject: string;
  storage_path: string;
  toc_json?: TextbookIndex | null;
}

/**
 * Compute full 1..numPages render set: all currently visible pages ± `overscan` pages
 * plus `currentPage` ± `overscan` pages so placeholders outside this buffer stay lightweight.
 */
export function computeVirtualizedPageRange(
  visiblePages: Iterable<number>,
  currentPage: number,
  numPages: number,
  overscan = 2
): Set<number> {
  const result = new Set<number>();
  if (numPages <= 0) return result;

  const addWindow = (center: number) => {
    const start = Math.max(1, center - overscan);
    const end = Math.min(numPages, center + overscan);
    for (let p = start; p <= end; p += 1) {
      result.add(p);
    }
  };

  addWindow(Math.max(1, Math.min(numPages, currentPage || 1)));
  for (const vp of visiblePages) {
    if (vp >= 1 && vp <= numPages) {
      addWindow(vp);
    }
  }
  return result;
}

export const TextbookViewer: React.FC = () => {
  const {
    user,
    selectedSubjectSeries,
    setActiveTab,
    setMobileSgkDrawerOpen,
    setUploadDrawerOpen,
  } = useAppStore();
  const {
    addSnippet,
    setActiveSelection,
    activePdfDoc: pdfDoc,
    activePdfFileName: pdfTitle,
    activePdfNumPages: numPages,
    currentPdfPage: currentPage,
    textbookIndex,
    indexStatus,
    activeStudyContext,
    pendingOpenTextbookId,
    pendingOpenResume,
    setActivePdfSession,
    setCurrentPdfPage: setCurrentPage,
    setTextbookIndex,
    setIndexStatus,
    requestOpenTextbook,
    jumpToSectionOrPage,
  } = useTextbookStore();
  const setActiveSubTab = useStudioStore((s) => s.setActiveSubTab);
  const initializeNotebookFromIndex = useCleanerStore((s) => s.initializeNotebookFromIndex);
  const selectedCleanerLessonId = useCleanerStore((s) => s.selectedLessonId);
  const cleanerOrderedIds = useCleanerStore((s) => s.orderedIds);
  const cleanerSkeletonLoading = useCleanerStore((s) => s.skeletonLoading);
  const { activeResumeBanner, setActiveResumeBanner, resetCheckpoint } = useCheckpointStore();

  // Default view is ALWAYS "Sổ tay Lý thuyết & Công thức" (Chapter -> Lesson TOC)
  const [viewMode, setViewMode] = useState<'original' | 'notebook'>('notebook');
  const [activeSupabaseTextbookId, setActiveSupabaseTextbookId] = useState<string | null>(null);
  const [cloudUploadStatus, setCloudUploadStatus] = useState<string | null>(null);
  const [sourceTab, setSourceTab] = useState<SourceTab>('pdf');
  const [tocOpen, setTocOpen] = useState(false);
  const [showThumbnails, setShowThumbnails] = useState(false);
  const [pageInputVal, setPageInputVal] = useState<string>(String(currentPage || 1));
  const [basePageSize, setBasePageSize] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [visiblePages, setVisiblePages] = useState<number[]>([1]);

  const pdfScrollRef = useRef<HTMLDivElement | null>(null);
  const pageElRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const programmaticScrollUntilRef = useRef<number>(0);

  const currentSubjectLabel =
    textbookIndex?.subject ||
    activeStudyContext?.subject ||
    selectedSubjectSeries.split('—')[0].trim() ||
    'SGK PDF';
  const currentSeriesLabel =
    selectedSubjectSeries.split('—')[1]?.trim() || 'Tài liệu cá nhân';
  const currentBookHeaderLabel = pdfDoc
    ? pdfTitle
    : textbookIndex?.book_title || 'Chưa chọn sách PDF';

  useEffect(() => {
    setPageInputVal(String(currentPage || 1));
  }, [currentPage]);

  // Keep user inside current view unless explicit PDF-crop/jump in Original PDF viewer
  useEffect(() => {
    if (activeStudyContext?.sourceKind === 'pdf' && pdfDoc && viewMode === 'original') {
      setSourceTab('pdf');
      const targetEl = pageElRefs.current.get(currentPage);
      if (targetEl) {
        programmaticScrollUntilRef.current = Date.now() + 450;
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }, [activeStudyContext?.revision, activeStudyContext?.sourceKind, pdfDoc, viewMode, currentPage]);

  const [scale, setScale] = useState<number>(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 0.85 : 1.05
  );
  const [selectionMode, setSelectionMode] = useState<PdfSelectionMode>('text');
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [passwordNeeded, setPasswordNeeded] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');
  const pendingPdfSourceRef = useRef<{ buffer: ArrayBuffer; title: string; objectUrl?: string } | null>(
    null
  );
  const activeObjectUrlRef = useRef<string | null>(null);

  // Floating selection toolbar state
  const [floatingSel, setFloatingSel] = useState<{
    text: string;
    pos: { x: number; y: number };
    pageNumber?: number;
    sourceType: 'toc' | 'pdf_text';
  } | null>(null);

  // Paste tab state
  const [pasteText, setPasteText] = useState('');
  const [pasteImage, setPasteImage] = useState<string | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);

  // Revoke object URL on unmount or file swap
  useEffect(() => {
    return () => {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };
  }, []);

  const loadPdfDocument = async (
    buffer: ArrayBuffer,
    title: string,
    password?: string,
    objectUrl?: string,
    explicitTextbookId?: string | null
  ) => {
    const resolvedBookId = explicitTextbookId ?? activeSupabaseTextbookId;
    setLoadingPdf(true);
    setPdfError(null);
    setPasswordNeeded(false);

    if (objectUrl) {
      if (activeObjectUrlRef.current && activeObjectUrlRef.current !== objectUrl) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
      }
      activeObjectUrlRef.current = objectUrl;
    }
    pendingPdfSourceRef.current = { buffer, title, objectUrl };

    try {
      const task = pdfjsLib.getDocument({
        data: buffer.slice(0),
        password: password || undefined,
      });
      const loaded = await task.promise;

      try {
        const firstPage = await loaded.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        if (vp.width > 0 && vp.height > 0) {
          setBasePageSize({ width: vp.width, height: vp.height });
        }
      } catch {
        // Keep A4 fallback dimensions
      }

      setVisiblePages([1]);
      setActivePdfSession({
        pdfDoc: loaded,
        fileName: title,
        numPages: loaded.numPages,
      });
      setLoadingPdf(false);

      // Run SHA-256 Auto-Indexer across 100% of pages with client-side fallback
      setIndexStatus({
        state: 'hashing',
        message: `Đang kiểm tra chỉ mục SHA-256 (${loaded.numPages} trang)...`,
      });
      try {
        const res = await autoIndexPdfDocument({
          pdfDoc: loaded,
          fileBuffer: buffer,
          fileName: title,
          userId: user?.id,
          textbookId: resolvedBookId,
          subjectHint: currentSubjectLabel,
          onStatus: (msg) => setIndexStatus({ state: 'indexing', message: msg }),
        });
        setTextbookIndex(res.index, res.index.is_scanned);
        setIndexStatus({
          state: 'ready',
          fromCache: res.fromCache,
          message: res.fromCache
            ? `Đã nạp mục lục từ Cache • Độ lệch trang: ${res.index.page_offset >= 0 ? '+' : ''}${res.index.page_offset}`
            : `Đã lập chỉ mục ${res.index.chapters.length} chương (${loaded.numPages} trang) • Độ lệch: ${res.index.page_offset >= 0 ? '+' : ''}${res.index.page_offset}`,
        });
        void initializeNotebookFromIndex(res.index, resolvedBookId);
      } catch (indexErr) {
        setIndexStatus({
          state: 'error',
          message:
            indexErr instanceof Error
              ? `Không thể tự lập mục lục: ${indexErr.message}`
              : 'Không thể tự lập mục lục tự động (bạn vẫn xem Bản gốc PDF bình thường).',
        });
      }
    } catch (err) {
      setLoadingPdf(false);
      const errName = (err as { name?: string })?.name || '';
      if (errName === 'PasswordException') {
        setPasswordNeeded(true);
        setPdfError(
          password
            ? 'Mật khẩu PDF không đúng. Vui lòng nhập lại.'
            : 'File PDF này được bảo vệ bằng mật khẩu. Vui lòng nhập mật khẩu để mở sách.'
        );
      } else {
        setPdfError(
          'File PDF bị hỏng hoặc không đúng chuẩn PDF. Hãy thử tải lại bản PDF khác.'
        );
      }
    }
  };

  const processPdfFile = async (file: File) => {
    setPdfError(null);
    const check = await validateUploadedFile(file);
    if (!check.valid) {
      setPdfError(check.error || 'Tệp không hợp lệ.');
      return;
    }

    if (check.kind === 'image') {
      const dataUrl = await fileToDataUrl(file);
      setPasteImage(dataUrl);
      setViewMode('original');
      setSourceTab('paste');
      return;
    }

    const buffer = await file.arrayBuffer();
    const objectUrl = registerTrackedObjectUrl(URL.createObjectURL(file));

    // Step 1: Upload to Private Cloud Storage FIRST (with SHA-256 deduplication, UUID path, & orphan cleanup)
    let uploadedTextbookId: string | null = null;
    if (supabase && user) {
      setCloudUploadStatus('Đang tải file PDF gốc lên đám mây tài khoản...');
      try {
        const res = await uploadTextbookRecordToCloud({
          sb: supabase,
          userId: user.id,
          file,
          subject: currentSubjectLabel,
          bookSeries: currentSeriesLabel,
          grade: '12',
        });
        uploadedTextbookId = res.textbookId;
        setActiveSupabaseTextbookId(uploadedTextbookId);
        setCloudUploadStatus(
          res.status === 'duplicate'
            ? 'Sách đã có sẵn trên tài khoản đám mây'
            : 'Đã lưu vào tài khoản đám mây'
        );
      } catch (cloudErr) {
        setCloudUploadStatus(null);
        setPdfError(
          `Chưa lưu được PDF lên Cloud Storage: ${cloudErr instanceof Error ? cloudErr.message : 'Lỗi không xác định'}`
        );
      }
    }

    // Always default to "Sổ tay Lý thuyết & Công thức" (Chapter -> Lesson TOC) when opening a book
    setViewMode('notebook');
    useCleanerStore.getState().setExplorerScreen('overview');
    setSourceTab('pdf');
    await loadPdfDocument(buffer, file.name, undefined, objectUrl, uploadedTextbookId);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processPdfFile(file);
  };

  const handleOpenSupabasePdf = async (row: StoredTextbookRow) => {
    if (!supabase) return;
    setLoadingPdf(true);
    setPdfError(null);
    setActiveSupabaseTextbookId(row.id);
    try {
      const { data, error } = await supabase.storage
        .from('textbooks')
        .createSignedUrl(row.storage_path, 3600);
      if (error || !data?.signedUrl) {
        setPdfError('Không thể tạo đường dẫn tải PDF từ Supabase Storage.');
        setLoadingPdf(false);
        return;
      }
      const resp = await fetch(data.signedUrl);
      const buffer = await resp.arrayBuffer();
      await loadPdfDocument(buffer, row.title, undefined, undefined, row.id);
    } catch {
      setLoadingPdf(false);
      setPdfError('Lỗi tải PDF từ Supabase Storage.');
    }
  };

  // Open requested book triggered from TextbookUploadZone / MyTextbooksLibrary / MyTextbooksDrawer
  useEffect(() => {
    if (!pendingOpenTextbookId || !supabase || !user) return;
    const targetId = pendingOpenTextbookId;
    const resume = pendingOpenResume;
    requestOpenTextbook(null, null);

    // Always open inside "Sổ tay Lý thuyết & Công thức" as main view
    setViewMode('notebook');
    setSourceTab('pdf');
    if (resume?.lessonId) {
      useCleanerStore.getState().setSelectedLessonId(resume.lessonId);
      useCleanerStore.getState().setExplorerScreen('detail');
    } else {
      useCleanerStore.getState().setExplorerScreen('overview');
    }

    void supabase
      .from('textbooks')
      .select('id, title, subject, storage_path, toc_json')
      .eq('id', targetId)
      .eq('user_id', user.id)
      .maybeSingle()
      .then(({ data }) => {
        const row = data as StoredTextbookRow | null;
        if (!row) return;
        setActiveSupabaseTextbookId(row.id);
        if (row.toc_json && Array.isArray(row.toc_json.chapters) && row.toc_json.chapters.length > 0) {
          setTextbookIndex(row.toc_json, row.toc_json.is_scanned);
          void initializeNotebookFromIndex(row.toc_json, row.id);
        }
        if (row.storage_path) {
          void handleOpenSupabasePdf(row).then(() => {
            if (!resume?.lessonId && resume?.pdfPage && resume.pdfPage >= 1) {
              setCurrentPage(resume.pdfPage);
            }
          });
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingOpenTextbookId, user]);

  const dispatchSnippetAction = (
    action: 'cart' | 'exam' | 'tutor' | 'mindmap',
    payload: {
      sourceType: 'toc' | 'pdf_text' | 'pdf_crop' | 'paste_text' | 'paste_image';
      text: string;
      imageBase64?: string;
      pageNumber?: number;
      label: string;
    }
  ) => {
    const subject = currentSubjectLabel;
    const chapter = activeStudyContext?.chapterTitle || pdfTitle || 'Tài liệu SGK';
    const lesson = activeStudyContext?.lessonTitle || '';

    setActiveSelection(subject, chapter, lesson);
    addSnippet({
      sourceType: payload.sourceType,
      subject,
      chapter,
      lesson,
      pageNumber: payload.pageNumber,
      text: normalizeVietnameseText(payload.text),
      imageBase64: payload.imageBase64,
      label: payload.label,
    });

    if (action === 'exam') {
      setActiveTab('exam');
      setMobileSgkDrawerOpen(false);
    } else if (action === 'tutor') {
      setActiveTab('tutor');
      setMobileSgkDrawerOpen(false);
    } else if (action === 'mindmap') {
      setActiveSubTab('mindmap');
      setActiveTab('studio');
      setMobileSgkDrawerOpen(false);
    }
  };

  const handlePasteAreaPaste = async (e: React.ClipboardEvent) => {
    setPasteError(null);
    const items = Array.from(e.clipboardData.items);
    const imgItem = items.find((item) => item.type.startsWith('image/'));
    if (imgItem) {
      e.preventDefault();
      const file = imgItem.getAsFile();
      if (!file) return;
      const check = await validateUploadedFile(file);
      if (!check.valid) {
        setPasteError(check.error || 'Ảnh dán từ clipboard không hợp lệ.');
        return;
      }
      const dataUrl = await fileToDataUrl(file);
      setPasteImage(dataUrl);
    }
  };

  // Full 1..numPages virtualized page list + IntersectionObserver tracking
  const allPageNumbers = useMemo(() => {
    if (!pdfDoc || numPages <= 0) return [];
    return Array.from({ length: numPages }, (_, idx) => idx + 1);
  }, [pdfDoc, numPages]);

  const renderedPagesSet = useMemo(
    () => computeVirtualizedPageRange(visiblePages, currentPage, numPages, 2),
    [visiblePages, currentPage, numPages]
  );

  const jumpToPdfPage = (targetPage: number) => {
    if (!pdfDoc || numPages <= 0) return;
    const clamped = Math.max(1, Math.min(numPages, Math.round(targetPage)));
    programmaticScrollUntilRef.current = Date.now() + 500;
    setCurrentPage(clamped);
    setPageInputVal(String(clamped));
    setVisiblePages([clamped]);
    const el = pageElRefs.current.get(clamped);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // Observe ALL 1..numPages placeholder containers via IntersectionObserver to render visible ± 2 pages
  useEffect(() => {
    if (viewMode !== 'original' || sourceTab !== 'pdf' || !pdfDoc || numPages <= 0) {
      return;
    }
    const rootEl = pdfScrollRef.current;
    if (!rootEl || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const activeVisible = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pg = Number((entry.target as HTMLElement).dataset.pageNumber || 0);
          if (!pg) continue;
          if (entry.isIntersecting) {
            activeVisible.add(pg);
          } else {
            activeVisible.delete(pg);
          }
        }
        const sortedVisible = Array.from(activeVisible).sort((a, b) => a - b);
        if (sortedVisible.length > 0) {
          setVisiblePages(sortedVisible);
          if (Date.now() > programmaticScrollUntilRef.current) {
            const middle = sortedVisible[Math.floor(sortedVisible.length / 2)];
            setCurrentPage(middle);
          }
        }
      },
      {
        root: rootEl,
        rootMargin: '500px 0px',
        threshold: [0, 0.2, 0.5],
      }
    );

    allPageNumbers.forEach((pNum) => {
      const el = pageElRefs.current.get(pNum);
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, [viewMode, sourceTab, pdfDoc, numPages, allPageNumbers, scale, setCurrentPage]);

  // Semantic Checkpoint Autosave (saves page & lesson — only when a user PDF is active)
  const checkpointItemId = activeSupabaseTextbookId || `pdf_${pdfTitle || 'doc'}`;
  useAutoCheckpoint(
    Boolean(user && pdfDoc && viewMode === 'original'),
    `${checkpointItemId}_${viewMode}_${currentPage}_${selectedCleanerLessonId || ''}`,
    () => ({
      item_type: 'textbook_pdf',
      item_id: checkpointItemId,
      textbook_id: activeSupabaseTextbookId,
      title: pdfTitle || currentSubjectLabel,
      subtitle: `Đang dừng ở Trang PDF ${currentPage}/${Math.max(1, numPages)}`,
      progress_percent: pdfDoc && numPages > 0 ? Math.round((currentPage / numPages) * 100) : 25,
      status: 'in_progress',
      checkpoint_data: {
        textbook_id: activeSupabaseTextbookId,
        lesson_id: selectedCleanerLessonId || null,
        pdf_page: currentPage,
        view_mode: viewMode,
      },
    })
  );

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white">
      {/* Top Source Switcher & Original / Clean Notebook View Mode Toggle */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-2.5 py-2 sm:px-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* 2-mode switcher: Sổ tay Lý thuyết & Công thức (default) <-> Bản gốc PDF */}
          <div className="flex items-center gap-1 rounded-lg bg-indigo-100/80 p-0.5 text-xs font-bold">
            <button
              type="button"
              onClick={() => {
                setViewMode('notebook');
                if (textbookIndex) {
                  void initializeNotebookFromIndex(textbookIndex, activeSupabaseTextbookId);
                }
              }}
              className={`rounded-md px-2.5 py-1 transition ${
                viewMode === 'notebook'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-indigo-800 hover:bg-indigo-200/50'
              }`}
            >
              Sổ tay Lý thuyết &amp; Công thức
            </button>
            <button
              type="button"
              onClick={() => setViewMode('original')}
              className={`rounded-md px-2.5 py-1 transition ${
                viewMode === 'original'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-indigo-800 hover:bg-indigo-200/50'
              }`}
            >
              Bản gốc PDF
            </button>
          </div>

          {viewMode === 'original' && (
            <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-0.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setSourceTab('pdf')}
                className={`flex items-center gap-1 rounded-md px-2 py-1 transition sm:px-2.5 ${
                  sourceTab === 'pdf' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600'
                }`}
              >
                <FileUp className="h-3.5 w-3.5" />
                <span>PDF / Scan</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('paste')}
                className={`flex items-center gap-1 rounded-md px-2 py-1 transition sm:px-2.5 ${
                  sourceTab === 'paste' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600'
                }`}
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span>Dán chữ / Ảnh</span>
              </button>
            </div>
          )}
        </div>

        <span className="hidden text-[11px] font-medium text-slate-500 sm:inline">
          {cloudUploadStatus
            ? `${cloudUploadStatus} • `
            : ''}
          {currentBookHeaderLabel}
        </span>
      </div>

      {activeResumeBanner &&
        (activeResumeBanner.itemType === 'textbook_pdf' ||
          activeResumeBanner.itemType === 'clean_notebook') && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-900">
            <span>
              Đã khôi phục tiến trình tại <strong>{activeResumeBanner.label}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveResumeBanner(null);
                void resetCheckpoint(activeResumeBanner.itemType, activeResumeBanner.itemId);
              }}
              className="font-bold text-emerald-700 underline"
            >
              Bắt đầu lại từ đầu
            </button>
          </div>
        )}

      {viewMode === 'notebook' ? (
        !pdfDoc &&
        !loadingPdf &&
        cleanerOrderedIds.length === 0 &&
        !cleanerSkeletonLoading &&
        indexStatus.state !== 'hashing' &&
        indexStatus.state !== 'indexing' ? (
          <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-3 sm:p-5">
            {user ? (
              <TextbookUploadZone
                userId={user.id}
                onBookReady={(bookId) => requestOpenTextbook(bookId)}
              />
            ) : (
              <div className="mx-auto max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center">
                <FileUp className="mx-auto h-9 w-9 text-indigo-500" />
                <h4 className="mt-2 text-sm font-bold text-slate-900">
                  Mở file PDF Sách Giáo Khoa của bạn
                </h4>
                <p className="mt-1 text-xs text-slate-500">
                  Đăng nhập để tải lên và lưu trữ SGK PDF riêng theo tài khoản đám mây.
                </p>
              </div>
            )}
          </div>
        ) : (
          <TextbookCleanExplorer
            bookTitle={currentBookHeaderLabel}
            bookSubtitle={`${currentSubjectLabel} • ${currentSeriesLabel}`}
            isLoadingBook={
              loadingPdf ||
              indexStatus.state === 'hashing' ||
              indexStatus.state === 'indexing'
            }
            loadingStatusMessage={indexStatus.message}
            onSwitchToPdf={() => setUploadDrawerOpen(true)}
            onOpenOriginalPdf={() => setViewMode('original')}
          />
        )
      ) : (
        <>

      {/* Active Study Context Banner */}
      {activeStudyContext && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs text-indigo-950">
          <div className="flex min-w-0 items-center gap-1.5">
            <BookMarked className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
            <span className="truncate font-semibold">
              Đang học: {activeStudyContext.chapterTitle} &gt; {activeStudyContext.sectionTitle}
            </span>
          </div>
          <span className="shrink-0 rounded-md bg-white px-2 py-0.5 text-[11px] font-bold text-indigo-700 shadow-sm">
            Trang sách {activeStudyContext.printedPageStart}
            {activeStudyContext.printedPageEnd > activeStudyContext.printedPageStart
              ? `–${activeStudyContext.printedPageEnd}`
              : ''}
            {activeStudyContext.pageOffset !== 0
              ? ` (Trang PDF ${activeStudyContext.pdfPageStart})`
              : ''}
          </span>
        </div>
      )}

      {/* SOURCE A: PDF Viewer & Cloud Upload Zone */}
      {sourceTab === 'pdf' && (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* PDF Toolbar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <label className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 font-semibold text-white hover:bg-indigo-700">
                <FileUp className="h-3.5 w-3.5" />
                <span>Tải PDF (≤50MB)</span>
                <input
                  type="file"
                  accept="application/pdf,.pdf,image/png,image/jpeg,image/webp"
                  onChange={(e) => void handleFileUpload(e)}
                  className="hidden"
                />
              </label>

              {pdfDoc && textbookIndex && textbookIndex.chapters.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTocOpen((v) => !v)}
                  className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 font-semibold ${
                    tocOpen
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <ListTree className="h-3.5 w-3.5" />
                  <span>Mục lục AI</span>
                </button>
              )}

              {pdfDoc && (
                <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  <button
                    type="button"
                    onClick={() => setSelectionMode('text')}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 font-semibold ${
                      selectionMode === 'text'
                        ? 'bg-white text-indigo-700 shadow-sm'
                        : 'text-slate-600'
                    }`}
                  >
                    <Highlighter className="h-3.5 w-3.5" />
                    <span>Bôi đen chữ</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectionMode('snip')}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 font-semibold ${
                      selectionMode === 'snip'
                        ? 'bg-white text-indigo-700 shadow-sm'
                        : 'text-slate-600'
                    }`}
                  >
                    <Crop className="h-3.5 w-3.5" />
                    <span>Khoanh vùng ảnh</span>
                  </button>
                </div>
              )}
            </div>

            {pdfDoc && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowThumbnails((v) => !v)}
                  className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold ${
                    showThumbnails
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                  title="Hiện / Ẩn thanh trang thu nhỏ"
                >
                  <PanelLeft className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Thu nhỏ</span>
                </button>

                <button
                  type="button"
                  onClick={() => setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))}
                  className="rounded border border-slate-200 p-1 hover:bg-slate-100"
                  title="Thu nhỏ trang"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="w-10 text-center font-mono text-[11px]">
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.min(2.4, +(s + 0.15).toFixed(2)))}
                  className="rounded border border-slate-200 p-1 hover:bg-slate-100"
                  title="Phóng to trang"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>

                <div className="ml-1 flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Trang trước"
                    disabled={currentPage <= 1}
                    onClick={() => jumpToPdfPage(currentPage - 1)}
                    className="rounded border border-slate-200 p-1 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <input
                    type="number"
                    aria-label="Số trang hiện tại"
                    min={1}
                    max={numPages}
                    value={pageInputVal}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setPageInputVal(raw);
                      const val = Number(raw);
                      if (val >= 1 && val <= numPages) {
                        jumpToPdfPage(val);
                      }
                    }}
                    onBlur={() => setPageInputVal(String(currentPage))}
                    className="w-12 rounded border border-slate-200 px-1 py-0.5 text-center text-xs"
                  />
                  <span className="text-slate-500">/ {numPages}</span>
                  <button
                    type="button"
                    aria-label="Trang tiếp theo"
                    disabled={currentPage >= numPages}
                    onClick={() => jumpToPdfPage(currentPage + 1)}
                    className="rounded border border-slate-200 p-1 disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Auto-Indexer Status Bar */}
          {pdfDoc && indexStatus.state !== 'idle' && (
            <div
              className={`flex shrink-0 items-center gap-2 border-b px-3 py-1 text-[11px] font-medium ${
                indexStatus.state === 'ready'
                  ? 'border-emerald-100 bg-emerald-50 text-emerald-800'
                  : indexStatus.state === 'error'
                    ? 'border-amber-100 bg-amber-50 text-amber-800'
                    : 'border-indigo-100 bg-indigo-50 text-indigo-800'
              }`}
            >
              {(indexStatus.state === 'hashing' || indexStatus.state === 'indexing') && (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              )}
              {indexStatus.state === 'ready' && (
                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
              )}
              <span className="truncate">{indexStatus.message}</span>
            </div>
          )}

          {/* Slide-over AI-Indexed TOC Drawer in PDF Mode */}
          {pdfDoc && tocOpen && textbookIndex && (
            <>
              <div
                onClick={() => setTocOpen(false)}
                className="absolute inset-0 z-20 bg-slate-900/25"
              />
              <aside className="absolute inset-y-0 left-0 z-30 flex w-72 max-w-[85%] flex-col border-r border-slate-200 bg-white shadow-xl">
                <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-3 py-2">
                  <span className="truncate text-xs font-bold text-slate-800">
                    Mục lục tự động ({textbookIndex.chapters.length} chương)
                  </span>
                  <button
                    type="button"
                    onClick={() => setTocOpen(false)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
                  {textbookIndex.chapters.map((ch) => (
                    <div key={ch.id}>
                      <p className="text-[11px] font-bold text-slate-900">{ch.title}</p>
                      <div className="mt-1 space-y-1 pl-2">
                        {ch.lessons.map((ls) => (
                          <div key={ls.id}>
                            <p className="text-[11px] font-semibold text-slate-600">{ls.title}</p>
                            <div className="mt-0.5 space-y-0.5 pl-2">
                              {ls.sections.map((sec) => (
                                <button
                                  key={sec.id}
                                  type="button"
                                  onClick={() => {
                                    setTocOpen(false);
                                    jumpToPdfPage(sec.pdf_page_start);
                                    void jumpToSectionOrPage({
                                      sectionId: sec.id,
                                      pdfPageStart: sec.pdf_page_start,
                                      pdfPageEnd: sec.pdf_page_end,
                                      printedPageRequested: sec.printed_page_start,
                                      triggeredBy: 'toc',
                                    });
                                  }}
                                  className="flex w-full items-center justify-between gap-1 rounded px-2 py-1 text-left text-[11px] text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
                                >
                                  <span className="truncate">{sec.title}</span>
                                  <span className="shrink-0 text-[10px] text-slate-400">
                                    tr.{sec.printed_page_start}
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </aside>
            </>
          )}

          {pdfError && (
            <div className="mx-3 mt-2 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{pdfError}</span>
            </div>
          )}

          {/* Inline Password Prompt for Password-Protected PDFs */}
          {passwordNeeded && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!pendingPdfSourceRef.current || !pdfPassword) return;
                void loadPdfDocument(
                  pendingPdfSourceRef.current.buffer,
                  pendingPdfSourceRef.current.title,
                  pdfPassword,
                  pendingPdfSourceRef.current.objectUrl
                );
              }}
              className="mx-3 mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs"
            >
              <Lock className="h-4 w-4 shrink-0 text-amber-700" />
              <input
                type="password"
                value={pdfPassword}
                onChange={(e) => setPdfPassword(e.target.value)}
                placeholder="Nhập mật khẩu mở file PDF..."
                className="min-w-0 flex-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700"
              >
                Mở khóa PDF
              </button>
            </form>
          )}

          {/* Full 1..numPages PDF Viewport + Optional Thumbnail Sidebar */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {pdfDoc && showThumbnails && (
              <PdfThumbnailStrip
                pdfDoc={pdfDoc}
                numPages={numPages}
                currentPage={currentPage}
                onSelectPage={(pg) => jumpToPdfPage(pg)}
              />
            )}

            <div
              ref={pdfScrollRef}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) void processPdfFile(file);
              }}
              className="min-h-0 flex-1 overflow-auto bg-slate-100 p-3"
            >
              {loadingPdf && (
                <div className="py-12 text-center text-sm font-medium text-slate-600">
                  Đang nạp trang SGK...
                </div>
              )}

              {!pdfDoc && !loadingPdf && (
                user ? (
                  <TextbookUploadZone
                    userId={user.id}
                    onBookReady={(bookId) => requestOpenTextbook(bookId)}
                  />
                ) : (
                  <div className="mx-auto max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center">
                    <FileUp className="mx-auto h-9 w-9 text-indigo-500" />
                    <h4 className="mt-2 text-sm font-bold text-slate-900">
                      Mở file PDF Sách Giáo Khoa của bạn
                    </h4>
                    <p className="mt-1 text-xs text-slate-500">
                      Đăng nhập để tải lên và lưu trữ SGK PDF riêng theo tài khoản đám mây.
                    </p>
                  </div>
                )
              )}

              {pdfDoc &&
                allPageNumbers.map((pNum) => {
                  const shouldRender = renderedPagesSet.has(pNum);
                  const placeholderWidth = Math.round(basePageSize.width * scale);
                  const placeholderHeight = Math.round(basePageSize.height * scale);

                  return (
                    <div
                      key={pNum}
                      data-page-number={pNum}
                      ref={(el) => {
                        if (el) pageElRefs.current.set(pNum, el);
                        else pageElRefs.current.delete(pNum);
                      }}
                      className="flex justify-center"
                    >
                      {shouldRender ? (
                        <PdfPageCanvas
                          pdfDoc={pdfDoc}
                          pageNumber={pNum}
                          scale={scale}
                          defaultWidth={placeholderWidth}
                          defaultHeight={placeholderHeight}
                          isActivePage={pNum === currentPage}
                          selectionMode={selectionMode}
                          onSwitchToSnip={() => setSelectionMode('snip')}
                          onTextSelected={(text, rect, pg) =>
                            setFloatingSel({
                              text,
                              pos: { x: rect.left, y: rect.bottom + 8 },
                              pageNumber: pg,
                              sourceType: 'pdf_text',
                            })
                          }
                          onImageSnipped={(action, imageBase64, pg) =>
                            dispatchSnippetAction(action, {
                              sourceType: 'pdf_crop',
                              text: `Ảnh cắt từ ${pdfTitle || 'PDF SGK'} (Trang ${pg})`,
                              imageBase64,
                              pageNumber: pg,
                              label: `Vùng ảnh trang ${pg}`,
                            })
                          }
                        />
                      ) : (
                        <div
                          className="my-3 flex flex-col items-center justify-center rounded-lg border border-slate-200 bg-white/80 text-xs text-slate-400 shadow-xs"
                          style={{
                            width: `${placeholderWidth}px`,
                            height: `${placeholderHeight}px`,
                          }}
                        >
                          <span className="font-semibold">
                            Trang {pNum} / {numPages}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* SOURCE C: Paste Text or Image (Ctrl+V) */}
      {sourceTab === 'paste' && (
        <div
          onPaste={(e) => void handlePasteAreaPaste(e)}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
        >
          <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 p-3 text-xs text-indigo-900">
            Dán trực tiếp đoạn kiến thức SGK hoặc nhấn <strong>Ctrl+V</strong> để dán ảnh chụp trang
            sách / công thức từ clipboard.
          </div>

          {pasteError && (
            <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{pasteError}</div>
          )}

          <textarea
            rows={7}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="Dán nội dung kiến thức SGK hoặc gõ tóm tắt bài học tại đây..."
            className="w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-indigo-500"
          />

          {pasteImage && (
            <div className="relative rounded-xl border border-slate-200 bg-slate-50 p-2">
              <img
                src={pasteImage}
                alt="Ảnh trang sách đã dán"
                className="max-h-56 w-full rounded object-contain"
              />
              <button
                type="button"
                onClick={() => setPasteImage(null)}
                className="mt-2 text-xs font-semibold text-rose-600 hover:underline"
              >
                Xóa ảnh vừa dán
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!pasteText.trim() && !pasteImage}
              onClick={() => {
                dispatchSnippetAction('cart', {
                  sourceType: pasteImage ? 'paste_image' : 'paste_text',
                  text: pasteText || 'Ảnh chụp trang SGK từ clipboard',
                  imageBase64: pasteImage || undefined,
                  label: pasteImage ? 'Ảnh dán SGK' : 'Đoạn chữ dán SGK',
                });
                setPasteText('');
                setPasteImage(null);
              }}
              className="flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Thêm vào Giỏ kiến thức</span>
            </button>

            <button
              type="button"
              disabled={!pasteText.trim() && !pasteImage}
              onClick={() => {
                dispatchSnippetAction('exam', {
                  sourceType: pasteImage ? 'paste_image' : 'paste_text',
                  text: pasteText || 'Ảnh chụp trang SGK từ clipboard',
                  imageBase64: pasteImage || undefined,
                  label: pasteImage ? 'Ảnh dán SGK' : 'Đoạn chữ dán SGK',
                });
              }}
              className="flex items-center gap-1 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Tạo đề ngay</span>
            </button>

            <button
              type="button"
              disabled={!pasteText.trim() && !pasteImage}
              onClick={() => {
                dispatchSnippetAction('tutor', {
                  sourceType: pasteImage ? 'paste_image' : 'paste_text',
                  text: pasteText || 'Ảnh chụp trang SGK từ clipboard',
                  imageBase64: pasteImage || undefined,
                  label: pasteImage ? 'Ảnh dán SGK' : 'Đoạn chữ dán SGK',
                });
              }}
              className="flex items-center gap-1 rounded-xl bg-slate-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              <span>Hỏi Gia sư</span>
            </button>

            <button
              type="button"
              disabled={!pasteText.trim() && !pasteImage}
              onClick={() => {
                dispatchSnippetAction('mindmap', {
                  sourceType: pasteImage ? 'paste_image' : 'paste_text',
                  text: pasteText || 'Ảnh chụp trang SGK từ clipboard',
                  imageBase64: pasteImage || undefined,
                  label: pasteImage ? 'Ảnh dán SGK' : 'Đoạn chữ dán SGK',
                });
              }}
              className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-40"
            >
              <Network className="h-3.5 w-3.5" />
              <span>Vẽ Mindmap</span>
            </button>
          </div>
        </div>
      )}

      {/* Knowledge Cart Tray */}
      <KnowledgeCart />

      {/* Floating Popover for Text Selection */}
      <FloatingSelectionToolbar
        position={floatingSel?.pos || null}
        previewText={floatingSel?.text || ''}
        onClose={() => setFloatingSel(null)}
        onAddToCart={() => {
          if (!floatingSel) return;
          dispatchSnippetAction('cart', {
            sourceType: floatingSel.sourceType,
            text: floatingSel.text,
            pageNumber: floatingSel.pageNumber,
            label: floatingSel.text.slice(0, 36) + (floatingSel.text.length > 36 ? '...' : ''),
          });
          setFloatingSel(null);
        }}
        onCreateExam={() => {
          if (!floatingSel) return;
          dispatchSnippetAction('exam', {
            sourceType: floatingSel.sourceType,
            text: floatingSel.text,
            pageNumber: floatingSel.pageNumber,
            label: floatingSel.text.slice(0, 36) + (floatingSel.text.length > 36 ? '...' : ''),
          });
          setFloatingSel(null);
        }}
        onAskTutor={() => {
          if (!floatingSel) return;
          dispatchSnippetAction('tutor', {
            sourceType: floatingSel.sourceType,
            text: floatingSel.text,
            pageNumber: floatingSel.pageNumber,
            label: floatingSel.text.slice(0, 36) + (floatingSel.text.length > 36 ? '...' : ''),
          });
          setFloatingSel(null);
        }}
        onCreateMindmap={() => {
          if (!floatingSel) return;
          dispatchSnippetAction('mindmap', {
            sourceType: floatingSel.sourceType,
            text: floatingSel.text,
            pageNumber: floatingSel.pageNumber,
            label: floatingSel.text.slice(0, 36) + (floatingSel.text.length > 36 ? '...' : ''),
          });
          setFloatingSel(null);
        }}
      />
        </>
      )}
    </div>
  );
};
