import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';

export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    let stream = searchParams.get('stream');
    let semester = searchParams.get('semester') || searchParams.get('sem');
    let section = searchParams.get('section');
    const subject = searchParams.get('subject');

    // Students: ALWAYS pinned to their enrolled stream/semester/section —
    // query params cannot override the profile (no cross-class snooping).
    if (user.scope === 'student' || user.role === 'student') {
      // Fail closed: a student token whose profile row is gone (deleted or
      // reseeded account) must not fall back to an unscoped listing.
      const profileRes = await query(
        'SELECT stream, sem, section FROM student_users WHERE id = $1;',
        [user.uid]
      ).catch(() => ({ rows: [], rowCount: 0 }));
      if (!profileRes.rowCount) {
        return NextResponse.json({ detail: 'Student profile not found' }, { status: 403 });
      }
      const profile = profileRes.rows[0] as any;
      stream = profile.stream;
      semester = profile.sem;
      section = profile.section;
    }

    // Dashboard role scoping: admin=all; hod/faculty scoped by their
    // assignments (multi-stream + faculty assignments) via dashboardScopeClause.
    // Column refs MUST be qualified (d.) so the EXISTS subquery doesn't resolve
    // them to faculty_assignments columns.
    const dsc = (user.scope === 'dashboard' && user.role !== 'admin' && user.role !== 'student')
      ? await (async () => {
          const scope = await resolveScope(user);
          return dashboardScopeClause(
            { stream: 'd.stream', semester: 'd.semester', section: 'd.section', subject: 'd.subject' },
            scope,
            1
          );
        })()
      : { sql: '', params: [] as any[], nextIdx: 1 };

    // Pagination params (clamped) — callers get page/pageSize/hasMore/total
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get('pageSize') || '50', 10) || 50));

    // Build the shared WHERE once for both the count and the page query.
    // dsc params occupy the first placeholders; filters continue at dsc.nextIdx.
    let where = '';
    const params: any[] = [...dsc.params];
    let pIdx = dsc.nextIdx;

    // Students only ever see materials that finished indexing (or General-
    // scoped ones); dashboard users also need processing/failed rows for the
    // Knowledge-Base status UI.
    if (user.scope === 'student' || user.role === 'student') {
      where += ` AND d.status = 'ready'`;
    }

    if (stream && stream !== 'All') {
      where += ` AND (LOWER(d.stream) = LOWER($${pIdx}) OR d.stream = 'General' OR d.stream IS NULL)`;
      params.push(stream);
      pIdx++;
    }
    if (semester && semester !== 'All') {
      where += ` AND (d.semester = $${pIdx} OR d.semester = 'General' OR d.semester IS NULL)`;
      params.push(semester);
      pIdx++;
    }
    if (section && section !== 'All') {
      where += ` AND (LOWER(d.section) = LOWER($${pIdx}) OR d.section = 'General' OR d.section IS NULL)`;
      params.push(section);
      pIdx++;
    }
    if (subject && subject !== 'All Subjects') {
      where += ` AND (LOWER(d.subject) = LOWER($${pIdx}) OR d.subject = 'General' OR d.subject IS NULL)`;
      params.push(subject);
      pIdx++;
    }

    where += dsc.sql;

    const countRes = await query(`SELECT COUNT(*)::int AS total FROM documents d WHERE 1=1${where};`, params);
    const total = countRes.rows[0]?.total || 0;

    const offset = (page - 1) * pageSize;
    const sql = `
      SELECT id as document_id, id, title, file_name, mime_type, file_size_bytes as file_size,
             storage_provider, file_key, preview_url, stream, semester, section, subject, module,
             uploaded_by, uploader_email, total_chunks, status, processing_progress, processing_stage, error_message, created_at
      FROM documents d
      WHERE 1=1${where}
      ORDER BY d.created_at DESC
      LIMIT $${pIdx} OFFSET $${pIdx + 1};
    `;

    const res = await query(sql, [...params, pageSize, offset]);

    return NextResponse.json({
      documents: res.rows.map((d) => ({
        document_id: d.document_id,
        id: d.id,
        title: d.title,
        file_name: d.file_name,
        mime_type: d.mime_type,
        file_size: parseInt(d.file_size || '0', 10),
        file_size_bytes: parseInt(d.file_size || '0', 10),
        stream: d.stream,
        semester: d.semester,
        section: d.section,
        subject: d.subject,
        module: d.module,
        total_chunks: d.total_chunks,
        chunks_count: d.total_chunks,
        status: d.status || 'ready',
        processing_progress: d.processing_progress || 0,
        processing_stage: d.processing_stage,
        error_message: d.error_message || null,
        created_at: d.created_at ? new Date(d.created_at).toISOString() : new Date().toISOString(),
        uploaded_by: d.uploader_email || d.uploaded_by,
      })),
      total,
      page,
      pageSize,
      hasMore: offset + res.rows.length < total,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
