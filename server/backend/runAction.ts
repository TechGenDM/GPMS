/**
 * runAction — the one door every API route uses to reach the data.
 *
 * DATA_BACKEND picks where the data lives:
 *   sheets   (default) Google Apps Script + Sheets, as today
 *   postgres           Neon Postgres via server/services
 * Flipping the variable in Vercel switches over (or back) without a code change.
 *
 * Never import this from a client component.
 */
import type { ActionResponse } from './types';
import { callAppsScript } from './sheets';

export type DataBackend = 'sheets' | 'postgres';

export function getDataBackend(): DataBackend {
  return process.env.DATA_BACKEND === 'postgres' ? 'postgres' : 'sheets';
}

export interface RunActionOptions {
  /** Signed-in user's email from the session; null for public actions. */
  email: string | null;
  requestId: string;
  /** Reads may retry on the Sheets backend; mutations never do. */
  kind: 'read' | 'mutation';
}

export async function runAction(
  action: string,
  payload: Record<string, unknown>,
  opts: RunActionOptions
): Promise<ActionResponse> {
  if (getDataBackend() === 'postgres') {
    // Loaded lazily so Sheets mode never needs DATABASE_URL or the DB driver.
    const [{ runPostgresAction }, { getDb }, { blobFileStore }] =
      await Promise.all([
        import('./postgres'),
        import('@/db'),
        import('../services/files'),
      ]);
    const { userEmail: _ignored, ...rest } = payload;
    void _ignored;
    return runPostgresAction(
      { db: getDb(), files: blobFileStore },
      action,
      rest,
      opts.email,
      opts.requestId
    );
  }

  return callAppsScript({
    action,
    payload,
    email: opts.email,
    requestId: opts.requestId,
    kind: opts.kind,
  });
}
