'use client';

/**
 * PdfReader — in-app PDF viewer built on pdf.js with a custom text layer.
 *
 * Why custom: the browser's native PDF plugin can't highlight the cited
 * passage or expose text selection to the app. This renders pages to canvas,
 * overlays real text spans (selectable), highlights the cited passage, and
 * reports the user's selection + current page back to the caller.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';

interface PdfReaderProps {
  fileUrl: string;
  initialPage?: number;
  /** Chunk text to highlight when found on a page */
  focusText?: string;
  /** Fired when the user finishes selecting text inside the reader */
  onSelectionChange?: (text: string, page: number | null) => void;
}

interface PageEntry {
  rendered: boolean;
  loading: boolean;
}

const NORMALIZE = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export default function PdfReader({ fileUrl, initialPage, focusText, onSelectionChange }: PdfReaderProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pdfDocRef = useRef<any>(null);
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const textLayerRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const renderedPages = useRef<Set<number>>(new Set());
  const renderLock = useRef<Set<number>>(new Set());
  const observerRef = useRef<IntersectionObserver | null>(null);

  const [numPages, setNumPages] = useState(0);
  const [pageHeights, setPageHeights] = useState<Record<number, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(initialPage || 1);
  const [pdfWidth, setPdfWidth] = useState(800);

  // Worker setup (bundled locally — air-gapped friendly)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url
        ).toString();
        const doc = await pdfjs.getDocument({ url: fileUrl }).promise;
        if (cancelled) {
          doc.destroy();
          return;
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);

        // Page dimensions from page 1 (documents are usually uniform)
        const p1 = await doc.getPage(1);
        const vp = p1.getViewport({ scale: 1 });
        const containerW = containerRef.current?.clientWidth || 800;
        const scale = Math.min(1.6, Math.max(0.6, (containerW - 32) / vp.width));
        setPdfWidth(Math.round(vp.width * scale));
        const heights: Record<number, number> = {};
        for (let i = 1; i <= doc.numPages; i++) heights[i] = Math.round(vp.height * scale);
        setPageHeights(heights);
        setLoading(false);
      } catch (err: any) {
        if (!cancelled) {
          setError(err.message || 'Failed to load PDF');
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      pdfDocRef.current?.destroy?.();
      pdfDocRef.current = null;
    };
  }, [fileUrl]);

  const renderPage = useCallback(
    async (pageNum: number) => {
      const doc = pdfDocRef.current;
      if (!doc || renderLock.current.has(pageNum) || renderedPages.current.has(pageNum)) return;
      const canvas = canvasRefs.current.get(pageNum);
      const textLayer = textLayerRefs.current.get(pageNum);
      if (!canvas || !textLayer) return;
      renderLock.current.add(pageNum);
      try {
        const page = await doc.getPage(pageNum);
        const vp1 = page.getViewport({ scale: 1 });
        const scale = (pdfWidth || 800) / vp1.width;
        const viewport = page.getViewport({ scale });

        const ctx = canvas.getContext('2d')!;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        await page.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined }).promise;

        // Text layer: absolutely positioned selectable spans
        const textContent = await page.getTextContent();
        textLayer.innerHTML = '';
        textLayer.style.width = `${viewport.width}px`;
        textLayer.style.height = `${viewport.height}px`;

        // Highlight matching: concatenate item strings and locate focusText
        const normalized = NORMALIZE(focusText || '');
        let concat = '';
        const itemStarts: Array<{ start: number; end: number; item: any }> = [];
        for (const item of textContent.items as any[]) {
          if (typeof item.str !== 'string') continue;
          const start = concat.length;
          concat += item.str + ' ';
          itemStarts.push({ start, end: concat.length, item });
        }
        let matchStart = -1;
        let matchEnd = -1;
        if (normalized && normalized.length >= 12) {
          const idx = NORMALIZE(concat).indexOf(normalized);
          if (idx >= 0) {
            // Map normalized positions back approximately by ratio — good
            // enough since normalization removes spaces uniformly.
            matchStart = Math.floor((idx / NORMALIZE(concat).length) * concat.length);
            matchEnd = Math.ceil(((idx + normalized.length) / NORMALIZE(concat).length) * concat.length);
          }
        }

        for (const { start, end, item } of itemStarts) {
          const span = document.createElement('span');
          span.textContent = item.str;
          const tx = item.transform;
          const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(tx[3]) || 10;
          const left = tx[4] * scale;
          const top = viewport.height - tx[5] * scale - fontHeight * scale;
          span.style.left = `${left}px`;
          span.style.top = `${top}px`;
          span.style.fontSize = `${fontHeight * scale}px`;
          span.style.width = `${(item.width || 0) * scale}px`;
          span.style.height = `${fontHeight * scale * 1.25}px`;
          if (matchStart >= 0 && start < matchEnd && end > matchStart) {
            span.className = 'pdf-hl';
          }
          textLayer.appendChild(span);
        }
        renderedPages.current.add(pageNum);
      } catch (err) {
        console.error(`PDF page ${pageNum} render failed:`, err);
      } finally {
        renderLock.current.delete(pageNum);
      }
    },
    [pdfWidth, focusText]
  );

  // Lazy rendering via IntersectionObserver
  useEffect(() => {
    if (loading || error || !numPages) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const pageNum = Number((entry.target as HTMLElement).dataset.page);
          if (pageNum) {
            renderPage(pageNum);
            if (entry.intersectionRatio > 0.3) setCurrentPage(pageNum);
          }
        }
      },
      { root: containerRef.current, rootMargin: '600px 0px', threshold: [0, 0.3] }
    );
    observerRef.current = observer;
    for (const el of containerRef.current?.querySelectorAll('[data-page]') || []) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [loading, error, numPages, pageHeights, renderPage]);

  // Re-render all pages when width changes (container resize)
  useEffect(() => {
    if (!pdfWidth || renderedPages.current.size === 0) return;
    for (const p of renderedPages.current) renderPage(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfWidth]);

  // Jump to the initial/cited page once the document is ready
  useEffect(() => {
    if (loading || !numPages || !initialPage || initialPage < 1 || initialPage > numPages) return;
    const el = containerRef.current?.querySelector(`[data-page="${initialPage}"]`);
    el?.scrollIntoView({ block: 'start' });
    renderPage(initialPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, numPages, initialPage]);

  const handleMouseUp = () => {
    if (!onSelectionChange) return;
    const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() || '' : '';
    onSelectionChange(sel.trim(), currentPage);
  };

  if (error) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-slate-100 rounded-xl">
        <p className="text-xs text-rose-600">PDF failed to load: {error}</p>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col bg-slate-200 rounded-xl overflow-hidden relative">
      {loading && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-100">
          <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
        </div>
      )}
      {/* Toolbar */}
      <div className="h-9 flex items-center justify-center gap-3 bg-white border-b border-slate-200 text-xs font-semibold text-slate-600 shrink-0">
        <button
          onClick={() => {
            const target = Math.max(1, currentPage - 1);
            containerRef.current?.querySelector(`[data-page="${target}"]`)?.scrollIntoView({ block: 'start' });
          }}
          className="p-1 rounded hover:bg-slate-100 cursor-pointer"
          title="Previous page"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <span>
          Page {currentPage} / {numPages || '…'}
        </span>
        <button
          onClick={() => {
            const target = Math.min(numPages, currentPage + 1);
            containerRef.current?.querySelector(`[data-page="${target}"]`)?.scrollIntoView({ block: 'start' });
          }}
          className="p-1 rounded hover:bg-slate-100 cursor-pointer"
          title="Next page"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        {focusText && (
          <span className="text-[10px] px-2 py-0.5 rounded bg-yellow-100 text-amber-800 font-bold uppercase tracking-wide">
            cited passage highlighted
          </span>
        )}
      </div>
      {/* Pages */}
      <div
        ref={containerRef}
        onMouseUp={handleMouseUp}
        className="flex-1 overflow-auto pdf-reader select-text"
      >
        <div className="flex flex-col items-center gap-4 py-4" style={{ width: pdfWidth + 32 }}>
          {Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => (
            <div
              key={pageNum}
              data-page={pageNum}
              className="relative bg-white shadow-md rounded-sm overflow-hidden"
              style={{
                width: pdfWidth,
                height: pageHeights[pageNum] || 1000,
              }}
            >
              <canvas
                ref={(el) => {
                  if (el) canvasRefs.current.set(pageNum, el);
                  else canvasRefs.current.delete(pageNum);
                }}
                className="absolute inset-0"
              />
              <div
                ref={(el) => {
                  if (el) textLayerRefs.current.set(pageNum, el);
                  else textLayerRefs.current.delete(pageNum);
                }}
                className="pdf-text-layer absolute inset-0"
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
