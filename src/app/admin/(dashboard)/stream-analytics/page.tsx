'use client';

import React, { useState, useEffect } from 'react';
import { api } from '@/lib/client/api';
import { BookOpen, Filter, Download } from 'lucide-react';

export default function StreamAnalyticsPage() {
  const [semester, setSemester] = useState('All');
  const [data, setData] = useState<{
    stream: string;
    semester: string;
    total_queries: number;
    subjects: Array<{
      subject: string;
      total_queries: number;
      chunk_count: number;
      student_count: number;
      query_density: number;
      proficiency_score: number;
      pending_doubts: number;
    }>;
  }>({
    stream: 'CSE',
    semester: 'All',
    total_queries: 0,
    subjects: [],
  });

  const [loading, setLoading] = useState(true);
  const [gaps, setGaps] = useState<
    Array<{ query: string; asked_count: number; last_asked_at: string | null; gap_reason: string }>
  >([]);
  const [heatmap, setHeatmap] = useState<
    Array<{
      document_id: string;
      title: string;
      file_name: string;
      subject: string;
      page: number;
      query_count: number;
      density_vs_avg: number;
    }>
  >([]);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      api.analytics
        .stream(semester === 'All' ? undefined : semester)
        .then((res) => {
          if (res) setData(res);
        }),
      fetch('/api/v1/analytics/heatmap')
        .then((r) => (r.ok ? r.json() : { hotspots: [] }))
        .then((d) => setHeatmap(d.hotspots || []))
        .catch(() => setHeatmap([])),
      fetch('/api/v1/analytics/gaps?min_count=1')
        .then((r) => (r.ok ? r.json() : { gaps: [] }))
        .then((d) => setGaps(d.gaps || []))
        .catch(() => setGaps([])),
    ]).finally(() => setLoading(false));
  }, [semester]);

  return (
    <div className="space-y-6 max-w-7xl mx-auto font-mono">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-neutral-900">Stream & Department Analytics</h1>
          <p className="text-xs text-neutral-500 mt-1">
            Department-wide breakdown of student questions, chunk density, and conceptual proficiency.
          </p>
        </div>

        {/* Semester Filter + Export */}
        <div className="flex items-center gap-2">
          <a
            href="/api/v1/analytics/export/stream"
            className="flex items-center gap-2 px-3 py-2 bg-white hover:bg-neutral-50 border border-neutral-200 rounded-xl text-xs font-semibold text-neutral-700 hover:text-neutral-900 transition-all shadow-sm cursor-pointer"
            title="Download subject analytics as CSV (respects your scope)"
          >
            <Download className="w-4 h-4" />
            <span>Export CSV</span>
          </a>
          <div className="flex items-center gap-1.5 bg-white border border-neutral-200 p-1.5 rounded-xl shadow-sm">
            <Filter className="w-4 h-4 text-neutral-400 ml-2" />
            <span className="text-xs text-neutral-500 font-semibold mr-1">Semester:</span>
            {['All', '1', '2', '3', '4', '5', '6'].map((sem) => (
              <button
                key={sem}
                onClick={() => setSemester(sem)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  semester === sem
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100'
                }`}
              >
                {sem === 'All' ? 'All' : `Sem ${sem}`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Stream Overview Card */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-neutral-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Department Stream</span>
          <h3 className="text-3xl font-bold text-neutral-900 mt-2 uppercase">{data.stream || 'CSE'}</h3>
          <p className="text-xs text-neutral-500 mt-1">Computer Science & Engineering</p>
        </div>

        <div className="bg-white border border-neutral-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Total Doubts Logged</span>
          <h3 className="text-3xl font-bold text-indigo-600 mt-2">{data.total_queries}</h3>
          <p className="text-xs text-neutral-500 mt-1">Socratic queries in selected semester</p>
        </div>

        <div className="bg-white border border-neutral-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Tracked Subjects</span>
          <h3 className="text-3xl font-bold text-emerald-600 mt-2">{data.subjects.length}</h3>
          <p className="text-xs text-neutral-500 mt-1">Active syllabus topics</p>
        </div>
      </div>

      {/* Detailed Subject Table */}
      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        <h3 className="text-[15px] font-bold text-neutral-900 tracking-tight mb-5">Subject Understanding & Query Density</h3>

        {loading ? (
          <div className="py-12 text-center text-neutral-400 text-xs">Loading analytics...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500 uppercase font-semibold">
                  <th className="py-3 px-4">Subject Name</th>
                  <th className="py-3 px-4">Total Questions</th>
                  <th className="py-3 px-4">Active Students</th>
                  <th className="py-3 px-4">Content Chunks</th>
                  <th className="py-3 px-4">Query Density</th>
                  <th className="py-3 px-4">Proficiency Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.subjects.map((sub, i) => (
                  <tr key={i} className="hover:bg-neutral-50/80 transition-colors">
                    <td className="py-3.5 px-4 font-bold text-neutral-900 flex items-center gap-2">
                      <BookOpen className="w-4 h-4 text-indigo-600 flex-shrink-0" />
                      <span>{sub.subject}</span>
                    </td>
                    <td className="py-3.5 px-4 font-bold text-neutral-800">{sub.total_queries}</td>
                    <td className="py-3.5 px-4 text-neutral-600">{sub.student_count} students</td>
                    <td className="py-3.5 px-4 text-neutral-600">{sub.chunk_count} chunks</td>
                    <td className="py-3.5 px-4 font-mono text-neutral-700">{sub.query_density} q/chunk</td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-bold ${
                            sub.proficiency_score >= 75
                              ? 'text-emerald-600'
                              : sub.proficiency_score >= 60
                              ? 'text-amber-600'
                              : 'text-rose-600'
                          }`}
                        >
                          {sub.proficiency_score}%
                        </span>
                        <div className="w-20 bg-neutral-100 h-1.5 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              sub.proficiency_score >= 75
                                ? 'bg-emerald-500'
                                : sub.proficiency_score >= 60
                                ? 'bg-amber-500'
                                : 'bg-rose-500'
                            }`}
                            style={{ width: `${sub.proficiency_score}%` }}
                          />
                        </div>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Content Gap Radar */}
      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        <h3 className="text-[15px] font-bold text-neutral-900 tracking-tight mb-1 flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-amber-600" />
          <span>Content Gap Radar</span>
        </h3>
        <p className="text-xs text-neutral-500 mb-4">
          What students asked that your materials could NOT answer — upload material for these and the gap closes.
        </p>
        {loading ? (
          <div className="py-6 text-center text-xs text-neutral-400">Loading gaps…</div>
        ) : gaps.length === 0 ? (
          <div className="py-6 text-center text-xs text-neutral-400">
            No content gaps detected — every recent question found grounded material. 🎉
          </div>
        ) : (
          <div className="space-y-1.5">
            {gaps.slice(0, 10).map((g, i) => (
              <div key={i} className="flex items-center gap-3 px-3 py-2 bg-amber-50/60 border border-amber-100 rounded-xl">
                <span className="shrink-0 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold">
                  {g.asked_count}×
                </span>
                <span className="text-xs text-neutral-800 flex-1 truncate" title={g.query}>
                  {g.query}
                </span>
                <span className="shrink-0 text-[10px] font-bold uppercase text-neutral-400">
                  {g.gap_reason === 'no_results' ? 'no material found' : 'off-syllabus signal'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Page-Level Confusion Heatmap */}
      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        <h3 className="text-[15px] font-bold text-neutral-900 tracking-tight mb-1 flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-indigo-600" />
          <span>Page-Level Confusion Heatmap</span>
        </h3>
        <p className="text-xs text-neutral-500 mb-4">
          Pages of your materials generating disproportionate query volume — the exact spots students get stuck.
        </p>

        {!loading && heatmap.length === 0 ? (
          <div className="py-8 text-center text-xs text-neutral-400">
            No page-level data yet. Hotspots appear once students query your materials.
          </div>
        ) : (
          <div className="space-y-2">
            {(() => {
              const maxDensity = Math.max(1, ...heatmap.map((h) => h.density_vs_avg));
              return heatmap.slice(0, 12).map((h, i) => (
                <div key={`${h.document_id}-${h.page}-${i}`} className="flex items-center gap-3">
                  <span
                    className="text-[11px] text-neutral-600 w-64 shrink-0 truncate"
                    title={`${h.title || h.file_name} (p.${h.page})`}
                  >
                    {h.title || h.file_name} · <span className="font-bold text-neutral-800">p.{h.page}</span>
                  </span>
                  <div className="flex-1 h-2.5 bg-neutral-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-amber-400 to-rose-500 rounded-full transition-all"
                      style={{ width: `${Math.max(6, Math.min(100, (h.density_vs_avg / maxDensity) * 100))}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-mono text-neutral-700 w-28 text-right font-semibold shrink-0">
                    {h.query_count} q · {h.density_vs_avg}×
                  </span>
                </div>
              ));
            })()}
          </div>
        )}
      </div>
    </div>
  );
}
