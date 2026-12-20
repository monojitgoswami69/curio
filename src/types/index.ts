export interface User {
  uid: string;
  email: string;
  displayName: string | null;
  role: string;
  token: string;
  avatar_url?: string | null;
}

export interface UserProfile {
  name?: string;
  roll?: string;
  stream: string;
  sem: string;
  section?: string;
  semester?: string;
  rollNumber?: string;
  avatar_url?: string;
}

export interface ChatSession {
  session_id: string;
  id: string;
  title: string;
  is_pinned?: boolean;
  pinned_at?: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
}

export interface CitationSource {
  /** Ordinal index (1-based) into the context blocks presented to the LLM */
  n?: number;
  chunk_id?: string;
  document_id?: string;
  title?: string;
  file_name?: string;
  page?: number;
  paragraph_id?: string;
  subject?: string;
  section?: string;
  chunk_type?: 'text' | 'image' | 'table';
  similarity?: number;
}

export interface ChatMessage {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: CitationSource[];
  created_at?: string;
  /** Retrieval filters used for this message (runtime only — enables regenerate) */
  filter?: { document_id?: string; subject?: string; file_name?: string; module?: string; chapter_id?: string };
}

export interface Flashcard {
  id: string;
  subject: string;
  front: string;
  back: string;
  source_page?: number | null;
  repetitions?: number;
  interval_days?: number;
  easiness_factor?: number;
  due_at?: string | null;
}

export interface FlashcardSummary {
  total: number;
  due_now: number;
  average_easiness: number;
  by_subject: Array<{ subject: string; total: number; due: number }>;
}

export interface DocumentInfo {
  status?: string;
  processing_stage?: string | null;
  processing_progress?: number;
  error_message?: string | null;
  document_id: string;
  id: string;
  title: string;
  file_name: string;
  mime_type?: string;
  file_size?: number;
  file_size_bytes?: number;
  stream?: string;
  semester?: string;
  section?: string;
  subject?: string;
  module?: string;
  total_chunks: number;
  chunks_count?: number;
  created_at: string;
  uploaded_by?: string;
}

export interface QuizOption {
  label: string;
  text: string;
}

export interface QuizQuestion {
  id: number;
  question: string;
  options: QuizOption[];
  // Omitted in sanitized quiz-taking payloads; present in review payloads
  correct_option?: string;
  explanation?: string;
}

export interface QuizResponse {
  quiz_id: string;
  subject: string;
  num_questions: number;
  questions: QuizQuestion[];
}

export interface QuizHistoryItem {
  quiz_id: string;
  subject: string;
  module?: string;
  score: number;
  total_questions: number;
  percentage: number;
  time_taken_seconds?: number;
  submitted_at: string;
}
