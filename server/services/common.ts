/**
 * Helpers shared by the Postgres services: ID counters, audit rows, events.
 */
import { sql } from 'drizzle-orm';
import { auditLogs, counters, events } from '@/db/schema';
import type { Db } from '../backend/db';
import type { AuthUser } from '../backend/types';
import { formatId, istYear } from '../backend/format';

/** Counter keys, the same names the Metadata sheet uses. */
export const COUNTER = {
  donation: 'donationCounter',
  receipt: 'receiptCounter',
  expense: 'expenseCounter',
  user: 'userCounter',
} as const;

export const PREFIX = {
  donation: 'DON',
  receipt: 'RCT',
  expense: 'EXP',
  user: 'USR',
} as const;

/**
 * Returns the next value of a counter. Must run inside a transaction: the
 * UPDATE locks only this counter's row until commit, so concurrent saves
 * queue on it and every number is used exactly once (no gaps on rollback).
 */
export async function nextCounter(tx: Db, key: string): Promise<number> {
  const rows = await tx
    .insert(counters)
    .values({ key, value: 1 })
    .onConflictDoUpdate({
      target: counters.key,
      set: { value: sql`${counters.value} + 1` },
    })
    .returning({ value: counters.value });
  return Number(rows[0].value);
}

/** Next formatted ID, e.g. RCT-20260903-00042. */
export async function nextId(
  tx: Db,
  kind: keyof typeof COUNTER,
  at: Date
): Promise<string> {
  const n = await nextCounter(tx, COUNTER[kind]);
  return formatId(PREFIX[kind], n, at);
}

export interface AuditEntry {
  user: Pick<AuthUser, 'id' | 'fullName'> | null;
  action: string;
  module: string;
  recordId?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
}

/**
 * Writes an audit row. Call it with the same transaction as the change it
 * records, so the change and its audit entry are saved together or not at all.
 */
export async function writeAudit(tx: Db, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLogs).values({
    userId: entry.user?.id ?? null,
    userName: entry.user?.fullName || 'System',
    action: entry.action,
    module: entry.module,
    recordId: entry.recordId ?? null,
    oldValue: entry.oldValue ?? null,
    newValue: entry.newValue ?? null,
  });
}

/** ID of this year's puja event (IST year), creating the row on first use. */
export async function currentEventId(tx: Db, at: Date): Promise<number> {
  const year = istYear(at);
  const rows = await tx
    .insert(events)
    .values({ year, name: `Ganesh Puja ${year}` })
    .onConflictDoUpdate({ target: events.year, set: { year } })
    .returning({ id: events.id });
  return rows[0].id;
}

/** Trimmed string, or '' for anything that isn't a non-empty string/number. */
export function str(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}
