/**
 * Phase 4 sheet import: transform + write + reconcile, on an in-memory
 * Postgres with the real migrations.
 *
 * The workbook below copies the real sheet's quirks (headers not on row 1,
 * header-less Transaction ID columns, phone numbers stored as numbers, India
 * wall-clock dates). Set GPMS_SHEET_XLSX=/path/to/export.xlsx to also run the
 * import against a real download of the sheet.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import readExcelFile from 'read-excel-file/node';
import { auditLogs, donations, users } from '@/db/schema';
import type { Db } from '../backend/db';
import { createTestDb, memoryFiles, uuid } from './testDb';
import {
  transformWorkbook,
  sheetTime,
} from '../../scripts/import-sheet/transform.mjs';
import {
  compareSummaries,
  insertQueries,
  readSummary,
  RESET_QUERIES,
  tableCounts,
} from '../../scripts/import-sheet/database.mjs';
import {
  createDonation,
  searchDonations,
  verifyReceipt,
} from '../services/donations';
import { authenticate } from '../services/users';
import type { AuthUser } from '../backend/types';

type Cell = string | number | boolean | Date | null;
type Query = { text: string; params: unknown[] };

/** The reader returns India wall-clock time as if it were UTC. */
const wall = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) =>
  new Date(Date.UTC(y, mo - 1, d, h, mi, s));

function adapter(db: Db) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = (db as any).$client;
  return {
    query: async (text: string, params: unknown[]) =>
      (await client.query(text, params)).rows,
    transaction: async (qs: Query[]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await client.transaction(async (tx: any) => {
        for (const q of qs) await tx.query(q.text, q.params);
      });
    },
  };
}

const TX1 = '0123f2b9-9efd-4109-a0c8-b8c9c85364f4';
const TX2 = '172a9b13-ad54-4de0-92f0-9d8a26a74c97';

function workbook(): { sheet: string; data: Cell[][] }[] {
  return [
    {
      sheet: 'Users',
      data: [
        [
          'User ID',
          'Full Name',
          'Email',
          'Phone',
          'Role',
          'Status',
          'Created At',
          'Last Login',
        ],
        [
          'USR0001',
          'Owner',
          'Owner@Example.com',
          '9000000001',
          'SuperAdmin',
          'Active',
          wall(2026, 7, 13),
          wall(2026, 8, 31, 17, 14, 17),
        ],
        [
          'USR-20260728-00005',
          'Helper',
          'helper@example.com',
          9000000002,
          'Volunteer',
          'Active',
          wall(2026, 7, 28, 18, 23, 6),
          null,
        ],
      ],
    },
    {
      sheet: 'Settings',
      data: [
        ['Key', 'Value', null, null],
        ['Committee Name', 'Test Committee', null, null],
        ['Year', 2026, null, null],
        ['UPI_PAYMENT_ENABLED', true, null, null],
        [
          'YOUTUBE_LIVE_URL',
          'https://youtu.be/x',
          wall(2026, 8, 11, 17, 26, 15),
          'Owner',
        ],
      ],
    },
    {
      sheet: 'Expenses',
      data: [
        [
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          2500,
        ],
        [
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
        ],
        [
          'Expense ID',
          'Category',
          'Description',
          'Vendor',
          'Amount',
          'Paid By ID',
          'Paid By Name',
          'Bill Link',
          'Status',
          'Created At',
          'Updated At',
          null,
        ],
        [
          'EXP-20260719-00019',
          'Decoration',
          'Lights',
          'Shop',
          2000,
          'USR0001',
          'Owner',
          'https://drive.google.com/file/d/abc/view',
          'Active',
          wall(2026, 7, 19, 15, 33, 38.999),
          wall(2026, 7, 19, 15, 33, 39),
          uuid(),
        ],
        [
          'EXP-20260720-00020',
          'Food',
          'Tea',
          null,
          500,
          'USR-20260728-00005',
          'Helper',
          null,
          'Cancelled',
          wall(2026, 7, 20, 9),
          wall(2026, 7, 20, 10),
          'not-a-uuid',
        ],
      ],
    },
    {
      sheet: 'Donations',
      data: [
        [
          'Donation ID',
          'Receipt ID',
          'Donor Name',
          'Phone',
          'Amount',
          'Payment Mode',
          'UPI Ref',
          'Collector ID',
          'Collector Name',
          'Purpose',
          'Remarks',
          'Status',
          'Created At',
          'Updated At',
          null,
          null,
        ],
        [
          'DON-20260718-00015',
          'RCT-20260718-00015',
          'Donor A',
          1234567890,
          101,
          'Cash',
          null,
          'USR0001',
          'Owner',
          'General Donation',
          null,
          'Active',
          wall(2026, 7, 18, 22, 4, 47),
          wall(2026, 7, 18, 22, 4, 47),
          TX1,
          null,
        ],
        [
          'DON-20260719-00016',
          'RCT-20260719-00016',
          'Donor B',
          null,
          '₹ 1,001.00',
          'UPI',
          null,
          'USR-20260728-00005',
          'Helper',
          null,
          'Cancelled: Wrong amount',
          'Cancelled',
          '19/07/2026 12:11:17',
          '19/07/2026 12:20:00',
          TX2,
          'https://drive.google.com/file/d/proof/view',
        ],
        [
          'DON-20260720-00017',
          'RCT-20260720-00017',
          'Donor C',
          null,
          501.5,
          'Cash',
          null,
          'USR0001',
          'Owner',
          'Prasad',
          'Paid at gate',
          'Active',
          wall(2026, 7, 20, 0, 10),
          null,
          null,
          null,
        ],
      ],
    },
    {
      sheet: 'Categories',
      data: [
        [null, null, null],
        [null, 'Category', 'Description'],
        [null, 'Decoration', null],
        [null, 'Prasad', null],
      ],
    },
    {
      sheet: 'AuditLogs',
      data: [
        [
          'This sheet should never be edited manually.',
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
        ],
        [
          'Log ID',
          'User ID',
          'User Name',
          'Action',
          'Module',
          'Record ID',
          'Old Value',
          'New Value',
          'Timestamp',
        ],
        [
          '5d790f3e-7742-46b4-8487-5a38925c7e2b',
          'USR0001',
          'Owner',
          'login',
          'Auth',
          null,
          null,
          'User authenticated successfully',
          wall(2026, 7, 18, 20, 35, 24),
        ],
        [
          'e8c5657f-41dc-4f25-9e31-ccf07705c5b4',
          'USR-GONE',
          'Old Member',
          'login',
          'Auth',
          null,
          null,
          null,
          wall(2026, 7, 18, 20, 35, 30),
        ],
        [
          '3b10933c-ede9-49f5-b8a2-707dd80ae74c',
          'USR0001',
          'Owner',
          'cancelExpense',
          'Expenses',
          'EXP-20260720-00020',
          null,
          'Duplicate bill',
          wall(2026, 7, 20, 10),
        ],
      ],
    },
    { sheet: 'Backups (Generated)', data: [] },
    {
      sheet: 'Metadata',
      data: [
        [null, null, null],
        [null, 'Metadata', null],
        ['donationCounter', 17, null],
        ['receiptCounter', 17, null],
        ['expenseCounter', 15, null], // lower than EXP-…-00020: must be raised
        ['userCounter', 6, null],
      ],
    },
  ];
}

