import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { dashboardScopeClause, resolveScope } from '@/lib/server/analyticsScope';
import { FILTER_CACHE_TTL_MS, getCachedFilters, setCachedFilters } from '@/lib/server/filterCache';

export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    // The catalog (streams/subjects/files) is institution-sensitive — no
    // anonymous access.
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }
    const dashboardScope = user.scope === 'dashboard' && user.role !== 'admin'
      ? await resolveScope(user)
      : null;
    const cacheable = user.role === 'admin';
    const cacheKey = `${user.uid}:${user.role}:${user.scope}`;

    const now = Date.now();
    const cached = cacheable ? getCachedFilters(cacheKey, now) : null;
    if (cached) {
      return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } });
    }

    // 1. Fetch base curriculum rows
    const [streamRes, semRes, subjRes, sectionRes, curricRes, curricSectionRes] = await Promise.all([
      query("SELECT DISTINCT stream FROM documents WHERE stream IS NOT NULL AND stream != '';"),
      query("SELECT DISTINCT semester FROM documents WHERE semester IS NOT NULL AND semester != '';"),
      query("SELECT DISTINCT subject FROM documents WHERE subject IS NOT NULL AND subject != '';"),
      query(
        "SELECT DISTINCT section FROM documents WHERE section IS NOT NULL AND section != '' UNION SELECT DISTINCT section FROM student_users WHERE section IS NOT NULL AND section != '';"
      ),
      query('SELECT stream, semester, subjects, sections FROM curriculum ORDER BY stream ASC, semester ASC;'),
      query(`
        SELECT DISTINCT CASE 
          WHEN jsonb_typeof(x) = 'string' THEN x #>> '{}' 
          ELSE COALESCE(x->>'name', x->>'section') 
        END as section 
        FROM curriculum, jsonb_array_elements(sections) x 
        WHERE sections IS NOT NULL AND sections != '[]'::jsonb AND sections != 'null'::jsonb;
      `).catch(() => ({ rows: [] })),
    ]);

    // Build curriculum map strictly from DB (both subjects and sections per stream/semester)
    const curriculumMap: Record<string, Record<string, string[]>> = {};
    const streamSections: Record<string, string[]> = {};
    const curriculumSections: Record<string, Record<string, string[]>> = {};

    curricRes.rows.forEach((row) => {
      const s = row.stream.toLowerCase();
      const sem = row.semester;
      const subs = Array.isArray(row.subjects)
        ? row.subjects.flatMap((sub: any) => {
            if (typeof sub === 'string') return [sub];
            if (sub && typeof sub === 'object') {
              if (sub.name || sub.title) return [sub.name || sub.title];
              return Object.values(sub).flat().filter((x) => typeof x === 'string');
            }
            return [];
          })
        : [];

      const secs = Array.isArray(row.sections)
        ? row.sections.map((sec: any) => {
            if (typeof sec === 'string') return sec;
            if (sec && typeof sec === 'object') return sec.name || sec.section || '';
            return '';
          }).filter(Boolean)
        : [];

      if (!curriculumMap[s]) curriculumMap[s] = {};
      curriculumMap[s][sem] = subs;

      if (!curriculumSections[s]) curriculumSections[s] = {};
      curriculumSections[s][sem] = secs;

      if (!streamSections[s]) streamSections[s] = [];
      secs.forEach((sec: string) => {
        if (!streamSections[s].includes(sec)) streamSections[s].push(sec);
      });
    });

    // Fallback to departments_curriculum.json if DB is empty
    if (Object.keys(curriculumMap).length === 0) {
      try {
        const { getDefaultCurriculumEntries } = await import('@/lib/server/defaultCurriculum');
        const defaultEntries = getDefaultCurriculumEntries();
        for (const e of defaultEntries) {
          const s = e.stream.toLowerCase();
          if (!curriculumMap[s]) curriculumMap[s] = {};
          curriculumMap[s][e.semester] = e.subjects;

          if (!curriculumSections[s]) curriculumSections[s] = {};
          curriculumSections[s][e.semester] = e.sections;

          if (!streamSections[s]) streamSections[s] = [];
          e.sections.forEach((sec) => {
            if (!streamSections[s].includes(sec)) streamSections[s].push(sec);
          });
        }
      } catch (err) {
        console.warn('Could not load default curriculum fallback:', err);
      }
    }

    let responseData: any;

    // STUDENT SCOPING: A student can ONLY see subjects and configuration for their enrolled stream and semester!
    if (user && (user.scope === 'student' || user.role === 'student')) {
      let studentStream = 'cse';
      let studentSem = '1';
      let studentSection = '';

      try {
        const profileRes = await query(
          'SELECT stream, sem, section FROM student_users WHERE id = $1;',
          [user.uid]
        );
        if (profileRes.rowCount && profileRes.rowCount > 0) {
          const p = profileRes.rows[0] as any;
          studentStream = p.stream || 'cse';
          studentSem = String(p.sem || '1');
          studentSection = p.section || '';
        }
      } catch {}

      const sStream = studentStream.toLowerCase();
      const sSem = studentSem;
      const cleanSem = sSem.replace(/^(?:sem|semester)\s*/i, '');

      // Scoped files: ONLY documents for this student's stream, semester, and section
      let filesSql = `SELECT id, file_name, title, subject, module, stream, semester, section FROM documents WHERE status = 'ready'`;
      const filesParams: any[] = [sStream, sSem, cleanSem];
      filesSql += ` AND (LOWER(stream) = LOWER($1) OR stream = 'General' OR stream IS NULL)`;
      filesSql += ` AND (semester = $2 OR semester = $3 OR semester = 'General' OR semester IS NULL)`;
      if (studentSection) {
        filesSql += ` AND (LOWER(section) = LOWER($4) OR section = 'General' OR section IS NULL)`;
        filesParams.push(studentSection);
      }
      filesSql += ` ORDER BY created_at DESC LIMIT 200;`;
      const filesRes = await query(filesSql, filesParams);
      const files = filesRes.rows.map((f) => ({
        document_id: f.id,
        file_name: f.file_name,
        title: f.title,
        subject: f.subject,
        module: f.module,
        stream: f.stream,
        semester: f.semester,
        section: f.section,
      }));

      // Scoped subjects: ONLY from student's curriculum + their available documents
      const streamCurric = curriculumMap[sStream] || {};
      const curricSubjects: string[] =
        streamCurric[sSem] || streamCurric[cleanSem] || streamCurric[`sem ${cleanSem}`] || [];

      const docSubjects = Array.from(new Set(files.map((f) => f.subject).filter(Boolean)));
      const scopedSubjects = Array.from(new Set([...curricSubjects, ...docSubjects])).sort();

      const allowedSecs =
        curriculumSections[sStream]?.[cleanSem] ||
        curriculumSections[sStream]?.[sSem] ||
        streamSections[sStream] ||
        (studentSection ? [studentSection] : []);

      responseData = {
        streams: [sStream.toUpperCase()],
        semesters: [cleanSem],
        sections: allowedSecs.map((s: string) => s.toUpperCase()),
        streamSections: { [sStream]: allowedSecs },
        curriculumSections: { [sStream]: { [cleanSem]: allowedSecs } },
        subjects: scopedSubjects.length > 0 ? scopedSubjects : curricSubjects,
        files,
        curriculum: {
          [sStream]: {
            [cleanSem]: scopedSubjects.length > 0 ? scopedSubjects : curricSubjects,
          },
        },
      };
    } else {
      // Unscoped (Admin / HOD / Faculty — authenticated dashboard users only)
      const streams = Array.from(
        new Set([
          ...Object.keys(curriculumMap),
          ...streamRes.rows.map((r) => r.stream.toLowerCase()),
        ])
      ).sort();

      const semesters = Array.from(
        new Set([
          ...Object.values(curriculumMap).flatMap((m) => Object.keys(m)),
          ...semRes.rows.map((r) => r.semester),
        ])
      ).sort((a, b) => parseInt(a) - parseInt(b));

      const allSubjects = Array.from(
        new Set([
          ...subjRes.rows.map((r) => r.subject),
          ...Object.values(curriculumMap).flatMap((m) => Object.values(m).flat()),
        ])
      ).sort();

      const sections = Array.from(
        new Set([
          ...sectionRes.rows.map((r) => r.section).filter(Boolean),
          ...curricSectionRes.rows.map((r) => r.section).filter(Boolean),
        ])
      ).sort();

      let filesSql = `SELECT d.id, d.file_name, d.title, d.subject, d.module, d.stream, d.semester, d.section FROM documents d WHERE d.status = 'ready'`;
      let fileParams: any[] = [];
      if (dashboardScope) {
        const scoped = dashboardScopeClause(
          { stream: 'd.stream', semester: 'd.semester', section: 'd.section', subject: 'd.subject' },
          dashboardScope,
          1
        );
        filesSql += scoped.sql;
        fileParams = scoped.params;
      }
      filesSql += ` ORDER BY d.created_at DESC LIMIT 200;`;
      const filesRes = await query(filesSql, fileParams);
      const files = filesRes.rows.map((f) => ({
        document_id: f.id,
        file_name: f.file_name,
        title: f.title,
        subject: f.subject,
        module: f.module,
        stream: f.stream,
        semester: f.semester,
        section: f.section,
      }));

      if (dashboardScope) {
        // Build the dashboard catalog from explicit grants. Faculty see only
        // assigned stream/semester/section/subject combinations; HOD and
        // legacy stream grants retain stream-wide catalogs.
        const scopedCurriculum: Record<string, Record<string, string[]>> = {};
        const scopedCurriculumSections: Record<string, Record<string, string[]>> = {};
        const scopedStreamSections: Record<string, string[]> = {};
        const scopedStreams = new Set<string>();
        const scopedSemesters = new Set<string>();
        const scopedSubjects = new Set<string>();
        const scopedSections = new Set<string>();

        for (const stream of new Set([
          ...dashboardScope.hodStreams,
          ...dashboardScope.assignments.map((assignment) => assignment.stream),
        ])) {
          const key = stream.toLowerCase();
          const streamWide = dashboardScope.hodStreams.some((hodStream) => hodStream.toLowerCase() === key);
          const assignments = dashboardScope.assignments.filter((assignment) => assignment.stream.toLowerCase() === key);
          const semesterKeys = streamWide
            ? Object.keys(curriculumMap[key] || {})
            : [...new Set(assignments.map((assignment) => assignment.semester))];

          scopedStreams.add(key);
          scopedCurriculum[key] = {};
          scopedCurriculumSections[key] = {};
          scopedStreamSections[key] = [];

          for (const semester of semesterKeys) {
            const semesterAssignments = assignments.filter((assignment) => assignment.semester === semester);
            const assignedSubjects = new Set(semesterAssignments.map((assignment) => assignment.subject.toLowerCase()));
            const assignedSections = new Set(semesterAssignments.map((assignment) => assignment.section.toLowerCase()));
            const curriculumSubjects = curriculumMap[key]?.[semester] || [];
            const curriculumSemSections = curriculumSections[key]?.[semester] || [];
            const permittedSubjects = streamWide
              ? curriculumSubjects
              : [...new Set([
                  ...curriculumSubjects.filter((subject) => assignedSubjects.has(subject.toLowerCase())),
                  ...semesterAssignments.map((assignment) => assignment.subject),
                ])];
            const permittedSections = streamWide
              ? curriculumSemSections
              : [...new Set([
                  ...curriculumSemSections.filter((section) => assignedSections.has(section.toLowerCase())),
                  ...semesterAssignments.map((assignment) => assignment.section),
                ])];

            scopedSemesters.add(semester);
            permittedSubjects.forEach((subject) => scopedSubjects.add(subject));
            permittedSections.forEach((section) => {
              scopedSections.add(section);
              if (!scopedStreamSections[key].some((existing) => existing.toLowerCase() === section.toLowerCase())) {
                scopedStreamSections[key].push(section);
              }
            });
            scopedCurriculum[key][semester] = permittedSubjects;
            scopedCurriculumSections[key][semester] = permittedSections;
          }
        }

        for (const file of files) {
          if (file.stream) scopedStreams.add(String(file.stream).toLowerCase());
          if (file.semester) scopedSemesters.add(String(file.semester));
          if (file.subject) scopedSubjects.add(String(file.subject));
          if (file.section) scopedSections.add(String(file.section));
        }

        responseData = {
          streams: [...scopedStreams].sort(),
          semesters: [...scopedSemesters].sort((a, b) => parseInt(a) - parseInt(b)),
          sections: [...scopedSections].sort(),
          streamSections: scopedStreamSections,
          curriculumSections: scopedCurriculumSections,
          subjects: [...scopedSubjects].sort(),
          files,
          curriculum: scopedCurriculum,
        };
      } else {
        responseData = { streams, semesters, sections, streamSections, curriculumSections, subjects: allSubjects, files, curriculum: curriculumMap };
      }
    }

    if (cacheable) setCachedFilters(cacheKey, responseData, now + FILTER_CACHE_TTL_MS);

    return NextResponse.json(responseData, { headers: { 'X-Cache': 'MISS' } });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
