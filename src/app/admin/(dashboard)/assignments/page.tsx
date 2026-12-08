'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { api, AssignmentQuestion, AssignmentResultRelease, AssignmentSummary } from '@/lib/client/api';
import { useToast } from '@/context/ToastContext';
import { useAdminAuth } from '@/context/AdminAuthContext';
import { ClipboardList, Plus, RefreshCw, X, Sparkles, BarChart3, Loader2, Trash2, Check, RotateCcw } from 'lucide-react';

type ReviewCandidate = AssignmentQuestion & { candidate_key: string; keep: boolean };

function localDateTimeToIso(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function normalizeQuestion(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const SEMS = ['1', '2', '3', '4', '5', '6', '7', '8'];

export default function AssignmentsPage() {
  const { showSuccess, showError } = useToast();
  const { user } = useAdminAuth();
  const [assignments, setAssignments] = useState<AssignmentSummary[]>([]);
  const [loading, setLoading] = useState(true);

  // Wizard state
  const [showWizard, setShowWizard] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [form, setForm] = useState<{
    title: string;
    description: string;
    subject: string;
    stream: string;
    semester: string;
    section: string;
    num_questions: number;
    opens_at: string;
    closes_at: string;
    result_release: AssignmentResultRelease;
  }>({
    title: '',
    description: '',
    subject: '',
    stream: '',
    semester: '1',
    section: '',
    num_questions: 10,
    opens_at: '',
    closes_at: '',
    result_release: 'immediate',
  });
  const [generatedQuestions, setGeneratedQuestions] = useState<ReviewCandidate[]>([]);

  // Curriculum for dropdowns
  const [curriculum, setCurriculum] = useState<Record<string, Record<string, string[]>>>({});
  const [curriculumSections, setCurriculumSections] = useState<Record<string, Record<string, string[]>>>({});

  // Stats modal
  const [statsFor, setStatsFor] = useState<AssignmentSummary | null>(null);
  const [stats, setStats] = useState<any>(null);

  const isScopedRole = user?.role && user.role !== 'admin';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.assignments.list();
      setAssignments(res.assignments || []);
    } catch (err: any) {
      showError(err.message || 'Failed to load assignments');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    load();
    api.filters
      .getFilters()
      .then((data) => {
        if (data?.curriculum) setCurriculum(data.curriculum);
        if (data?.curriculumSections) setCurriculumSections(data.curriculumSections);
        if (data?.curriculum) {
          const ks = Object.keys(data.curriculum);
          if (ks.length) setForm((f) => ({ ...f, stream: f.stream || ks[0] }));
        }
      })
      .catch(() => {});
  }, [load]);

  const streams = Object.keys(curriculum);
  const semesters = Object.keys(curriculum[form.stream] || {});
  const sectionsForSemester = curriculumSections[form.stream.toLowerCase()]?.[form.semester];
  const sections = Array.isArray(sectionsForSemester) ? sectionsForSemester : [];
  const subjects = curriculum[form.stream]?.[form.semester] || [];

  const openWizard = () => {
    const initialStream = streams[0] || '';
    const initialSemester = Object.keys(curriculum[initialStream] || {})[0] || SEMS[0];
    const initialSections = curriculumSections[initialStream.toLowerCase()]?.[initialSemester] || [];
    const initialSubjects = curriculum[initialStream]?.[initialSemester] || [];
    setForm({
      title: '',
      description: '',
      subject: initialSubjects[0] || '',
      stream: initialStream,
      semester: initialSemester,
      section: initialSections[0] || '',
      num_questions: 10,
      opens_at: '',
      closes_at: '',
      result_release: 'immediate',
    });
    setGeneratedQuestions([]);
    setStep(1);
    setShowWizard(true);
  };

  const handleGenerate = async () => {
    if (!form.subject || !form.stream || !form.semester || !form.section) {
      showError('Pick stream, semester, section, and subject first');
      return;
    }
    setGenerating(true);
    try {
      const initialCandidateCount = Math.min(
        10,
        form.num_questions + Math.max(2, Math.ceil(form.num_questions * 0.25))
      );
      const res = await api.assignments.generate({
        subject: form.subject,
        stream: form.stream,
        semester: form.semester,
        section: form.section,
        num_questions: initialCandidateCount,
      });
      const seen = new Set<string>();
      const candidates = res.questions.filter((question) => {
        const key = normalizeQuestion(question.question || '');
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      setGeneratedQuestions(candidates.map((question, index) => ({
        ...question,
        candidate_key: `${Date.now()}-${index}-${Math.random()}`,
        keep: true,
      })));
      setStep(2);
    } catch (err: any) {
      showError(err.message || 'Generation failed');
    } finally {
      setGenerating(false);
    }
  };

  const handleGenerateMore = async () => {
    if (!form.subject || !form.stream || !form.semester || !form.section) return;
    setGenerating(true);
    try {
      const res = await api.assignments.generate({
        subject: form.subject,
        stream: form.stream,
        semester: form.semester,
        section: form.section,
        num_questions: 10,
        exclude_questions: generatedQuestions.map((question) => question.question),
      });
      const seen = new Set(generatedQuestions.map((question) => normalizeQuestion(question.question || '')));
      const candidates = res.questions.filter((question) => {
        const key = normalizeQuestion(question.question || '');
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (!candidates.length) {
        showError('The model repeated the current pool. Try generating another batch.');
        return;
      }
      setGeneratedQuestions((previous) => [
        ...previous,
        ...candidates.map((question, index) => ({
          ...question,
          candidate_key: `${Date.now()}-${previous.length}-${index}-${Math.random()}`,
          keep: true,
        })),
      ]);
      showSuccess(`${candidates.length} new candidates generated`);
    } catch (err: any) {
      showError(err.message || 'Generation failed');
    } finally {
      setGenerating(false);
    }
  };

  const toggleKeep = (candidateKey: string) => {
    setGeneratedQuestions((previous) => previous.map((question) =>
      question.candidate_key === candidateKey ? { ...question, keep: !question.keep } : question
    ));
  };

  const keptQuestions = generatedQuestions.filter((question) => question.keep);

  const handlePublish = async () => {
    if (!form.title.trim() || keptQuestions.length !== form.num_questions) {
      showError(`Keep exactly ${form.num_questions} questions before publishing.`);
      return;
    }
    setPublishing(true);
    try {
      const res = await api.assignments.create({
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        subject: form.subject,
        stream: form.stream,
        semester: form.semester,
        section: form.section,
        questions: keptQuestions.map(({ candidate_key: _key, keep: _keep, ...question }, index) => ({
          ...question,
          id: index + 1,
        })),
        opens_at: localDateTimeToIso(form.opens_at),
        closes_at: localDateTimeToIso(form.closes_at),
        result_release: form.result_release,
      });
      showSuccess(`Assignment scheduled — ${res.num_questions} questions`);
      setShowWizard(false);
      load();
    } catch (err: any) {
      showError(err.message || 'Publish failed');
    } finally {
      setPublishing(false);
    }
  };

  const openStats = async (a: AssignmentSummary) => {
    setStatsFor(a);
    setStats(null);
    try {
      const s = await api.assignments.stats(a.id);
      setStats(s);
    } catch (err: any) {
      showError(err.message || 'Failed to load stats');
      setStatsFor(null);
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto font-mono">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-neutral-900">Assignments</h1>
          <p className="text-xs text-neutral-500 mt-1">
            Author question sets from your indexed material, target a class, and see per-question results.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={openWizard}
            className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New Assignment</span>
          </button>
          <button
            onClick={load}
            className="p-2.5 bg-white hover:bg-neutral-100 border border-neutral-200 rounded-xl text-neutral-600 hover:text-neutral-900 transition-colors shadow-sm cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* List */}
      <div className="bg-white border border-neutral-200 rounded-xl p-5 md:p-6 shadow-sm">
        {loading ? (
          <div className="py-16 text-center">
            <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>
            <p className="text-xs text-neutral-500">Loading assignments...</p>
          </div>
        ) : assignments.length === 0 ? (
          <div className="py-16 text-center">
            <ClipboardList className="w-12 h-12 text-neutral-300 mx-auto mb-3" />
            <h4 className="text-sm font-bold text-neutral-900">No assignments yet</h4>
            <p className="text-xs text-neutral-500 mt-1">
              Create one from your indexed course material — it lands directly on the assigned class&apos;s exam page.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 text-neutral-500 uppercase font-semibold">
                  <th className="py-3 px-4">Title</th>
                  <th className="py-3 px-4">Subject</th>
                  <th className="py-3 px-4">Target Class</th>
                  <th className="py-3 px-4">Questions</th>
                  <th className="py-3 px-4">Submissions</th>
                  <th className="py-3 px-4">Avg</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {assignments.map((a) => (
                  <tr key={a.id} className="hover:bg-neutral-50/80 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-neutral-900">{a.title}</div>
                      {a.opens_at && <div className="text-[10px] text-neutral-500">opens {new Date(a.opens_at).toLocaleString()}</div>}
                      {(a.closes_at || a.due_at) && (
                        <div className="text-[10px] text-neutral-500">closes {new Date(a.closes_at || a.due_at!).toLocaleString()}</div>
                      )}
                      {a.status === 'closed' && <div className="text-[10px] font-semibold text-rose-600">Closed</div>}
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="px-2 py-0.5 bg-indigo-50 text-indigo-700 border border-indigo-100 rounded font-semibold text-[11px]">
                        {a.subject}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-neutral-700 uppercase font-medium">
                      {a.stream}/{a.semester}/{a.section}
                    </td>
                    <td className="py-3.5 px-4 text-neutral-700">{a.num_questions}</td>
                    <td className="py-3.5 px-4 text-neutral-700">{a.submission_count ?? 0}</td>
                    <td className="py-3.5 px-4 font-bold text-neutral-800">{a.avg_percentage ?? 0}%</td>
                    <td className="py-3.5 px-4 text-right">
                      <button
                        onClick={() => openStats(a)}
                        className="p-1.5 hover:bg-indigo-50 text-indigo-600 rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1"
                        title="View results"
                      >
                        <BarChart3 className="w-4 h-4" />
                        <span className="text-[11px] font-semibold">Results</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create wizard */}
      {showWizard && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-neutral-900/40 backdrop-blur-sm">
          <div className="bg-white border border-neutral-200 rounded-2xl p-6 md:p-8 max-w-3xl w-full shadow-2xl max-h-[92vh] overflow-y-auto text-neutral-900">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-base">
                New Assignment <span className="text-neutral-400 font-normal">— step {step} of 2</span>
              </h3>
              <button onClick={() => setShowWizard(false)} className="p-1.5 text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {step === 1 ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Title *</label>
                    <input
                      type="text"
                      value={form.title}
                      onChange={(e) => setForm({ ...form, title: e.target.value })}
                      placeholder="e.g. Unit 3 — Virtual Memory Quiz"
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Stream *</label>
                    <select
                      value={form.stream}
                      onChange={(e) => {
                        const nextStream = e.target.value;
                        const nextSemester = Object.keys(curriculum[nextStream] || {})[0] || SEMS[0];
                        const nextSections = curriculumSections[nextStream.toLowerCase()]?.[nextSemester] || [];
                        setForm({
                          ...form,
                          stream: nextStream,
                          semester: nextSemester,
                          section: nextSections[0] || '',
                          subject: curriculum[nextStream]?.[nextSemester]?.[0] || '',
                        });
                      }}
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs outline-none uppercase font-semibold"
                    >
                      {streams.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Semester *</label>
                    <select
                      value={form.semester}
                      onChange={(e) => {
                        const nextSemester = e.target.value;
                        const nextSections = curriculumSections[form.stream.toLowerCase()]?.[nextSemester] || [];
                        setForm({
                          ...form,
                          semester: nextSemester,
                          section: nextSections[0] || '',
                          subject: curriculum[form.stream]?.[nextSemester]?.[0] || '',
                        });
                      }}
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs outline-none"
                    >
                      {(semesters.length ? semesters : SEMS).map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Section *</label>
                    <select
                      value={form.section}
                      onChange={(e) => setForm({ ...form, section: e.target.value })}
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs outline-none uppercase font-medium"
                    >
                      <option value="">Select section…</option>
                      {sections.map((s) => (
                        <option key={s} value={s}>{s.toUpperCase()}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Subject *</label>
                    <select
                      value={form.subject}
                      onChange={(e) => setForm({ ...form, subject: e.target.value })}
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs outline-none"
                    >
                      <option value="">Select subject…</option>
                      {subjects.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Questions</label>
                    <select
                      value={form.num_questions}
                      onChange={(e) => setForm({ ...form, num_questions: Number(e.target.value) })}
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs outline-none"
                    >
                      {[5, 10, 15, 20, 25].map((n) => (
                        <option key={n} value={n}>{n}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Opens at (optional)</label>
                    <input
                      type="datetime-local"
                      value={form.opens_at}
                      onChange={(e) => setForm({ ...form, opens_at: e.target.value })}
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Closes at (optional)</label>
                    <input
                      type="datetime-local"
                      value={form.closes_at}
                      onChange={(e) => setForm({ ...form, closes_at: e.target.value })}
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase tracking-wider mb-1">Release results</label>
                    <select
                      value={form.result_release}
                      onChange={(e) => setForm({ ...form, result_release: e.target.value as AssignmentResultRelease })}
                      className="w-full px-3 py-2 border border-neutral-200 rounded-lg text-xs outline-none"
                    >
                      <option value="immediate">Show score and answer review immediately after submission</option>
                      <option value="after_close">Release scores and answer review after closing</option>
                      <option value="manual">Teacher releases scores and answer review manually</option>
                    </select>
                  </div>
                </div>
                <button
                  onClick={handleGenerate}
                  disabled={generating || !form.section || !form.subject}
                  className="w-full flex items-center justify-center gap-2 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-semibold text-sm disabled:opacity-40 cursor-pointer"
                >
                  {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  {generating ? 'Generating from indexed material…' : 'Generate questions from course material'}
                </button>
                <p className="text-[10px] text-neutral-400 text-center">
                  Questions are generated from the material indexed for this exact class — you review them before publishing.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-3 text-[11px] text-indigo-800">
                  Keep exactly {form.num_questions} questions to publish. Review the answer and source evidence; you can reject any candidate or generate 10 more without repeating this pool.
                  <div className="mt-1 font-bold">Kept {keptQuestions.length} / {form.num_questions} · Candidates {generatedQuestions.length}</div>
                </div>
                <div className="space-y-2 max-h-[46vh] overflow-y-auto">
                  {generatedQuestions.map((q, idx) => (
                    <div key={q.candidate_key} className={`border rounded-xl p-3 ${q.keep ? 'border-emerald-200 bg-emerald-50/30' : 'border-neutral-200 bg-neutral-50 opacity-75'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-bold text-neutral-900">
                          {idx + 1}. {q.question}
                        </p>
                        <button
                          onClick={() => toggleKeep(q.candidate_key)}
                          className={`px-2 py-1 text-[10px] font-semibold rounded-lg transition-colors cursor-pointer shrink-0 inline-flex items-center gap-1 ${q.keep ? 'text-emerald-700 bg-emerald-100 hover:bg-rose-100 hover:text-rose-700' : 'text-neutral-600 bg-neutral-200 hover:bg-emerald-100 hover:text-emerald-700'}`}
                          title={q.keep ? 'Reject candidate' : 'Keep candidate'}
                        >
                          {q.keep ? <><Check className="w-3 h-3" /> Kept</> : <><RotateCcw className="w-3 h-3" /> Rejected</>}
                        </button>
                      </div>
                      <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
                        {q.options.map((o) => (
                          <div
                            key={o.label}
                            className={`px-2 py-1 rounded border ${
                              o.label === q.correct_option
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 font-semibold'
                                : 'bg-neutral-50 border-neutral-100 text-neutral-600'
                            }`}
                          >
                            {o.label}. {o.text}
                          </div>
                        ))}
                      </div>
                      {q.explanation && <p className="mt-1 text-[10px] text-neutral-400">{q.explanation}</p>}
                      {q.supporting_evidence && (
                        <p className="mt-2 border-l-2 border-indigo-300 pl-2 text-[10px] italic text-indigo-800">“{q.supporting_evidence}”</p>
                      )}
                    </div>
                  ))}
                </div>
                <div className="flex gap-2 justify-between pt-2">
                  <button
                    onClick={() => setStep(1)}
                    className="px-4 py-2 text-xs font-semibold text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-xl transition-colors cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    onClick={handleGenerateMore}
                    disabled={generating}
                    className="px-4 py-2 border border-indigo-200 text-indigo-700 bg-white hover:bg-indigo-50 rounded-xl text-xs font-semibold disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5"
                  >
                    {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    Generate 10 more
                  </button>
                  <button
                    onClick={handlePublish}
                    disabled={publishing || keptQuestions.length !== form.num_questions}
                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5"
                  >
                    {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                    Publish to {form.stream.toUpperCase()}/{form.semester}/{form.section} ({keptQuestions.length} questions)
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Stats modal */}
      {statsFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-neutral-900/40 backdrop-blur-sm">
          <div className="bg-white border border-neutral-200 rounded-2xl p-6 max-w-3xl w-full shadow-2xl max-h-[90vh] overflow-y-auto text-neutral-900">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-base">Results — {statsFor.title}</h3>
              <div className="flex items-center gap-1.5">
                {statsFor.result_release === 'manual' && !statsFor.results_released && (
                  <button
                    onClick={async () => {
                      try {
                        await api.assignments.update(statsFor.id, { release_results: true });
                        setStatsFor({ ...statsFor, results_released: true });
                        showSuccess('Results released to students');
                        load();
                      } catch (err: any) {
                        showError(err.message || 'Could not release results');
                      }
                    }}
                    className="px-3 py-1.5 bg-emerald-600 text-white text-xs font-semibold rounded-lg hover:bg-emerald-700 cursor-pointer"
                  >
                    Release results
                  </button>
                )}
                <button
                  onClick={async () => {
                    try {
                      const newStatus = statsFor.status === 'closed' ? 'active' : 'closed';
                      await api.assignments.update(statsFor.id, { status: newStatus });
                      setStatsFor({ ...statsFor, status: newStatus });
                      showSuccess(newStatus === 'closed' ? 'Assignment closed — submissions stopped' : 'Assignment reopened');
                      load();
                    } catch (err: any) {
                      showError(err.message || 'Failed to update');
                    }
                  }}
                  className="px-3 py-1.5 bg-white border border-neutral-200 text-xs font-semibold text-neutral-700 rounded-lg hover:bg-neutral-50 cursor-pointer"
                  title={statsFor.status === 'closed' ? 'Reopen submissions' : 'Stop new submissions'}
                >
                  {statsFor.status === 'closed' ? 'Reopen' : 'Close submissions'}
                </button>
                <button
                  onClick={async () => {
                    if (!confirm('Delete this assignment and all its submissions? This cannot be undone.')) return;
                    try {
                      await api.assignments.delete(statsFor.id);
                      setStatsFor(null);
                      showSuccess('Assignment deleted');
                      load();
                    } catch (err: any) {
                      showError(err.message || 'Delete failed');
                    }
                  }}
                  className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                  title="Delete assignment"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button onClick={() => setStatsFor(null)} className="p-1.5 text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            {!stats ? (
              <div className="py-12 text-center">
                <Loader2 className="w-6 h-6 animate-spin mx-auto text-indigo-600" />
              </div>
            ) : (
              <div className="space-y-5">
                <div className="grid grid-cols-3 gap-3 text-center">
                  <div className="bg-neutral-50 border border-neutral-200 rounded-xl p-3">
                    <div className="text-xl font-black">{stats.total_submissions}</div>
                    <div className="text-[10px] uppercase font-bold text-neutral-500">Submissions</div>
                  </div>
                  <div className="bg-neutral-50 border border-neutral-200 rounded-xl p-3">
                    <div className="text-xl font-black text-indigo-600">{statsFor.avg_percentage ?? 0}%</div>
                    <div className="text-[10px] uppercase font-bold text-neutral-500">Class avg</div>
                  </div>
                  <div className="bg-neutral-50 border border-neutral-200 rounded-xl p-3">
                    <div className="text-xl font-black">{stats.assignment.num_questions}</div>
                    <div className="text-[10px] uppercase font-bold text-neutral-500">Questions</div>
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-500 mb-2">Per-question correct rate</h4>
                  <div className="space-y-1.5">
                    {stats.per_question.map((q: any, i: number) => (
                      <div key={q.id} className="flex items-center gap-2">
                        <span className="text-[11px] text-neutral-600 w-64 truncate" title={q.question}>
                          Q{i + 1}. {q.question}
                        </span>
                        <div className="flex-1 h-2 bg-neutral-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              q.correct_rate === null ? 'bg-neutral-300' : q.correct_rate >= 60 ? 'bg-emerald-500' : q.correct_rate >= 30 ? 'bg-amber-500' : 'bg-rose-500'
                            }`}
                            style={{ width: `${q.correct_rate ?? 0}%` }}
                          />
                        </div>
                        <span className="text-[11px] font-mono font-bold text-neutral-700 w-14 text-right">
                          {q.correct_rate === null ? '—' : `${q.correct_rate}%`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-500 mb-2">Submissions</h4>
                  {stats.submissions.length === 0 ? (
                    <p className="text-xs text-neutral-400">No submissions yet.</p>
                  ) : (
                    <div className="border border-neutral-200 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-neutral-50 text-neutral-500 uppercase text-[10px]">
                          <tr>
                            <th className="px-3 py-2">Student</th>
                            <th className="px-3 py-2">Roll</th>
                            <th className="px-3 py-2 text-right">Score</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-neutral-100">
                          {stats.submissions.map((s: any) => (
                            <tr key={s.user_id}>
                              <td className="px-3 py-2 font-semibold">{s.name}</td>
                              <td className="px-3 py-2 text-neutral-500">{s.roll || '—'}</td>
                              <td className="px-3 py-2 text-right font-bold">
                                {s.score}/{stats.assignment.num_questions} ({s.percentage}%)
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
