// Only book routes override the global multipart limit for images and other attachments.
export const BOOK_UPLOAD_MULTIPART_LIMITS = { fileSize: Infinity };

// Older clients require numeric limits. JSON cannot represent Infinity.
export const LEGACY_UPLOAD_CAPACITY_BYTES = Number.MAX_SAFE_INTEGER;
export { UPLOAD_CHUNK_SIZE_BYTES } from '@bookorbit/types';
export const UPLOAD_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
export const UPLOAD_SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
export const MAX_BUFFERED_METADATA_BYTES = 128 * 1_024 * 1_024;

export const FORMATS_WITH_UNBOUNDED_METADATA_READS = new Set(['mobi', 'azw', 'azw3', 'cbr', 'cb7', 'fb2', 'pdf']);
