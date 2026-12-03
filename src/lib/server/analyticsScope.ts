/**
 * Role-based analytics scoping — multi-assignment model.
 *
 * A dashboard user's data access is the UNION of:
 *  - their HOD stream grants (full access to every semester/section/subject
 *    in those streams), from `hod_streams`; AND
 *  - their faculty teaching assignments (specific stream/semester/section/
 *    subject combos) from `faculty_assignments`.
 *
 *  - admin   : no filter (everything)
 *  - hod     : hod_streams (multi) + faculty_assignments (they may also teach)
 *  - faculty : faculty_assignments only
 *
 * The JWT carries no stream — scope is resolved from the assignment tables at
 * request time, so it cannot be tampered with. `document_id` filters are still
 * AND-ed with scope in every retrieval route (no bypass).
 */
import { TokenPayload } from './auth';
import { query } from './db';

export interface FacultyAssignment {
  stream: string;
  semester: string;
  section: string;
  subject: string;
}

export interface ResolvedScope {
  mode: 'all' | 'assigned';
  uid: string;
  hodStreams: string[];
  assignments: FacultyAssignment[];
}

export async function resolveScope(user: TokenPayload): Promise<ResolvedScope> {
  if (user.role === 'admin') {
    return { mode: 'all', uid: user.uid, hodStreams: [], assignments: [] };
  }
  const [hodRes, faRes] = await Promise.all([
    query<{ stream: string }>('SELECT stream FROM hod_streams WHERE user_id = $1;', [user.uid]),
    query<{ stream: string; semester: string; section: string; subject: string }>(
      'SELECT stream, semester, section, subject FROM faculty_assignments WHERE user_id = $1;',
      [user.uid]
    ),
  ]);
  const hodStreams = (hodRes.rows || []).map((r) => r.stream).filter(Boolean);
  const assignments = (faRes.rows || []) as FacultyAssignment[];
  // If a user has no assignments at all, fall back to their legacy single
  // stream column (defensive — shouldn't happen after backfill).
  if (hodStreams.length === 0 && assignments.length === 0) {
    try {
      const p = await query<{ stream: string }>(
        'SELECT stream FROM dashboard_users WHERE id = $1;',
        [user.uid]
      );
      const s = p.rows[0]?.stream;
      if (s) return { mode: 'assigned', uid: user.uid, hodStreams: [s], assignments: [] };
    } catch {}
  }
  return { mode: 'assigned', uid: user.uid, hodStreams, assignments };
}

/**
 * The set of streams a dashboard user may upload into (for ingest validation).
 */
export async function getAllowedStreams(user: TokenPayload): Promise<string[]> {
  if (user.role === 'admin') return []; // admin = all
  const scope = await resolveScope(user);
  const set = new Set<string>(scope.hodStreams);
  scope.assignments.forEach((a) => set.add(a.stream));
  return [...set];
}

/**
 * SQL fragment that scopes an aggregation by the user's assignments.
 *
 * `cols` are the qualified column expressions for the surrounding table
 * (e.g. { stream:'q.stream', semester:'q.semester', section:'q.section', subject:'q.subject' }).
 * If `subject` is omitted (e.g. student_users has no subject), the subject
 * condition is dropped from the EXISTS.
 *
 * Returns { sql, params } where `sql` is an AND-able clause (empty for admin).
 * Params: [hodStreams text[], uid]. Per-dimension General wildcards keep
 * General-scoped materials visible.
 */
export function dashboardScopeClause(
  cols: { stream: string; semester: string; section: string; subject?: string },
  scope: ResolvedScope,
  startIdx: number
): { sql: string; params: any[]; nextIdx: number } {
  if (scope.mode === 'all') return { sql: '', params: [], nextIdx: startIdx };

  const streams = scope.hodStreams.length ? scope.hodStreams : ['__none__'];
  const s = cols.stream;
  const se = cols.semester;
  const sec = cols.section;
  const subj = cols.subject;

  const subjectCond = subj
    ? ` AND (LOWER(${subj}) = LOWER(fa.subject) OR ${subj} = 'General' OR ${subj} IS NULL)`
    : '';

  const sql =
    ` AND (` +
    `${s} = ANY($${startIdx}::text[]) OR ${s} = 'General' OR ${s} IS NULL` +
    ` OR EXISTS (` +
    `SELECT 1 FROM faculty_assignments fa WHERE fa.user_id = $${startIdx + 1}` +
    ` AND (${s} = fa.stream OR ${s} = 'General' OR ${s} IS NULL)` +
    ` AND (${se} = fa.semester OR ${se} = 'General' OR ${se} IS NULL)` +
    ` AND (${sec} = fa.section OR ${sec} = 'General' OR ${sec} IS NULL)` +
    subjectCond +
    `)` +
    `)`;
  return { sql, params: [streams, scope.uid], nextIdx: startIdx + 2 };
}

