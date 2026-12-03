/**
 * Bill and UPI-proof files.
 *
 * Sheets mode stored them in Google Drive. Postgres mode stores them in a
 * PRIVATE Vercel Blob store: files are never publicly reachable, and are
 * served only through /api/files/... after a login and role check.
 *
 * In the database a stored file is kept as "blob:<pathname>". Old rows keep
 * their Google Drive URLs, which are passed through unchanged.
 */
import { randomUUID } from 'node:crypto';
import { ERROR_CODES, fail, type ActionBody } from '../backend/types';

export interface UploadedFile {
  /** Value saved in the database row ("blob:<pathname>"). */
  url: string;
  pathname: string;
}

export interface FileStore {
  save(
    folder: 'donation-proofs' | 'expense-bills',
    file: Record<string, unknown>
  ): Promise<UploadedFile>;
  remove(file: UploadedFile): Promise<void>;
}

const ALLOWED_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/jpg',
];
const MAX_BYTES = 5 * 1024 * 1024;
const BLOB_PREFIX = 'blob:';

function base64Body(file: Record<string, unknown>): string {
  const raw = String(file.base64 ?? '');
  const i = raw.indexOf('base64,');
  return i === -1 ? raw : raw.slice(i + 'base64,'.length);
}

/** Same checks as validateBillFile in Validation.gs. */
export function validateUpload(
  file: Record<string, unknown>
): ActionBody | null {
  if (!file || !file.base64 || !file.mimeType || !file.name) {
    return fail(ERROR_CODES.VALIDATION_ERROR, 'Invalid file payload');
  }
  if (!ALLOWED_TYPES.includes(String(file.mimeType))) {
    return fail(
      ERROR_CODES.INVALID_FILE_TYPE,
      'Invalid file type. Only PDF, JPG, and PNG are allowed.'
    );
  }
  if (base64Body(file).length * 0.75 > MAX_BYTES) {
    return fail(
      ERROR_CODES.FILE_TOO_LARGE,
      'File is too large. Maximum size is 5MB.'
    );
  }
  return null;
}

function safeName(name: unknown): string {
  return (
    String(name ?? 'file')
      .replace(/[^\w.-]+/g, '_')
      .slice(-80) || 'file'
  );
}

/** Vercel Blob (private store). Needs BLOB_READ_WRITE_TOKEN or Vercel OIDC. */
export const blobFileStore: FileStore = {
  async save(folder, file) {
    const { put } = await import('@vercel/blob');
    const pathname = `${folder}/${randomUUID()}_${safeName(file.name)}`;
    const body = Buffer.from(base64Body(file), 'base64');
    const result = await put(pathname, body, {
      access: 'private',
      contentType: String(file.mimeType),
      addRandomSuffix: false,
    });
    return { url: BLOB_PREFIX + result.pathname, pathname: result.pathname };
  },
  async remove(file) {
    const { del } = await import('@vercel/blob');
    await del(file.pathname);
  },
};

/**
 * The link the frontend shows for a stored file: private blobs go through the
 * authenticated /api/files route; old Drive URLs are returned as they are.
 */
export function fileLink(stored: string | null | undefined): string {
  if (!stored) return '';
  if (stored.startsWith(BLOB_PREFIX)) {
    return `/api/files/${stored.slice(BLOB_PREFIX.length)}`;
  }
  return stored;
}
