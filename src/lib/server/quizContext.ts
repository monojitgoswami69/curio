export const QUIZ_SOURCE_CHUNK_LIMIT = 500;
export const QUIZ_CONTEXT_PART_MAX_CHARS = 80_000;

export interface QuizChunkRow {
  id?: string | null;
  document_id?: string | null;
  chapter_id?: string | null;
  chapter_title?: string | null;
  chapter_index?: number | null;
  chunk_index?: number | null;
  total_chunks?: number | null;
  page_start?: number | null;
  page_end?: number | null;
  paragraph_id?: string | null;
  char_start?: number | null;
  char_end?: number | null;
  chunk_type?: string | null;
  raw_content?: string | null;
  title?: string | null;
  file_name?: string | null;
  embedding_local?: string | number[] | null;
}

export interface QuizContextPart {
  id: string;
  label: string;
  contextText: string;
  chunkIds: string[];
  charCount: number;
}

export interface GeneratedQuizQuestion {
  id?: number;
  question?: string;
  source_chunk_ids?: string[];
  source_batch_id?: string;
}

export interface QuizContextSelection {
  chunks: QuizChunkRow[];
  contextParts: QuizContextPart[];
  windowCount: number;
}

export function resolveQuizScope(subject: unknown, allSubjects: boolean): { allSubjects: boolean; displaySubject: string } {
  const normalizedSubject = typeof subject === 'string' && subject.trim() ? subject.trim() : 'General';
  const includeAllSubjects = allSubjects || normalizedSubject === 'All Subjects';
  return {
    allSubjects: includeAllSubjects,
    displaySubject: includeAllSubjects ? 'Comprehensive Assessment' : normalizedSubject,
  };
}

interface ContextWindow {
  groupKey: string;
  groupLabel: string;
  rows: QuizChunkRow[];
  vector: number[];
  quality: number;
  startIndex: number;
  endIndex: number;
}