describe('sheetTime', () => {
  it('reads India wall-clock times into UTC', () => {
    expect(sheetTime(wall(2026, 7, 18, 22, 4, 47))).toBe(
      '2026-07-18T16:34:47.000Z'
    );
    expect(sheetTime(new Date(Date.UTC(2026, 6, 19, 15, 33, 38, 999)))).toBe(
      '2026-07-19T10:03:39.000Z'
    );
    expect(sheetTime('19/07/2026 12:11:17')).toBe('2026-07-19T06:41:17.000Z');
    expect(sheetTime('2026-07-13')).toBe('2026-07-12T18:30:00.000Z');
    expect(sheetTime(null)).toBeNull();
    expect(sheetTime('not a date')).toBeNull();
  });
});

describe('transformWorkbook', () => {
  it('maps every tab and reports what it changed', () => {
    const { data, errors, warnings } = transformWorkbook(workbook());
    expect(errors).toEqual([]);
    expect(data.users.map((u) => u.email)).toEqual([
      'owner@example.com',
      'helper@example.com',
    ]);
    expect(data.users[1].phone).toBe('9000000002');
    expect(data.categories).toEqual(['Decoration', 'Prasad', 'Food']);
    expect(data.donations[1]).toMatchObject({
      amount: '1001.00',
      purpose: 'General',
      status: 'Cancelled',
      cancel_reason: 'Wrong amount',
      remarks: 'Cancelled: Wrong amount',
      proof_url: 'https://drive.google.com/file/d/proof/view',
      transaction_id: TX2,
    });
    expect(data.donations[2]).toMatchObject({
      amount: '501.50',
      transaction_id: null,
    });
    expect(data.expenses[1]).toMatchObject({
      cancel_reason: 'Duplicate bill',
      transaction_id: null,
    });
    expect(data.counters).toEqual({
      donationCounter: 17,
      receiptCounter: 17,
      expenseCounter: 20,
      userCounter: 6,
    });
    expect(data.events).toEqual([{ year: 2026, name: 'Ganesh Puja 2026' }]);
    expect(warnings.join('\n')).toMatch(/category "Food".*will be added/);
    expect(warnings.join('\n')).toMatch(/expenseCounter is 15/);
    expect(warnings.join('\n')).toMatch(/1 rows name a user ID not in Users/);
    expect(warnings.join('\n')).toMatch(/EXP-20260720-00020 transaction ID/);
  });

  it('stops on data the database would reject', () => {
    const wb = workbook();
    const don = wb.find((s) => s.sheet === 'Donations')!.data;
    don[1][4] = 0; // amount
    don[2][7] = 'USR-NOBODY'; // collector
    don.push([...don[3]]); // duplicate ID
    const { errors } = transformWorkbook(wb);
    expect(errors).toHaveLength(3);
    expect(errors.join('\n')).toMatch(/invalid amount/);
    expect(errors.join('\n')).toMatch(/collector "USR-NOBODY" is not in Users/);
    expect(errors.join('\n')).toMatch(/duplicate Donation ID/);
  });
});

