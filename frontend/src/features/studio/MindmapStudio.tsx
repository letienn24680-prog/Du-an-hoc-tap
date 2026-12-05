import React, { useEffect, useRef, useState } from 'react';
import mermaid from 'mermaid';
import { Network, ZoomIn, ZoomOut, RotateCcw, Download, Loader2 } from 'lucide-react';
import { apiPost } from '../../lib/api';
import { useAppStore } from '../../store/useAppStore';
import { useStudioStore } from '../../store/useStudioStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import type { MindmapTreeNode } from '../../types';
import { getEffectiveSnippets, StudySourceSelector } from '../textbook/StudySourceSelector';
import { CollapsibleTreeFallback } from './CollapsibleTreeFallback';

interface MindmapApiResponse {
  title: string;
  mermaid_code: string;
  tree: MindmapTreeNode;
}

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'default',
});

export const MindmapStudio: React.FC = () => {
  const selectedSubjectSeries = useAppStore((s) => s.selectedSubjectSeries);
  const { cart, activeStudyContext } = useTextbookStore();
  const { mindmapTitle, mermaidCode, mindmapTree, setMindmapData } = useStudioStore();

  const [quickSectionId, setQuickSectionId] = useState('');
  const [customText, setCustomText] = useState('');
  const [svgMarkup, setSvgMarkup] = useState<string>('');
  const [useTreeFallback, setUseTreeFallback] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportBg, setExportBg] = useState<'white' | 'dark'>('white');

  // Pan & zoom state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  useEffect(() => {
    if (!mermaidCode) {
      setSvgMarkup('');
      return;
    }

    let cancelled = false;
    async function validateAndRender(code: string) {
      setUseTreeFallback(false);
      const safeCode = code.replace(/`/g, "'");
      try {
        await mermaid.parse(safeCode);
        const renderId = `sgk_mm_${Date.now()}`;
        const { svg } = await mermaid.render(renderId, safeCode);
        if (!cancelled) {
          setSvgMarkup(svg);
        }
      } catch (firstErr) {
        // Attempt 1 lightweight repair before falling back cleanly to CollapsibleTreeFallback
        try {
          const repaired = await apiPost<{ mermaid_code: string }>('/api/studio/mindmap/repair', {
            mermaid_code: safeCode,
            error_message: String(firstErr),
          });
          const safeRepaired = repaired.mermaid_code.replace(/`/g, "'");
          await mermaid.parse(safeRepaired);
          const renderId = `sgk_mm_rep_${Date.now()}`;
          const { svg } = await mermaid.render(renderId, safeRepaired);
          if (!cancelled) {
            setSvgMarkup(svg);
          }
        } catch {
          if (!cancelled) {
            setSvgMarkup('');
            setUseTreeFallback(true);
          }
        }
      }
    }

    void validateAndRender(mermaidCode);
    return () => {
      cancelled = true;
    };
  }, [mermaidCode]);

  const handleGenerate = async () => {
    setError(null);
    const resolved = getEffectiveSnippets({
      cart,
      activeStudyContext,
      selectedSubjectSeries,
      quickSectionId,
      customText,
    });
    if (resolved.snippets.length === 0) {
      setError('Vui lòng chọn 1 bài SGK ở mục bên trên để vẽ sơ đồ tư duy.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiPost<MindmapApiResponse>('/api/studio/mindmap', {
        snippets: resolved.snippets,
        subject: resolved.subject,
        diagram_type: 'flowchart',
      });
      setMindmapData(res.title, res.mermaid_code, res.tree);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể tạo sơ đồ tư duy.');
    } finally {
      setLoading(false);
    }
  };

  const handleExportPng = () => {
    if (!svgMarkup) return;
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgMarkup, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    if (!svgEl) return;

    const viewBox = svgEl.getAttribute('viewBox')?.split(/\s+/).map(Number);
    const width = viewBox && viewBox.length === 4 ? viewBox[2] : 1000;
    const height = viewBox && viewBox.length === 4 ? viewBox[3] : 700;

    svgEl.setAttribute('width', String(width));
    svgEl.setAttribute('height', String(height));
    const serialized = new XMLSerializer().serializeToString(svgEl);
    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    const img = new Image();
    img.onload = () => {
      const scaleFactor = 2; // Sharp 2x PNG export
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(width * scaleFactor);
      canvas.height = Math.ceil(height * scaleFactor);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = exportBg === 'dark' ? '#0f172a' : '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const pngUrl = canvas.toDataURL('image/png');
        const link = document.createElement('a');
        link.href = pngUrl;
        link.download = `${(mindmapTitle || 'mindmap-sgk').replace(/\s+/g, '_')}.png`;
        link.click();
      }
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  };

  return (
    <div className="space-y-3">
      <StudySourceSelector
        quickSectionId={quickSectionId}
        onQuickSectionChange={setQuickSectionId}
        customText={customText}
        onCustomTextChange={setCustomText}
      />

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleGenerate()}
            className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Network className="h-4 w-4" />}
            <span>{loading ? 'Đang dựng sơ đồ...' : 'Tạo Mindmap ngay'}</span>
          </button>

          {svgMarkup && mindmapTree && (
            <button
              type="button"
              onClick={() => setUseTreeFallback((v) => !v)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              {useTreeFallback ? 'Xem dạng Sơ đồ' : 'Xem dạng Cây'}
            </button>
          )}
        </div>

        {svgMarkup && !useTreeFallback && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.15).toFixed(2)))}
              className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-100"
              title="Thu nhỏ"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-100"
              title="Đặt lại"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.15).toFixed(2)))}
              className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-100"
              title="Phóng to"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>

            <select
              aria-label="Nền ảnh PNG"
              value={exportBg}
              onChange={(e) => setExportBg(e.target.value as 'white' | 'dark')}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]"
            >
              <option value="white">Nền trắng</option>
              <option value="dark">Nền tối</option>
            </select>

            <button
              type="button"
              onClick={handleExportPng}
              className="flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 font-semibold text-white hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Tải PNG</span>
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>
      )}

      {/* Diagram Viewport or Tree Fallback */}
      {useTreeFallback && mindmapTree ? (
        <CollapsibleTreeFallback tree={mindmapTree} />
      ) : svgMarkup ? (
        <div
          onPointerDown={(e) => {
            dragRef.current = {
              active: true,
              startX: e.clientX,
              startY: e.clientY,
              origX: pan.x,
              origY: pan.y,
            };
          }}
          onPointerMove={(e) => {
            if (!dragRef.current.active) return;
            setPan({
              x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
              y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
            });
          }}
          onPointerUp={() => {
            dragRef.current.active = false;
          }}
          className={`relative h-[45dvh] min-h-[260px] max-h-[440px] cursor-grab overflow-hidden rounded-2xl border border-slate-200 shadow-sm active:cursor-grabbing ${
            exportBg === 'dark' ? 'bg-slate-900' : 'bg-white'
          }`}
        >
          <div className="pointer-events-none absolute left-3 top-2 z-10 rounded bg-slate-900/70 px-2 py-0.5 text-[11px] font-medium text-white">
            {mindmapTitle || 'Sơ đồ tư duy'} • Kéo để di chuyển
          </div>
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
            }}
            className="flex h-full w-full items-center justify-center p-4"
            dangerouslySetInnerHTML={{ __html: svgMarkup }}
          />
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
          Chọn kiến thức SGK rồi bấm <strong>Tạo Mindmap từ Giỏ SGK</strong> để AI vẽ sơ đồ phân
          cấp trực quan.
        </div>
      )}
    </div>
  );
};
