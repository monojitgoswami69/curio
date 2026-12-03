'use client';

import React, { useEffect, useState } from 'react';
import { X, Download, ExternalLink, FileText, BookOpen, Highlighter, Sparkles, Loader2 } from 'lucide-react';
import dynamic from 'next/dynamic';
import { DocumentInfo } from '@/types';
import { api } from '@/lib/client/api';

// In-app pdf.js reader (local files only — external URLs keep the iframe)
const PdfReader = dynamic(() => import('./PdfReader'), {
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-slate-100 rounded-xl">
      <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
    </div>
  ),
  ssr: false,
});

interface FilePreviewProps {
  document: DocumentInfo | null;
  previewUrl: string | null;
  initialPage?: number;
  highlightedChunk?: {
    text: string;
    paragraph_id?: string;
    chunk_type?: string;
    page?: number;
    /** Cited chunk id — enables the in-context reading view for citations */
    chunk_id?: string;
  } | null;
  onClose: () => void;
  onDownload?: () => void;
}

interface ContextData {
  focus_chunk_id: string;
  page: number | null;
  file_name: string;
  chunks: Array<{
    id: string;
    chunk_index: number;
    raw_content: string;
    page_start: number | null;
    is_focus: boolean;
  }>;
}

export function FilePreview({
  document,
  previewUrl,
  initialPage,
  highlightedChunk,
  onClose,
  onDownload,
}: FilePreviewProps) {
  const [concepts, setConcepts] = useState<Array<{ term: string; definition?: string; page?: number }>>([]);
  const [showConcepts, setShowConcepts] = useState(false);
  const [context, setContext] = useState<ContextData | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [selection, setSelection] = useState('');
  const [highlightSaved, setHighlightSaved] = useState(false);
  const [cardMsg, setCardMsg] = useState<string | null>(null);
  const [isStudent, setIsStudent] = useState(false);
  const [readerPage, setReaderPage] = useState<number | null>(null);

  const docId = document?.document_id || document?.id;

  // Reset + load glossary + student status when the modal opens
  useEffect(() => {
    setConcepts([]);
    setShowConcepts(false);
    setContext(null);
    setSelection('');
    setHighlightSaved(false);
    setCardMsg(null);
    if (!docId) return;

    api.documents
      .concepts(docId)
      .then((r) => setConcepts(r.concepts || []))
      .catch(() => setConcepts([]));

    // Student-only tools (highlights, flashcards) — hide on 403
    api.highlights
      .list(docId)
      .then(() => setIsStudent(true))
      .catch(() => setIsStudent(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  if (!document) return null;

  const isImage =
    /\.(jpg|jpeg|png|webp|gif)$/i.test(document.file_name || '') ||
    document.mime_type?.includes('image');

  const isLocalOrInternal =
    previewUrl?.startsWith('/') ||
    previewUrl?.includes('localhost') ||
    previewUrl?.includes('127.0.0.1');

  const isPdf =
    document.file_name?.toLowerCase().endsWith('.pdf') ||
    document.title?.toLowerCase().endsWith('.pdf') ||
    document.mime_type?.includes('pdf') ||
    previewUrl?.toLowerCase().includes('.pdf') ||
    isLocalOrInternal;

  const pdfUrlWithPage = previewUrl
    ? `${previewUrl}${initialPage ? `#page=${initialPage}` : '#toolbar=0'}`
    : '';

  const openReadingView = async () => {
    const chunkId = highlightedChunk?.chunk_id;
    if (!docId || !chunkId) return;
    setContextLoading(true);
    try {
      const ctx = await api.documents.chunkContext(docId, chunkId);
      setContext(ctx);
    } catch {
      setContext(null);
    } finally {
      setContextLoading(false);
    }
  };

  const captureSelection = () => {
    const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() || '' : '';
    setSelection(sel.trim());
    setHighlightSaved(false);
    setCardMsg(null);
  };

  const handleReaderSelection = (text: string, page: number | null) => {
    setSelection(text);
    setHighlightSaved(false);
    setCardMsg(null);
    if (page) setReaderPage(page);
  };

  const saveHighlight = async () => {
    if (!selection || !docId || highlightSaved) return;
    try {
      await api.highlights.save({
        document_id: docId,
        chunk_id: context?.chunks.find((c) => c.is_focus)?.id,
        page: readerPage ?? context?.page ?? initialPage ?? undefined,
        text: selection,
      });
      setHighlightSaved(true);
    } catch {}
  };

  const makeFlashcard = async () => {
    const focus = context?.chunks.find((c) => c.is_focus);
    if (!selection || !focus) return;
    setCardMsg('Generating…');
    try {
      const res = await api.flashcards.fromSelection({
        chunk_id: focus.id,
        selection,
        page: context?.page ?? undefined,
      });
      setCardMsg(`Card created: "${res.card.front.slice(0, 70)}${res.card.front.length > 70 ? '…' : ''}" — it is due now`);
    } catch (err: any) {
      setCardMsg(err.message || 'Failed to create flashcard');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="relative bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl h-[85vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-3.5 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg flex-shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-slate-800 text-sm truncate">{document.title || document.file_name}</h3>
              <p className="text-xs text-slate-500">
                {document.subject || 'General'} • {document.total_chunks || document.chunks_count || 0} chunks
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {previewUrl && (
              <a
                href={previewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-2 text-slate-600 hover:bg-slate-200 rounded-lg transition-colors flex items-center gap-1.5 text-xs font-semibold"
                title="Open in new tab"
              >
                <ExternalLink className="w-4 h-4" />
                <span className="hidden sm:inline">Open External</span>
              </a>
            )}
            {onDownload && (
              <button
                onClick={onDownload}
                className="p-2 text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors flex items-center gap-1.5 text-xs font-semibold"
              >
                <Download className="w-4 h-4" />
                <span className="hidden sm:inline">Download</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200 rounded-lg transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Key concepts (extracted at ingestion) */}
        {concepts.length > 0 && (
          <div className="px-4 py-2 border-b border-slate-100 bg-white">
            <button
              onClick={() => setShowConcepts((s) => !s)}
              className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-indigo-700 hover:text-indigo-900 cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" />
              Key Concepts ({concepts.length})
            </button>
            {showConcepts && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {concepts.map((c, i) => (
                  <span
                    key={i}
                    title={c.definition || c.term}
                    className="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-100 text-[11px] font-semibold cursor-help"
                  >
                    {c.term}
                    {c.page ? ` · p.${c.page}` : ''}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Cited passage highlight panel */}
        {highlightedChunk?.text && (
          <div className="px-4 pt-3 bg-indigo-50/60 border-b border-indigo-100">
            <div className="max-h-44 overflow-y-auto rounded-xl border border-indigo-200 bg-white p-3 shadow-sm">
              <div className="flex items-center justify-between mb-1.5">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-indigo-700">
                  <FileText className="w-3 h-3" />
                  Cited passage
                  {highlightedChunk.chunk_type === 'image' && (
                    <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px]">OCR</span>
                  )}
                </span>
                <div className="flex items-center gap-2">
                  {highlightedChunk.chunk_id && (
                    <button
                      onClick={openReadingView}
                      disabled={contextLoading}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 hover:text-indigo-900 cursor-pointer disabled:opacity-50"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      {contextLoading ? 'Loading…' : context ? 'Hide context' : 'Read in context'}
                    </button>
                  )}
                  <span className="text-[10px] text-slate-400">
                    {highlightedChunk.page ? `Page ${highlightedChunk.page}` : ''}
                    {highlightedChunk.paragraph_id ? ` • ¶ ${highlightedChunk.paragraph_id}` : ''}
                  </span>
                </div>
              </div>
              <p className="text-xs leading-relaxed text-slate-700 whitespace-pre-wrap">
                <mark className="bg-yellow-200/70 rounded px-0.5">{highlightedChunk.text}</mark>
              </p>
            </div>
          </div>
        )}

        {/* Reading view: the cited passage with neighboring chunks in context,
            plus student highlight / flashcard tools when a passage is selected */}
        {context && (
          <div
            onMouseUp={isStudent ? captureSelection : undefined}
            className="px-4 py-3 border-b border-slate-200 bg-white max-h-[38%] overflow-y-auto"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                Reading view — {context.file_name}
                {context.page ? `, page ${context.page}` : ''}
              </span>
              {isStudent && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={saveHighlight}
                    disabled={!selection || highlightSaved}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 hover:text-amber-900 disabled:opacity-40 cursor-pointer"
                  >
                    <Highlighter className="w-3.5 h-3.5" />
                    {highlightSaved ? 'Saved ✓' : 'Save highlight'}
                  </button>
                  <button
                    onClick={makeFlashcard}
                    disabled={!selection || !context.chunks.find((c) => c.is_focus)}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 hover:text-indigo-900 disabled:opacity-40 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Make flashcard
                  </button>
                </div>
              )}
            </div>
            {isStudent && selection && (
              <div className="mb-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                Selected: <span className="italic">"{selection.slice(0, 140)}{selection.length > 140 ? '…' : ''}"</span>
              </div>
            )}
            {cardMsg && (
              <div className="mb-2 px-3 py-1.5 rounded-lg bg-indigo-50 border border-indigo-200 text-[11px] text-indigo-800">
                {cardMsg}
              </div>
            )}
            <div className="space-y-2">
              {context.chunks.map((c) => (
                <p
                  key={c.id}
                  className={`text-xs leading-relaxed rounded-lg px-3 py-2 whitespace-pre-wrap select-text ${
                    c.is_focus
                      ? 'bg-yellow-100/70 border border-yellow-300 text-slate-800'
                      : 'text-slate-600 bg-slate-50/60'
                  }`}
                >
                  {c.is_focus && (
                    <span className="inline-block text-[9px] font-black uppercase tracking-widest text-amber-700 mr-2">
                      cited
                    </span>
                  )}
                  {c.raw_content}
                </p>
              ))}
            </div>
          </div>
        )}

        {/* Reader selection tools (pdf.js mode) */}
        {isStudent && !context && selection && (
          <div className="px-4 py-2 border-b border-slate-200 bg-white flex items-center justify-between">
            <span className="text-[11px] text-slate-600 truncate mr-2">
              Selected (p.{readerPage ?? '—'}):{' '}
              <span className="italic">"{selection.slice(0, 120)}{selection.length > 120 ? '…' : ''}"</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={saveHighlight}
                disabled={highlightSaved}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 hover:text-amber-900 disabled:opacity-40 cursor-pointer"
              >
                <Highlighter className="w-3.5 h-3.5" />
                {highlightSaved ? 'Saved ✓' : 'Save highlight'}
              </button>
              <button onClick={() => setSelection('')} className="text-[11px] font-semibold text-slate-400 hover:text-slate-700 cursor-pointer">
                Clear
              </button>
            </div>
          </div>
        )}

        {/* Content Body */}
        <div className="flex-1 bg-slate-100 p-2 overflow-hidden flex items-center justify-center">
          {previewUrl ? (
            isPdf && previewUrl.startsWith('/api/v1/') ? (
              <PdfReader
                fileUrl={previewUrl}
                initialPage={initialPage}
                focusText={highlightedChunk?.text}
                onSelectionChange={handleReaderSelection}
              />
            ) : isPdf ? (
              <iframe
                src={pdfUrlWithPage}
                className="w-full h-full rounded-xl border border-slate-200 bg-white"
                title="PDF Preview"
              />
            ) : isImage ? (
              <img
                src={previewUrl}
                alt="Document Preview"
                className="max-h-full max-w-full object-contain rounded-xl shadow"
              />
            ) : (
              <iframe
                src={pdfUrlWithPage}
                className="w-full h-full rounded-xl border border-slate-200 bg-white"
                title="Document Preview"
              />
            )
          ) : (
            <div className="text-center p-8">
              <div className="w-10 h-10 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
              <p className="text-sm font-medium text-slate-600">Loading document preview...</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
