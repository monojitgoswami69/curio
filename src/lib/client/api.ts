/**
 * Universal Client API Service
 * Connects to Next.js API route handlers (/api/v1/...) with automatic secure cookie transport.
 */

import { DocumentInfo, QuizResponse, QuizHistoryItem, UserProfile, Flashcard, FlashcardSummary } from '@/types';

export interface AssignmentQuestion {
  id: number;
  question: string;
  options: Array<{ label: string; text: string }>;
  correct_option?: string;
  explanation?: string;
  source_chunk_ids?: string[];
  supporting_evidence?: string;
}
export type AssignmentResultRelease = 'immediate' | 'after_close' | 'manual';
export interface AssignmentSummary {
  id: string;
  title: string;
  description?: string | null;
  subject: string;
  stream?: string;
  semester?: string;
  section?: string;
  num_questions: number;
  opens_at?: string | null;
  closes_at?: string | null;
  due_at?: string | null;
  created_at?: string | null;
  creator_name?: string;
  taken?: boolean;
  my_percentage?: number | null;
  submission_count?: number;
  avg_percentage?: number | null;
  status?: string;
  result_release?: AssignmentResultRelease;
  results_released?: boolean;
}
export interface MasteryData {
  subjects: Array<{ subject: string; mastery: number; attempts: number; correct_count: number; last_outcome: string | null }>;
  focus_areas: Array<{ subject: string; mastery: number; attempts: number }>;
  overall: number | null;
}

export const API_BASE_URL = '/api/v1';

