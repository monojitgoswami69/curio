'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client/api';
import { useToast } from '@/context/ToastContext';
import { RefreshCw, RotateCcw, Loader2, AlertTriangle, CheckCircle2, Clock, XCircle } from 'lucide-react';

const STATUS_TABS = ['all', 'pending', 'running', 'done', 'failed'];

export default function JobsPage() {
  const { showSuccess, showError } = useToast();
  const [jobs, setJobs] = useState<any[]>([]);
  const [statusTab, setStatusTab] = useState('all');
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);

  const requestId = useRef(0);
  const load = useCallback(async (silent = false) => {
    const current = ++requestId.current;
    if (!silent) setLoading(true);
    try {
      const res = await api.adminJobs.list(statusTab);
      if (current === requestId.current) setJobs(res.jobs || []);
    } catch (err: any) {
      showError(err.message || 'Failed to load jobs');
    } finally {
      if (current === requestId.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusTab]);

  useEffect(() => {
    load();
    const timer = setInterval(() => load(true), 5000);
    return () => { requestId.current++; clearInterval(timer); };
  }, [load]);

  const retryFailed = async () => {
    if (!confirm('Requeue every failed/stuck ingestion job?')) return;
    setRetrying(true);
    try {
      const res = await api.adminJobs.retryFailed();
      showSuccess(res.message || `Requeued ${res.requeued} job(s)`);
      load();
    } catch (err: any) {
      showError(err.message || 'Retry failed');
    } finally {
      setRetrying(false);
    }
  };

  const statusBadge = (s: string) => {
    switch (s) {
      case 'done':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'running':
        return 'bg-blue-50 text-blue-700 border-blue-200';
      case 'pending':
        return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'failed':
        return 'bg-rose-50 text-rose-700 border-rose-200';
      default:
        return 'bg-neutral-100 text-neutral-700 border-neutral-200';
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto font-mono">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-neutral-900">Ingestion Jobs</h1>
          <p className="text-xs text-neutral-500 mt-1">
            The worker&apos;s queue — extraction, OCR, and embedding jobs with retry budgets.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={retryFailed}
            disabled={retrying}
            className="flex items-center gap-2 px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all disabled:opacity-40 cursor-pointer"
          >
            {retrying ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
            <span>Retry Failed</span>
          </button>
          <button
            onClick={() => load()}
            className="p-2.5 bg-white hover:bg-neutral-100 border border-neutral-200 rounded-xl text-neutral-600 hover:text-neutral-900 transition-colors shadow-sm cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5 bg-white border border-neutral-200 p-1.5 rounded-xl shadow-sm w-full sm:w-auto overflow-x-auto">
        {STATUS_TABS.map((s) => (
          <button
            key={s}
            onClick={() => setStatusTab(s)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold uppercase transition-all cursor-pointer ${
              statusTab === s ? 'bg-indigo-600 text-white shadow-sm' : 'text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100'
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        {loading ? (
          <div className="py-16 text-center">
            <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>
            <p className="text-xs text-neutral-500">Loading queue…</p>
          </div>
        ) : jobs.length === 0 ? (
          <div className="py-16 text-center">
            <Clock className="w-12 h-12 text-neutral-300 mx-auto mb-3" />
            <h4 className="text-sm font-bold text-neutral-900">Queue is empty</h4>
            <p className="text-xs text-neutral-500 mt-1">No ingestion jobs match this filter.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500 uppercase font-semibold">
                  <th className="py-3 px-4">Document</th>
                  <th className="py-3 px-4">Target</th>
                  <th className="py-3 px-4">Job Status</th>
                  <th className="py-3 px-4">Attempts</th>
                  <th className="py-3 px-4">Updated</th>
                  <th className="py-3 px-4">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {jobs.map((j) => (
                  <tr key={j.id} className="hover:bg-neutral-50/80 transition-colors align-top">
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-neutral-900 truncate max-w-[240px]">{j.title}</div>
                      <div className="text-[10px] text-neutral-400 truncate max-w-[240px]">{j.file_name}</div>
                    </td>
                    <td className="py-3.5 px-4 text-neutral-600 uppercase font-medium">
                      {j.stream}/{j.semester}/{j.section}
                      <div className="text-[10px] normal-case text-neutral-400">{j.subject}</div>
                    </td>
                    <td className="py-3.5 px-4">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadge(j.status)}`}>
                        {j.status === 'running' && <Loader2 className="w-3 h-3 animate-spin" />}
                        {j.status === 'done' && <CheckCircle2 className="w-3 h-3" />}
                        {j.status === 'failed' && <XCircle className="w-3 h-3" />}
                        {j.status === 'pending' && <Clock className="w-3 h-3" />}
                        {j.status}
                      </span>
                       <div className="text-[10px] text-neutral-500 mt-0.5">
                         {j.document_status}{j.status === 'running' && j.processing_stage ? ` · ${j.processing_stage} (${j.processing_progress}%)` : ''}
                       </div>
                    </td>
                    <td className="py-3.5 px-4 text-neutral-700 font-mono">
                      {j.attempts}/{j.max_attempts}
                    </td>
                    <td className="py-3.5 px-4 text-neutral-500 whitespace-nowrap">
                      {j.updated_at ? new Date(j.updated_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' }) : '—'}
                    </td>
                    <td className="py-3.5 px-4">
                      {j.error ? (
                        <span className="inline-flex items-start gap-1 text-rose-600 max-w-[260px]" title={j.error}>
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                           <span className="break-words">{j.error}</span>
                        </span>
                      ) : (
                        <span className="text-neutral-300">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
