import React, { useEffect } from 'react';
import { BookMarked, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import { TextbookUploadZone } from './TextbookUploadZone';

export const MyTextbooksDrawer: React.FC = () => {
  const { user, uploadDrawerOpen, setUploadDrawerOpen, navigateTo } = useAppStore();
  const requestOpenTextbook = useTextbookStore((s) => s.requestOpenTextbook);

  useEffect(() => {
    if (!uploadDrawerOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setUploadDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uploadDrawerOpen, setUploadDrawerOpen]);

  if (!uploadDrawerOpen || !user) return null;

  const handleBookReady = (
    textbookId: string,
    resume?: { lessonId?: string | null; pdfPage?: number | null }
  ) => {
    setUploadDrawerOpen(false);
    requestOpenTextbook(textbookId, resume ?? null);
    navigateTo('textbook');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Tải SGK PDF và Tủ sách tài khoản"
      onClick={() => setUploadDrawerOpen(false)}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="flex h-[100dvh] w-full max-w-2xl flex-col overflow-hidden bg-slate-50 shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700">
              <BookMarked className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-slate-900 sm:text-base">
                Tải SGK PDF &amp; Tủ sách của tôi
              </h2>
              <p className="truncate text-xs text-slate-500">
                Đồng bộ đám mây riêng theo tài khoản {user.fullName || user.email}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setUploadDrawerOpen(false)}
            aria-label="Đóng cửa sổ tải sách"
            className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <TextbookUploadZone userId={user.id} onBookReady={handleBookReady} />
        </div>
      </aside>
    </div>
  );
};
