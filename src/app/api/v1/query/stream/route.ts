import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { getQueryEmbedding, getEmbeddingColumn } from '@/lib/server/embeddingRouter';
import { streamSocraticChat } from '@/lib/server/llm';
import { logStudentQuery } from '@/lib/server/audit';
import { executeHybridRetrieval, ExtraScopeBuilder } from '@/lib/server/hybridRetrieval';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';
import { checkRateLimit } from '@/lib/server/rateLimit';

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    // Cost guard: each chat turn spends an embedding + rerank + Gemini call.
    if (!checkRateLimit(`chat-daily:${user.uid}`, 300, 24 * 60 * 60 * 1000).allowed) {
      return NextResponse.json(
        { detail: 'Daily question budget reached. Please come back tomorrow.' },
        { status: 429, headers: { 'Retry-After': '3600' } }
      );
    }
    if (!checkRateLimit(`chat:${user.uid}`, 30, 5 * 60 * 1000).allowed) {
      return NextResponse.json(
        { detail: 'Too many questions in a short period. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }

    const body = await req.json();
    const {
      message,
      session_id,
      stream: reqStream,
      semester: reqSem,
      section: reqSection,
      document_id: reqDocId,
      file_name: reqFileName,
      subject: reqSubject,
      module: reqModule,
      history = [],
      top_k = 10,
    } = body;

    if (!message || typeof message !== 'string') {
      return NextResponse.json({ detail: 'Message string is required' }, { status: 400 });
    }
    if (message.length > 8000) {
      return NextResponse.json({ detail: 'Message is too long (max 8000 characters).' }, { status: 400 });
    }

    // Session ownership: never write into a session the caller doesn't own.
    if (session_id) {
      const owned = await query(
        'SELECT id FROM chat_sessions WHERE id = $1 AND user_id = $2 LIMIT 1;',
        [session_id, user.uid]
      );
      if (!owned.rowCount) {
        return NextResponse.json({ detail: 'Chat session not found' }, { status: 404 });
      }
    }

    // Role-based scope enforcement: students are pinned to their profile.
    // Client-supplied stream/semester/section are IGNORED for students so the
    // enrollment record is the single source of scope truth.
    let studentStream: string | undefined;
    let studentSem: string | undefined;
    let studentSection: string | null | undefined;
    let extraScopeBuilder: ExtraScopeBuilder | undefined;

    if (user.role === 'student') {
      const studentRes = await query(
        `SELECT stream, sem, section FROM student_users WHERE id = $1 LIMIT 1;`,
        [user.uid]
      );
      if (studentRes.rows.length === 0) {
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
      // Admins may pass explicit scope filters.
      studentStream = reqStream;
      studentSem = reqSem;
      studentSection = reqSection;
    }

    const queryEmbedding = await getQueryEmbedding(message);
    const embCol = getEmbeddingColumn();
    // Clamp client-supplied top_k — it drives LLM context size (token cost).
    const safeTopK = Math.min(Math.max(Number(top_k) || 10, 1), 20);

    // Execute full Hybrid RAG Retrieval Pipeline (Top 25 Vector + Top 15 Keyword -> RRF -> Rerank -> Top 10)
    const retrievalResult = await executeHybridRetrieval({
      queryText: message,
      queryVector: queryEmbedding,
      scope: {
        stream: studentStream && studentStream !== 'All' ? studentStream : undefined,
        semester: studentSem && studentSem !== 'All' ? studentSem : undefined,
        section:
          user.role === 'student'
            ? studentSection && studentSection !== 'All' ? studentSection : null
            : studentSection && studentSection !== 'All' ? studentSection : undefined,
        subject: reqSubject && reqSubject !== 'All Subjects' ? reqSubject : undefined,
        module: reqModule || undefined,
        fileName: reqFileName || undefined,
        documentId: reqDocId || undefined,
      },
      vectorLimit: 25,
      keywordLimit: 15,
      topK: safeTopK,
      embeddingCol: embCol,
      extraScope: extraScopeBuilder,
    });

    const searchResults = retrievalResult.chunks;

    // Sources payload: ordinal n maps to context block order below
    const sources = searchResults.map((chunk, i) => ({
      n: i + 1,
      chunk_id: chunk.id,
      document_id: chunk.document_id,
      title: chunk.title || chunk.file_name,
      file_name: chunk.file_name,
      page: chunk.page_start || undefined,
      paragraph_id: chunk.paragraph_id || undefined,
      subject: chunk.subject || 'General',
      stream: chunk.stream || 'General',
      semester: chunk.semester || 'General',
      section: chunk.section || 'General',
      chunk_type: chunk.chunk_type || 'text',
      similarity: parseFloat((chunk.similarity || 0).toFixed(3)),
      rerank_score: chunk.rerank_score != null ? parseFloat(chunk.rerank_score.toFixed(4)) : undefined,
    }));

    // Numbered context blocks so the LLM can cite [[#n]] ordinals
    const contextParts: string[] = [];
    searchResults.forEach((chunk, i) => {
      const loc = [
        `file: "${chunk.file_name}"`,
        `page: ${chunk.page_start || 1}`,
        chunk.paragraph_id ? `paragraph: ${chunk.paragraph_id}` : null,
        `docId: "${chunk.document_id}"`,
        `subject: "${chunk.subject || 'General'}"`,
      ]
        .filter(Boolean)
        .join(', ');
      contextParts.push(
        `--- [#${i + 1}] (${loc}) ---\n${chunk.raw_content}`
      );
    });
    const contextBlock = contextParts.join('\n\n');

    // Save user chat message asynchronously
    if (session_id) {
      query(
        `INSERT INTO chat_messages (session_id, role, content) VALUES ($1, 'user', $2);`,
        [session_id, message]
      )
        .then(() =>
          query('UPDATE chat_sessions SET updated_at = NOW() WHERE id = $1;', [session_id])
        )
        .catch((e) => console.error('Failed to save user chat message:', e.message));
    }

    const topChunk = searchResults[0];

    // Optimization 3: Reranker score gating to prevent hallucinations on out-of-scope questions
    const isOutOfScope = topChunk?.rerank_score != null && topChunk.rerank_score < -3.0;
    // Content Gap Radar: record WHY the tutor had no grounded answer so
    // faculty can see exactly what material is missing.
    const gapReason =
      searchResults.length === 0 ? 'no_results' : isOutOfScope ? 'low_rerank' : null;
    const finalContextBlock = isOutOfScope
      ? `[NOTICE TO ASSISTANT: The student's question appears outside the course curriculum. The top retrieved chunk had a very low relevance score (${topChunk.rerank_score}). Politely inform the student that this topic is not covered in their syllabus or enrolled course materials, and guide them back to their subjects, rather than guessing or fabricating an answer.]\n\n${contextBlock}`
      : contextBlock;

    // Log the query (one row) and capture its id so we can link every cited chunk below.
    // Missing scope dimensions are stored as NULL (not 'General') so failed
    // retrievals don't pollute per-stream/per-subject analytics.
    const queryLogId = await logStudentQuery({
      userId: user.uid,
      queryText: message,
      subject: topChunk?.subject || reqSubject || undefined,
      stream: topChunk?.stream || studentStream || undefined,
      semester: topChunk?.semester || studentSem || undefined,
      section: topChunk?.section || studentSection || undefined,
      topChunkId: topChunk?.id,
      gapReason: gapReason || undefined,
    }).catch(() => null);

    // Check if this is the first message of the session (title is 'New Chat' or no messages yet)
    let isFirstMessage = !history || history.length === 0;
    if (session_id) {
      try {
        const sessRes = await query(
          'SELECT title, (SELECT COUNT(*)::int FROM chat_messages WHERE session_id = s.id) as msg_count FROM chat_sessions s WHERE s.id = $1;',
          [session_id]
        );
        if (sessRes.rowCount && sessRes.rowCount > 0) {
          const row = sessRes.rows[0];
          if (row.title === 'New Chat' || row.msg_count <= 1) {
            isFirstMessage = true;
          }
        }
      } catch (e: any) {
        console.error('Session check error:', e?.message);
      }
    }

    // Stream Socratic chat response
    const stream = await streamSocraticChat({
      userMessage: message,
      contextBlock: finalContextBlock,
      conversationHistory: history,
      isFirstMessage,
    });

    const reader = stream.getReader();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let accumulatedResponse = '';
    // Capture the sources map for post-stream citation counting (ordinal n -> source).
    const sourcesByN = new Map<number, any>();
    sources.forEach((s: any) => sourcesByN.set(s.n, s));

    const customStream = new ReadableStream({
      async start(controller) {

        try {
          let sseBuffer = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            // Buffer partial SSE lines across network chunk boundaries so a
            // `data: {...}` event split mid-JSON is never dropped or mangled.
            sseBuffer += decoder.decode(value, { stream: true });
            const lines = sseBuffer.split('\n');
            sseBuffer = lines.pop() || '';

            for (const line of lines) {
              if (line.startsWith('data: ')) {
                const dataStr = line.slice(6).trim();
                if (dataStr === '[DONE]') {
                  // Do not forward [DONE] yet; session_name and metadata follow after this stream
                  continue;
                } else {
                  try {
                    const parsed = JSON.parse(dataStr);
                    if (parsed.text) {
                      accumulatedResponse += parsed.text;
                    }
                  } catch {}
                  controller.enqueue(encoder.encode(`${line}\n`));
                }
              }
            }
          }
          // Flush any trailing buffered line
          if (sseBuffer.startsWith('data: ')) {
            controller.enqueue(encoder.encode(`${sseBuffer}\n`));
          }

          // ---- Extract strictly the exact cited source(s) used in the answer ----
          const citedOrdinals = new Set<number>();
          const reDouble = /\[\[#?(\d+)\]\]/g;
          let m: RegExpExecArray | null;
          while ((m = reDouble.exec(accumulatedResponse)) !== null) {
            citedOrdinals.add(parseInt(m[1], 10));
          }
          const reSingle = /(?:^|[\s(])\[#?(\d+)\]/g;
          while ((m = reSingle.exec(accumulatedResponse)) !== null) {
            citedOrdinals.add(parseInt(m[1], 10));
          }
          const reHash = /(?:^|[\s(])#(\d+)(?=[.,;:\s)]|$)/g;
          while ((m = reHash.exec(accumulatedResponse)) !== null) {
            citedOrdinals.add(parseInt(m[1], 10));
          }

          const matchedSources: any[] = [];
          for (const n of citedOrdinals) {
            const s = sourcesByN.get(n);
            if (s && s.chunk_id) {
              matchedSources.push(s);
            }
          }

          // Fallback: if no explicit citations were emitted, strictly take only the top 1 retrieved chunk that answered it
          const finalExactSources =
            matchedSources.length > 0
              ? matchedSources
              : sources.length > 0
              ? [sources[0]]
              : [];

          // Deduplicate by document_id and page
          const seenKeys = new Set<string>();
          const deduplicatedSources: any[] = [];
          for (const s of finalExactSources) {
            const key = `${s.document_id || s.title}_${s.page}`;
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              deduplicatedSources.push(s);
            }
          }

          // ---- Check for SESSION_NAME from model or fallback for first message ----
          let generatedSessionName: string | null = null;
          const sessionNameMatch = /(?:<!--\s*SESSION_NAME:\s*|\[SESSION_NAME:\s*|SESSION_NAME:\s*)(.+?)(?:-->|\]|$)/i.exec(accumulatedResponse);
          if (sessionNameMatch && sessionNameMatch[1]) {
            generatedSessionName = sessionNameMatch[1].trim().replace(/^["']|["']$/g, '');
          }

          if (!generatedSessionName && isFirstMessage) {
            const cleanMsg = message.trim().replace(/[?.,!]+$/, '').slice(0, 40).trim();
            if (cleanMsg) {
              generatedSessionName = cleanMsg.charAt(0).toUpperCase() + cleanMsg.slice(1);
            }
          }

          // Strip any session name comment tag so it never appears in the student chat history
          const cleanAssistantResponse = accumulatedResponse
            .replace(/(?:<!--\s*SESSION_NAME:\s*|\[SESSION_NAME:\s*|SESSION_NAME:\s*)(.+?)(?:-->|\]|$)/gi, '')
            .trim();

          if (session_id && generatedSessionName) {
            try {
              await query(
                'UPDATE chat_sessions SET title = $1, updated_at = NOW() WHERE id = $2;',
                [generatedSessionName, session_id]
              );
            } catch (e: any) {
              console.error('Failed to update session title in DB:', e.message);
            }

            try {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: 'session_name', title: generatedSessionName, session_id })}\n\n`
                )
              );
            } catch {}
          }

          // Persist BEFORE emitting final events — a client disconnect aborts
          // enqueue() and would otherwise skip saving the answer entirely.
          let assistantMessageId: string | null = null;
          if (session_id && (cleanAssistantResponse || accumulatedResponse.trim())) {
            try {
              const ins = await query(
                `INSERT INTO chat_messages (session_id, role, content, sources) VALUES ($1, 'assistant', $2, $3) RETURNING id;`,
                [session_id, cleanAssistantResponse || accumulatedResponse.trim(), JSON.stringify(deduplicatedSources)]
              );
              assistantMessageId = ins.rows[0]?.id || null;
            } catch (e: any) {
              console.error('Failed to save assistant chat message:', e.message);
            }
          }

          // ---- Increment counters for cited materials ----
          // Missing dimensions are stored as NULL (not 'General') to match the
          // query_logs convention and keep role-scoped analytics clean.
          if (queryLogId && deduplicatedSources.length > 0) {
            try {
              const values: string[] = [];
              const params: any[] = [];
              let p = 1;
              for (const s of deduplicatedSources) {
                values.push(
                  `($${p},$${p + 1},$${p + 2},$${p + 3},$${p + 4},$${p + 5},$${p + 6})`
                );
                params.push(
                  queryLogId,
                  s.chunk_id,
                  s.document_id,
                  s.subject && s.subject !== 'General' ? s.subject : null,
                  s.stream && s.stream !== 'General' ? s.stream : null,
                  s.semester && s.semester !== 'General' ? s.semester : null,
                  s.section && s.section !== 'General' ? s.section : null
                );
                p += 7;
              }
              await query(
                `INSERT INTO query_citations
                   (query_log_id, chunk_id, document_id, subject, stream, semester, section)
                 VALUES ${values.join(',')};`,
                params
              );
            } catch (e: any) {
              console.error('Citation counter error:', e.message);
            }
          }

          // Emit exact sources so client displays only the real answer source(s)
          try {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ sources: deduplicatedSources, type: 'metadata', message_id: assistantMessageId })}\n\n`
              )
            );
          } catch {}
          try {
            controller.enqueue(encoder.encode(`data: [DONE]\n\n`));
            controller.close();
          } catch {}
        } catch (streamErr: any) {
          console.error('SSE Stream error:', streamErr);
          try {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ error: streamErr.message || 'Streaming failed' })}\n\n`
              )
            );
            controller.close();
          } catch {}
        }
      },
    });

    return new Response(customStream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (err: any) {
    console.error('Query Stream Endpoint Error:', err);
    return NextResponse.json(
      { detail: err.message || 'Stream initialization error' },
      { status: 500 }
    );
  }
}
