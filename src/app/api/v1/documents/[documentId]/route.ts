import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query, transaction } from '@/lib/server/db';
import { canManageDocument, validateUploadTarget } from '@/lib/server/analyticsScope';
import { deleteStorageFile } from '@/lib/server/storage';
import { logAudit } from '@/lib/server/audit';

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Permission denied' }, { status: 403 });
    }

    const { documentId } = await params;

    const docRes = await query(
      'SELECT id, title, file_name, storage_provider, file_key, uploaded_by, stream FROM documents WHERE id = $1;',
      [documentId]
    );

    if (docRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Document not found' }, { status: 404 });
    }

    const doc = docRes.rows[0];
    const allowed = await canManageDocument(user, { uploaded_by: doc.uploaded_by, stream: doc.stream });
    if (!allowed) {
      return NextResponse.json({ detail: 'You can only delete documents you uploaded or manage.' }, { status: 403 });
    }
    const fileKey = doc.file_key;
    const provider = doc.storage_provider || 'r2';

    const deleted = await transaction(async client => {
      const result = await client.query('DELETE FROM documents WHERE id=$1 AND stream IS NOT DISTINCT FROM $2 RETURNING id', [documentId, doc.stream]);
      if (!result.rowCount) return false;
      if (fileKey && !await deleteStorageFile({ fileKey, provider })) throw new Error('Source file deletion failed');
      return true;
    });
    if (!deleted) return NextResponse.json({ detail: 'Document was removed or its scope changed.' }, { status: 409 });

    // 3. Log audit
    await logAudit({
      userId: user.uid,
      userEmail: user.email,
      role: user.role,
      action: 'document.delete',
      targetType: 'document',
      details: {
        document_id: documentId,
        title: doc.title,
        file_name: doc.file_name,
        provider,
      },
    });

    return NextResponse.json({
      message: `Document "${doc.title}" deleted successfully`,
      document_id: documentId,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Permission denied' }, { status: 403 });
    }

    const { documentId } = await params;
    const body = await req.json();

    const { title, subject, module, stream, semester, section } = body;

    const existingRes = await query(
      'SELECT id, title, uploaded_by, stream, semester, section, subject FROM documents WHERE id = $1;',
      [documentId]
    );

    if (existingRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Document not found' }, { status: 404 });
    }

    const existing = existingRes.rows[0];

    const allowed = await canManageDocument(user, { uploaded_by: existing.uploaded_by, stream: existing.stream });
    if (!allowed) {
      return NextResponse.json({ detail: 'You can only edit documents you uploaded or manage.' }, { status: 403 });
    }

    // Non-admins may only re-scope a document into a target they're allowed to publish into
    if ((stream !== undefined || semester !== undefined || section !== undefined || subject !== undefined) && user.role !== 'admin') {
      const verdict = await validateUploadTarget(user, {
        stream: stream ?? existing.stream,
        semester: semester ?? existing.semester,
        section: section ?? existing.section,
        subject: subject ?? existing.subject,
      });
      if (!verdict.ok) {
        return NextResponse.json({ detail: verdict.detail }, { status: 403 });
      }
    }

    const updates: string[] = [];
    const chunkUpdates: string[] = [];
    const values: any[] = [];
    let p = 1;

    if (title !== undefined) {
      updates.push(`title = $${p}`);
      chunkUpdates.push(`title = $${p}`);
      values.push(title);
      p++;
    }
    if (subject !== undefined) {
      updates.push(`subject = $${p}`);
      chunkUpdates.push(`subject = $${p}`);
      values.push(subject);
      p++;
    }
    if (module !== undefined) {
      updates.push(`module = $${p}`);
      chunkUpdates.push(`module = $${p}`);
      values.push(module);
      p++;
    }
    if (stream !== undefined) {
      updates.push(`stream = $${p}`);
      chunkUpdates.push(`stream = $${p}`);
      values.push(stream);
      p++;
    }
    if (semester !== undefined) {
      updates.push(`semester = $${p}`);
      chunkUpdates.push(`semester = $${p}`);
      values.push(semester);
      p++;
    }
    if (section !== undefined) {
      updates.push(`section = $${p}`);
      chunkUpdates.push(`section = $${p}`);
      values.push(section);
      p++;
    }

    if (updates.length === 0) {
      return NextResponse.json({ detail: 'No update fields provided' }, { status: 400 });
    }

    values.push(documentId);
    const docIdParam = `$${p}`;

    // Update documents table
    const updateDocSql = `UPDATE documents SET ${updates.join(', ')} WHERE id = ${docIdParam} RETURNING *;`;
    const updateChunksSql = `UPDATE document_chunks SET ${chunkUpdates.join(', ')} WHERE document_id = ${docIdParam};`;
    const docResult = await transaction(async client => {
      const result = await client.query(updateDocSql, values);
      await client.query(updateChunksSql, values);
      return result;
    });

    // Log audit
    await logAudit({
      userId: user.uid,
      userEmail: user.email,
      role: user.role,
      action: 'document.update',
      targetType: 'document',
      details: {
        document_id: documentId,
        updated_fields: Object.keys(body),
      },
    });

    return NextResponse.json({
      message: 'Document metadata updated successfully',
      document: docResult.rows[0],
    });
  } catch (err: any) {
    console.error('Failed to update document metadata:', err);
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}

