// Shared by the browser, rollback route and Next's external rewrite buffer.
export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
export const MULTIPART_BODY_BYTES = MAX_UPLOAD_BYTES + 1024 * 1024;
export const JSON_BODY_BYTES = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 1024 * 1024;
export const UPLOAD_SIZE_ERROR = 'File too large. Maximum upload size is 512 MiB.';
