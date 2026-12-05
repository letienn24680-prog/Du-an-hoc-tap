import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

interface MiniThumbnailProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  active: boolean;
  onSelect: (pageNumber: number) => void;
}

const MiniPageThumbnail: React.FC<MiniThumbnailProps> = ({
  pdfDoc,
  pageNumber,
  active,
  onSelect,
}) => {
  const holderRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 6);

  useEffect(() => {
    const el = holderRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setIsNearViewport(entry.isIntersecting);
        }
      },
      { rootMargin: '250px 0px', threshold: 0.01 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNumber]);

  useEffect(() => {
    if (!isNearViewport) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    const renderThumb = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const thumbScale = 96 / Math.max(1, base.width);
        const viewport = page.getViewport({ scale: thumbScale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
      } catch {
        // Ignore RenderingCancelledException on fast thumbnail scroll
      }
    };

    void renderThumb();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // Ignore
        }
      }
      const c = canvasRef.current;
      if (c) {
        c.width = 0;
        c.height = 0;
      }
    };
  }, [pdfDoc, pageNumber, isNearViewport]);

  return (
    <button
      ref={holderRef}
      type="button"
      onClick={() => onSelect(pageNumber)}
      className={`flex w-full flex-col items-center gap-1 rounded-lg border p-1.5 transition ${
        active
          ? 'border-indigo-600 bg-indigo-50 ring-2 ring-indigo-500/20'
          : 'border-slate-200 bg-white hover:border-indigo-300'
      }`}
    >
      <div className="flex h-28 w-full items-center justify-center overflow-hidden rounded bg-slate-100">
        {isNearViewport ? (
          <canvas ref={canvasRef} className="max-h-full max-w-full object-contain" />
        ) : (
          <span className="text-[10px] font-semibold text-slate-400">Tr.{pageNumber}</span>
        )}
      </div>
      <span
        className={`text-[10px] font-bold ${
          active ? 'text-indigo-700' : 'text-slate-600'
        }`}
      >
        Trang {pageNumber}
      </span>
    </button>
  );
};

interface PdfThumbnailStripProps {
  pdfDoc: PDFDocumentProxy;
  numPages: number;
  currentPage: number;
  onSelectPage: (pageNumber: number) => void;
}

export const PdfThumbnailStrip: React.FC<PdfThumbnailStripProps> = ({
  pdfDoc,
  numPages,
  currentPage,
  onSelectPage,
}) => {
  const pages = Array.from({ length: Math.max(0, numPages) }, (_, idx) => idx + 1);

  return (
    <aside
      aria-label="Thanh trang thu nhỏ PDF"
      className="flex w-32 shrink-0 flex-col border-r border-slate-200 bg-slate-50 sm:w-36"
    >
      <div className="shrink-0 border-b border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700">
        Thu nhỏ ({numPages} tr.)
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {pages.map((pNum) => (
          <MiniPageThumbnail
            key={pNum}
            pdfDoc={pdfDoc}
            pageNumber={pNum}
            active={pNum === currentPage}
            onSelect={onSelectPage}
          />
        ))}
      </div>
    </aside>
  );
};
