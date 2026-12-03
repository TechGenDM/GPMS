import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { auditLogs, donations } from '@/db/schema';
import type { Db } from '../backend/db';
import { createTestDb, memoryFiles, seed, USERS, uuid } from '../test/testDb';
import {
  cancelDonation,
  createDonation,
  searchDonations,
  verifyReceipt,
} from './donations';

let db: Db;
let files: ReturnType<typeof memoryFiles>;

beforeEach(async () => {
  db = await createTestDb();
  await seed(db);
  files = memoryFiles();
});

const donation = (over: Record<string, unknown> = {}) => ({
  donorName: 'Ramesh Kumar',
  phone: '9876543210',
  amount: 501,
  paymentMode: 'Cash',
  purpose: 'General',
  transactionId: uuid(),
  ...over,
});

describe('createDonation', () => {
  it('creates a donation with DON/RCT ids and an audit row', async () => {
    const res = await createDonation(db, USERS.volunteer, donation(), files);
    expect(res.success).toBe(true);
    const data = res.data as {
      id: string;
      receiptId: string;
      collectorName: string;
    };
    expect(data.id).toMatch(/^DON-\d{8}-00001$/);
    expect(data.receiptId).toMatch(/^RCT-\d{8}-00001$/);
    expect(data.collectorName).toBe('Volunteer One');

    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.recordId, data.id));
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe('createDonation');
  });

  it('is idempotent: the same transactionId returns the first donation', async () => {
    const p = donation();
    const a = await createDonation(db, USERS.volunteer, p, files);
    const b = await createDonation(db, USERS.volunteer, p, files);
    expect(b.success).toBe(true);
    expect(b.message).toBe('Donation recorded (idempotent)');
    expect((b.data as { id: string }).id).toBe((a.data as { id: string }).id);
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(donations);
    expect(n).toBe(1);
  });

  it('gives 50 parallel saves 50 unique, gapless receipt numbers', async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        createDonation(db, USERS.volunteer, donation(), files)
      )
    );
    expect(results.every((r) => r.success)).toBe(true);
    const numbers = results
      .map((r) => Number((r.data as { receiptId: string }).receiptId.slice(-5)))
      .sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it('rejects bad input with the same codes as Apps Script', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ donorName: '' }, 'MISSING_FIELD'],
      [{ amount: 0 }, 'INVALID_AMOUNT'],
      [{ amount: 10_000_000 }, 'INVALID_AMOUNT'],
      [{ amount: 'abc' }, 'INVALID_AMOUNT'],
      [{ phone: '12345' }, 'VALIDATION_ERROR'],
      [{ paymentMode: '' }, 'MISSING_FIELD'],
      [{ transactionId: '' }, 'MISSING_FIELD'],
    ];
    for (const [over, code] of cases) {
      const res = await createDonation(
        db,
        USERS.volunteer,
        donation(over),
        files
      );
      expect(res, JSON.stringify(over)).toMatchObject({ success: false, code });
    }
  });

  it('does not let a Viewer record donations', async () => {
    const res = await createDonation(db, USERS.viewer, donation(), files);
    expect(res).toMatchObject({ success: false, code: 'ROLE_NOT_ALLOWED' });
  });

  it('saves a UPI proof and links it through /api/files', async () => {
    const res = await createDonation(
      db,
      USERS.volunteer,
      donation({
        paymentMode: 'UPI',
        paymentProofFile: {
          base64: 'aGVsbG8=',
          mimeType: 'image/png',
          name: 'proof.png',
        },
      }),
      files
    );
    expect(res.success).toBe(true);
    expect(files.saved).toHaveLength(1);
    const search = await searchDonations(db, USERS.admin, {});
    const row = (search.data as { data: { paymentProofLink: string }[] })
      .data[0];
    expect(row.paymentProofLink).toBe(`/api/files/${files.saved[0].pathname}`);
  });

  it('rejects a file of the wrong type', async () => {
    const res = await createDonation(
      db,
      USERS.volunteer,
      donation({
        paymentProofFile: {
          base64: 'aGVsbG8=',
          mimeType: 'text/html',
          name: 'x.html',
        },
      }),
      files
    );
    expect(res).toMatchObject({ success: false, code: 'INVALID_FILE_TYPE' });
    expect(files.saved).toHaveLength(0);
  });
});

