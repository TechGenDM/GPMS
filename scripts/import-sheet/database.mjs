/**
 * SQL for the sheet import: emptiness check, optional reset, the inserts (one
 * multi-row INSERT per table, all in one transaction) and the reconciliation
 * figures read back from the database.
 *
 * Works with any `db` that has:
 *   query(text, params) -> Promise<rows[]>
 *   transaction([{ text, params }]) -> Promise<void>   (all or nothing)
 */
import { idHash } from './transform.mjs';

export const APP_TABLES = [
  'audit_logs',
  'donations',
  'expenses',
  'settings',
  'categories',
  'events',
  'counters',
  'users',
];

/** Row counts of every app table (to refuse importing over existing data). */
export async function tableCounts(db) {
  const rows = await db.query(
    APP_TABLES.map(
      (t) => `select '${t}' as t, count(*)::int as n from ${t}`
    ).join(' union all '),
    []
  );
  return Object.fromEntries(rows.map((r) => [r.t, r.n]));
}

/**
 * Empties every app table. audit_logs is append-only, so its guard triggers
 * are switched off for this one transaction and switched back on after.
 */
export const RESET_QUERIES = [
  'alter table audit_logs disable trigger audit_logs_no_update_delete',
  'alter table audit_logs disable trigger audit_logs_no_truncate',
  `truncate ${APP_TABLES.join(', ')} restart identity`,
  'alter table audit_logs enable trigger audit_logs_no_update_delete',
  'alter table audit_logs enable trigger audit_logs_no_truncate',
].map((text) => ({ text, params: [] }));

const json = (rows) => [JSON.stringify(rows)];

export function insertQueries(d) {
  return [
    {
      text: `insert into users (id, full_name, email, phone, role, status, created_at, last_login)
        select id, full_name, email, phone, role::role, status::user_status,
               coalesce(created_at, now()), last_login
        from json_to_recordset($1::json) as x(id text, full_name text, email text, phone text,
          role text, status text, created_at timestamptz, last_login timestamptz)`,
      params: json(d.users),
    },
    {
      text: `insert into events (year, name)
        select year, name from json_to_recordset($1::json) as x(year int, name text)`,
      params: json(d.events),
    },
    {
      // Keep the sheet's order: the app lists categories by id.
      text: `insert into categories (name)
        select name from json_array_elements_text($1::json) with ordinality as x(name, n) order by n`,
      params: json(d.categories),
    },
    {
      text: `insert into donations (id, receipt_id, event_id, donor_name, phone, amount, payment_mode,
          upi_ref, collector_id, purpose, remarks, proof_url, status, cancel_reason, transaction_id,
          created_at, updated_at)
        select x.id, x.receipt_id, e.id, x.donor_name, x.phone, x.amount, x.payment_mode::payment_mode,
               x.upi_ref, x.collector_id, x.purpose, x.remarks, x.proof_url, x.status::record_status,
               x.cancel_reason, x.transaction_id, x.created_at, x.updated_at
        from json_to_recordset($1::json) as x(id text, receipt_id text, year int, donor_name text,
          phone text, amount numeric, payment_mode text, upi_ref text, collector_id text,
          purpose text, remarks text, proof_url text, status text, cancel_reason text,
          transaction_id uuid, created_at timestamptz, updated_at timestamptz)
        join events e on e.year = x.year`,
      params: json(d.donations),
    },
    {
      text: `insert into expenses (id, event_id, category_id, description, vendor, amount, paid_by_id,
          bill_url, status, cancel_reason, transaction_id, created_at, updated_at)
        select x.id, e.id, c.id, x.description, x.vendor, x.amount, x.paid_by_id, x.bill_url,
               x.status::record_status, x.cancel_reason, x.transaction_id, x.created_at, x.updated_at
        from json_to_recordset($1::json) as x(id text, year int, category text, description text,
          vendor text, amount numeric, paid_by_id text, bill_url text, status text,
          cancel_reason text, transaction_id uuid, created_at timestamptz, updated_at timestamptz)
        join events e on e.year = x.year
        join categories c on c.name = x.category`,
      params: json(d.expenses),
    },
    {
      text: `insert into settings (key, value, updated_at, updated_by)
        select key, value, coalesce(updated_at, now()), updated_by
        from json_to_recordset($1::json) as x(key text, value text, updated_at timestamptz, updated_by text)`,
      params: json(d.settings),
    },
    {
      text: `insert into audit_logs (id, at, user_id, user_name, action, module, record_id, old_value, new_value)
        select id, at, user_id, user_name, action, module, record_id, old_value, new_value
        from json_to_recordset($1::json) as x(id text, at timestamptz, user_id text, user_name text,
          action text, module text, record_id text, old_value text, new_value text)`,
      params: json(d.auditLogs),
    },
    {
      text: `insert into counters (key, value)
        select key, value::bigint from json_each_text($1::json) as x(key, value)
        on conflict (key) do update set value = excluded.value`,
      params: json(d.counters),
    },
  ];
}

