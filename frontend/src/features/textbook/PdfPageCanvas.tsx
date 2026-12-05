import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { Crop, AlertCircle } from 'lucide-react';
import { normalizeVietnameseText, pdfjsLib } from './pdfUtils';
import { SnipOverlay } from './SnipOverlay';

export type PdfSelectionMode = 'text' | 'snip';

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  defaultWidth?: number;
  defaultHeight?: number;
  isActivePage: boolean;
  selectionMode: PdfSelectionMode;
  onSwitchToSnip: () => void;
  onTextSelected: (text: string, rect: DOMRect, pageNumber: number) => void;
  onImageSnipped: (
    action: 'cart' | 'exam' | 'tutor' | 'mindmap',
    imageBase64: string,
    pageNumber: number
  ) => void;
}

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  scale,
  defaultWidth = 600,
  defaultHeight = 840,
  isActivePage,
  selectionMode,
  onSwitchToSnip,
  onTextSelected,
  onImageSnipped,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: Math.round(defaultWidth),
    height: Math.round(defaultHeight),
  });
  const [isScannedPage, setIsScannedPage] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayerInstance: { cancel?: () => void } | null = null;

    async function renderPage() {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const viewport = page.getViewport({ scale });
      setDimensions({ width: viewport.width, height: viewport.height });

      const canvas = canvasRef.current;
      const textLayerEl = textLayerRef.current;
      if (!canvas || !textLayerEl) return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, viewport.width, viewport.height);

      renderTask = page.render({
        canvasContext: ctx,
        viewport,
      });

      try {
        await renderTask.promise;
      } catch (err) {
        if ((err as { name?: string })?.name === 'RenderingCancelledException') return;
        throw err;
      }
      if (cancelled) return;

      const textContent = await page.getTextContent();
      if (cancelled) return;

      const extracted = normalizeVietnameseText(
        textContent.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' ')
      );
      setIsScannedPage(extracted.length === 0);

      textLayerEl.innerHTML = '';
      textLayerEl.style.width = `${viewport.width}px`;
      textLayerEl.style.height = `${viewport.height}px`;
      textLayerEl.style.setProperty('--scale-factor', String(scale));

      try {
        const TextLayerCtor = (pdfjsLib as unknown as {
          TextLayer?: new (opts: {
            textContentSource: unknown;
            container: HTMLElement;
            viewport: unknown;
          }) => { render: () => Promise<void>; cancel?: () => void };
        }).TextLayer;

        if (TextLayerCtor) {
          const tl = new TextLayerCtor({
            textContentSource: textContent,
            container: textLayerEl,
            viewport,
          });
          textLayerInstance = tl;
          await tl.render();
        }
      } catch {
        // Fallback if TextLayer fails on malformed PDF fonts
      }
    }

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // Ignore
        }
      }
      if (textLayerInstance && typeof textLayerInstance.cancel === 'function') {
        try {
          textLayerInstance.cancel();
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
  }, [pdfDoc, pageNumber, scale]);

  const handleMouseUp = () => {
    if (selectionMode !== 'text') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const raw = normalizeVietnameseText(sel.toString());
    if (raw.length < 3) return;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    onTextSelected(raw, rect, pageNumber);
  };

  return (
    <div
      className={`relative mx-auto my-3 overflow-hidden rounded-lg border bg-white shadow-sm ${
        isActivePage ? 'border-indigo-300 ring-1 ring-indigo-100' : 'border-slate-200 opacity-85'
      }`}
      style={{ width: `${dimensions.width}px`, height: `${dimensions.height}px` }}
    >
      {/* Page number badge */}
      <span className="pointer-events-none absolute right-2 top-2 z-10 rounded bg-slate-900/70 px-1.5 py-0.5 text-[10px] font-semibold text-white">
        Trang {pageNumber}
      </span>

      {/* Scanned PDF notice when Text Layer is empty */}
      {isActivePage && selectionMode === 'text' && isScannedPage && (
        <div className="absolute inset-x-3 top-10 z-30 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/95 px-3 py-2 text-xs text-amber-900 shadow">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>Trang này là bản scan/ảnh (không có chữ để bôi đen).</span>
          </div>
          <button
            type="button"
            onClick={onSwitchToSnip}
            className="flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
          >
            <Crop className="h-3 w-3" />
            <span>Chuyển sang Khoanh vùng ảnh</span>
          </button>
        </div>
      )}

      <canvas ref={canvasRef} className="block" />

      {/* Text Layer for text selection */}
      <div
        ref={textLayerRef}
        onMouseUp={handleMouseUp}
        onTouchEnd={handleMouseUp}
        className={`pdf-text-layer ${selectionMode === 'snip' ? 'pointer-events-none' : ''}`}
      />

      {/* Snip/Crop overlay on active page */}
      {selectionMode === 'snip' && (
        <SnipOverlay canvasRef={canvasRef} pageNumber={pageNumber} onAction={onImageSnipped} />
      )}
    </div>
  );
};