describe('cancelDonation', () => {
  it('lets an admin cancel, keeps the note in remarks and audits it', async () => {
    const created = await createDonation(
      db,
      USERS.volunteer,
      donation({ remarks: 'Paid at gate' }),
      files
    );
    const id = (created.data as { id: string }).id;
    const res = await cancelDonation(db, USERS.admin, {
      donationId: id,
      cancellationReason: 'Duplicate entry',
    });
    expect(res.success).toBe(true);
    const [row] = await db.select().from(donations).where(eq(donations.id, id));
    expect(row.status).toBe('Cancelled');
    expect(row.cancelReason).toBe('Duplicate entry');
    expect(row.remarks).toBe('Paid at gate | Cancelled: Duplicate entry');
    const again = await cancelDonation(db, USERS.admin, {
      donationId: id,
      cancellationReason: 'x',
    });
    expect(again).toMatchObject({ success: false, code: 'INVALID_STATE' });
  });

  it('does not let a Volunteer cancel', async () => {
    const created = await createDonation(
      db,
      USERS.volunteer,
      donation(),
      files
    );
    const res = await cancelDonation(db, USERS.volunteer, {
      donationId: (created.data as { id: string }).id,
      cancellationReason: 'x',
    });
    expect(res).toMatchObject({ success: false, code: 'ROLE_NOT_ALLOWED' });
  });

  it('needs a reason and an existing donation', async () => {
    expect(
      await cancelDonation(db, USERS.admin, { donationId: 'DON-1' })
    ).toMatchObject({ code: 'MISSING_FIELD' });
    expect(
      await cancelDonation(db, USERS.admin, {
        donationId: 'DON-404',
        cancellationReason: 'x',
      })
    ).toMatchObject({ code: 'DONATION_NOT_FOUND' });
  });
});

describe('searchDonations', () => {
  beforeEach(async () => {
    await createDonation(
      db,
      USERS.volunteer,
      donation({ donorName: 'Asha Devi', amount: 100 }),
      files
    );
    await createDonation(
      db,
      USERS.volunteer,
      donation({
        donorName: 'Bharat',
        amount: 300,
        paymentMode: 'UPI',
        phone: '',
      }),
      files
    );
    await createDonation(
      db,
      USERS.admin,
      donation({ donorName: 'Chandan', amount: 200 }),
      files
    );
  });

  it('paginates with the Apps Script pagination block', async () => {
    const res = await searchDonations(db, USERS.volunteer, {
      page: 1,
      limit: 2,
    });
    const data = res.data as {
      data: unknown[];
      pagination: Record<string, unknown>;
    };
    expect(data.data).toHaveLength(2);
    expect(data.pagination).toEqual({
      totalRecords: 3,
      page: 1,
      limit: 2,
      totalPages: 2,
      hasNext: true,
      hasPrevious: false,
    });
  });

  it('filters by mode and text, and sorts by amount', async () => {
    const upi = await searchDonations(db, USERS.volunteer, {
      paymentMode: 'UPI',
    });
    expect(
      (upi.data as { data: { donorName: string }[] }).data.map(
        (d) => d.donorName
      )
    ).toEqual(['Bharat']);

    const text = await searchDonations(db, USERS.volunteer, {
      searchQuery: 'asha',
    });
    expect((text.data as { data: unknown[] }).data).toHaveLength(1);

    const sorted = await searchDonations(db, USERS.volunteer, {
      sortBy: 'amount',
      sortOrder: 'asc',
    });
    expect(
      (sorted.data as { data: { amount: number }[] }).data.map((d) => d.amount)
    ).toEqual([100, 200, 300]);
  });

  it('treats % in the search text literally', async () => {
    const res = await searchDonations(db, USERS.volunteer, {
      searchQuery: '%',
    });
    expect((res.data as { data: unknown[] }).data).toHaveLength(0);
  });

  it('returns everything for export', async () => {
    const res = await searchDonations(db, USERS.volunteer, { exportAll: true });
    expect(res.data).toMatchObject({ pagination: null });
    expect((res.data as { data: unknown[] }).data).toHaveLength(3);
  });
});

describe('verifyReceipt', () => {
  it('returns only public-safe fields, case-insensitively', async () => {
    const created = await createDonation(
      db,
      USERS.volunteer,
      donation(),
      files
    );
    const receiptId = (created.data as { receiptId: string }).receiptId;
    const res = await verifyReceipt(db, { receiptId: receiptId.toLowerCase() });
    expect(res.success).toBe(true);
    expect(res.data).not.toHaveProperty('phone');
    expect(res.data).toMatchObject({
      receiptId,
      donorName: 'Ramesh Kumar',
      amount: 501,
      status: 'Active',
    });
  });

  it('reports not found', async () => {
    expect(await verifyReceipt(db, { receiptId: 'RCT-0' })).toMatchObject({
      code: 'DONATION_NOT_FOUND',
    });
  });
});
