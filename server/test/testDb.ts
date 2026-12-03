/**
 * In-memory Postgres (PGlite) with the real migrations applied, for tests.
 * No network and no Neon account needed.
 */
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import path from 'node:path';
import * as schema from '@/db/schema';
import type { Db } from '../backend/db';
import type { AuthUser } from '../backend/types';
import type { FileStore, UploadedFile } from '../services/files';

export async function createTestDb(): Promise<Db> {
  const client = new PGlite();
  const db = drizzle({ client, schema });
  await migrate(db, {
    migrationsFolder: path.resolve(__dirname, '../../db/migrations'),
  });
  return db as unknown as Db;
}

export const USERS = {
  superAdmin: {
    id: 'USR-20260701-00001',
    fullName: 'Super Admin',
    email: 'super@example.com',
    role: 'SuperAdmin',
    status: 'Active',
  },
  admin: {
    id: 'USR-20260701-00002',
    fullName: 'Admin One',
    email: 'admin@example.com',
    role: 'Admin',
    status: 'Active',
  },
  volunteer: {
    id: 'USR-20260701-00003',
    fullName: 'Volunteer One',
    email: 'vol@example.com',
    role: 'Volunteer',
    status: 'Active',
  },
  viewer: {
    id: 'USR-20260701-00004',
    fullName: 'Viewer One',
    email: 'viewer@example.com',
    role: 'Viewer',
    status: 'Active',
  },
} satisfies Record<string, AuthUser>;

/** Users, categories and the user counter, as a migrated sheet would have them. */
export async function seed(db: Db) {
  await db.insert(schema.users).values(Object.values(USERS));
  await db
    .insert(schema.categories)
    .values([{ name: 'Decoration' }, { name: 'Prasad' }, { name: 'Sound' }]);
  await db.insert(schema.counters).values({ key: 'userCounter', value: 4 });
}

/** A FileStore that keeps files in memory. */
export function memoryFiles(): FileStore & {
  saved: UploadedFile[];
  removed: UploadedFile[];
} {
  const saved: UploadedFile[] = [];
  const removed: UploadedFile[] = [];
  return {
    saved,
    removed,
    async save(folder, file) {
      const pathname = `${folder}/${saved.length + 1}_${String(file.name)}`;
      const f = { url: `blob:${pathname}`, pathname };
      saved.push(f);
      return f;
    },
    async remove(file) {
      removed.push(file);
    },
  };
}

export const uuid = () => crypto.randomUUID();
