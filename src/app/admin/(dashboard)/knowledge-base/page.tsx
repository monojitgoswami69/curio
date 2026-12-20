'use client';

import React, { useState, useEffect, useRef } from 'react';
import { api } from '@/lib/client/api';
import { useToast } from '@/context/ToastContext';
import { DocumentInfo } from '@/types';
import {
  BookOpen,
  FileText,
  Search,
  Trash2,
  Eye,
  Plus,
  RefreshCw,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';
import Link from 'next/link';
import { formatBytes, formatDate } from '@/lib/client/utils';
import { FilePreview } from '@/components/student/FilePreview';

const stageLabel: Record<string, string> = {
  queued: 'Queued', retrying: 'Retry queued', downloading: 'Reading source', extracting: 'Extracting text',
  ocr: 'Running OCR', chunking: 'Chunking', concepts: 'Extracting concepts', embedding: 'Embedding',
  persisting: 'Writing search index',
};

export default function KnowledgeBasePage() {
  const { showSuccess, showError } = useToast();
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [previewDoc, setPreviewDoc] = useState<DocumentInfo | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [totalDocs, setTotalDocs] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const requestId = useRef(0);
  const loadedPages = useRef(1);
  const progressSourcesRef = useRef<Map<string, EventSource>>(new Map());
  const lastEvent = useRef(new Map<string, number>());

  const loadDocuments = async (silent = false, targetPage = loadedPages.current) => {
    loadedPages.current = targetPage;
    const current = ++requestId.current;
    const started = performance.now();
    if (!silent) setLoading(true);
    try {
      const pages = await Promise.all(Array.from({ length: targetPage }, (_, index) =>
        api.documents.list({ page: index + 1, pageSize: 50, scope: 'admin' })));
      if (current !== requestId.current) return;
      const docs = new Map(pages.flatMap(p => p.documents).map(d => [d.document_id || d.id, d]));
      setDocuments(prev => {
        // A poll started before an SSE checkpoint can arrive after it. Keep
        // the newer progress (a new attempt can legitimately restart at 12%).
        for (const row of prev) {
          const id = row.document_id || row.id;
          if (docs.get(id)?.status === 'processing' && (lastEvent.current.get(id) ?? 0) > started) docs.set(id, row);
        }
        return [...docs.values()];
      });
      setPage(targetPage);
      setHasMore(Boolean(pages[targetPage - 1].hasMore));
      setTotalDocs(pages[0].total);
      setSelected(prev => new Set([...prev].filter(id => docs.has(id))));
    } catch {
      if (!silent) showError('Failed to load knowledge base documents');
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadDocuments();
    return () => {
      requestId.current++;
      for (const es of progressSourcesRef.current.values()) es.close();
      progressSourcesRef.current.clear();
    };
  }, []);

  const hasProcessing = documents.some(d => d.status === 'processing');
  useEffect(() => {
    if (!hasProcessing) return;
    // Reconcile all visible pages even when SSE disconnects or a poll fails.
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await loadDocuments(true);
      if (!stopped) timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 3000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [hasProcessing]);

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const bulkDelete = async () => {
    if (selected.size === 0) return;
    if (!confirm(`Delete ${selected.size} selected document(s)? This cannot be undone.`)) return;
    setBulkBusy(true);
    let ok = 0;
    for (const id of selected) {
      try {
        await api.documents.delete(id);
        ok++;
      } catch {}
    }
    setBulkBusy(false);
    setSelected(new Set());
    showSuccess(`Deleted ${ok} document(s)`);
    loadDocuments(true, 1);
  };

  const bulkReindex = async () => {
    if (selected.size === 0) return;
    setBulkBusy(true);
    let ok = 0;
    for (const id of selected) {
      try {
        await api.documents.reindex(id);
        ok++;
      } catch {}
    }
    setBulkBusy(false);
    setSelected(new Set());
    showSuccess(`Re-indexing queued for ${ok} document(s)`);
    loadDocuments(true, 1);
  };

  const handleReindex = async (docId: string) => {
    try {
      const res = await api.documents.reindex(docId);
      showSuccess(res.message || 'Re-indexing queued');
      loadDocuments(true, 1);
    } catch (err: any) {
      showError(err.message || 'Failed to queue re-index');
    }
  };

  // Live per-row ingestion progress over SSE: one stream per processing
  // document updates its progress in place; final events close the stream
  // and refresh the list.
  useEffect(() => {
    const processing = documents.filter((d: any) => d.status === 'processing');
    const active = new Set(processing.map((d) => d.document_id || d.id));

    for (const [id, es] of progressSourcesRef.current) {
      if (!active.has(id)) {
        es.close();
        progressSourcesRef.current.delete(id);
        lastEvent.current.delete(id);
      }
    }

    for (const d of processing) {
      const id = d.document_id || d.id;
      if (progressSourcesRef.current.has(id)) continue;
      // Leave same-origin HTTP connections available for uploads and polling.
      if (progressSourcesRef.current.size >= 3) break;
      try {
        const es = new EventSource(`/api/v1/documents/${id}/progress/stream?scope=admin`);
        es.onmessage = (evt) => {
          try {
            const data = JSON.parse(evt.data);
            if (!data.status && !data.final) return;
            lastEvent.current.set(id, performance.now());
            const deleted = data.status === 'deleted' || (data.final && data.error === 'Document not found');
            if (deleted) {
              setDocuments(prev => prev.filter(row => (row.document_id || row.id) !== id));
            } else {
              setDocuments(prev => prev.map(row => (row.document_id || row.id) === id ? { ...row, ...data } : row));
            }
            if (data.final || data.status === 'ready' || data.status === 'failed') {
              es.close();
              progressSourcesRef.current.delete(id);
              lastEvent.current.delete(id);
              loadDocuments(true);
            }
          } catch {}
        };
        es.onerror = () => {
          es.close();
          progressSourcesRef.current.delete(id);
        };
        progressSourcesRef.current.set(id, es);
      } catch {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documents, page]);

  const handleDelete = async (docId: string) => {
    if (!confirm('Delete this document and its source file? Any active indexing job will be cancelled.')) return;
    setDeletingId(docId);
    try {
      await api.documents.delete(docId);
      showSuccess('Document deleted successfully');
      setDocuments((prev) => prev.filter((d) => (d.document_id || d.id) !== docId));
      loadDocuments(true);
    } catch (err: any) {
      showError(err.message || 'Failed to delete document');
    } finally {
      setDeletingId(null);
    }
  };

  const handlePreview = async (doc: DocumentInfo) => {
    setPreviewDoc(doc);
    setPreviewUrl(null);
    try {
      const res = await api.documents.getPreviewUrl(doc.document_id || doc.id);
      setPreviewUrl(res.preview_url || null);
    } catch {
      setPreviewUrl(null);
    }
  };

  const filtered = documents.filter((doc) =>
    (doc.title || doc.file_name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (doc.subject || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (doc.stream || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (doc.section || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (doc.file_name || '').toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6 max-w-7xl mx-auto font-mono">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-neutral-900">Course Knowledge Base</h1>
          <p className="text-xs text-neutral-500 mt-1">
            Manage course materials, inspect pgvector semantic chunks, and monitor live indexing progress.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Link
            href="/admin/add-document"
            className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>Add New Document</span>
          </Link>
          <button
            onClick={() => loadDocuments(false)}
            className="p-2.5 bg-white hover:bg-neutral-100 border border-neutral-200 rounded-xl text-neutral-600 hover:text-neutral-900 transition-colors shadow-sm"
            title="Refresh List"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Search Bar */}
      <div className="relative max-w-md">
        <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-3.5" />
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Search by title, subject, or stream..."
          className="w-full pl-9 pr-4 py-2.5 bg-white border border-neutral-200 rounded-xl text-xs text-neutral-900 placeholder:text-neutral-400 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none shadow-sm transition-all"
        />
      </div>

      {/* Bulk actions */}
      {selected.size > 0 && (
        <div className="flex items-center gap-2.5 bg-indigo-50 border border-indigo-200 rounded-xl p-3">
          <span className="text-xs font-bold text-indigo-800 px-1">{selected.size} selected</span>
          <button
            onClick={bulkReindex}
            disabled={bulkBusy}
            className="px-3 py-1.5 bg-white border border-indigo-200 text-indigo-700 rounded-lg text-xs font-semibold hover:bg-indigo-100 disabled:opacity-40 cursor-pointer"
          >
            Re-index selected
          </button>
          <button
            onClick={bulkDelete}
            disabled={bulkBusy}
            className="px-3 py-1.5 bg-rose-600 text-white rounded-lg text-xs font-semibold hover:bg-rose-700 disabled:opacity-40 cursor-pointer"
          >
            Delete selected
          </button>
          <button
            onClick={() => setSelected(new Set())}
            className="px-3 py-1.5 text-indigo-700 text-xs font-semibold hover:bg-indigo-100 rounded-lg cursor-pointer"
          >
            Clear
          </button>
        </div>
      )}

      {/* Documents Table */}
      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        {loading ? (
          <div className="py-16 text-center">
            <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>
            <p className="text-xs text-neutral-500">Loading documents...</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-16 text-center">
            <BookOpen className="w-12 h-12 text-neutral-300 mx-auto mb-3" />
            <h4 className="text-sm font-bold text-neutral-900">No Documents in Knowledge Base</h4>
            <p className="text-xs text-neutral-500 mt-1">Upload syllabus documents or add text to start RAG indexing.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500 uppercase font-semibold">
                  <th className="py-3 px-4 w-8">
                    <input
                      type="checkbox"
                      checked={filtered.length > 0 && filtered.every((d: any) => selected.has(d.document_id || d.id))}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? new Set(filtered.map((d: any) => d.document_id || d.id))
                            : new Set()
                        )
                      }
                      className="cursor-pointer"
                      title="Select all"
                    />
                  </th>
                  <th className="py-3 px-4">Document Title</th>
                  <th className="py-3 px-4">Subject</th>
                  <th className="py-3 px-4">Stream / Sem</th>
                  <th className="py-3 px-4">Section</th>
                  <th className="py-3 px-4">Status & Chunks</th>
                  <th className="py-3 px-4">Size</th>
                  <th className="py-3 px-4">Uploaded</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {filtered.map((doc) => {
                  const docId = doc.document_id || doc.id;
                  const isDeleting = deletingId === docId;
                  const status = doc.status || 'ready';
                  const progress = doc.processing_progress || 0;

                  return (
                    <tr key={docId} data-document-id={docId} className="hover:bg-neutral-50/80 transition-colors">
                      <td className="py-3.5 px-4">
                        <input
                          type="checkbox"
                          checked={selected.has(docId)}
                          onChange={() => toggleSelect(docId)}
                          className="cursor-pointer"
                        />
                      </td>
                      <td className="py-3.5 px-4 font-bold text-neutral-900 flex items-center gap-2.5">
                        <FileText className="w-4 h-4 text-indigo-600 flex-shrink-0" />
                        <span className="truncate max-w-xs">{doc.title || doc.file_name}</span>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2 py-0.5 bg-indigo-50 text-indigo-700 border border-indigo-100 rounded font-semibold text-[11px]">
                          {doc.subject || 'General'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-neutral-700 font-medium">
                        <span className="uppercase">{doc.stream || 'CSE'}</span>{' '}
                        <span className="text-neutral-500">/ Sem {doc.semester || '1'}</span>
                      </td>
                      <td className="py-3.5 px-4 text-neutral-600 uppercase font-semibold">
                        {doc.section || '—'}
                      </td>
                      <td className="py-3.5 px-4">
                        {status === 'processing' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 animate-pulse">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>{stageLabel[doc.processing_stage || ''] || 'Processing'} ({progress}%)</span>
                          </span>
                        ) : status === 'failed' ? (
                          <span
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200"
                            title={doc.error_message || 'Indexing failed'}
                          >
                            <AlertTriangle className="w-3 h-3 text-rose-600" />
                            <span>Failed{doc.processing_stage && stageLabel[doc.processing_stage] ? `: ${stageLabel[doc.processing_stage]}` : ''}</span>
                          </span>
                        ) : (
                          <span className="font-mono text-emerald-600 flex items-center gap-1 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Indexed · {doc.total_chunks || doc.chunks_count || 0} chunks</span>
                          </span>
                         )}
                        {doc.error_message && <p className="mt-1 text-xs text-rose-700 break-words">{doc.error_message}</p>}
                      </td>
                      <td className="py-3.5 px-4 text-neutral-500">
                        {formatBytes(doc.file_size || doc.file_size_bytes || 0)}
                      </td>
                      <td className="py-3.5 px-4 text-neutral-500">{formatDate(doc.created_at)}</td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => handlePreview(doc)}
                            className="p-1.5 hover:bg-neutral-100 text-neutral-500 hover:text-neutral-900 rounded-lg transition-colors"
                            title="Preview Document"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          {(status === 'failed' || status === 'ready') && (
                            <button
                              onClick={() => handleReindex(docId)}
                              disabled={isDeleting}
                              className="p-1.5 hover:bg-indigo-50 text-indigo-500 hover:text-indigo-700 rounded-lg transition-colors disabled:opacity-30"
                              title={status === 'failed' ? 'Re-index Document' : 'Re-process Document'}
                            >
                              <RotateCcw className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            onClick={() => handleDelete(docId)}
                            disabled={isDeleting}
                            className="p-1.5 hover:bg-rose-50 text-neutral-400 hover:text-rose-600 rounded-lg transition-colors disabled:opacity-30"
                            title="Delete Document"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {hasMore && !loading && (
        <div className="text-center">
          <button
            onClick={() => loadDocuments(false, page + 1)}
            disabled={loading}
            className="px-4 py-2 bg-white hover:bg-neutral-50 border border-neutral-200 rounded-xl text-xs font-semibold text-neutral-700 hover:text-neutral-900 transition-colors shadow-sm disabled:opacity-50 cursor-pointer"
          >
            Load more ({Math.max(0, totalDocs - documents.length)} remaining)
          </button>
        </div>
      )}

      <FilePreview
        document={previewDoc}
        previewUrl={previewUrl}
        onClose={() => {
          setPreviewDoc(null);
          setPreviewUrl(null);
        }}
      />
    </div>
  );
}
