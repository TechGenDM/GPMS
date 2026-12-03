/**
 * Dashboard and audit log (Postgres). Mirrors DashboardService.gs
 * (getDashboardSummary, getPublicDashboard) and AuditService.gs
 * (getRecentLogs, logExport).
 *
 * Totals are SQL sums over Active records instead of loops over every row.
 */
import { desc, eq, sql } from 'drizzle-orm';
import { auditLogs, categories, donations, expenses } from '@/db/schema';
import type { Db } from '../backend/db';
import {
  ERROR_CODES,
  fail,
  hasRole,
  ok,
  type ActionBody,
  type AuthUser,
} from '../backend/types';
import {
  formatGpmsDate,
  istStartOfDay,
  istYear,
  toAmount,
} from '../backend/format';
import { writeAudit } from './common';
import { parseAnnouncement, readSettings, settingText } from './settings';

async function snapshot(db: Db) {
  const today = istStartOfDay(new Date());

  const [d] = await db
    .select({
      total: sql<string>`coalesce(sum(${donations.amount}), 0)`,
      today: sql<string>`coalesce(sum(${donations.amount}) filter (where ${donations.createdAt} >= ${today}), 0)`,
      cash: sql<string>`coalesce(sum(${donations.amount}) filter (where ${donations.paymentMode} = 'Cash'), 0)`,
      upi: sql<string>`coalesce(sum(${donations.amount}) filter (where ${donations.paymentMode} = 'UPI'), 0)`,
    })
    .from(donations)
    .where(eq(donations.status, 'Active'));

  const [e] = await db
    .select({
      total: sql<string>`coalesce(sum(${expenses.amount}), 0)`,
      today: sql<string>`coalesce(sum(${expenses.amount}) filter (where ${expenses.createdAt} >= ${today}), 0)`,
    })
    .from(expenses)
    .where(eq(expenses.status, 'Active'));

  const byCategory = await db
    .select({
      name: categories.name,
      total: sql<string>`sum(${expenses.amount})`,
    })
    .from(expenses)
    .innerJoin(categories, eq(categories.id, expenses.categoryId))
    .where(eq(expenses.status, 'Active'))
    .groupBy(categories.name);

  const donationTotal = toAmount(d.total);
  const expenseTotal = toAmount(e.total);
  return {
    donations: {
      total: donationTotal,
      today: toAmount(d.today),
      cash: toAmount(d.cash),
      upi: toAmount(d.upi),
    },
    expenses: { total: expenseTotal, today: toAmount(e.today) },
    expensesByCategory: Object.fromEntries(
      byCategory.map((c) => [c.name, toAmount(c.total)])
    ),
    // Rounded to paisa so float addition never shows 0.30000000000000004.
    balance: Math.round((donationTotal - expenseTotal) * 100) / 100,
  };
}

async function recentActivity(db: Db, limit: number) {
  const rows = await db.execute<{
    type: string;
    id: string;
    at: Date | string;
    title: string;
    amount: string;
    status: string;
  }>(sql`
    (select 'Donation' as type, ${donations.id} as id, ${donations.createdAt} as at,
            ${donations.donorName} as title, ${donations.amount} as amount, ${donations.status}::text as status
       from ${donations} where ${donations.status} = 'Active'
      order by ${donations.createdAt} desc limit ${limit})
    union all
    (select 'Expense', ${expenses.id}, ${expenses.createdAt},
            ${expenses.description}, ${expenses.amount}, ${expenses.status}::text
       from ${expenses} where ${expenses.status} = 'Active'
      order by ${expenses.createdAt} desc limit ${limit})
    order by at desc
    limit ${limit}
  `);
  // node-postgres style drivers return { rows }, some return the array itself.
  type Row = {
    type: string;
    id: string;
    at: Date | string;
    title: string;
    amount: string;
    status: string;
  };
  const list: Row[] = Array.isArray(rows)
    ? (rows as Row[])
    : ((rows as { rows: Row[] }).rows ?? []);
  return list.map((r) => ({
    type: r.type,
    id: r.id,
    date: formatGpmsDate(new Date(r.at)),
    title: r.title,
    amount: toAmount(r.amount),
    status: r.status,
  }));
}

/** Any signed-in active user (same as Apps Script, which had no role check). */
export async function getDashboardSummary(
  db: Db,
  user: AuthUser
): Promise<ActionBody> {
  if (!hasRole(user, [])) {
    return fail(ERROR_CODES.FORBIDDEN, 'Insufficient permissions');
  }
  return ok('Dashboard summary retrieved', {
    summary: await snapshot(db),
    recentActivity: await recentActivity(db, 10),
  });
}

/** Public, no login: totals plus the public settings. */
export async function getPublicDashboard(db: Db): Promise<ActionBody> {
  const snap = await snapshot(db);
  const s = await readSettings(db, [
    'COMMITTEE_NAME',
    'YEAR',
    // The sheet's Settings tab used these labels, which Apps Script never
    // read (so it always fell back to the defaults). Imported data keeps them.
    'Committee Name',
    'Year',
    'YOUTUBE_LIVE_URL',
    'PUBLIC_ANNOUNCEMENT',
  ]);
  const first = (...keys: string[]) =>
    keys.map((k) => settingText(s.get(k)?.value).trim()).find(Boolean) ?? '';
  return ok('Public dashboard retrieved', {
    committeeName: first('COMMITTEE_NAME', 'Committee Name') || 'Our Committee',
    year: first('YEAR', 'Year') || String(istYear(new Date())),
    totalCollection: snap.donations.total,
    totalExpense: snap.expenses.total,
    balance: snap.balance,
    youtubeLiveUrl: settingText(s.get('YOUTUBE_LIVE_URL')?.value),
    announcement: parseAnnouncement(s.get('PUBLIC_ANNOUNCEMENT')?.value),
  });
}

export async function getRecentLogs(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  if (!hasRole(user, ['SuperAdmin', 'Admin'])) {
    return fail(
      ERROR_CODES.FORBIDDEN,
      'Insufficient permissions to view audit logs'
    );
  }
  let limit = parseInt(String(payload.limit ?? 500), 10);
  if (isNaN(limit) || limit < 1) limit = 100;
  if (limit > 500) limit = 500;

  const rows = await db
    .select()
    .from(auditLogs)
    .orderBy(desc(auditLogs.at), desc(auditLogs.id))
    .limit(limit);

  return ok(
    'Audit logs retrieved successfully',
    rows.map((r) => ({
      logId: r.id,
      userId: r.userId ?? '',
      userName: r.userName,
      action: r.action,
      module: r.module,
      recordId: r.recordId ?? '',
      oldValue: settingText(r.oldValue),
      newValue: settingText(r.newValue),
      timestamp: formatGpmsDate(r.at),
    }))
  );
}

export async function logExport(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  if (!hasRole(user, ['SuperAdmin', 'Admin'])) {
    return fail(ERROR_CODES.FORBIDDEN, 'Insufficient permissions');
  }
  await writeAudit(db, {
    user,
    action: 'export',
    module: typeof payload.module === 'string' ? payload.module : 'System',
    newValue: `Exported ${typeof payload.format === 'string' ? payload.format : 'CSV'}`,
  });
  return ok('Export logged successfully');
}
