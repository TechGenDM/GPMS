/**
 * Database client (server-only).
 *
 * Uses Neon's WebSocket driver (not the HTTP one) because the data layer in
 * Phase 2 needs real interactive transactions: counter row lock + insert +
 * audit row, all committed together or not at all.
 *
 * Nothing imports this yet; the app still runs on Apps Script + Sheets.
 * Never import this file from a client component.
 */
import { Pool } from '@neondatabase/serverless';
import { drizzle, type NeonDatabase } from 'drizzle-orm/neon-serverless';
import * as schema from './schema';

let cached: NeonDatabase<typeof schema> | undefined;

/** Returns the shared Drizzle client, creating it on first use. */
export function getDb(): NeonDatabase<typeof schema> {
  if (cached) return cached;

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }

  const pool = new Pool({ connectionString: url });
  cached = drizzle({ client: pool, schema });
  return cached;
}

export { schema };
