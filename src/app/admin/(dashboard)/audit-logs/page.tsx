'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/client/api';
import { useAdminAuth } from '@/context/AdminAuthContext';
import { ScrollText, Search, RefreshCw, ChevronDown, ChevronUp } from 'lucide-react';

interface AuditLogRow {
  id: string;
  actor: string;
  role: string | null;
  action: string;
  target_type: string | null;
  details: any;
  created_at: string | null;
}

const PAGE_SIZE = 50;

export default function AuditLogsPage() {
  const { user } = useAdminAuth();
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [actionFilter, setActionFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const buildQuery = useCallback(
    (targetPage: number) => {
      const q = new URLSearchParams();
      q.set('page', String(targetPage));
      q.set('pageSize', String(PAGE_SIZE));
      if (actionFilter.trim()) q.set('action', actionFilter.trim());
      if (actorFilter.trim()) q.set('actor', actorFilter.trim());
      if (fromDate) q.set('from', fromDate);
      if (toDate) q.set('to', toDate);
      return q.toString();
    },
    [actionFilter, actorFilter, fromDate, toDate]
  );

  const load = useCallback(
    async (targetPage = 1) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/v1/admin/audit-logs?${buildQuery(targetPage)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Failed to load audit logs');
        setLogs((prev) => (targetPage === 1 ? data.logs || [] : [...prev, ...(data.logs || [])]));
        setTotal(data.total || 0);
        setHasMore(Boolean(data.hasMore));
        setPage(targetPage);
      } catch (err: any) {
        setError(err.message || 'Failed to load audit logs');
      } finally {
        setLoading(false);
      }
    },
    [buildQuery]
  );

  useEffect(() => {
    load(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const formatDetails = (details: any): string => {
    if (!details || typeof details !== 'object') return details ? String(details) : '';
    return JSON.stringify(details, null, 2);
  };

  const actionBadge = (action: string): string => {
    if (action.includes('delete')) return 'bg-rose-50 text-rose-700 border-rose-200';
    if (action.includes('create') || action.includes('enroll')) return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    if (action.includes('update') || action.includes('password') || action.includes('reset')) return 'bg-amber-50 text-amber-700 border-amber-200';
    if (action.includes('failed')) return 'bg-rose-50 text-rose-700 border-rose-200';
    return 'bg-neutral-100 text-neutral-700 border-neutral-200';
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto font-mono">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-neutral-900">Audit Trail</h1>
          <p className="text-xs text-neutral-500 mt-1">
            Every privileged action, actor, and payload — filterable and paged.
            {total > 0 && <span className="text-neutral-700 font-semibold"> {total} event(s)</span>}
          </p>
        </div>
        <button
          onClick={() => load(1)}
          disabled={loading}
          className="p-2.5 bg-white hover:bg-neutral-100 border border-neutral-200 rounded-xl text-neutral-600 hover:text-neutral-900 transition-colors shadow-sm"
          title="Refresh"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-neutral-200 rounded-xl p-4 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <div>
          <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Action contains</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && load(1)}
              placeholder="e.g. document."
              className="w-full pl-8 pr-3 py-2 bg-white border border-neutral-200 rounded-lg text-xs text-neutral-900 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none"
            />
          </div>
        </div>
        <div>
          <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Actor email contains</label>
          <input
            type="text"
            value={actorFilter}
            onChange={(e) => setActorFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && load(1)}
            placeholder="e.g. admin@"
            className="w-full px-3 py-2 bg-white border border-neutral-200 rounded-lg text-xs text-neutral-900 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none"
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">From</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full px-3 py-2 bg-white border border-neutral-200 rounded-lg text-xs text-neutral-900 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none"
          />
        </div>
        <div>
          <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">To</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full px-3 py-2 bg-white border border-neutral-200 rounded-lg text-xs text-neutral-900 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none"
          />
        </div>
        <button
          onClick={() => load(1)}
          disabled={loading}
          className="h-[38px] px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold transition-colors disabled:opacity-40 cursor-pointer"
        >
          Apply Filters
        </button>
      </div>

      {/* Table */}
      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        {loading && logs.length === 0 ? (
          <div className="py-16 text-center">
            <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>
            <p className="text-xs text-neutral-500">Loading audit trail...</p>
          </div>
        ) : error ? (
          <div className="py-12 text-center text-rose-600 text-xs">{error}</div>
        ) : logs.length === 0 ? (
          <div className="py-16 text-center">
            <ScrollText className="w-12 h-12 text-neutral-300 mx-auto mb-3" />
            <h4 className="text-sm font-bold text-neutral-900">No audit events match</h4>
            <p className="text-xs text-neutral-500 mt-1">Adjust the filters above.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500 uppercase font-semibold">
                  <th className="py-3 px-4">When</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Target</th>
                  <th className="py-3 px-4 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-neutral-50/80 transition-colors align-top">
                    <td className="py-3 px-4 text-neutral-600 whitespace-nowrap">
                      {log.created_at ? new Date(log.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—'}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-neutral-900 truncate max-w-[220px]" title={log.actor}>{log.actor}</div>
                      {log.role && <div className="text-[10px] uppercase text-neutral-400 font-bold">{log.role}</div>}
                    </td>
                    <td className="py-3 px-4">
                      <span className={`px-2 py-0.5 rounded font-semibold text-[11px] border ${actionBadge(log.action)}`}>
                        {log.action}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-neutral-600">{log.target_type || '—'}</td>
                    <td className="py-3 px-4 text-right">
                      <button
                        onClick={() => toggleExpand(log.id)}
                        className="p-1.5 hover:bg-neutral-100 text-neutral-500 hover:text-neutral-900 rounded-lg transition-colors inline-flex items-center gap-1"
                        title="Toggle details"
                      >
                        {expanded.has(log.id) ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                      {expanded.has(log.id) && (
                        <pre className="mt-2 text-left text-[10px] bg-neutral-50 border border-neutral-200 rounded-lg p-3 max-w-md max-h-48 overflow-auto whitespace-pre-wrap text-neutral-700">
                          {formatDetails(log.details)}
                        </pre>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {hasMore && !loading && (
          <div className="pt-4 text-center">
            <button
              onClick={() => load(page + 1)}
              className="px-4 py-2 bg-white hover:bg-neutral-50 border border-neutral-200 rounded-xl text-xs font-semibold text-neutral-700 hover:text-neutral-900 transition-colors shadow-sm cursor-pointer"
            >
              Load more ({Math.max(0, total - logs.length)} remaining)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
