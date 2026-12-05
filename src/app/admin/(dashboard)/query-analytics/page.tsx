'use client';

import React, { useState, useEffect } from 'react';
import { api } from '@/lib/client/api';
import {
  Users,
  BookOpen,
  TrendingDown,
} from 'lucide-react';

export default function QueryAnalyticsPage() {
  const [data, setData] = useState<{
    total_queries: number;
    total_students: number;
    top_query_students: Array<{ name: string; roll: string; total_queries: number; top_subjects: string[] }>;
    frequently_queried_subjects: Array<{ subject: string; query_count: number; students_with_queries?: string[] }>;
    stream: string;
  }>({
    total_queries: 0,
    total_students: 0,
    top_query_students: [],
    frequently_queried_subjects: [],
    stream: 'CSE',
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.analytics
      .overview()
      .then((res) => {
        if (res) setData(res);
      })
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6 max-w-7xl mx-auto font-mono">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-neutral-900">Student Query Activity</h1>
        <p className="text-xs text-neutral-500 mt-1">
          Query counts describe platform activity and are not a measure of student risk or comprehension.
        </p>
      </div>

      {/* Overview Stat Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-neutral-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Students with Most Queries</span>
          <div className="flex items-center justify-between mt-2">
            <span className="text-3xl font-bold text-rose-600">{data.top_query_students.length}</span>
            <div className="p-2 bg-rose-50 text-rose-600 rounded-lg">
              <Users className="w-5 h-5" />
            </div>
          </div>
          <p className="text-xs text-neutral-500 mt-2">Highest query counts in the selected stream</p>
        </div>

        <div className="bg-white border border-neutral-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Subjects in Top Query List</span>
          <div className="flex items-center justify-between mt-2">
            <span className="text-3xl font-bold text-amber-600">{data.frequently_queried_subjects.length}</span>
            <div className="p-2 bg-amber-50 text-amber-600 rounded-lg">
              <TrendingDown className="w-5 h-5" />
            </div>
          </div>
          <p className="text-xs text-neutral-500 mt-2">Up to five subjects ranked by cited query count</p>
        </div>

        <div className="bg-white border border-neutral-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Target Stream</span>
          <div className="flex items-center justify-between mt-2">
            <span className="text-3xl font-bold text-indigo-600 uppercase">{data.stream || 'CSE'}</span>
            <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
              <BookOpen className="w-5 h-5" />
            </div>
          </div>
          <p className="text-xs text-neutral-500 mt-2">Department wide monitoring</p>
        </div>
      </div>

      {/* Students with Most Queries Table */}
      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        <h3 className="text-[15px] font-bold text-neutral-900 tracking-tight mb-4 flex items-center gap-2">
          <Users className="w-4 h-4 text-rose-600" />
          <span>Students with Most Queries</span>
        </h3>

        {loading ? (
          <div className="py-12 text-center text-neutral-400 text-xs">Loading query activity...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500 uppercase font-semibold">
                  <th className="py-3 px-4">Student Name</th>
                  <th className="py-3 px-4">Roll Number</th>
                  <th className="py-3 px-4">Total Queries</th>
                  <th className="py-3 px-4">Frequently Queried Subjects</th>
                  <th className="py-3 px-4 text-right">Suggested Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.top_query_students.map((student, i) => (
                  <tr key={i} className="hover:bg-neutral-50/80 transition-colors">
                    <td className="py-3.5 px-4 font-bold text-neutral-900">{student.name}</td>
                    <td className="py-3.5 px-4 font-mono text-neutral-600">{student.roll}</td>
                    <td className="py-3.5 px-4">
                      <span className="px-2 py-0.5 bg-rose-50 text-rose-700 border border-rose-100 rounded font-bold">
                        {student.total_queries} Queries
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap gap-1">
                        {student.top_subjects.map((sub, j) => (
                          <span key={j} className="px-2 py-0.5 bg-neutral-100 text-neutral-700 border border-neutral-200 rounded font-medium text-[11px]">
                            {sub}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <span className="text-neutral-600 font-semibold">Review query topics with the student</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Frequently Queried Subjects */}
      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        <h3 className="text-[15px] font-bold text-neutral-900 tracking-tight mb-6">Frequently Queried Subjects</h3>

        <div className="space-y-4">
          {data.frequently_queried_subjects.map((dom, i) => (
            <div key={i} className="p-4 bg-neutral-50/70 border border-neutral-200 rounded-xl">
              <div className="flex items-center justify-between mb-2">
                <span className="font-bold text-neutral-900 text-sm">{dom.subject}</span>
                <span className="text-xs font-bold text-indigo-600">{dom.query_count} related queries</span>
              </div>
              {dom.students_with_queries && dom.students_with_queries.length > 0 && (
                <div className="mt-3 text-[11px] text-neutral-500 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-neutral-400" />
                  <span>Students with cited queries: {dom.students_with_queries.join(', ')}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
