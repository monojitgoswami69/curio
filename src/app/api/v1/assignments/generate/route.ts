import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { validateUploadTarget } from '@/lib/server/analyticsScope';
import { executeHybridRetrieval } from '@/lib/server/hybridRetrieval';
import { generateQuizStructured, ProviderEgressDisabledError } from '@/lib/server/llm';
import { checkRateLimit } from '@/lib/server/rateLimit';

/**
 * AI-generate a question set for a faculty-authored assignment. Faculty-facing:
 * returns questions WITH correct_option/explanation for review before publish.
 * Scope is validated exactly like an upload.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Permission denied' }, { status: 403 });
    }

    if (!checkRateLimit(`assign-gen:${user.uid}`, 15, 60 * 60 * 1000).allowed) {
      return NextResponse.json({ detail: 'Too many generations. Please wait.' }, { status: 429 });
    }

    const body = await req.json();
    const { subject, stream, semester, section, document_id, file_name, num_questions = 10 } = body;

    if (!subject || !stream || !semester || !section) {
      return NextResponse.json(
        { detail: 'subject, stream, semester, and section are required' },
        { status: 400 }
      );
    }

    const verdict = await validateUploadTarget(user, { stream, semester, section, subject });
    if (!verdict.ok) {
      return NextResponse.json({ detail: verdict.detail }, { status: 403 });
    }

    // Pull material chunks scoped to the assignment's target + faculty scope
    let sql = `SELECT raw_content, title, file_name, page_start FROM document_chunks WHERE 1=1`;
    const params: any[] = [];
    let pIdx = 1;
    sql += ` AND (LOWER(stream) = LOWER($${pIdx}) OR stream = 'General' OR stream IS NULL)`;
    params.push(stream);
    pIdx++;
    sql += ` AND (semester = $${pIdx} OR semester = 'General' OR semester IS NULL)`;
    params.push(semester);
    pIdx++;
    sql += ` AND (LOWER(section) = LOWER($${pIdx}) OR section = 'General' OR section IS NULL)`;
    params.push(section);
    pIdx++;
    sql += ` AND (LOWER(subject) = LOWER($${pIdx}) OR subject = 'General' OR subject IS NULL)`;
    params.push(subject);
    pIdx++;
    if (document_id) {
      sql += ` AND document_id = $${pIdx}`;
      params.push(document_id);
      pIdx++;
    }
    if (file_name) {
      sql += ` AND LOWER(file_name) = LOWER($${pIdx})`;
      params.push(file_name);
      pIdx++;
    }
    sql += ` ORDER BY chunk_index ASC LIMIT 40;`;

    const res = await query(sql, params);
    if (!res.rowCount || res.rowCount === 0) {
      return NextResponse.json(
        {
          detail: `No material indexed for ${stream}/sem ${semester}/section ${section} in "${subject}". Upload material for this class first.`,
        },
        { status: 400 }
      );
    }

    const contextText = res.rows
      .map((r: any, i: number) => `--- Section ${i + 1} (page ${r.page_start || 1}) ---\n${r.raw_content}`)
      .join('\n\n');

    const num = Math.min(Math.max(Number(num_questions) || 10, 3), 30);
    const questions = await generateQuizStructured({ subject, contextText, numQuestions: num });

    return NextResponse.json({ questions, num_questions: questions.length });
  } catch (err: any) {
    console.error('Assignment generate error:', err);
    return NextResponse.json({ detail: err.message || 'Failed to generate questions' }, { status: err instanceof ProviderEgressDisabledError ? err.statusCode : 500 });
  }
}