/**
 * Read access to a single document for dashboard users: admins see all;
 * HODs see their streams (+ General/unscoped); faculty see documents whose
 * scope matches an assignment, or that they uploaded themselves.
 * Students are scope-checked separately by each route against their profile.
 */
export async function canAccessDocument(
  user: TokenPayload,
  documentId: string
): Promise<boolean> {
  if (user.role === 'admin') return true;
  const scope = await resolveScope(user);
  const streams = scope.hodStreams.length ? scope.hodStreams : ['__none__'];
  const res = await query(
    `SELECT 1 FROM documents d
     WHERE d.id = $1 AND (
       d.stream = ANY($2::text[]) OR d.stream = 'General' OR d.stream IS NULL
       OR d.uploaded_by = $3::uuid
       OR EXISTS (
         SELECT 1 FROM faculty_assignments fa WHERE fa.user_id = $3
           AND (d.stream = fa.stream OR d.stream = 'General' OR d.stream IS NULL)
           AND (d.semester = fa.semester OR d.semester = 'General' OR d.semester IS NULL)
           AND (d.section = fa.section OR d.section = 'General' OR d.section IS NULL)
           AND (LOWER(d.subject) = LOWER(fa.subject) OR d.subject = 'General' OR d.subject IS NULL)
       )
     )
     LIMIT 1;`,
    [documentId, streams, scope.uid]
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Manage (PATCH/DELETE) access: admins, the uploader, and HODs of the
 * document's stream.
 */
export async function canManageDocument(
  user: TokenPayload,
  doc: { uploaded_by: string | null; stream: string | null }
): Promise<boolean> {
  if (user.role === 'admin') return true;
  if (doc.uploaded_by && doc.uploaded_by === user.uid) return true;
  if (user.role === 'hod') {
    const scope = await resolveScope(user);
    if (doc.stream && scope.hodStreams.some((s) => s.toLowerCase() === doc.stream!.toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Validate that a dashboard user may publish material into the given
 * (stream, semester, section, subject) combination. Admins pass freely.
 * HODs may upload anywhere in their streams; faculty only into their
 * assignments. Returns { ok: false, detail } with a user-facing message.
 */
export async function validateUploadTarget(
  user: TokenPayload,
  target: { stream?: string | null; semester?: string | null; section?: string | null; subject?: string | null }
): Promise<{ ok: boolean; detail?: string }> {
  if (user.role === 'admin') return { ok: true };
  const scope = await resolveScope(user);
  if (scope.mode === 'all') return { ok: true };

  const stream = target.stream;
  if (!stream || stream === 'General') {
    return { ok: false, detail: 'Please choose a specific stream you teach (General is admin-only).' };
  }
  const allowedStreams = new Set(
    [...scope.hodStreams, ...scope.assignments.map((a) => a.stream)].map((s) => s.toLowerCase())
  );
  if (!allowedStreams.has(stream.toLowerCase())) {
    return { ok: false, detail: `You are not assigned to the "${stream}" stream.` };
  }
  const isHod = scope.hodStreams.map((s) => s.toLowerCase()).includes(stream.toLowerCase());

  if (target.semester && target.semester !== 'General' && !isHod) {
    const allowed = new Set(
      scope.assignments.filter((a) => a.stream.toLowerCase() === stream.toLowerCase()).map((a) => a.semester)
    );
    if (allowed.size > 0 && !allowed.has(target.semester)) {
      return { ok: false, detail: `You are not assigned to semester ${target.semester} in stream ${stream}.` };
    }
  }
  if (target.section && target.section !== 'General' && !isHod) {
    const allowed = new Set(
      scope.assignments
        .filter((a) => a.stream.toLowerCase() === stream.toLowerCase() && (!target.semester || target.semester === 'General' || a.semester === target.semester))
        .map((a) => a.section.toLowerCase())
    );
    if (allowed.size > 0 && !allowed.has(target.section.toLowerCase())) {
      return { ok: false, detail: `You are not assigned to section "${target.section}" in ${stream} sem ${target.semester}.` };
    }
  }
  if (target.subject && target.subject !== 'General' && !isHod) {
    const allowed = new Set(
      scope.assignments
        .filter((a) =>
          a.stream.toLowerCase() === stream.toLowerCase() &&
          (!target.semester || target.semester === 'General' || a.semester === target.semester) &&
          (!target.section || target.section === 'General' || a.section.toLowerCase() === target.section.toLowerCase())
        )
        .map((a) => a.subject.toLowerCase())
    );
    if (allowed.size > 0 && !allowed.has(target.subject.toLowerCase())) {
      return { ok: false, detail: `You are not assigned to teach "${target.subject}" for this class.` };
    }
  }
  return { ok: true };
}

