const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown']);
const ZIP_EXTENSIONS = new Set(['docx', 'pptx']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff']);

function isUtf8Text(buffer: Buffer): boolean {
  if (buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function hasImageSignature(ext: string, buffer: Buffer): boolean {
  if (ext === 'png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === 'jpg' || ext === 'jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (ext === 'gif') return buffer.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/) !== null;
  if (ext === 'bmp') return buffer.subarray(0, 2).toString('ascii') === 'BM';
  if (ext === 'tiff') {
    return (
      (buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a && buffer[3] === 0x00) ||
      (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a)
    );
  }
  if (ext === 'webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  return false;
}

/** Reject obvious extension/content mismatches before storing an upload. */
export function validateUploadContent(filename: string, buffer: Buffer): string | null {
  const ext = filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : '';

  if (ext === 'pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-' ? null : 'File content does not match the .pdf extension.';
  }
  if (ZIP_EXTENSIONS.has(ext)) {
    const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && [0x03, 0x05, 0x07].includes(buffer[2]) && [0x04, 0x06, 0x08].includes(buffer[3]);
    return isZip ? null : `File content does not match the .${ext} extension.`;
  }
  if (IMAGE_EXTENSIONS.has(ext)) {
    return hasImageSignature(ext, buffer) ? null : `File content does not match the .${ext} extension.`;
  }
  if (TEXT_EXTENSIONS.has(ext)) {
    return isUtf8Text(buffer) ? null : `File content is not valid UTF-8 text for the .${ext} extension.`;
  }
  return `Unsupported file type "${ext ? `.${ext}` : ''}".`;
}
