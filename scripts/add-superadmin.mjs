/**
 * Adds the first SuperAdmin to the Postgres users table, so you can sign in
 * with DATA_BACKEND=postgres before the sheet data is copied over.
 *
 *   npm run db:add-superadmin -- you@gmail.com "Your Name"
 *
 * Uses DATABASE_URL from .env.local. Does nothing if the email already exists.
 */
import { neon } from '@neondatabase/serverless';

try {
  process.loadEnvFile('.env.local');
} catch {
  // fine: DATABASE_URL may already be in the environment
}

const [email, ...nameParts] = process.argv.slice(2);
const fullName = nameParts.join(' ').trim();
if (!email || !email.includes('@') || !fullName) {
  console.error(
    'Usage: npm run db:add-superadmin -- you@gmail.com "Your Name"'
  );
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (put it in .env.local).');
  process.exit(1);
}

const sql = neon(process.env.DATABASE_URL);

const existing = await sql.query(
  'select id, role, status from users where lower(email) = lower($1)',
  [email]
);
if (existing.length > 0) {
  const u = existing[0];
  console.log(
    `Already there: ${u.id} (${u.role}, ${u.status}). Nothing changed.`
  );
  process.exit(0);
}

// Same id format as the app: USR-<IST date>-<5-digit userCounter>.
const INSERT_SQL = `
with c as (
  insert into counters (key, value) values ('userCounter', 1)
  on conflict (key) do update set value = counters.value + 1
  returning value
)
insert into users (id, full_name, email, role, status, created_at)
select 'USR-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYYMMDD')
         || '-' || lpad(c.value::text, 5, '0'),
       $1, lower($2), 'SuperAdmin', 'Active', now()
from c
returning id`;

const [row] = await sql.query(INSERT_SQL, [fullName, email]);
console.log(`Added ${row.id}: ${email.toLowerCase()} as SuperAdmin.`);
