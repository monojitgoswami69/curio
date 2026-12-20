/* Integration checks — run by scripts/run-integration.sh against a throwaway
 * stack (fresh Postgres on :5432 + dev server on :3007). Covers the core
 * regression set: auth, scoping, quiz lifecycle + mastery, gaps, assignment
 * lifecycle incl. due dates, notifications, chat pagination, token revocation. */
import pg from 'pg';

const BASE = process.env.INTEGRATION_BASE || 'http://127.0.0.1:3007/api/v1';
let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`✅ PASS — ${name}${detail ? ` (${detail})` : ''}`); }
  else { failed++; console.log(`❌ FAIL — ${name}${detail ? ` (${detail})` : ''}`); }
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
async function call(path, { method = 'GET', cookie, body, raw } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  if (raw) return { status: res.status, text: await res.text(), headers: res.headers, setCookie };
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data, setCookie };
}
const cookieOf = (res) => res.setCookie.find((s) => s.startsWith('siksha_'))?.split(';')[0] || null;
const VEC = '[' + '0.1,'.repeat(383) + '0.1]';

try {
  const admin = await call('/admin/login', { method: 'POST', body: { email: 'admin@curio.test', password: 'integration-admin-123' } });
  const adminCookie = cookieOf(admin);
  check('admin login', admin.status === 200 && adminCookie);
  check('no token in login body', !('token' in (admin.data || {})));

  await call('/students', { method: 'POST', cookie: adminCookie, body: { email: 'int@test.local', name: 'Int Student', roll: 'I1', stream: 'cse', sem: '1', section: 'cse1', password: 'int-student-123' } });
  const sLogin = await call('/student/login', { method: 'POST', body: { email: 'int@test.local', password: 'int-student-123' } });
  const studentCookie = cookieOf(sLogin);
  check('student login', sLogin.status === 200 && studentCookie);
  const studentId = (await pool.query("SELECT id FROM student_users WHERE email='int@test.local'")).rows[0].id;
  const tv0 = (await pool.query('SELECT token_version FROM student_users WHERE id = $1', [studentId])).rows[0].token_version;

  const fac = await call('/admin/users', { method: 'POST', cookie: adminCookie, body: { email: 'facint@test.local', password: 'int-fac-12345', displayName: 'Fac Int', role: 'faculty', facultyAssignments: [{ stream: 'cse', semester: '1', section: 'cse1', subject: 'AI' }] } });
  const facCookie = cookieOf(await call('/admin/login', { method: 'POST', body: { email: 'facint@test.local', password: 'int-fac-12345' } }));
  check('faculty created + login', fac.status === 201 && facCookie);

  // fixture: doc + chunks + quiz
  const doc = (await pool.query(
    `INSERT INTO documents (title, file_name, storage_provider, stream, semester, section, subject, uploaded_by, uploader_email, status)
     VALUES ('Int Doc', 'int.pdf', 'local', 'cse', '1', 'cse1', 'AI', $1, 'admin@curio.test', 'ready') RETURNING id`,
    [admin.data.uid]
  )).rows[0].id;
  const chunk = (await pool.query(
    `INSERT INTO document_chunks (document_id, chunk_index, total_chunks, raw_content, page_start, file_name, stream, semester, section, subject, embedding_local)
     VALUES ($1, 0, 1, 'A perceptron is the simplest neural unit.', 3, 'int.pdf', 'cse', '1', 'cse1', 'AI', $2) RETURNING id`,
    [doc, VEC]
  )).rows[0].id;

  const foreignDoc = (await pool.query(
    `INSERT INTO documents (title, file_name, storage_provider, stream, semester, section, subject, uploaded_by, uploader_email, status)
     VALUES ('Foreign Scope Doc', 'foreign.pdf', 'local', 'ece', '1', 'ece1', 'Physics', $1, 'admin@curio.test', 'ready') RETURNING id`,
    [admin.data.uid]
  )).rows[0].id;
  const facultyFilters = await call('/filters', { cookie: facCookie });
  check(
    'faculty filter catalog excludes unassigned course data',
    facultyFilters.status === 200 &&
      facultyFilters.data.files.some((f) => String(f.document_id) === String(doc)) &&
      !facultyFilters.data.files.some((f) => String(f.document_id) === String(foreignDoc)) &&
      !facultyFilters.data.streams.some((s) => String(s).toLowerCase() === 'ece') &&
      !facultyFilters.data.subjects.some((s) => String(s).toLowerCase() === 'physics')
  );

  // quiz lifecycle
  const questions = [
    { id: 1, question: 'Q1?', options: [{ label: 'A', text: 'x' }, { label: 'B', text: 'y' }, { label: 'C', text: 'z' }, { label: 'D', text: 'w' }], correct_option: 'A', explanation: '' },
    { id: 2, question: 'Q2?', options: [{ label: 'A', text: 'x' }, { label: 'B', text: 'y' }, { label: 'C', text: 'z' }, { label: 'D', text: 'w' }], correct_option: 'B', explanation: '' },
  ];
  await pool.query(`INSERT INTO quizzes (id, user_id, subject, num_questions, questions, status) VALUES ('quiz_int', $1, 'AI', 2, $2, 'available')`, [studentId, JSON.stringify(questions)]);
  const g1 = await call('/quiz/quiz_int', { cookie: studentCookie });
  check('quiz GET strips answers', !('correct_option' in (g1.data.questions?.[0] || {})));
  const sub = await call('/quiz/submit', { method: 'POST', cookie: studentCookie, body: { quiz_id: 'quiz_int', answers: { 1: 'A' }, time_taken: 10 } });
  check('quiz graded (1/2)', sub.status === 200 && sub.data.score === 1, JSON.stringify(sub.data).slice(0, 60));
  const sub2 = await call('/quiz/submit', { method: 'POST', cookie: studentCookie, body: { quiz_id: 'quiz_int', answers: { 1: 'A' } } });
  check('double submit 409', sub2.status === 409);
  const m = await call('/mastery', { cookie: studentCookie });
  check('mastery updated', (m.data.subjects || []).some((s) => s.subject === 'AI' && s.attempts === 1));

  // gaps
  await pool.query(`INSERT INTO query_logs (user_id, query_text, subject, gap_reason) VALUES ($1, 'unanswered thing', 'AI', 'no_results')`, [studentId]);
  const gaps = await call('/analytics/gaps?min_count=1', { cookie: facCookie });
  check('gap radar works for faculty', gaps.status === 200 && gaps.data.gaps.length >= 1);

  // assignment lifecycle incl. due date
  const created = await call('/assignments', { method: 'POST', cookie: facCookie, body: { title: 'Int Assignment', subject: 'AI', stream: 'cse', semester: '1', section: 'cse1', questions, due_at: '2020-01-01T00:00:00Z' } });
  check('assignment created', created.status === 201);
  const late = await call(`/assignments/${created.data.assignment_id}/submit`, { method: 'POST', cookie: studentCookie, body: { answers: { 1: 'A', 2: 'B' } } });
  check('late submission rejected', late.status === 409 && late.data.detail === 'This assessment is closed.', late.data.detail);
  const reopened = await call(`/assignments/${created.data.assignment_id}`, { method: 'PATCH', cookie: facCookie, body: { due_at: null } });
  check('faculty reopened (cleared due date)', reopened.status === 200);
  const ontime = await call(`/assignments/${created.data.assignment_id}/submit`, { method: 'POST', cookie: studentCookie, body: { answers: { 1: 'A', 2: 'B' } } });
  check('submission graded after reopen', ontime.status === 200 && ontime.data.score === 2);
  const again = await call(`/assignments/${created.data.assignment_id}/submit`, { method: 'POST', cookie: studentCookie, body: { answers: {} } });
  check('one attempt enforced', again.status === 409);
  const closed = await call(`/assignments/${created.data.assignment_id}`, { method: 'PATCH', cookie: facCookie, body: { status: 'closed' } });
  check('assignment closed', closed.status === 200 && closed.data.assignment.status === 'closed');
  const closedSubmit = await call(`/assignments/${created.data.assignment_id}/submit`, { method: 'POST', cookie: studentCookie, body: { answers: {} } });
  check('closed assignment rejects submissions', closedSubmit.status === 409);
  const deleted = await call(`/assignments/${created.data.assignment_id}`, { method: 'DELETE', cookie: facCookie });
  check('assignment deleted', deleted.status === 200);
  const studentNotifications = await call('/notifications', { cookie: studentCookie });
  check('notifications API works', studentNotifications.status === 200 && Array.isArray(studentNotifications.data.notifications));

  // chat pagination
  await pool.query(`INSERT INTO chat_sessions (id, user_id, title) VALUES ('chat_int', $1, 'Paged')`, [studentId]);
  for (let i = 1; i <= 14; i++) {
    await pool.query(`INSERT INTO chat_messages (session_id, role, content, created_at) VALUES ('chat_int', 'user', $1, NOW() - ($2 || ' mins')::interval)`, [`msg ${i}`, String(20 - i)]);
  }
  const page1 = await call('/sessions/chat_int/messages?limit=10', { cookie: studentCookie });
  const page1Messages = page1.data?.messages || [];
  check('pagination: latest page', page1.status === 200 && page1Messages.length === 10 && page1.data?.has_more === true, `HTTP ${page1.status}; n=${page1Messages.length}; detail=${page1.data?.detail || 'none'}`);
  check('pagination: ascending page 1', page1Messages[0]?.content === 'msg 5' && page1Messages[9]?.content === 'msg 14');
  const page2 = page1.data?.oldest_created_at
    ? await call(`/sessions/chat_int/messages?limit=10&before=${encodeURIComponent(page1.data.oldest_created_at)}`, { cookie: studentCookie })
    : { status: 0, data: null };
  const page2Messages = page2.data?.messages || [];
  check('pagination: older page', page2.status === 200 && page2Messages.length === 4 && page2Messages[0]?.content === 'msg 1', `HTTP ${page2.status}; n=${page2Messages.length}; detail=${page2.data?.detail || 'none'}`);

  // token revocation: logout invalidates the cookie
  await call('/auth/logout', { method: 'POST', cookie: studentCookie });
  const afterLogout = await call('/sessions/chat_int/messages', { cookie: studentCookie });
  check('token revoked after logout', afterLogout.status === 401, `got ${afterLogout.status}`);

  const fails = failed;
  console.log(`\n===== ${passed}/${passed + failed} integration checks passed =====`);
  process.exitCode = fails ? 1 : 0;
} finally {
  await pool.end();
}
