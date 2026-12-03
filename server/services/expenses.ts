/**
 * Expenses and categories (Postgres). Mirrors apps-script/ExpenseService.gs
 * for the actions the app uses: getCategories, create, cancel, search and the
 * public expense check.
 */
import { and, asc, desc, eq, gte, lte, or, sql, type SQL } from 'drizzle-orm';
import { categories, expenses, users } from '@/db/schema';
import type { Db } from '../backend/db';
import {
  ERROR_CODES,
  fail,
  hasRole,
  ok,
  type ActionBody,
  type AuthUser,
} from '../backend/types';
import { formatGpmsDate, istDayBoundary, toAmount } from '../backend/format';
import { currentEventId, nextId, str, writeAudit } from './common';
import { paginate, validAmount, UUID_RE } from './shared';
import {
  fileLink,
  validateUpload,
  type FileStore,
  type UploadedFile,
} from './files';

const expenseColumns = {
  id: expenses.id,
  category: categories.name,
  description: expenses.description,
  vendor: expenses.vendor,
  amount: expenses.amount,
  paidById: expenses.paidById,
  paidByName: users.fullName,
  billUrl: expenses.billUrl,
  status: expenses.status,
  createdAt: expenses.createdAt,
  updatedAt: expenses.updatedAt,
};

interface ExpenseSelect {
  id: string;
  category: string | null;
  description: string;
  vendor: string | null;
  amount: string;
  paidById: string;
  paidByName: string | null;
  billUrl: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Same object shape as ExpenseService._mapExpense. */
function mapExpense(r: ExpenseSelect) {
  return {
    id: r.id,
    category: r.category ?? '',
    description: r.description,
    vendor: r.vendor ?? '',
    amount: toAmount(r.amount),
    paidById: r.paidById,
    paidByName: r.paidByName ?? '',
    billLink: fileLink(r.billUrl),
    status: r.status,
    createdAt: formatGpmsDate(r.createdAt),
    updatedAt: formatGpmsDate(r.updatedAt),
  };
}

function selectExpenses(db: Db) {
  return db
    .select(expenseColumns)
    .from(expenses)
    .leftJoin(categories, eq(categories.id, expenses.categoryId))
    .leftJoin(users, eq(users.id, expenses.paidById));
}

export async function getCategories(db: Db): Promise<ActionBody> {
  const rows = await db
    .select({ name: categories.name })
    .from(categories)
    .orderBy(asc(categories.id));
  return ok(
    'Categories retrieved',
    rows.map((r) => r.name)
  );
}

function validateExpense(p: Record<string, unknown>): ActionBody | null {
  if (!str(p.category))
    return fail(ERROR_CODES.MISSING_FIELD, 'Category is required');
  if (!str(p.description))
    return fail(ERROR_CODES.MISSING_FIELD, 'Description is required');
  if (!validAmount(p.amount)) {
    return fail(
      ERROR_CODES.INVALID_AMOUNT,
      'Amount must be a valid number between 1 and 9,999,999'
    );
  }
  return null;
}

async function findByTransactionId(db: Db, transactionId: string) {
  const rows = await selectExpenses(db)
    .where(eq(expenses.transactionId, transactionId))
    .limit(1);
  return rows[0] ? mapExpense(rows[0]) : null;
}

class DuplicateTransaction extends Error {}

export async function createExpense(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>,
  files: FileStore
): Promise<ActionBody> {
  // Apps Script had no role check here, so a Viewer could record expenses.
  if (!hasRole(user, ['SuperAdmin', 'Admin', 'Volunteer'])) {
    return fail(
      ERROR_CODES.ROLE_NOT_ALLOWED,
      'Your role cannot record expenses'
    );
  }

  const invalid = validateExpense(payload);
  if (invalid) return invalid;

  const transactionId = str(payload.transactionId);
  if (!transactionId) {
    return fail(
      ERROR_CODES.MISSING_FIELD,
      'Transaction ID is required for idempotency'
    );
  }
  if (!UUID_RE.test(transactionId)) {
    return fail(ERROR_CODES.VALIDATION_ERROR, 'Invalid transaction ID');
  }

  const existing = await findByTransactionId(db, transactionId);
  if (existing) return ok('Expense recorded (idempotent)', existing);

  const categoryName = str(payload.category);
  const [category] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.name, categoryName))
    .limit(1);
  if (!category) {
    return fail(
      ERROR_CODES.INVALID_CATEGORY,
      `Unknown category: ${categoryName}`
    );
  }

  let bill: UploadedFile | null = null;
  const billFile = payload.billFile as Record<string, unknown> | null;
  if (billFile && billFile.base64) {
    const fileError = validateUpload(billFile);
    if (fileError) return fileError;
    try {
      bill = await files.save('expense-bills', billFile);
    } catch (e) {
      return fail(
        ERROR_CODES.UPLOAD_FAILED,
        `Failed to upload bill file: ${e instanceof Error ? e.message : e}`
      );
    }
  }

  const now = new Date();
  try {
    const expenseId = await db.transaction(async (tx) => {
      const eventId = await currentEventId(tx, now);
      const id = await nextId(tx, 'expense', now);
      const inserted = await tx
        .insert(expenses)
        .values({
          id,
          eventId,
          categoryId: category.id,
          description: str(payload.description),
          vendor: str(payload.vendor) || null,
          amount: String(Number(payload.amount)),
          paidById: user.id,
          billUrl: bill?.url ?? null,
          transactionId,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: expenses.transactionId })
        .returning({ id: expenses.id });
      if (inserted.length === 0) throw new DuplicateTransaction();

      await writeAudit(tx, {
        user,
        action: 'createExpense',
        module: 'Expenses',
        recordId: id,
        newValue: JSON.stringify({
          amount: payload.amount,
          category: categoryName,
        }),
      });
      return id;
    });

    return ok('Expense created successfully', {
      id: expenseId,
      category: categoryName,
      description: str(payload.description),
      vendor: str(payload.vendor),
      amount: Number(payload.amount),
      paidBy: user.fullName,
      date: formatGpmsDate(now),
      billLink: fileLink(bill?.url),
    });
  } catch (e) {
    if (bill) await files.remove(bill).catch(() => {});
    if (e instanceof DuplicateTransaction) {
      const again = await findByTransactionId(db, transactionId);
      if (again) return ok('Expense recorded (idempotent)', again);
    }
    throw e;
  }
}