function numeric(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseVector(value: QuizChunkRow['embedding_local']): number[] {
  if (Array.isArray(value)) return value.map((item) => numeric(item)).filter(Number.isFinite);
  if (typeof value !== 'string') return [];
  const trimmed = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (!trimmed) return [];
  const vector = trimmed.split(',').map((item) => Number(item.trim()));
  return vector.every(Number.isFinite) ? vector : [];
}

function normalizedVector(rows: QuizChunkRow[]): number[] {
  const vectors = rows.map((row) => parseVector(row.embedding_local)).filter((v) => v.length > 0);
  if (!vectors.length) return [];
  const dimension = vectors[0].length;
  if (vectors.some((vector) => vector.length !== dimension)) return [];
  const mean = Array.from({ length: dimension }, (_, index) =>
    vectors.reduce((sum, vector) => sum + vector[index], 0) / vectors.length
  );
  const norm = Math.sqrt(mean.reduce((sum, value) => sum + value * value, 0));
  return norm > 0 ? mean.map((value) => value / norm) : [];
}

function cosine(left: number[], right: number[]): number | null {
  if (!left.length || left.length !== right.length) return null;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i++) {
    dot += left[i] * right[i];
    leftNorm += left[i] * left[i];
    rightNorm += right[i] * right[i];
  }
  if (!leftNorm || !rightNorm) return null;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

function lexicalSimilarity(left: string, right: string): number {
  const words = (text: string) => new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) || []));
  const a = words(left);
  const b = words(right);
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const word of a) if (b.has(word)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

function questionability(text: string): number {
  const lower = text.toLowerCase();
  const conceptSignals = [
    /\b(definition|defined as|refers to|is called|means that)\b/g,
    /\b(because|therefore|thus|consequently|results? in|causes?)\b/g,
    /\b(for example|example|such as|illustrates?)\b/g,
    /\b(whereas|unlike|in contrast|compared with|difference between)\b/g,
    /\b(equation|formula|theorem|principle|law)\b/g,
  ];
  const signals = conceptSignals.reduce((sum, pattern) => sum + (lower.match(pattern)?.length || 0), 0);
  const sentences = (text.match(/[.!?](?:\s|$)/g) || []).length;
  const boilerplate = /\b(table of contents|bibliography|references|index|all rights reserved|copyright \d{4})\b/i.test(text);
  const readableRatio = (text.match(/[a-z0-9]/gi) || []).length / Math.max(1, text.length);
  return Math.max(0, Math.min(1,
    0.35 + Math.min(0.25, text.length / 3600) + Math.min(0.24, signals * 0.06) +
    Math.min(0.12, sentences * 0.015) + Math.min(0.08, readableRatio * 0.08) -
    (boilerplate ? 0.45 : 0) - (text.length < 180 ? 0.25 : 0)
  ));
}

function sameSequence(left: QuizChunkRow, right: QuizChunkRow): boolean {
  return String(left.document_id || '') === String(right.document_id || '') &&
    String(left.chapter_id || '') === String(right.chapter_id || '') &&
    numeric(right.chunk_index, -1) === numeric(left.chunk_index, -2) + 1;
}

function nonQuizChapter(row: QuizChunkRow): boolean {
  const label = `${row.chapter_id || ''} ${row.chapter_title || ''}`.toLowerCase();
  return /\b(front\s*matter|preface|table\s+of\s+contents|bibliography|references|index)\b/.test(label);
}

function groupRows(rows: QuizChunkRow[]): Array<{ key: string; label: string; rows: QuizChunkRow[] }> {
  const sorted = rows
    .filter((row) => String(row.raw_content || '').trim())
    .slice()
    .sort((a, b) =>
      String(a.document_id || '').localeCompare(String(b.document_id || '')) ||
      String(a.chapter_id || '').localeCompare(String(b.chapter_id || '')) ||
      numeric(a.chunk_index) - numeric(b.chunk_index)
    );
  const hasSubstantiveChapters = sorted.some((row) => !nonQuizChapter(row));
  const quizRows = hasSubstantiveChapters ? sorted.filter((row) => !nonQuizChapter(row)) : sorted;

  const groups = new Map<string, { key: string; label: string; rows: QuizChunkRow[] }>();
  for (const row of quizRows) {
    const docId = String(row.document_id || row.file_name || 'document');
    const chapterKey = String(row.chapter_id || 'unassigned');
    const key = `${docId}\u0000${chapterKey}`;
    let group = groups.get(key);
    if (!group) {
      const documentLabel = row.title || row.file_name || docId;
      const chapterLabel = row.chapter_title || (row.chapter_index != null ? `Chapter ${row.chapter_index + 1}` : 'Unassigned chapter');
      group = { key, label: `${documentLabel} · ${chapterLabel}`, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}

function makeWindows(group: { key: string; label: string; rows: QuizChunkRow[] }): ContextWindow[] {
  const windows: ContextWindow[] = [];
  let cursor = 0;
  while (cursor < group.rows.length) {
    const bundle = [group.rows[cursor]];
    while (bundle.length < 3 && cursor + bundle.length < group.rows.length) {
      const previous = bundle[bundle.length - 1];
      const next = group.rows[cursor + bundle.length];
      if (!sameSequence(previous, next)) break;
      bundle.push(next);
    }
    const text = bundle.map((row) => row.raw_content || '').join('\n');
    windows.push({
      groupKey: group.key,
      groupLabel: group.label,
      rows: bundle,
      vector: normalizedVector(bundle),
      quality: questionability(text),
      startIndex: numeric(bundle[0].chunk_index),
      endIndex: numeric(bundle[bundle.length - 1].chunk_index),
    });
    cursor += bundle.length;
  }
  return windows;
}

function allocateSlots(groups: Array<{ key: string; windows: ContextWindow[]; rowCount: number }>, slots: number): Map<string, number> {
  const quotas = new Map(groups.map((group) => [group.key, 0]));
  let remaining = Math.max(0, Math.floor(slots));
  let active = groups.filter((group) => group.windows.length > 0);

  if (remaining >= active.length) {
    for (const group of active) quotas.set(group.key, 1);
    remaining -= active.length;
  }

  while (remaining > 0 && active.length) {
    active = active.filter((group) => (quotas.get(group.key) || 0) < group.windows.length);
    if (!active.length) break;
    const totalWeight = active.reduce((sum, group) => sum + Math.sqrt(group.rowCount), 0);
    const shares = active.map((group) => {
      const exact = remaining * Math.sqrt(group.rowCount) / totalWeight;
      return { group, amount: Math.min(group.windows.length - (quotas.get(group.key) || 0), Math.floor(exact)), fraction: exact % 1 };
    });
    let assigned = 0;
    for (const share of shares) {
      if (share.amount > 0) {
        quotas.set(share.group.key, (quotas.get(share.group.key) || 0) + share.amount);
        assigned += share.amount;
      }
    }
    remaining -= assigned;
    if (remaining <= 0) break;
    const byFraction = shares.slice().sort((a, b) => b.fraction - a.fraction || a.group.key.localeCompare(b.group.key));
    let fractionalAssigned = 0;
    for (const share of byFraction) {
      if (remaining <= 0) break;
      if ((quotas.get(share.group.key) || 0) >= share.group.windows.length) continue;
      quotas.set(share.group.key, (quotas.get(share.group.key) || 0) + 1);
      remaining--;
      fractionalAssigned++;
    }
    if (assigned === 0 && fractionalAssigned === 0) break;
  }
  return quotas;
}

function chooseWindows(windows: ContextWindow[], count: number): ContextWindow[] {
  const remaining = new Set(windows);
  const chosen: ContextWindow[] = [];
  const allIndices = windows.flatMap((window) => [window.startIndex, window.endIndex]);
  const span = Math.max(1, Math.max(...allIndices) - Math.min(...allIndices));

  while (chosen.length < count && remaining.size) {
    let best: ContextWindow | undefined;
    let bestScore = -Infinity;
    for (const candidate of remaining) {
      let maxSimilarity = 0;
      let minDistance = 1;
      for (const previous of chosen) {
        const semantic = cosine(candidate.vector, previous.vector);
        const similarity = semantic ?? lexicalSimilarity(
          candidate.rows.map((row) => row.raw_content || '').join(' '),
          previous.rows.map((row) => row.raw_content || '').join(' ')
        );
        maxSimilarity = Math.max(maxSimilarity, similarity);
        const distance = Math.abs((candidate.startIndex + candidate.endIndex) / 2 - (previous.startIndex + previous.endIndex) / 2) / span;
        minDistance = Math.min(minDistance, distance);
      }
      const novelty = chosen.length ? Math.max(0, 1 - maxSimilarity) : 0.5;
      const spatialCoverage = chosen.length ? minDistance : 0.5;
      const score = candidate.quality * 0.55 + novelty * 0.30 + spatialCoverage * 0.15;
      if (score > bestScore || (score === bestScore && candidate.startIndex < (best?.startIndex ?? Infinity))) {
        best = candidate;
        bestScore = score;
      }
    }
    if (!best) break;
    chosen.push(best);
    remaining.delete(best);
  }
  return chosen;
}

function renderWindow(window: ContextWindow, index: number): string {
  const pages = window.rows.flatMap((row) => [row.page_start, row.page_end]).filter((page): page is number => Number.isFinite(page));
  const pageLabel = pages.length ? `pages ${Math.min(...pages)}-${Math.max(...pages)}` : 'page unknown';
  const chunks = window.rows.map((row) =>
    `[[chunk:${row.id || `${row.document_id || 'doc'}:${row.chunk_index ?? 'x'}`} page:${row.page_start ?? 'unknown'}]]\n${row.raw_content || ''}`
  ).join('\n\n');
  return `=== CONTEXT WINDOW ${index + 1} | ${window.groupLabel} | ${pageLabel} ===\n${chunks}`;
}

export function selectQuizContext(
  inputRows: QuizChunkRow[],
  options: { maxChunks?: number; partMaxChars?: number } = {}
): QuizContextSelection {
  const maxChunks = Math.max(1, Math.min(QUIZ_SOURCE_CHUNK_LIMIT, Math.floor(options.maxChunks ?? QUIZ_SOURCE_CHUNK_LIMIT)));
  const partMaxChars = Math.max(1_000, Math.floor(options.partMaxChars ?? QUIZ_CONTEXT_PART_MAX_CHARS));
  const grouped = groupRows(inputRows);
  const groups = grouped.map((group) => ({ ...group, windows: makeWindows(group), rowCount: group.rows.length }));
  const totalWindowCount = groups.reduce((sum, group) => sum + group.windows.length, 0);
  const targetWindowCount = Math.min(totalWindowCount, Math.floor(maxChunks / 3));
  const quotas = allocateSlots(groups, targetWindowCount);
  let selected = groups.flatMap((group) => chooseWindows(group.windows, quotas.get(group.key) || 0));
  let selectedCount = selected.reduce((sum, window) => sum + window.rows.length, 0);

  // Add complete one- or two-chunk boundary windows if they fit the remaining cap.
  if (selectedCount < maxChunks) {
    const selectedSet = new Set(selected);
    const remainder = groups.flatMap((group) => group.windows)
      .filter((window) => !selectedSet.has(window) && window.rows.length <= maxChunks - selectedCount)
      .sort((a, b) => b.quality - a.quality || a.groupKey.localeCompare(b.groupKey) || a.startIndex - b.startIndex);
    for (const window of remainder) {
      if (selectedCount + window.rows.length > maxChunks) continue;
      selected.push(window);
      selectedCount += window.rows.length;
      if (selectedCount >= maxChunks) break;
    }
  }

  // A final adjacent pair can fill a two-chunk remainder without breaking a
  // context window or exceeding the user's 500-chunk cap.
  if (maxChunks - selectedCount >= 2) {
    const selectedSet = new Set(selected);
    const pairs = groups.flatMap((group) => group.windows
      .filter((window) => !selectedSet.has(window) && window.rows.length >= 3)
      .flatMap((window) => [window.rows.slice(0, 2), window.rows.slice(1, 3)]
        .map((rows) => ({
          ...window,
          rows,
          vector: normalizedVector(rows),
          quality: questionability(rows.map((row) => row.raw_content || '').join('\n')),
          startIndex: numeric(rows[0].chunk_index),
          endIndex: numeric(rows[rows.length - 1].chunk_index),
        }))));
    const bestPair = pairs.sort((a, b) => b.quality - a.quality || a.groupKey.localeCompare(b.groupKey) || a.startIndex - b.startIndex)[0];
    if (bestPair) {
      selected.push(bestPair);
      selectedCount += 2;
    }
  }

  selected.sort((a, b) => a.groupKey.localeCompare(b.groupKey) || a.startIndex - b.startIndex);
  const chunks = selected.flatMap((window) => window.rows);
  const contextParts: QuizContextPart[] = [];
  let partWindows: ContextWindow[] = [];
  let partText = '';
  let partChunkIds: string[] = [];
  const flush = () => {
    if (!partWindows.length) return;
    contextParts.push({
      id: `quiz-context-part-${contextParts.length + 1}`,
      label: [...new Set(partWindows.map((window) => window.groupLabel))].join('; '),
      contextText: partText,
      chunkIds: [...new Set(partChunkIds)],
      charCount: partText.length,
    });
    partWindows = [];
    partText = '';
    partChunkIds = [];
  };

  for (const window of selected) {
    const rendered = renderWindow(window, partWindows.length + 1);
    const addition = `${partText ? '\n\n' : ''}${rendered}`;
    if (partText && partText.length + addition.length > partMaxChars) flush();
    const nextRendered = renderWindow(window, partWindows.length + 1);
    partText += `${partText ? '\n\n' : ''}${nextRendered}`;
    partWindows.push(window);
    partChunkIds.push(...window.rows.map((row) => String(row.id || `${row.document_id || 'doc'}:${row.chunk_index ?? 'x'}`)));
  }
  flush();

  return { chunks, contextParts, windowCount: selected.length };
}

export function deduplicateQuizQuestions<T extends { question?: string }>(questions: T[]): T[] {
  const selected: T[] = [];
  const tokenSets: Set<string>[] = [];
  for (const question of questions) {
    const text = String(question.question || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!text) continue;
    const tokens = new Set(text.split(/\s+/).filter((token) => token.length > 2));
    const duplicate = tokenSets.some((existing) => {
      let overlap = 0;
      for (const token of tokens) if (existing.has(token)) overlap++;
      return overlap / Math.max(1, tokens.size + existing.size - overlap) >= 0.78;
    });
    if (duplicate) continue;
    selected.push(question);
    tokenSets.push(tokens);
  }
  return selected;
}

export function quizSourceChunkBudget(requestedQuestions: number): number {
  const count = Math.min(20, Math.max(3, Math.floor(requestedQuestions)));
  if (count <= 5) return 60;
  if (count <= 10) return 100;
  return 150;
}

export async function generateQuizInSingleCall(
  selection: QuizContextSelection,
  requestedQuestions: number,
  generate: (contextText: string, count: number) => Promise<GeneratedQuizQuestion[]>
): Promise<GeneratedQuizQuestion[]> {
  if (!selection.contextParts.length) return [];
  const requested = Math.min(20, Math.max(3, Math.floor(requestedQuestions)));
  const candidateCount = requested + Math.max(2, Math.ceil(requested * 0.25));
  const contextText = selection.contextParts.map((part) => part.contextText).join('\n\n');
  const allowedChunkIds = new Set(selection.chunks.map((row) => String(row.id || `${row.document_id || 'doc'}:${row.chunk_index ?? 'x'}`)));
  const candidates = await generate(contextText, candidateCount);
  const groundedCandidates = candidates.map((question) => {
    const modelRefs = (question.source_chunk_ids || []).filter((id) => allowedChunkIds.has(id));
    return {
      ...question,
      source_batch_id: 'quiz-context',
      source_chunk_ids: modelRefs.length ? modelRefs : [...allowedChunkIds],
    };
  });
  const selected = deduplicateQuizQuestions(groundedCandidates).slice(0, requested);
  if (selected.length < requested) {
    throw new Error(`Only ${selected.length} distinct questions could be grounded in the selected material; requested ${requested}.`);
  }
  return selected.map((question, index) => ({ ...question, id: index + 1 }));
}
