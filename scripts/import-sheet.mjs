/**
 * Copies the GPMS Google Sheet into Postgres (migration Phase 4).
 *
 *   npm run db:import-sheet -- "path/to/GPMS Database 2026.xlsx"            check only
 *   npm run db:import-sheet -- "path/to/GPMS Database 2026.xlsx" --write    copy
 *   npm run db:import-sheet -- "path/to/…xlsx" --write --reset                empty the tables first
 *
 * Get the .xlsx from Google Sheets: File → Download → Microsoft Excel (.xlsx).
 * Uses DATABASE_URL from .env.local. Without --write nothing is written.
 *
 * After writing, every count, total and ID list is read back from the
 * database and compared with the sheet. The script exits with an error if
 * anything differs.
 */
import { neon } from '@neondatabase/serverless';
import readExcelFile from 'read-excel-file/node';
import { transformWorkbook } from './import-sheet/transform.mjs';
import {
  compareSummaries,
  insertQueries,
  readSummary,
  RESET_QUERIES,
  tableCounts,
} from './import-sheet/database.mjs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const write = args.includes('--write');
const reset = args.includes('--reset');

if (!file) {
  console.error(
    'Usage: npm run db:import-sheet -- "GPMS Database 2026.xlsx" [--write] [--reset]'
  );
  process.exit(1);
}

try {
  process.loadEnvFile('.env.local');
} catch {
  // DATABASE_URL may already be set in the environment
}

const fmt = (v) => (typeof v === 'object' ? JSON.stringify(v) : String(v));

// 1. Read and check the sheet ----------------------------------------------
const sheets = await readExcelFile(file);
const { data, summary, errors, warnings } = transformWorkbook(sheets);

console.log(`\nRead ${file}`);
console.log(
  `  ${data.users.length} users, ${data.donations.length} donations, ${data.expenses.length} expenses, ` +
    `${data.categories.length} categories, ${data.settings.length} settings, ${data.auditLogs.length} audit log rows`
);
if (warnings.length) {
  console.log(`\nWarnings (${warnings.length}), the import can still run:`);
  for (const w of warnings) console.log(`  - ${w}`);
}
if (errors.length) {
  console.log(`\nProblems (${errors.length}), fix these in the sheet first:`);
  for (const e of errors) console.log(`  ✗ ${e}`);
  process.exit(1);
}
console.log('\nSheet figures:');
for (const [k, v] of Object.entries(summary))
  console.log(`  ${k.padEnd(32)} ${fmt(v)}`);

if (!write) {
  console.log(
    '\nCheck only: nothing was written. Add --write to copy into the database.'
  );
  process.exit(0);
}

// 2. Write ------------------------------------------------------------------
if (!process.env.DATABASE_URL) {
  console.error('\nDATABASE_URL is not set (put it in .env.local).');
  process.exit(1);
}
const sql = neon(process.env.DATABASE_URL);
const db = {
  query: (text, params) => sql.query(text, params),
  transaction: (qs) =>
    sql.transaction(qs.map((q) => sql.query(q.text, q.params))),
};

const host = new URL(process.env.DATABASE_URL).host;
const counts = await tableCounts(db);
const nonEmpty = Object.entries(counts).filter(([, n]) => n > 0);
if (nonEmpty.length && !reset) {
  console.error(`\nThe database at ${host} already has data:`);
  for (const [t, n] of nonEmpty) console.error(`  ${t}: ${n} rows`);
  console.error(
    'Nothing was written. Re-run with --reset to empty these tables first.'
  );
  process.exit(1);
}

console.log(
  `\nWriting to ${host}${reset && nonEmpty.length ? ' (emptying existing tables first)' : ''} ...`
);
await db.transaction([...(reset ? RESET_QUERIES : []), ...insertQueries(data)]);

// 3. Reconcile --------------------------------------------------------------
const rows = compareSummaries(summary, await readSummary(db));
console.log('\nReconciliation (sheet vs database):');
for (const r of rows) {
  console.log(
    `  ${r.ok ? '✓' : '✗'} ${r.key.padEnd(32)} ${fmt(r.sheet)}${r.ok ? '' : `  ≠  ${fmt(r.database)}`}`
  );
}
const bad = rows.filter((r) => !r.ok).length;
if (bad) {
  console.error(
    `\n${bad} figure(s) differ. Do not switch DATA_BACKEND to postgres; send this output for checking.`
  );
  process.exit(1);
}
console.log('\nAll figures match. The sheet is copied.');
