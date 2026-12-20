import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  jsonb,
  real,
  vector,
  index,
  unique,
  check,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

/**
 * 1. Dashboard Users (Admin, HOD, Faculty)
 */
export const dashboardUsers = pgTable('dashboard_users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  googleId: varchar('google_id', { length: 255 }).unique(),
  role: varchar('role', { length: 50 }).notNull().default('faculty'),
  displayName: varchar('display_name', { length: 255 }),
  avatarUrl: varchar('avatar_url', { length: 500 }),
  stream: varchar('stream', { length: 100 }),
  department: varchar('department', { length: 100 }),
  organizationName: varchar('organization_name', { length: 255 }),
  // Token revocation: bumped on logout/password change — JWTs carry the
  // version and are rejected on mismatch.
  tokenVersion: integer('token_version').default(0).notNull(),
  resetTokenHash: varchar('reset_token_hash', { length: 128 }),
  resetTokenExpires: timestamp('reset_token_expires', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

/**
 * 2. Student Users (Auth + Academic Profile)
 */
export const hodStreams = pgTable(
  'hod_streams',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => dashboardUsers.id, { onDelete: 'cascade' })
      .notNull(),
    stream: varchar('stream', { length: 100 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => [
    unique('hod_streams_user_stream_key').on(t.userId, t.stream),
    index('idx_hod_streams_user').on(t.userId),
  ]
);

/**
 * 1c. Faculty teaching assignments — arbitrary (stream, semester, section,
 * subject) combos a user teaches. A user can teach the same subject across
 * multiple batches, multiple subjects in the same batch, multiple semesters,
 * etc. Also used by HODs who additionally teach.
 */
export const facultyAssignments = pgTable(
  'faculty_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => dashboardUsers.id, { onDelete: 'cascade' })
      .notNull(),
    stream: varchar('stream', { length: 100 }).notNull(),
    semester: varchar('semester', { length: 20 }).notNull(),
    section: varchar('section', { length: 50 }).notNull(),
    subject: varchar('subject', { length: 200 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index('idx_faculty_assignments_user').on(t.userId),
    index('idx_faculty_assignments_scope').on(t.stream, t.semester, t.section, t.subject),
    unique('faculty_assignments_user_scope_key').on(t.userId, t.stream, t.semester, t.section, t.subject),
  ]
);

/**
 * 2. Student Users (Auth + Academic Profile)
 */
export const studentUsers = pgTable('student_users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }),
  googleId: varchar('google_id', { length: 255 }).unique(),
  displayName: varchar('display_name', { length: 255 }).notNull(),
  name: varchar('name', { length: 255 }),
  roll: varchar('roll', { length: 100 }),
  stream: varchar('stream', { length: 100 }).notNull().default('cse'),
  sem: varchar('sem', { length: 20 }).notNull().default('1'),
  section: varchar('section', { length: 50 }),
  avatarUrl: varchar('avatar_url', { length: 500 }),
  tokenVersion: integer('token_version').default(0).notNull(),
  resetTokenHash: varchar('reset_token_hash', { length: 128 }),
  resetTokenExpires: timestamp('reset_token_expires', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

/**
 * 3. Documents Repository
 */
export const documents = pgTable('documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: varchar('title', { length: 255 }).notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  mimeType: varchar('mime_type', { length: 100 }),
  fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }).default(0),
  storageProvider: varchar('storage_provider', { length: 50 }).default('r2'),
  fileKey: varchar('file_key', { length: 500 }),
  previewUrl: varchar('preview_url', { length: 1000 }),
  stream: varchar('stream', { length: 100 }),
  semester: varchar('semester', { length: 20 }),
  section: varchar('section', { length: 50 }),
  subject: varchar('subject', { length: 200 }),
  module: varchar('module', { length: 200 }),
  uploadedBy: uuid('uploaded_by'),
  uploaderEmail: varchar('uploader_email', { length: 255 }),
  totalChunks: integer('total_chunks').default(0),
  status: varchar('status', { length: 50 }).default('ready'),
  errorMessage: text('error_message'),
  processingProgress: integer('processing_progress').default(0),
  processingStage: varchar('processing_stage', { length: 32 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

/** Detected chapter outline for a document; page ranges are one-based. */
export const documentChapters = pgTable(
  'document_chapters',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    chapterIndex: integer('chapter_index').notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    startPage: integer('start_page').notNull(),
    endPage: integer('end_page').notNull(),
    detectionMethod: varchar('detection_method', { length: 40 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    unique('document_chapters_document_index_key').on(table.documentId, table.chapterIndex),
    index('idx_document_chapters_doc_page').on(table.documentId, table.startPage, table.endPage),
  ]
);

/**
 * 4. Document Chunks (pgvector Vector Store + Full-Text Search)
 */
export const documentChunks = pgTable(
  'document_chunks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    chapterId: uuid('chapter_id').references(() => documentChapters.id, { onDelete: 'set null' }),
    chunkIndex: integer('chunk_index').notNull(),
    totalChunks: integer('total_chunks').notNull(),
    rawContent: text('raw_content').notNull(),
    pageStart: integer('page_start'),
    pageEnd: integer('page_end'),
    paragraphId: varchar('paragraph_id', { length: 100 }),
    chunkType: varchar('chunk_type', { length: 30 }).default('text'),
    charStart: integer('char_start'),
    charEnd: integer('char_end'),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    title: varchar('title', { length: 255 }),
    stream: varchar('stream', { length: 100 }),
    semester: varchar('semester', { length: 20 }),
    section: varchar('section', { length: 50 }),
    subject: varchar('subject', { length: 200 }),
    module: varchar('module', { length: 200 }),
    // E5-small-v2 vectors written by optimized-worker; read by the Python
    // retriever and by the Next.js fallback
    embeddingLocal: vector('embedding_local', { dimensions: 384 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_chunks_metadata').on(table.stream, table.semester, table.section, table.subject),
    index('idx_chunks_doc_id').on(table.documentId, table.chunkIndex),
    index('idx_chunks_chapter').on(table.documentId, table.chapterId, table.chunkIndex),
    index('idx_chunks_embedding_local').using('hnsw', table.embeddingLocal.op('vector_cosine_ops')),
    index('idx_chunks_fts').using('gin', sql`to_tsvector('simple', ${table.rawContent})`),
  ]
);

/**
 * 5. Chat Sessions
 */
export const chatSessions = pgTable('chat_sessions', {
  id: varchar('id', { length: 100 }).primaryKey(),
  userId: uuid('user_id')
    .references(() => studentUsers.id, { onDelete: 'cascade' })
    .notNull(),
  title: varchar('title', { length: 255 }).notNull().default('New Chat'),
  isPinned: boolean('is_pinned').default(false),
  pinnedAt: timestamp('pinned_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

/**
 * 6. Chat Messages
 */
export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: varchar('session_id', { length: 100 })
      .references(() => chatSessions.id, { onDelete: 'cascade' })
      .notNull(),
    role: varchar('role', { length: 20 }).notNull(),
    content: text('content').notNull(),
    sources: jsonb('sources'),
    // Retrieval feedback: 'up' | 'down' (set via the thumbs UI on answers)
    feedback: varchar('feedback', { length: 8 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_chat_messages_session').on(table.sessionId, table.createdAt.asc()),
  ]
);

/**
 * 7. Quiz Results
 */
export const quizResults = pgTable(
  'quiz_results',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => studentUsers.id, { onDelete: 'cascade' })
      .notNull(),
    subject: varchar('subject', { length: 200 }).notNull(),
    module: varchar('module', { length: 200 }),
    score: integer('score').notNull(),
    totalQuestions: integer('total_questions').notNull(),
    percentage: integer('percentage').notNull(),
    timeTakenSeconds: integer('time_taken_seconds').default(0),
    questions: jsonb('questions').notNull(),
    answers: jsonb('answers').notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_quiz_results_user').on(table.userId, table.submittedAt.desc()),
  ]
);

/**
 * 7b. Persistent Quizzes (Available, Incomplete / In Progress, Completed)
 */
export const quizzes = pgTable(
  'quizzes',
  {
    id: varchar('id', { length: 100 }).primaryKey(),
    userId: uuid('user_id')
      .references(() => studentUsers.id, { onDelete: 'cascade' })
      .notNull(),
    subject: varchar('subject', { length: 200 }).notNull(),
    numQuestions: integer('num_questions').notNull(),
    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'set null' }),
    fileName: varchar('file_name', { length: 255 }),
    questions: jsonb('questions').notNull(),
    selectedAnswers: jsonb('selected_answers').notNull().default('{}'),
    reviewAnswers: jsonb('review_answers').notNull().default('{}'),
    status: varchar('status', { length: 50 }).notNull().default('available'),
    score: integer('score'),
    percentage: integer('percentage'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_quizzes_user_status').on(table.userId, table.status, table.updatedAt.desc()),
  ]
);

/**
 * 8. Curriculum Structure
 */
export const curriculum = pgTable(
  'curriculum',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    stream: varchar('stream', { length: 100 }).notNull(),
    semester: varchar('semester', { length: 20 }).notNull(),
    subjects: jsonb('subjects').notNull().default('[]'),
    sections: jsonb('sections').notNull().default('[]'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    updatedBy: uuid('updated_by'),
  },
  (table) => [
    unique('curriculum_stream_semester_key').on(table.stream, table.semester),
  ]
);

/**
 * 9. Query Telemetry Logs
 */
export const queryLogs = pgTable(
  'query_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => studentUsers.id, { onDelete: 'set null' }),
    queryText: text('query_text').notNull(),
    subject: varchar('subject', { length: 200 }),
    stream: varchar('stream', { length: 100 }),
    semester: varchar('semester', { length: 20 }),
    section: varchar('section', { length: 50 }),
    topChunkId: uuid('top_chunk_id').references(() => documentChunks.id, { onDelete: 'set null' }),
    // Content Gap Radar: why the tutor had no grounded answer for this query
    gapReason: varchar('gap_reason', { length: 20 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_query_logs_analytics').on(table.stream, table.semester, table.section, table.subject, table.createdAt),
    index('idx_query_logs_gap').on(table.gapReason, table.createdAt),
  ]
);

/**
 * 9b. Query Citations — one row per chunk the LLM actually cited in a query.
 * Powers per-material / per-subject heatmap counters (a query sourcing N
 * materials increments all N, not just the top chunk).
 */
export const queryCitations = pgTable(
  'query_citations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    queryLogId: uuid('query_log_id')
      .references(() => queryLogs.id, { onDelete: 'cascade' })
      .notNull(),
    chunkId: uuid('chunk_id').references(() => documentChunks.id, { onDelete: 'set null' }),
    documentId: uuid('document_id'),
    subject: varchar('subject', { length: 200 }),
    stream: varchar('stream', { length: 100 }),
    semester: varchar('semester', { length: 20 }),
    section: varchar('section', { length: 50 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_query_citations_subject').on(table.subject, table.createdAt),
    index('idx_query_citations_doc').on(table.documentId),
    index('idx_query_citations_scope').on(table.stream, table.semester, table.section, table.subject),
    index('idx_query_citations_query').on(table.queryLogId),
  ]
);

/**
 * 10. Audit Logs
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id'),
    userEmail: varchar('user_email', { length: 255 }),
    role: varchar('role', { length: 50 }),
    action: varchar('action', { length: 100 }).notNull(),
    targetType: varchar('target_type', { length: 100 }),
    details: jsonb('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_audit_logs_time').on(table.createdAt.desc()),
  ]
);

/**
 * 11. Flashcards — SM-2 spaced-repetition cards generated from course material.
 * EF/interval/repetitions/dueAt follow the SuperMemo-2 algorithm.
 */
export const flashcards = pgTable(
  'flashcards',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => studentUsers.id, { onDelete: 'cascade' })
      .notNull(),
    subject: varchar('subject', { length: 200 }).notNull(),
    front: text('front').notNull(),
    back: text('back').notNull(),
    sourceDocId: uuid('source_doc_id'),
    sourcePage: integer('source_page'),
    easinessFactor: real('easiness_factor').default(2.5).notNull(),
    intervalDays: integer('interval_days').default(0).notNull(),
    repetitions: integer('repetitions').default(0).notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).defaultNow().notNull(),
    lastReviewedAt: timestamp('last_reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_flashcards_user_due').on(table.userId, table.dueAt),
    index('idx_flashcards_user_subject').on(table.userId, table.subject),
  ]
);

/**
 * Relations Definitions
 */
export const documentsRelations = relations(documents, ({ many }) => ({
  chunks: many(documentChunks),
  chapters: many(documentChapters),
}));

export const documentChaptersRelations = relations(documentChapters, ({ one, many }) => ({
  document: one(documents, {
    fields: [documentChapters.documentId],
    references: [documents.id],
  }),
  chunks: many(documentChunks),
}));

export const documentChunksRelations = relations(documentChunks, ({ one }) => ({
  document: one(documents, {
    fields: [documentChunks.documentId],
    references: [documents.id],
  }),
  chapter: one(documentChapters, {
    fields: [documentChunks.chapterId],
    references: [documentChapters.id],
  }),
}));

export const studentUsersRelations = relations(studentUsers, ({ many }) => ({
  chatSessions: many(chatSessions),
  quizResults: many(quizResults),
  queryLogs: many(queryLogs),
}));

export const queryLogsRelations = relations(queryLogs, ({ one, many }) => ({
  student: one(studentUsers, {
    fields: [queryLogs.userId],
    references: [studentUsers.id],
  }),
  topChunk: one(documentChunks, {
    fields: [queryLogs.topChunkId],
    references: [documentChunks.id],
  }),
  citations: many(queryCitations),
}));

export const queryCitationsRelations = relations(queryCitations, ({ one }) => ({
  queryLog: one(queryLogs, {
    fields: [queryCitations.queryLogId],
    references: [queryLogs.id],
  }),
  chunk: one(documentChunks, {
    fields: [queryCitations.chunkId],
    references: [documentChunks.id],
  }),
}));

/**
 * 9c. Ingestion Jobs — DB-backed job queue. The backend's API (or the Next.js
 * fallback) enqueues; the ingestion consumer in the same deployment claims
 * jobs via FOR UPDATE SKIP LOCKED and processes them.
 */
export const ingestionJobs = pgTable(
  'ingestion_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_ingestion_jobs_status').on(table.status, table.createdAt),
    uniqueIndex('idx_ingestion_jobs_active_document').on(table.documentId)
      .where(sql`${table.status} IN ('pending', 'running')`),
  ]
);

export const chatSessionsRelations = relations(chatSessions, ({ one, many }) => ({
  student: one(studentUsers, {
    fields: [chatSessions.userId],
    references: [studentUsers.id],
  }),
  messages: many(chatMessages),
}));

export const chatMessagesRelations = relations(chatMessages, ({ one }) => ({
  session: one(chatSessions, {
    fields: [chatMessages.sessionId],
    references: [chatSessions.id],
  }),
}));

/**
 * 12. Concept mastery — per (student, subject) knowledge state, updated by a
 * Bayesian Knowledge Tracing-style transition on every quiz answer and
 * flashcard review. Powers focus-area recommendations and mastery rings.
 */
export const conceptMastery = pgTable(
  'concept_mastery',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => studentUsers.id, { onDelete: 'cascade' })
      .notNull(),
    subject: varchar('subject', { length: 200 }).notNull(),
    pKnown: real('p_known').default(0.15).notNull(),
    attempts: integer('attempts').default(0).notNull(),
    correctCount: integer('correct_count').default(0).notNull(),
    lastOutcome: varchar('last_outcome', { length: 12 }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    unique('concept_mastery_user_subject_key').on(table.userId, table.subject),
    index('idx_mastery_user_pknown').on(table.userId, table.pKnown),
  ]
);

/**
 * 13. Document concepts — key terms/definitions extracted by the worker's
 * LLM pass during ingestion. Powers per-document glossaries and gives the
 * mastery model human-readable anchors.
 */
export const documentConcepts = pgTable(
  'document_concepts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    term: varchar('term', { length: 200 }).notNull(),
    definition: text('definition'),
    page: integer('page'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [index('idx_doc_concepts_document').on(table.documentId)]
);

/**
 * 14. Student highlights — passages saved from the reading view; can be
 * converted into flashcards with one click.
 */
export const highlights = pgTable(
  'highlights',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => studentUsers.id, { onDelete: 'cascade' })
      .notNull(),
    documentId: uuid('document_id')
      .references(() => documents.id, { onDelete: 'cascade' })
      .notNull(),
    chunkId: uuid('chunk_id').references(() => documentChunks.id, { onDelete: 'set null' }),
    page: integer('page'),
    text: text('text').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_highlights_user').on(table.userId, table.createdAt),
    index('idx_highlights_document').on(table.documentId),
  ]
);

/**
 * 15. Faculty-authored assignments — a teacher composes (or AI-generates and
 * reviews) a question set targeted at one stream/semester/section, students
 * take it, and it is graded server-side. Faculty see per-question stats.
 */
export const assignments = pgTable(
  'assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    createdBy: uuid('created_by')
      .references(() => dashboardUsers.id, { onDelete: 'cascade' })
      .notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    description: text('description'),
    subject: varchar('subject', { length: 200 }).notNull(),
    stream: varchar('stream', { length: 100 }).notNull(),
    semester: varchar('semester', { length: 20 }).notNull(),
    section: varchar('section', { length: 50 }).notNull(),
    questions: jsonb('questions').notNull(),
    numQuestions: integer('num_questions').notNull(),
    opensAt: timestamp('opens_at', { withTimezone: true }),
    dueAt: timestamp('due_at', { withTimezone: true }),
    resultRelease: varchar('result_release', { length: 20 }).default('immediate').notNull(),
    resultsReleasedAt: timestamp('results_released_at', { withTimezone: true }),
    status: varchar('status', { length: 20 }).default('active').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    index('idx_assignments_created_by').on(table.createdBy, table.createdAt),
    index('idx_assignments_scope').on(table.stream, table.semester, table.section, table.subject),
    check('assignments_result_release_check', sql`${table.resultRelease} IN ('immediate', 'after_close', 'manual')`),
  ]
);

/**
 * 16. Notifications — in-app alerts (assignment published, ingestion
 * finished/failed) shown in the bell menus.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => studentUsers.id, { onDelete: 'cascade' })
      .notNull(),
    type: varchar('type', { length: 30 }).notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    body: text('body'),
    link: varchar('link', { length: 255 }),
    read: boolean('read').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [index('idx_notifications_user').on(table.userId, table.createdAt)]
);

export const assignmentSubmissions = pgTable(
  'assignment_submissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    assignmentId: uuid('assignment_id')
      .references(() => assignments.id, { onDelete: 'cascade' })
      .notNull(),
    userId: uuid('user_id')
      .references(() => studentUsers.id, { onDelete: 'cascade' })
      .notNull(),
    answers: jsonb('answers').notNull(),
    score: integer('score').notNull(),
    percentage: integer('percentage').notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow(),
  },
  (table) => [
    unique('assignment_submissions_unique_attempt').on(table.assignmentId, table.userId),
    index('idx_assignment_submissions_assignment').on(table.assignmentId),
  ]
);
