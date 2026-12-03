/**
 * Database handle type used by every Postgres service.
 *
 * Services take a `Db` instead of importing the Neon client directly, so the
 * same code runs against Neon in production and an in-memory Postgres (PGlite)
 * in tests. A transaction handle is also a `Db`.
 */
import type { PgDatabase } from 'drizzle-orm/pg-core';
import type * as schema from '@/db/schema';

// The query-result kind differs per driver (Neon, PGlite); services don't use it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = PgDatabase<any, typeof schema>;
