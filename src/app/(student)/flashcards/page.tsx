'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useStudentAuth } from '@/context/StudentAuthContext';
import { api } from '@/lib/client/api';
import Dropdown from '@/components/student/common/Dropdown';
import { Flashcard, FlashcardSummary } from '@/types';
import { Layers, Play, RotateCcw, Sparkles, Loader2 } from 'lucide-react';

type Mode = 'manage' | 'review';

export default function FlashcardsPage() {
  const router = useRouter();
  const { user } = useStudentAuth();

  const [summary, setSummary] = useState<FlashcardSummary | null>(null);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [files, setFiles] = useState<Array<{ document_id: string; file_name: string; title: string; subject?: string }>>([]);
  const [selectedSubject, setSelectedSubject] = useState<string>('All Subjects');
  const [selectedFileId, setSelectedFileId] = useState('');
  const [numCards, setNumCards] = useState(10);
  const [generating, setGenerating] = useState(false);

  // Review state
  const [mode, setMode] = useState<Mode>('manage');
  const [queue, setQueue] = useState<Flashcard[]>([]);
  const [idx, setIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [loadingReview, setLoadingReview] = useState(false);
  const [grading, setGrading] = useState(false);

  const loadSummary = useCallback(async () => {
    try {
      const [s, filterData] = await Promise.all([
        api.flashcards.summary(),
        api.filters.getFilters().catch(() => ({ subjects: [], files: [] })),
      ]);
      setSummary(s);
      if (Array.isArray(filterData.subjects)) setSubjects(filterData.subjects);
      if (Array.isArray(filterData.files)) setFiles(filterData.files);
    } catch (err) {
      console.error('Failed to load flashcard summary:', err);
    }
  }, []);

  useEffect(() => {
    loadSummary();
  }, [loadSummary, user]);

  const selectedFile = useMemo(
    () => files.find((f) => f.document_id === selectedFileId),
    [files, selectedFileId]
  );

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const res = await api.flashcards.generate({
        subject: selectedSubject === 'All Subjects' ? 'General' : selectedSubject,
        num_cards: numCards,
        ...(selectedFile
          ? { document_id: selectedFile.document_id, file_name: selectedFile.file_name }
          : {}),
      });
      alert(`Generated ${res.generated} flashcard(s) — they are due now!`);
      await loadSummary();
      startReview();
    } catch (err: any) {
      alert(err.message || 'Failed to generate flashcards');
    } finally {
      setGenerating(false);
    }
  };

  const startReview = useCallback(async () => {
    setLoadingReview(true);
    try {
      const res = await api.flashcards.due(selectedSubject, 50);
      if (!res.cards?.length) {
        alert('No cards are due right now. Generate some or come back later!');
        return;
      }
      setQueue(res.cards);
      setIdx(0);
      setRevealed(false);
      setReviewedCount(0);
      setMode('review');
    } catch (err: any) {
      alert(err.message || 'Failed to load due cards');
    } finally {
      setLoadingReview(false);
    }
  }, [selectedSubject]);

  const grade = async (quality: number) => {
    const card = queue[idx];
    if (!card || grading) return;
    setGrading(true);
    try {
      await api.flashcards.review(card.id, quality);
      setReviewedCount((c) => c + 1);
      setRevealed(false);
      if (idx + 1 >= queue.length) {
        // Session complete
        setQueue([]);
        setMode('manage');
        loadSummary();
        alert(`Session complete! Reviewed ${reviewedCount + 1} card(s).`);
      } else {
        setIdx((i) => i + 1);
      }
    } catch (err: any) {
      alert(err.message || 'Failed to save review');
    } finally {
      setGrading(false);
    }
  };

  const current = queue[idx];

  return (
    <div className="h-full flex flex-col px-[34px] md:px-[38px] py-4 scrollbar-hide text-slate-800 overflow-y-auto font-body bg-slate-50">
      <div className="max-w-full mx-auto w-full flex flex-col space-y-4 pb-10">
        {/* Header */}
        <div className="bg-white p-6 md:p-8 rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.02)] border border-slate-100">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-3xl font-extrabold text-slate-800 font-headline">Flashcards</h1>
              <p className="text-slate-500 text-sm max-w-2xl">
                Spaced-repetition cards generated from your course materials. Grade yourself honestly —
                cards you find hard come back sooner, easy ones later.
              </p>
            </div>
            <div className="flex items-center gap-6">
              <div className="text-center">
                <div className="text-3xl font-black text-[#0d47a1]">{summary?.due_now ?? '—'}</div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Due now</div>
              </div>
              <div className="h-10 w-px bg-slate-200" />
              <div className="text-center">
                <div className="text-3xl font-black text-slate-700">{summary?.total ?? '—'}</div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total</div>
              </div>
              <div className="h-10 w-px bg-slate-200" />
              <div className="text-center">
                <div className="text-3xl font-black text-emerald-600">{summary?.average_easiness ?? '—'}</div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Avg ease</div>
              </div>
            </div>
          </div>

          {(summary?.by_subject?.length || 0) > 0 && (
            <div className="flex flex-wrap gap-2 mt-4 pt-4 border-t border-slate-100">
              {summary!.by_subject.map((s) => (
                <span
                  key={s.subject}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                    s.due > 0
                      ? 'bg-blue-50 text-[#0d47a1] border-blue-200'
                      : 'bg-slate-50 text-slate-500 border-slate-200'
                  }`}
                  title={`${s.total} total, ${s.due} due`}
                >
                  {s.subject} · {s.due > 0 ? `${s.due} due` : 'clear'}
                </span>
              ))}
            </div>
          )}
        </div>

        {mode === 'manage' ? (
          <>
            {/* Generate panel */}
            <div className="bg-white p-6 md:p-8 rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.02)] border border-slate-100">
              <div className="flex items-center gap-2.5 mb-4">
                <Sparkles className="w-5 h-5 text-[#0d47a1]" />
                <h2 className="text-lg font-bold text-slate-800 font-headline">Generate new cards</h2>
              </div>
              <div className="flex flex-col md:flex-row md:items-end gap-4">
                <div className="w-full md:w-72 space-y-2">
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-widest px-1">Subject</label>
                  <Dropdown
                    value={selectedSubject}
                    onChange={(val: string) => {
                      setSelectedSubject(val);
                      setSelectedFileId('');
                    }}
                    options={[
                      { label: 'All Subjects / General', value: 'All Subjects' },
                      ...subjects.map((s) => ({ label: s, value: s })),
                    ]}
                  />
                </div>
                <div className="w-full md:w-72 space-y-2">
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-widest px-1">From file (optional)</label>
                  <Dropdown
                    value={selectedFileId}
                    onChange={(val: string) => setSelectedFileId(val)}
                    options={[
                      { label: 'All materials', value: '' },
                      ...(selectedSubject !== 'All Subjects'
                        ? files.filter((f) => !f.subject || f.subject === selectedSubject)
                        : files
                      ).map((f) => ({ label: f.file_name || f.title, value: f.document_id })),
                    ]}
                  />
                </div>
                <div className="space-y-2">
                  <label className="block text-[11px] font-bold text-slate-400 uppercase tracking-widest px-1">Cards</label>
                  <div className="flex items-center bg-slate-50 rounded-xl border border-slate-200 p-1 h-[42px] min-w-[160px]">
                    {[5, 10, 20].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setNumCards(n)}
                        className={`flex-1 h-full text-sm font-bold rounded-lg transition-all cursor-pointer ${
                          numCards === n ? 'bg-white text-[#0d47a1] shadow-sm' : 'text-slate-400 hover:text-slate-600'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleGenerate}
                  disabled={generating}
                  className="h-[42px] px-6 rounded-xl font-headline font-bold text-sm tracking-wide text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 transition-all shadow-[0_4px_16px_rgba(37,99,235,0.25)] disabled:opacity-60 inline-flex items-center gap-2 cursor-pointer"
                >
                  {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  {generating ? 'Generating…' : 'Generate'}
                </button>
              </div>
            </div>

            {/* Review CTA */}
            <div className="bg-white p-6 md:p-8 rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.02)] border border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-blue-50 text-[#0d47a1] flex items-center justify-center">
                  <Layers className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-800">Review due cards</h2>
                  <p className="text-xs text-slate-500">
                    {summary?.due_now
                      ? `${summary.due_now} card(s) are due right now.`
                      : 'Nothing due — great job! Generate more or come back tomorrow.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={startReview}
                disabled={loadingReview || !summary?.due_now}
                className="h-[42px] px-7 rounded-xl font-headline font-bold text-sm tracking-wide text-white bg-[#0d47a1] hover:bg-[#0b3c8a] transition-colors shadow-md disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-2 cursor-pointer"
              >
                {loadingReview ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                Start Review
              </button>
            </div>
          </>
        ) : (
          /* ---- Review mode ---- */
          <div className="bg-white rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.02)] border border-slate-100 p-6 md:p-10 flex flex-col items-center">
            <div className="w-full max-w-xl">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">
                <span>
                  Card {idx + 1} of {queue.length}
                </span>
                <button
                  onClick={() => {
                    setMode('manage');
                    loadSummary();
                  }}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> End session
                </button>
              </div>
              <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden mb-8">
                <div
                  className="h-full bg-[#0d47a1] rounded-full transition-all duration-300"
                  style={{ width: `${((idx + (revealed ? 1 : 0)) / queue.length) * 100}%` }}
                />
              </div>

              {current && (
                <>
                  <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2 text-center">
                    {current.subject}
                    {current.source_page ? ` · page ${current.source_page}` : ''}
                  </div>
                  <button
                    type="button"
                    onClick={() => setRevealed((r) => !r)}
                    className={`w-full min-h-[180px] rounded-2xl border p-8 text-center transition-all cursor-pointer ${
                      revealed
                        ? 'bg-slate-50 border-slate-200'
                        : 'bg-gradient-to-br from-blue-50 to-indigo-50 border-blue-200 hover:border-blue-300'
                    }`}
                  >
                    <p className="text-lg font-bold text-slate-800 leading-snug">{current.front}</p>
                    {revealed ? (
                      <p className="mt-5 pt-5 border-t border-slate-200 text-sm text-slate-600 leading-relaxed whitespace-pre-wrap">
                        {current.back}
                      </p>
                    ) : (
                      <p className="mt-5 text-xs text-slate-400 font-semibold uppercase tracking-widest">
                        Click to reveal answer
                      </p>
                    )}
                  </button>

                  {revealed && (
                    <div className="grid grid-cols-4 gap-2 mt-6">
                      {[
                        { q: 1, label: 'Again', cls: 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100' },
                        { q: 3, label: 'Hard', cls: 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100' },
                        { q: 4, label: 'Good', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100' },
                        { q: 5, label: 'Easy', cls: 'bg-blue-50 text-[#0d47a1] border-blue-200 hover:bg-blue-100' },
                      ].map((b) => (
                        <button
                          key={b.q}
                          type="button"
                          onClick={() => grade(b.q)}
                          disabled={grading}
                          className={`py-3 rounded-xl text-sm font-bold border transition-all disabled:opacity-50 cursor-pointer ${b.cls}`}
                        >
                          {b.label}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
