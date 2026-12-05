import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validateUploadContent } from '../src/lib/server/fileValidation';

function assertUploadError(filename: string, buffer: Buffer, pattern: RegExp) {
  const error = validateUploadContent(filename, buffer);
  assert.ok(error);
  assert.match(error, pattern);
}

describe('upload content validation', () => {
  test('accepts supported PDF, Office, image and UTF-8 text signatures', () => {
    assert.equal(validateUploadContent('notes.pdf', Buffer.from('%PDF-1.7')), null);
    assert.equal(validateUploadContent('notes.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04])), null);
    assert.equal(validateUploadContent('slides.pptx', Buffer.from([0x50, 0x4b, 0x05, 0x06])), null);
    assert.equal(validateUploadContent('image.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), null);
    assert.equal(validateUploadContent('notes.md', Buffer.from('Course notes ✓', 'utf8')), null);
  });

  test('rejects a renamed file whose bytes do not match its extension', () => {
    assertUploadError('fake.pdf', Buffer.from('<html>'), /does not match/);
    assertUploadError('fake.jpg', Buffer.from('%PDF-1.7'), /does not match/);
  });

  test('rejects binary data passed as a text document', () => {
    assertUploadError('notes.txt', Buffer.from([0x66, 0x00, 0x67]), /not valid UTF-8 text/);
    assertUploadError('notes.txt', Buffer.from([0xff, 0xfe]), /not valid UTF-8 text/);
  });

  test('rejects extensions outside the upload allowlist', () => {
    assertUploadError('payload.exe', Buffer.from('MZ'), /Unsupported file type/);
  });
});