describe('import into Postgres', () => {
  it('writes every row and the read-back figures match the sheet', async () => {
    const db = await createTestDb();
    const pg = adapter(db);
    const { data, summary } = transformWorkbook(workbook());
    await pg.transaction(insertQueries(data));

    const rows = compareSummaries(summary, await readSummary(pg));
    expect(rows.filter((r) => !r.ok)).toEqual([]);

    const [d] = await db
      .select()
      .from(donations)
      .where(eq(donations.id, 'DON-20260718-00015'));
    expect(d.createdAt.toISOString()).toBe('2026-07-18T16:34:47.000Z');
    expect(d.phone).toBe('1234567890');
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.id, 'e8c5657f-41dc-4f25-9e31-ccf07705c5b4'));
    expect(log).toMatchObject({ userId: null, userName: 'Old Member' });
  });

  it('works with the app afterwards: sign-in, receipts, search and new IDs', async () => {
    const db = await createTestDb();
    const pg = adapter(db);
    await pg.transaction(insertQueries(transformWorkbook(workbook()).data));

    expect(
      await authenticate(db, { email: 'owner@example.com' })
    ).toMatchObject({ success: true });
    expect(
      await verifyReceipt(db, { receiptId: 'RCT-20260719-00016' })
    ).toMatchObject({
      data: { status: 'Cancelled', amount: 1001, donorName: 'Donor B' },
    });

    const [owner] = await db
      .select()
      .from(users)
      .where(eq(users.id, 'USR0001'));
    const user = { ...owner } as unknown as AuthUser;
    const search = await searchDonations(db, user, { exportAll: true });
    expect((search.data as { data: unknown[] }).data).toHaveLength(3);

    // Counters carry on from the sheet: the next donation is number 18.
    const created = await createDonation(
      db,
      user,
      {
        donorName: 'New',
        amount: 11,
        paymentMode: 'Cash',
        transactionId: uuid(),
      },
      memoryFiles()
    );
    expect(created.data).toMatchObject({
      id: expect.stringMatching(/-00018$/),
      receiptId: expect.stringMatching(/-00018$/),
    });
    // A sheet transaction ID still counts as already used (idempotency).
    const again = await createDonation(
      db,
      user,
      {
        donorName: 'Donor A',
        amount: 101,
        paymentMode: 'Cash',
        transactionId: TX1,
      },
      memoryFiles()
    );
    expect(again).toMatchObject({
      message: 'Donation recorded (idempotent)',
      data: { id: 'DON-20260718-00015' },
    });
  });

  it('refuses existing data unless reset, and keeps audit_logs append-only after a reset', async () => {
    const db = await createTestDb();
    const pg = adapter(db);
    const { data } = transformWorkbook(workbook());
    await pg.transaction(insertQueries(data));
    expect((await tableCounts(pg)).donations).toBe(3);

    // A second import without reset would clash on IDs and roll back entirely.
    await expect(pg.transaction(insertQueries(data))).rejects.toThrow();
    expect((await tableCounts(pg)).donations).toBe(3);

    await pg.transaction([...RESET_QUERIES, ...insertQueries(data)]);
    expect(await tableCounts(pg)).toMatchObject({
      donations: 3,
      audit_logs: 3,
      users: 2,
    });
    await expect(pg.query('delete from audit_logs', [])).rejects.toThrow(
      /append-only/
    );
  });

  it.runIf(process.env.GPMS_SHEET_XLSX)(
    'imports a real sheet download and reconciles',
    async () => {
      const sheets = await readExcelFile(process.env.GPMS_SHEET_XLSX!);
      const { data, summary, errors } = transformWorkbook(sheets);
      expect(errors).toEqual([]);
      const db = await createTestDb();
      const pg = adapter(db);
      await pg.transaction(insertQueries(data));
      const rows = compareSummaries(summary, await readSummary(pg));
      expect(rows.filter((r) => !r.ok)).toEqual([]);
      console.log(`real sheet: ${rows.length} figures match`);
    }
  );
});
