import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  deduplicateQuizQuestions,
  generateQuizInSingleCall,
  quizSourceChunkBudget,
  resolveQuizScope,
  selectQuizContext,
} from '../src/lib/server/quizContext';

function syntheticRows(chapters = 10, chunksPerChapter = 100) {
  return Array.from({ length: chapters }, (_, chapter) =>
    Array.from({ length: chunksPerChapter }, (_, chunk) => ({
      id: `doc-${chapter}-chunk-${chunk}`,
      document_id: `doc-${chapter}`,
      chapter_id: `chapter-${chapter}`,
      chapter_index: chapter,
      chapter_title: `Chapter ${chapter + 1}`,
      chunk_index: chunk,
      total_chunks: chunksPerChapter,
      page_start: Math.floor(chunk / 4) + 1,
      page_end: Math.floor(chunk / 4) + 1,
      title: `Textbook ${chapter + 1}`,
      file_name: `book-${chapter + 1}.pdf`,
      raw_content: `Concept ${chapter}-${Math.floor(chunk / 8)} is defined as a useful principle. Because it causes a measurable result, this worked example explains the mechanism and compares its effects. ${'Course explanation sentence. '.repeat(7)}`,
      embedding_local: chapter % 2 === 0 ? '[1,0,0]' : '[0,1,0]',
    }))
  ).flat();
}

describe('quiz context selection', () => {
  test('keeps comprehensive display labels separate from subject filtering', () => {
    assert.deepEqual(resolveQuizScope('Comprehensive Assessment', true), {
      allSubjects: true,
      displaySubject: 'Comprehensive Assessment',
    });
    assert.deepEqual(resolveQuizScope('All Subjects', false), {
      allSubjects: true,
      displaySubject: 'Comprehensive Assessment',
    });
    assert.deepEqual(resolveQuizScope('Physics', false), {
      allSubjects: false,
      displaySubject: 'Physics',
    });
  });

  test('selects a capped, balanced, non-overlapping context from a large course', () => {
    const selection = selectQuizContext(syntheticRows());
    assert.equal(selection.chunks.length, 500);
    assert.equal(new Set(selection.chunks.map((chunk) => chunk.id)).size, 500);
    assert.equal(new Set(selection.chunks.map((chunk) => chunk.chapter_id)).size, 10);
    assert.ok(Math.max(...selection.chunks.map((chunk) => Number(chunk.chunk_index))) > 80);
    assert.ok(selection.contextParts.length > 1);
    assert.ok(selection.chunks.every((chunk) => chunk.embedding_local !== undefined));
  });

  test('keeps three-chunk windows intact and respects document/chapter edges', () => {
    const rows = syntheticRows(2, 12);
    const selection = selectQuizContext(rows, { maxChunks: 18, partMaxChars: 1_000 });
    assert.equal(selection.chunks.length, 18);
    for (const part of selection.contextParts) {
      const ids = part.chunkIds;
      for (let i = 0; i < ids.length; i += 3) {
        const window = ids.slice(i, i + 3);
        assert.ok(window.length === 3 || window.length === 2);
        const chapterIds = new Set(window.map((id) => rows.find((row) => row.id === id)?.chapter_id));
        assert.equal(chapterIds.size, 1);
      }
    }
  });

  test('uses a question-count-based source budget', () => {
    assert.equal(quizSourceChunkBudget(5), 60);
    assert.equal(quizSourceChunkBudget(10), 100);
    assert.equal(quizSourceChunkBudget(20), 150);
    assert.equal(quizSourceChunkBudget(3), 60);
  });

  test('makes exactly one generation call and deduplicates its surplus candidates', async () => {
    const selection = selectQuizContext(syntheticRows(2, 20), { maxChunks: 50 });
    let calls = 0;
    let suppliedCount = 0;
    const questions = await generateQuizInSingleCall(selection, 5, async (context, count) => {
      calls++;
      suppliedCount = count;
      assert.ok(context.length > 0);
      return Array.from({ length: count }, (_, index) => ({
        question: `What does concept${index} explain about mechanism${index} in scenario${index}?`,
        source_chunk_ids: [String(selection.chunks[0].id)],
      }));
    });
    assert.equal(calls, 1);
    assert.equal(suppliedCount, 7);
    assert.equal(questions.length, 5);
  });

  test('deduplicates repeated question text', () => {
    const unique = deduplicateQuizQuestions([
      { question: 'Why does a membrane regulate transport across the cell?' },
      { question: 'Why does a membrane regulate transport across the cell?' },
      { question: 'How does osmosis move water across a membrane?' },
    ]);
    assert.equal(unique.length, 2);
  });
});
