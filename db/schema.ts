/**
 * GPMS PostgreSQL schema (Drizzle ORM)
 * =====================================
 * Replaces the Google Sheets tables. Phase 1 of the migration plan: this file
 * only defines the tables; nothing in the app reads or writes them yet.
 *
 * Rules the database now enforces (the Apps Script code did these by hand):
 * - Money is numeric(12,2), never a float, and must be > 0 and <= 9,999,999.
 * - Idempotency: transaction_id is UNIQUE, so a double submit cannot insert twice.
 * - Old IDs are kept as text primary keys (DON-…, RCT-…, EXP-…, USR-…), because
 *   printed receipts carry QR links to /verify/RCT-….
 * - Soft delete only: records are Cancelled, never removed.
 * - audit_logs is append-only (UPDATE/DELETE blocked by a trigger in the
 *   custom migration 0001_audit_logs_append_only.sql).
 *
 * Timestamps are timestamptz (stored in UTC, shown in Asia/Kolkata).
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// ─── Enums ──────────────────────────────────────────────────────────────────

export const roleEnum = pgEnum('role', [
  'SuperAdmin',
  'Admin',
  'Volunteer',
  'Viewer',
]);

export const userStatusEnum = pgEnum('user_status', ['Active', 'Disabled']);

export const recordStatusEnum = pgEnum('record_status', [
  'Active',
  'Cancelled',
]);

export const paymentModeEnum = pgEnum('payment_mode', ['Cash', 'UPI']);

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
};

// ─── Users ──────────────────────────────────────────────────────────────────

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(), // existing USR-… ids
    fullName: text('full_name').notNull(),
    // Stored lowercase; uniqueness is case-insensitive via the index below.
    email: text('email').notNull(),
    phone: text('phone'),
    role: roleEnum('role').notNull().default('Volunteer'),
    status: userStatusEnum('status').notNull().default('Active'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastLogin: timestamp('last_login', { withTimezone: true }),
  },
  (t) => [uniqueIndex('users_email_lower_key').on(sql`lower(${t.email})`)]
);

// ─── Events (one row per puja year) ─────────────────────────────────────────

export const events = pgTable('events', {
  id: serial('id').primaryKey(),
  year: integer('year').notNull().unique(),
  name: text('name').notNull(),
});

// ─── Categories ─────────────────────────────────────────────────────────────

export const categories = pgTable('categories', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
});

// ─── Counters (gapless IDs) ─────────────────────────────────────────────────
// Incremented inside the same transaction as the insert:
//   update counters set value = value + 1 where key = 'receipt:2026' returning value
// This locks one row only. A Postgres sequence would leave gaps after a
// failed save, which looks bad in money records.

export const counters = pgTable('counters', {
  key: text('key').primaryKey(), // e.g. 'donation:2026', 'receipt:2026', 'expense:2026'
  value: bigint('value', { mode: 'number' }).notNull(),
});

// ─── Donations ──────────────────────────────────────────────────────────────

export const donations = pgTable(
  'donations',
  {
    id: text('id').primaryKey(), // DON-…
    receiptId: text('receipt_id').notNull().unique(), // RCT-…, printed in QR codes
    eventId: integer('event_id')
      .notNull()
      .references(() => events.id),
    donorName: text('donor_name').notNull(),
    phone: text('phone'),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    paymentMode: paymentModeEnum('payment_mode').notNull(),
    upiRef: text('upi_ref'), // retired field, kept for old records
    collectorId: text('collector_id')
      .notNull()
      .references(() => users.id),
    purpose: text('purpose').notNull().default('General'),
    remarks: text('remarks'),
    proofUrl: text('proof_url'), // UPI payment proof (Drive link today, Blob later)
    status: recordStatusEnum('status').notNull().default('Active'),
    cancelReason: text('cancel_reason'),
    // Idempotency key. Nullable only because some old sheet rows have none;
    // Postgres UNIQUE still allows many NULLs. New rows always set it.
    transactionId: uuid('transaction_id').unique(),
    ...timestamps,
  },
  (t) => [
    check(
      'donations_amount_range',
      sql`${t.amount} > 0 and ${t.amount} <= 9999999`
    ),
    index('donations_event_created_idx').on(t.eventId, t.createdAt.desc()),
    index('donations_donor_name_idx').on(sql`lower(${t.donorName})`),
    index('donations_collector_idx').on(t.collectorId),
  ]
);

// ─── Expenses ───────────────────────────────────────────────────────────────

export const expenses = pgTable(
  'expenses',
  {
    id: text('id').primaryKey(), // EXP-…
    eventId: integer('event_id')
      .notNull()
      .references(() => events.id),
    categoryId: integer('category_id')
      .notNull()
      .references(() => categories.id),
    description: text('description').notNull(),
    vendor: text('vendor'),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    paidById: text('paid_by_id')
      .notNull()
      .references(() => users.id),
    billUrl: text('bill_url'),
    status: recordStatusEnum('status').notNull().default('Active'),
    cancelReason: text('cancel_reason'),
    transactionId: uuid('transaction_id').unique(), // see donations
    ...timestamps,
  },
  (t) => [
    check(
      'expenses_amount_range',
      sql`${t.amount} > 0 and ${t.amount} <= 9999999`
    ),
    index('expenses_event_created_idx').on(t.eventId, t.createdAt.desc()),
    index('expenses_category_idx').on(t.categoryId),
  ]
);

// ─── Settings ───────────────────────────────────────────────────────────────

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  // Plain text, like the sheet cell it replaces (JSON settings are stored as JSON text).
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  // Name of whoever last changed it (the Settings sheet's 4th column).
  updatedBy: text('updated_by').notNull().default('System'),
});

// ─── Audit logs (append-only) ───────────────────────────────────────────────

export const auditLogs = pgTable(
  'audit_logs',
  {
    // Text so existing LogId UUIDs from the sheet can be kept as they are.
    id: text('id')
      .primaryKey()
      .default(sql`gen_random_uuid()::text`),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    userId: text('user_id').references(() => users.id),
    // Name at the time of the action, so the log stays readable if a user is renamed.
    userName: text('user_name').notNull().default('System'),
    action: text('action').notNull(),
    module: text('module').notNull(),
    recordId: text('record_id'),
    // Free text, as in the AuditLogs sheet (often a JSON string).
    oldValue: text('old_value'),
    newValue: text('new_value'),
  },
  (t) => [
    index('audit_logs_at_idx').on(t.at.desc()),
    index('audit_logs_record_idx').on(t.recordId),
  ]
);