const money = (v) => Number(v ?? 0).toFixed(2);

/** The same figures as transform.summarize(), read from the database. */
export async function readSummary(db) {
  const one = async (text) => (await db.query(text, []))[0];
  const ids = async (text) => (await db.query(text, [])).map((r) => r.id);
  const statusFigures = async (table) => {
    const rows = await db.query(
      `select status::text as s, count(*)::int as n, sum(amount)::text as total from ${table} group by status`,
      []
    );
    const out = {};
    for (const s of ['Active', 'Cancelled']) {
      const r = rows.find((x) => x.s === s);
      out[s] = { count: r?.n ?? 0, total: money(r?.total) };
    }
    return out;
  };
  const sums = async (text) =>
    Object.fromEntries(
      (await db.query(text, []))
        .sort((a, b) => (a.k < b.k ? -1 : 1))
        .map((r) => [r.k, money(r.total)])
    );

  const donations = await statusFigures('donations');
  const expenses = await statusFigures('expenses');
  const counters = Object.fromEntries(
    (
      await db.query(
        'select key, value::int as value from counters order by key',
        []
      )
    ).map((r) => [r.key, r.value])
  );
  return {
    'users: count': (await one('select count(*)::int as n from users')).n,
    'users: ID hash': idHash(await ids('select id from users')),
    'categories: count': (
      await one('select count(*)::int as n from categories')
    ).n,
    'settings: count': (await one('select count(*)::int as n from settings')).n,
    'audit logs: count': (
      await one('select count(*)::int as n from audit_logs')
    ).n,
    'audit logs: ID hash': idHash(await ids('select id from audit_logs')),
    'donations: count': (await one('select count(*)::int as n from donations'))
      .n,
    'donations: Active': donations.Active,
    'donations: Cancelled': donations.Cancelled,
    'donations: by collector (all)': await sums(
      'select collector_id as k, sum(amount)::text as total from donations group by collector_id'
    ),
    'donations: ID hash': idHash(await ids('select id from donations')),
    'donations: receipt ID hash': idHash(
      await ids('select receipt_id as id from donations')
    ),
    'expenses: count': (await one('select count(*)::int as n from expenses')).n,
    'expenses: Active': expenses.Active,
    'expenses: Cancelled': expenses.Cancelled,
    'expenses: by category (all)': await sums(
      'select c.name as k, sum(e.amount)::text as total from expenses e join categories c on c.id = e.category_id group by c.name'
    ),
    'expenses: ID hash': idHash(await ids('select id from expenses')),
    counters,
  };
}

/** Line-by-line comparison of the sheet figures with the database figures. */
export function compareSummaries(sheet, database) {
  return Object.keys(sheet).map((key) => {
    const a = JSON.stringify(sheet[key]);
    const b = JSON.stringify(database[key]);
    return { key, sheet: sheet[key], database: database[key], ok: a === b };
  });
}
