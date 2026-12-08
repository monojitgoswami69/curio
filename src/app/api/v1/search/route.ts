import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { getQueryEmbedding, getEmbeddingColumn } from '@/lib/server/embeddingRouter';
import { executeHybridRetrieval, ExtraScopeBuilder } from '@/lib/server/hybridRetrieval';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';
import { checkRateLimit } from '@/lib/server/rateLimit';

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    if (!checkRateLimit(`search:${user.uid}`, 60, 5 * 60 * 1000).allowed) {
      return NextResponse.json(
        { detail: 'Too many searches in a short period. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }

    const body = await req.json();
    const {
      query: queryText,
      subject: reqSubject,
      stream: reqStream,
      semester: reqSem,
      section: reqSection,
      file_name: reqFileName,
      document_id: reqDocId,
      chapter_id: reqChapterId,
      top_k = 10,
    } = body;

    if (!queryText || typeof queryText !== 'string') {
      return NextResponse.json({ detail: 'Query is required' }, { status: 400 });
    }
    if (queryText.length > 8000) {
      return NextResponse.json({ detail: 'Query is too long (max 8000 characters).' }, { status: 400 });
    }
    if (reqChapterId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reqChapterId)) {
      return NextResponse.json({ detail: 'Invalid chapter selection.' }, { status: 400 });
    }

    const topK = Math.min(Math.max(Number(top_k) || 10, 1), 50);

    const embCol = getEmbeddingColumn();
    const [queryEmbedding, studentRes] = await Promise.all([
      getQueryEmbedding(queryText),
      query('SELECT stream, sem, section FROM student_users WHERE id = $1;', [user.uid]).catch(
        () => ({ rowCount: 0, rows: [] })
      ),
    ]);

    // Students are pinned to their enrollment profile — request-supplied
    // stream/semester/section are ignored so scope cannot be self-overridden.
    let studentStream: string | undefined;
    let studentSem: string | undefined;
    let studentSection: string | undefined;
    let extraScopeBuilder: ExtraScopeBuilder | undefined;
    if (user.role === 'student') {
      if (!studentRes.rowCount) {
        return NextResponse.json({ detail: 'Student profile not found' }, { status: 404 });
      }
      const profile = studentRes.rows[0] as any;
      studentStream = profile.stream;
      studentSem = profile.sem;
      studentSection = profile.section;
    } else if (user.scope === 'dashboard' && user.role !== 'admin') {
      // Hod/faculty retrieval is constrained to their assignments, mirroring
      // the listing routes — request filters can only narrow within it.
      studentStream = reqStream;
      studentSem = reqSem;
      studentSection = reqSection;
      const scope = await resolveScope(user);
      extraScopeBuilder = (nextIdx: number) =>
        dashboardScopeClause(
          { stream: 'c.stream', semester: 'c.semester', section: 'c.section', subject: 'c.subject' },
          scope,
          nextIdx
        );
    } else {
      studentStream = reqStream;
      studentSem = reqSem;
      studentSection = reqSection;
    }

    const retrievalResult = await executeHybridRetrieval({
      queryText,
      queryVector: queryEmbedding,
      scope: {
        stream: studentStream && studentStream !== 'All' ? studentStream : undefined,
        semester: studentSem && studentSem !== 'All' ? studentSem : undefined,
        section: studentSection && studentSection !== 'All' ? studentSection : undefined,
        subject: reqSubject && reqSubject !== 'All Subjects' ? reqSubject : undefined,
        fileName: reqFileName || undefined,
        documentId: reqDocId || undefined,
        chapterId: reqChapterId || undefined,
      },
      vectorLimit: 25,
      keywordLimit: 15,
      topK,
      embeddingCol: embCol,
      extraScope: extraScopeBuilder,
    });

    const searchResults = retrievalResult.chunks.map((c) => ({
      ...c,
      score: c.similarity,
    }));

    return NextResponse.json({
      results: searchResults,
      query: queryText,
      total_found: searchResults.length,
      retrieval_mode: 'hybrid_rrf',
      metrics: retrievalResult.metrics,
    });
  } catch (err: any) {
    console.error('Search endpoint error:', err);
    return NextResponse.json({ detail: err.message || 'Search error' }, { status: 500 });
  }
}