export async function cancelExpense(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  if (!hasRole(user, ['Admin', 'SuperAdmin'])) {
    return fail(
      ERROR_CODES.FORBIDDEN,
      'Access denied. You do not have permission to cancel expenses.'
    );
  }
  const expenseId = str(payload.expenseId);
  if (!expenseId)
    return fail(ERROR_CODES.MISSING_FIELD, 'Expense ID is required');
  const reason = str(payload.cancellationReason);
  if (!reason)
    return fail(ERROR_CODES.MISSING_FIELD, 'Cancellation reason is required');

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ status: expenses.status })
      .from(expenses)
      .where(eq(expenses.id, expenseId))
      .for('update');
    if (!row) return fail(ERROR_CODES.EXPENSE_NOT_FOUND, 'Expense not found');
    if (row.status === 'Cancelled') {
      return fail(ERROR_CODES.INVALID_STATE, 'Expense is already cancelled');
    }
    await tx
      .update(expenses)
      .set({ status: 'Cancelled', cancelReason: reason, updatedAt: new Date() })
      .where(eq(expenses.id, expenseId));
    await writeAudit(tx, {
      user,
      action: 'cancelExpense',
      module: 'Expenses',
      recordId: expenseId,
      newValue: reason,
    });
    return ok('Expense cancelled successfully');
  });
}

const SORTABLE = {
  createdAt: expenses.createdAt,
  amount: expenses.amount,
  category: categories.name,
  description: expenses.description,
  vendor: expenses.vendor,
  paidByName: users.fullName,
  status: expenses.status,
  id: expenses.id,
} as const;

export async function searchExpenses(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  if (!hasRole(user, ['Admin', 'SuperAdmin'])) {
    return fail(
      ERROR_CODES.FORBIDDEN,
      'Access denied. You do not have permission to search expenses.'
    );
  }

  const where: SQL[] = [];
  const status = str(payload.status);
  if (status === 'Active' || status === 'Cancelled') {
    where.push(eq(expenses.status, status));
  } else if (status) {
    where.push(sql`false`);
  }
  if (str(payload.category))
    where.push(eq(categories.name, str(payload.category)));
  const start = istDayBoundary(payload.startDate, 'start');
  if (start) where.push(gte(expenses.createdAt, start));
  const end = istDayBoundary(payload.endDate, 'end');
  if (end) where.push(lte(expenses.createdAt, end));

  const q = str(payload.searchQuery);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(
      or(
        sql`${expenses.id} ilike ${like}`,
        sql`coalesce(${expenses.vendor}, '') ilike ${like}`,
        sql`${expenses.description} ilike ${like}`
      )!
    );
  }

  const sortKey = (str(payload.sortBy) || 'createdAt') as keyof typeof SORTABLE;
  const sortCol = SORTABLE[sortKey] ?? SORTABLE.createdAt;
  const dir = str(payload.sortOrder) === 'asc' ? asc : desc;
  const filtered = and(...where);
  const base = selectExpenses(db)
    .where(filtered)
    .orderBy(dir(sortCol), dir(expenses.id));

  if (payload.exportAll) {
    const rows = await base;
    return ok('Expenses retrieved for export', {
      data: rows.map(mapExpense),
      pagination: null,
    });
  }

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(expenses)
    .leftJoin(categories, eq(categories.id, expenses.categoryId))
    .leftJoin(users, eq(users.id, expenses.paidById))
    .where(filtered);

  const { limit, offset, pagination } = paginate(payload, total);
  const rows = await base.limit(limit).offset(offset);
  return ok('Expenses retrieved', { data: rows.map(mapExpense), pagination });
}

/** Public expense check (QR code). Safe fields only. */
export async function verifyExpense(
  db: Db,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  const expenseId = str(payload.expenseId);
  if (!expenseId)
    return fail(ERROR_CODES.MISSING_FIELD, 'Expense ID is required');

  const [r] = await selectExpenses(db)
    .where(sql`lower(${expenses.id}) = lower(${expenseId})`)
    .limit(1);
  if (!r)
    return fail(ERROR_CODES.EXPENSE_NOT_FOUND, 'Expense record not found');

  return ok('Expense verified successfully', {
    expenseId: r.id,
    category: r.category ?? '',
    description: r.description,
    vendor: r.vendor ?? '',
    amount: toAmount(r.amount),
    paidByName: r.paidByName ?? '',
    date: formatGpmsDate(r.createdAt),
    status: r.status,
    hasBill: !!r.billUrl,
  });
}
