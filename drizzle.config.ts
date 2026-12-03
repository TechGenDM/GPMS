import { defineConfig } from 'drizzle-kit';

// Drizzle Kit does not read .env.local on its own (Next.js does).
try {
  process.loadEnvFile('.env.local');
} catch {
  // No .env.local — rely on DATABASE_URL from the shell.
}

/**
 * Drizzle Kit config.
 *   npm run db:generate  → write a new SQL migration from db/schema.ts
 *   npm run db:migrate   → apply pending migrations to DATABASE_URL
 *
 * DATABASE_URL must be the Neon connection string of the branch you mean to
 * change (use the Neon `development` branch while developing, never `production` by accident).
 */
export default defineConfig({
  schema: './db/schema.ts',
  out: './db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
  strict: true,
  verbose: true,
});