export class ApiError extends Error {
  status: number;
  data: any;
  constructor(message: string, status = 500, data = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

// Auth travels automatically via httpOnly session cookies (same-origin).
async function request<T = any>(
  endpoint: string,
  options: RequestInit = {},
  scope?: 'student' | 'admin'
): Promise<T> {
  const [pathname, search] = endpoint.split('?');
  const params = new URLSearchParams(search);
  if (scope) params.set('scope', scope);
  const url = `${API_BASE_URL}${pathname}${params.size ? `?${params}` : ''}`;

  const headers: Record<string, string> = {
    ...((options.headers as Record<string, string>) || {}),
  };

  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    headers,
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    const message = errorData.detail || errorData.message || `Request failed (${res.status})`;
    throw new ApiError(message, res.status, errorData);
  }

  return res.json();
}

export const api = {
  auth: {
    studentLogin: (email: string, password: string) =>
      request('/student/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
    adminLogin: (email: string, password: string) =>
      request('/admin/login', { method: 'POST', body: JSON.stringify({ email, password }) }, 'admin'),
    googleAuth: (
      payload: string | { idToken?: string; accessToken?: string; scope?: 'student' | 'dashboard' }
    ) =>
      request('/auth/google', {
        method: 'POST',
        body: JSON.stringify(
          typeof payload === 'string' ? { idToken: payload } : payload
        ),
      }),
    getMe: (scope: 'student' | 'admin' = 'student') =>
      request(`/auth/me?scope=${scope}`, { method: 'GET' }, scope),
    updateProfile: (data: any, scope: 'student' | 'admin' = 'student') =>
      request('/auth/profile', { method: 'PUT', body: JSON.stringify(data) }, scope),
    logout: (scope?: 'student' | 'admin') => {
      const q = scope ? `?scope=${scope}` : '';
      return request(`/auth/logout${q}`, { method: 'POST' });
    },
  },

  sessions: {
    list: () => request('/sessions', { method: 'GET' }),
    create: (title = 'New Chat') =>
      request('/sessions', { method: 'POST', body: JSON.stringify({ title }) }),
    delete: (sessionId: string) =>
      request(`/sessions/${sessionId}`, { method: 'DELETE' }),
    update: (sessionId: string, data: { title?: string; is_pinned?: boolean }) =>
      request(`/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify(data) }),
    getMessages: (sessionId: string, opts?: { before?: string; limit?: number }) => {
      const q = new URLSearchParams();
      if (opts?.before) q.append('before', opts.before);
      if (opts?.limit) q.append('limit', String(opts.limit));
      const qs = q.toString();
      return request(`/sessions/${sessionId}/messages${qs ? `?${qs}` : ''}`, { method: 'GET' });
    },
  },

  quiz: {
    generate: (
      subject: string,
      num_questions = 5,
      filters?: { document_id?: string; file_name?: string; module?: string; chapter_id?: string; all_subjects?: boolean }
    ): Promise<QuizResponse> =>
      request('/quiz/generate', {
        method: 'POST',
        body: JSON.stringify({ subject, num_questions, ...filters }),
      }),
    submit: (data: any) =>
      request('/quiz/submit', { method: 'POST', body: JSON.stringify(data) }),
    history: (): Promise<{ quiz_history: QuizHistoryItem[]; active_quizzes?: any[]; total_quizzes: number; average_percentage: number }> =>
      request('/quiz/history', { method: 'GET' }),
    get: (quizId: string): Promise<any> =>
      request(`/quiz/${quizId}`, { method: 'GET' }),
    updateProgress: (quizId: string, data: { selected_answers?: Record<number, string>; review_answers?: Record<number, boolean>; status?: string }): Promise<any> =>
      request(`/quiz/${quizId}`, { method: 'PATCH', body: JSON.stringify(data) }),
    delete: (quizId: string): Promise<any> =>
      request(`/quiz/${quizId}`, { method: 'DELETE' }),
  },

  documents: {
    list: (
      params: { stream?: string; semester?: string; subject?: string; page?: number; pageSize?: number; scope?: 'admin' | 'student' } = {}
    ): Promise<{ documents: DocumentInfo[]; total: number; page?: number; pageSize?: number; hasMore?: boolean }> => {
      const q = new URLSearchParams();
      if (params.stream) q.append('stream', params.stream);
      if (params.semester) q.append('semester', params.semester);
      if (params.subject) q.append('subject', params.subject);
      if (params.page) q.append('page', String(params.page));
      if (params.pageSize) q.append('pageSize', String(params.pageSize));
      return request(`/documents?${q.toString()}`, { method: 'GET' }, params.scope);
    },
    ingest: (formData: FormData | object) => {
      const isForm = formData instanceof FormData;
      return request(
        '/ingest',
        {
          method: 'POST',
          body: isForm ? formData : JSON.stringify(formData),
        },
        'admin'
      );
    },
    delete: (docId: string) =>
      request(`/documents/${docId}`, { method: 'DELETE' }, 'admin'),
    update: (docId: string, data: any) =>
      request(`/documents/${docId}`, { method: 'PATCH', body: JSON.stringify(data) }, 'admin'),
    getPreviewUrl: (docId: string): Promise<{ preview_url: string; title: string; file_name?: string; document_id?: string; provider?: string }> =>
      request(`/documents/${docId}/preview`, { method: 'GET' }),
    chapters: (docId: string): Promise<{ document_id: string; total: number; chapters: Array<{ id: string; chapter_index: number; title: string; start_page: number; end_page: number; detection_method: string; chunk_count: number }> }> =>
      request(`/documents/${docId}/chapters`, { method: 'GET' }),
    getDownloadUrl: (docId: string): Promise<{ download_url: string; title: string }> =>
      request(`/documents/${docId}/download`, { method: 'GET' }),
    download: async (docId: string, filename: string) => {
      // First try direct streaming endpoint
      const fileRes = await fetch(`/api/v1/documents/${docId}/file?download=1`, {
        credentials: 'same-origin',
      });
      if (fileRes.ok && fileRes.headers.get('content-type')?.includes('application/')) {
        const blob = await fileRes.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        return;
      }

      // Fallback: check json download endpoint
      const res = await fetch(`/api/v1/documents/${docId}/download`, {
        credentials: 'same-origin',
      });
      if (res.ok) {
        const data = await res.json();
        if (data.download_url) {
          window.open(data.download_url, '_blank');
        }
      }
    },
    getContent: (docId: string) =>
      request(`/documents/${docId}/content`, { method: 'GET' }, 'admin'),
    getChunk: (docId: string, chunkId: string): Promise<{
      chunk: any;
      document: any;
      preview_url: string;
    }> => request(`/documents/${docId}/chunks/${chunkId}`, { method: 'GET' }),
    reindex: (docId: string): Promise<{ message: string; document_id: string; status: string }> =>
      request(`/documents/${docId}/reindex`, { method: 'POST' }, 'admin'),
    concepts: (docId: string): Promise<{ concepts: Array<{ term: string; definition?: string; page?: number }>; total: number }> =>
      request(`/documents/${docId}/concepts`, { method: 'GET' }),
    chunkContext: (
      docId: string,
      chunkId: string
    ): Promise<{
      focus_chunk_id: string;
      page: number | null;
      file_name: string;
      chunks: Array<{ id: string; chunk_index: number; raw_content: string; page_start: number | null; is_focus: boolean }>;
    }> => request(`/documents/${docId}/chunks/${chunkId}/context`, { method: 'GET' }),
  },

  flashcards: {
    generate: (data: {
      subject: string;
      num_cards?: number;
      document_id?: string;
      file_name?: string;
      module?: string;
      chapter_id?: string;
    }): Promise<{ generated: number; cards: Flashcard[] }> =>
      request('/flashcards/generate', { method: 'POST', body: JSON.stringify(data) }),
    due: (subject?: string, limit = 20): Promise<{ cards: Flashcard[]; due_count: number }> => {
      const q = new URLSearchParams();
      if (subject && subject !== 'All Subjects') q.append('subject', subject);
      q.append('limit', String(limit));
      return request(`/flashcards/due?${q.toString()}`, { method: 'GET' });
    },
    summary: (): Promise<FlashcardSummary> => request('/flashcards/summary', { method: 'GET' }),
    review: (id: string, quality: number): Promise<any> =>
      request(`/flashcards/${id}/review`, { method: 'POST', body: JSON.stringify({ quality }) }),
    fromSelection: (data: { chunk_id: string; selection: string; page?: number }): Promise<{ card: Flashcard; message: string }> =>
      request('/flashcards/from-selection', { method: 'POST', body: JSON.stringify(data) }),
  },

  highlights: {
    list: (documentId?: string): Promise<{ highlights: Array<{ id: string; document_id: string; document_title?: string; page: number | null; text: string; created_at: string | null }> }> => {
      const q = documentId ? `?document_id=${encodeURIComponent(documentId)}` : '';
      return request(`/highlights${q}`, { method: 'GET' });
    },
    save: (data: { document_id: string; chunk_id?: string; page?: number; text: string }): Promise<{ id: string; message: string }> =>
      request('/highlights', { method: 'POST', body: JSON.stringify(data) }),
  },

  feedback: {
    send: (messageId: string, value: 'up' | 'down'): Promise<any> =>
      request('/feedback', { method: 'POST', body: JSON.stringify({ message_id: messageId, value }) }),
  },

  mastery: {
    get: (): Promise<MasteryData> => request('/mastery', { method: 'GET' }),
  },

  notifications: {
    list: (): Promise<{ notifications: Array<{ id: string; type: string; title: string; body?: string; link?: string; read: boolean; created_at: string }>; unread: number }> =>
      request('/notifications', { method: 'GET' }),
    markRead: (data: { ids?: string[]; all?: boolean }): Promise<any> =>
      request('/notifications', { method: 'POST', body: JSON.stringify(data) }),
  },

  resetLink: {
    /** Admin: generate a one-time reset link for a user */
    issue: (uid: string, scope: 'student' | 'dashboard'): Promise<{ reset_path: string; expires_at: string; message: string }> =>
      request('/auth/reset-link', { method: 'POST', body: JSON.stringify({ uid, scope }) }, 'admin'),
    /** Public: redeem a reset token */
    redeem: (token: string, new_password: string): Promise<{ message: string }> =>
      request('/auth/reset-link', { method: 'POST', body: JSON.stringify({ token, new_password }) }),
  },

  assignments: {
    list: (): Promise<{ assignments: AssignmentSummary[] }> => request('/assignments', { method: 'GET' }),
    generate: (data: {
      subject: string;
      stream: string;
      semester: string;
      section: string;
      num_questions?: number;
      document_id?: string;
      file_name?: string;
      chapter_id?: string;
      exclude_questions?: string[];
    }): Promise<{ questions: AssignmentQuestion[]; num_questions: number; selected_chunk_count?: number }> =>
      request('/assignments/generate', { method: 'POST', body: JSON.stringify(data) }, 'admin'),
    create: (data: {
      title: string;
      description?: string;
      subject: string;
      stream: string;
      semester: string;
      section: string;
      questions: AssignmentQuestion[];
      opens_at?: string;
      closes_at?: string;
      due_at?: string;
      result_release?: AssignmentResultRelease;
    }): Promise<{ assignment_id: string; title: string; num_questions: number }> =>
      request('/assignments', { method: 'POST', body: JSON.stringify(data) }, 'admin'),
    get: (id: string): Promise<any> => request(`/assignments/${id}`, { method: 'GET' }, 'admin'),
    submit: (id: string, answers: Record<number, string>): Promise<any> =>
      request(`/assignments/${id}/submit`, { method: 'POST', body: JSON.stringify({ answers }) }),
    stats: (id: string): Promise<any> => request(`/assignments/${id}/stats`, { method: 'GET' }, 'admin'),
    update: (id: string, data: {
      title?: string;
      description?: string;
      opens_at?: string | null;
      closes_at?: string | null;
      due_at?: string | null;
      result_release?: AssignmentResultRelease;
      release_results?: boolean;
      status?: 'active' | 'closed';
    }): Promise<any> =>
      request(`/assignments/${id}`, { method: 'PATCH', body: JSON.stringify(data) }, 'admin'),
    delete: (id: string): Promise<any> => request(`/assignments/${id}`, { method: 'DELETE' }, 'admin'),
  },

  adminJobs: {
    list: (status?: string): Promise<{ jobs: any[]; total: number }> => {
      const q = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
      return request(`/admin/jobs${q}`, { method: 'GET' }, 'admin');
    },
    retryFailed: (): Promise<{ requeued: number; message: string }> =>
      request('/admin/jobs/retry-failed', { method: 'POST' }, 'admin'),
  },

  filters: {
    getFilters: () => request('/filters', { method: 'GET' }),
    getCurriculum: (stream?: string, semester?: string) => {
      const q = new URLSearchParams();
      if (stream) q.append('stream', stream);
      if (semester) q.append('semester', semester);
      return request(`/curriculum?${q.toString()}`, { method: 'GET' });
    },
    saveCurriculum: (data: { stream: string; semester: string; subjects: any[] }) =>
      request('/admin/curriculum', { method: 'POST', body: JSON.stringify(data) }, 'admin'),
  },

  admin: {
    dashboard: () => request('/admin/dashboard', { method: 'GET' }, 'admin'),
    enrollStudents: (data: { csv_data: string; initial_password: string }) =>
      request('/admin/enroll_students', { method: 'POST', body: JSON.stringify(data) }, 'admin'),
    getStudents: (params: { stream?: string; semester?: string; section?: string } = {}) => {
      const q = new URLSearchParams();
      if (params.stream) q.append('stream', params.stream);
      if (params.semester) q.append('semester', params.semester);
      if (params.section) q.append('section', params.section);
      return request(`/students?${q.toString()}`, { method: 'GET' }, 'admin');
    },
    createStudent: (data: {
      email: string;
      name: string;
      roll: string;
      stream: string;
      sem: string;
      section: string;
      password: string;
    }) => request('/students', { method: 'POST', body: JSON.stringify(data) }, 'admin'),
    resetStudentPassword: (uid: string, password?: string) =>
      request(`/students/${uid}/password`, { method: 'POST', body: JSON.stringify({ password }) }, 'admin'),
    listFaculty: () => request('/admin/users', { method: 'GET' }, 'admin'),
    createFaculty: (data: {
      email: string;
      password: string;
      displayName: string;
      role: 'admin' | 'hod' | 'faculty';
      department?: string;
      organizationName?: string;
      hodStreams?: string[];
      facultyAssignments?: Array<{ stream: string; semester: string; section: string; subject: string }>;
    }) => request('/admin/users', { method: 'POST', body: JSON.stringify(data) }, 'admin'),
    updateFaculty: (
      uid: string,
      data: {
        displayName?: string;
        role?: 'admin' | 'hod' | 'faculty';
        department?: string;
        organizationName?: string;
        hodStreams?: string[];
        facultyAssignments?: Array<{ stream: string; semester: string; section: string; subject: string }>;
      }
    ) => request(`/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify(data) }, 'admin'),
    resetFacultyPassword: (uid: string, password: string) =>
      request(
        `/admin/users/${uid}/password`,
        { method: 'POST', body: JSON.stringify({ password }) },
        'admin'
      ),
    deleteFaculty: (uid: string) =>
      request(`/admin/users/${uid}`, { method: 'DELETE' }, 'admin'),
  },

  analytics: {
    overview: (stream?: string) => {
      const q = stream ? `?stream=${stream}` : '';
      return request(`/analytics/overview${q}`, { method: 'GET' }, 'admin');
    },
    stream: (semester?: string) => {
      const q = semester ? `?semester=${semester}` : '';
      return request(`/analytics/stream${q}`, { method: 'GET' }, 'admin');
    },
    subject: (subject: string) =>
      request(`/analytics/subject/${encodeURIComponent(subject)}`, { method: 'GET' }, 'admin'),
    faculty: () =>
      request('/analytics/faculty', { method: 'GET' }, 'admin'),
    student: (uid: string) =>
      request(`/analytics/student/${uid}`, { method: 'GET' }, 'admin'),
  },
};
