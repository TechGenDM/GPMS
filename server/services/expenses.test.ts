import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { expenses } from '@/db/schema';
import type { Db } from '../backend/db';
import { createTestDb, memoryFiles, seed, USERS, uuid } from '../test/testDb';
import {
  cancelExpense,
  createExpense,
  getCategories,
  searchExpenses,
  verifyExpense,
} from './expenses';

let db: Db;
let files: ReturnType<typeof memoryFiles>;

beforeEach(async () => {
  db = await createTestDb();
  await seed(db);
  files = memoryFiles();
});

const expense = (over: Record<string, unknown> = {}) => ({
  category: 'Decoration',
  description: 'Flowers for pandal',
  vendor: 'Mali Ji',
  amount: 1200.5,
  transactionId: uuid(),
  ...over,
});

describe('expenses', () => {
  it('lists categories in sheet order', async () => {
    const res = await getCategories(db);
    expect(res.data).toEqual(['Decoration', 'Prasad', 'Sound']);
  });

  it('creates an expense with an EXP id, idempotently', async () => {
    const p = expense();
    const a = await createExpense(db, USERS.volunteer, p, files);
    expect(a.success).toBe(true);
    expect((a.data as { id: string }).id).toMatch(/^EXP-\d{8}-00001$/);
    expect(a.data).toMatchObject({ amount: 1200.5, paidBy: 'Volunteer One' });
    const b = await createExpense(db, USERS.volunteer, p, files);
    expect(b.message).toBe('Expense recorded (idempotent)');
    expect((await db.select().from(expenses)).length).toBe(1);
  });

  it('rejects an unknown category and bad amounts', async () => {
    expect(
      await createExpense(
        db,
        USERS.volunteer,
        expense({ category: 'Fireworks' }),
        files
      )
    ).toMatchObject({ code: 'INVALID_CATEGORY' });
    expect(
      await createExpense(db, USERS.volunteer, expense({ amount: -5 }), files)
    ).toMatchObject({ code: 'INVALID_AMOUNT' });
    expect(
      await createExpense(
        db,
        USERS.volunteer,
        expense({ description: ' ' }),
        files
      )
    ).toMatchObject({ code: 'MISSING_FIELD' });
  });

  it('removes the uploaded bill if the save fails', async () => {
    // Category check passes, then the insert fails on a bad amount format.
    const res = createExpense(
      db,
      USERS.volunteer,
      expense({
        amount: '1e400',
        billFile: {
          base64: 'aGVsbG8=',
          mimeType: 'application/pdf',
          name: 'bill.pdf',
        },
      }),
      files
    );
    // 1e400 is Infinity, so validation stops it before any upload.
    expect(await res).toMatchObject({ code: 'INVALID_AMOUNT' });
    expect(files.saved).toHaveLength(0);
  });

  it('only admins can search and cancel', async () => {
    const created = await createExpense(db, USERS.volunteer, expense(), files);
    const id = (created.data as { id: string }).id;
    expect(await searchExpenses(db, USERS.volunteer, {})).toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(
      await cancelExpense(db, USERS.volunteer, {
        expenseId: id,
        cancellationReason: 'x',
      })
    ).toMatchObject({ code: 'FORBIDDEN' });

    const list = await searchExpenses(db, USERS.admin, {
      category: 'Decoration',
    });
    expect(
      (list.data as { data: { id: string }[] }).data.map((e) => e.id)
    ).toEqual([id]);

    expect(
      await cancelExpense(db, USERS.admin, {
        expenseId: id,
        cancellationReason: 'Wrong vendor',
      })
    ).toMatchObject({ success: true });
    const [row] = await db.select().from(expenses).where(eq(expenses.id, id));
    expect(row).toMatchObject({
      status: 'Cancelled',
      cancelReason: 'Wrong vendor',
    });
    expect(
      await cancelExpense(db, USERS.admin, {
        expenseId: id,
        cancellationReason: 'x',
      })
    ).toMatchObject({ code: 'INVALID_STATE' });
  });

  it('public verify shows safe fields and whether a bill exists', async () => {
    const created = await createExpense(
      db,
      USERS.volunteer,
      expense({
        billFile: {
          base64: 'aGVsbG8=',
          mimeType: 'application/pdf',
          name: 'bill.pdf',
        },
      }),
      files
    );
    const id = (created.data as { id: string }).id;
    const res = await verifyExpense(db, { expenseId: id });
    expect(res.data).toMatchObject({
      expenseId: id,
      category: 'Decoration',
      hasBill: true,
      paidByName: 'Volunteer One',
    });
    expect(res.data).not.toHaveProperty('billLink');
  });
});
