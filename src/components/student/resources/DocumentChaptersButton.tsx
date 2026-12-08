'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/client/api';

type Chapter = {
  id: string;
  chapter_index: number;
  title: string;
  start_page: number;
  end_page: number;
  chunk_count: number;
  detection_method: string;
};

export function DocumentChaptersButton({
  documentId,
  subject,
}: {
  documentId: string;
  subject?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [error, setError] = useState('');
  const [busyChapter, setBusyChapter] = useState<string | null>(null);

  const showChapters = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setOpen(true);
    setError('');
    if (chapters.length) return;
    setLoading(true);
    try {
      const result = await api.documents.chapters(documentId);
      setChapters(result.chapters || []);
    } catch (err: any) {
      setError(err?.message || 'Could not load the chapter outline.');
    } finally {
      setLoading(false);
    }
  };

  const study = (chapter: Chapter) => {
    setOpen(false);
    router.push(`/chat?document_id=${encodeURIComponent(documentId)}&chapter_id=${encodeURIComponent(chapter.id)}`);
  };

  const generateQuiz = async (chapter: Chapter) => {
    setBusyChapter(chapter.id);
    try {
      const result = await api.quiz.generate(subject || 'Course Material', 5, {
        document_id: documentId,
        chapter_id: chapter.id,
      });
      sessionStorage.setItem('currentQuiz', JSON.stringify(result));
      router.push('/exam/quiz');
    } catch (err: any) {
      setError(err?.message || 'Quiz generation failed.');
    } finally {
      setBusyChapter(null);
    }
  };

  const generateFlashcards = async (chapter: Chapter) => {
    setBusyChapter(chapter.id);
    try {
      const result = await api.flashcards.generate({
        subject: subject || 'Course Material',
        num_cards: 10,
        document_id: documentId,
        chapter_id: chapter.id,
      });
      if (!result.generated) {
        setError('No flashcards were created for this chapter.');
        return;
      }
      setOpen(false);
      router.push('/flashcards');
    } catch (err: any) {
      setError(err?.message || 'Flashcard generation failed.');
    } finally {
      setBusyChapter(null);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={showChapters}
        className="px-3 py-2 rounded-xl text-xs font-semibold border border-blue-100 bg-blue-50/70 text-[#0d47a1] hover:bg-blue-100 transition-colors cursor-pointer"
      >
        Chapters
      </button>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Document chapters"
          className="fixed inset-0 z-[100] bg-slate-950/40 flex items-center justify-center p-4"
          onClick={(event) => {
            event.stopPropagation();
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div className="w-full max-w-2xl max-h-[82vh] overflow-hidden bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col">
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Chapter outline</h2>
                <p className="text-xs text-slate-500 mt-1">Choose a chapter to ask questions or create study materials from its pages.</p>
              </div>
              <button type="button" aria-label="Close chapters" onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-700 text-xl leading-none">×</button>
            </div>
            <div className="overflow-y-auto p-4 space-y-2">
              {loading && <p className="py-8 text-center text-sm text-slate-500">Finding chapters…</p>}
              {!loading && chapters.length === 0 && !error && (
                <p className="py-8 text-center text-sm text-slate-500">No clear chapter headings were detected. A faculty member can re-index the document after checking its outline.</p>
              )}
              {chapters.map((chapter) => (
                <article key={chapter.id} className="rounded-xl border border-slate-200 p-3.5 flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="font-semibold text-sm text-slate-800">Chapter {chapter.chapter_index}: {chapter.title}</h3>
                    <p className="text-xs text-slate-500 mt-1">Pages {chapter.start_page}–{chapter.end_page} · {chapter.chunk_count} study passages</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button type="button" onClick={() => study(chapter)} className="px-3 py-2 rounded-lg text-xs font-semibold bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-[#0d47a1] border border-slate-200">Study</button>
                    <button type="button" disabled={busyChapter === chapter.id} onClick={() => void generateQuiz(chapter)} className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#0d47a1] text-white hover:bg-[#0b3c8a] disabled:opacity-50">{busyChapter === chapter.id ? 'Working…' : 'Quiz'}</button>
                    <button type="button" disabled={busyChapter === chapter.id} onClick={() => void generateFlashcards(chapter)} className="px-3 py-2 rounded-lg text-xs font-semibold border border-blue-100 bg-blue-50 text-[#0d47a1] hover:bg-blue-100 disabled:opacity-50">Cards</button>
                  </div>
                </article>
              ))}
              {error && <p role="alert" className="text-sm text-red-600 px-1">{error}</p>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
