import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs } from '@/db/schema';
import type { Db } from '../backend/db';
import { createTestDb, memoryFiles, seed, USERS, uuid } from '../test/testDb';
import {
  getAnnouncementConfig,
  getLiveDarshanConfig,
  getUpiPaymentConfig,
  updateSetting,
} from './settings';
import {
  getDashboardSummary,
  getPublicDashboard,
  getRecentLogs,
  logExport,
} from './dashboard';
import { cancelDonation, createDonation } from './donations';
import { createExpense } from './expenses';

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  await seed(db);
});

describe('settings', () => {
  it('applies the per-key role rules', async () => {
    expect(
      await updateSetting(db, USERS.volunteer, { key: 'YEAR', value: '2027' })
    ).toMatchObject({ code: 'FORBIDDEN' });
    expect(
      await updateSetting(db, USERS.volunteer, {
        key: 'UPI_PAYMENT_ID',
        value: 'x@upi',
      })
    ).toMatchObject({ code: 'FORBIDDEN' });
    expect(
      await updateSetting(db, USERS.admin, {
        key: 'UPI_PAYMENT_ID',
        value: 'puja@upi',
      })
    ).toMatchObject({ success: true });
    expect(
      await updateSetting(db, USERS.volunteer, {
        key: 'YOUTUBE_LIVE_URL',
        value: 'https://youtu.be/abc',
      })
    ).toMatchObject({ success: true });
  });

  it('validates YouTube URLs and announcements', async () => {
    expect(
      await updateSetting(db, USERS.admin, {
        key: 'YOUTUBE_LIVE_URL',
        value: 'https://evil.example',
      })
    ).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(
      await updateSetting(db, USERS.admin, {
        key: 'PUBLIC_ANNOUNCEMENT',
        value: '{bad json',
      })
    ).toMatchObject({ code: 'VALIDATION_ERROR' });
    const ok = await updateSetting(db, USERS.admin, {
      key: 'PUBLIC_ANNOUNCEMENT',
      value: JSON.stringify({ text: 'Aarti at 7 PM', date: '2026-09-05' }),
    });
    expect(ok.success).toBe(true);
    const cfg = await getAnnouncementConfig(db, USERS.volunteer);
    expect(cfg.data).toMatchObject({
      announcement: { text: 'Aarti at 7 PM' },
      updatedBy: 'Admin One',
    });
  });

  it('reads back configs and audits old/new values', async () => {
    await updateSetting(db, USERS.admin, {
      key: 'YOUTUBE_LIVE_URL',
      value: ' https://youtu.be/one ',
    });
    await updateSetting(db, USERS.admin, {
      key: 'YOUTUBE_LIVE_URL',
      value: 'https://youtu.be/two',
    });
    expect(
      (await getLiveDarshanConfig(db, USERS.volunteer)).data
    ).toMatchObject({ youtubeUrl: 'https://youtu.be/two' });

    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'updateSetting'));
    expect(logs[1]).toMatchObject({
      oldValue: 'https://youtu.be/one',
      newValue: 'https://youtu.be/two',
    });

    await updateSetting(db, USERS.admin, {
      key: 'UPI_PAYMENT_ENABLED',
      value: 'TRUE',
    });
    expect((await getUpiPaymentConfig(db, USERS.volunteer)).data).toMatchObject(
      { enabled: true, upiId: '' }
    );
    expect(await getUpiPaymentConfig(db, USERS.viewer)).toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});

describe('dashboard and audit', () => {
  it('sums only active records and splits cash/UPI', async () => {
    const files = memoryFiles();
    const d = (amount: number, paymentMode: string) => ({
      donorName: 'D',
      amount,
      paymentMode,
      transactionId: uuid(),
    });
    await createDonation(db, USERS.volunteer, d(1000, 'Cash'), files);
    await createDonation(db, USERS.volunteer, d(250.25, 'UPI'), files);
    const cancelled = await createDonation(
      db,
      USERS.volunteer,
      d(9999, 'Cash'),
      files
    );
    await cancelDonation(db, USERS.admin, {
      donationId: (cancelled.data as { id: string }).id,
      cancellationReason: 'test',
    });
    await createExpense(
      db,
      USERS.volunteer,
      {
        category: 'Sound',
        description: 'DJ',
        amount: 400.1,
        transactionId: uuid(),
      },
      files
    );

    const res = await getDashboardSummary(db, USERS.viewer);
    const summary = (res.data as { summary: Record<string, unknown> }).summary;
    expect(summary).toMatchObject({
      donations: { total: 1250.25, today: 1250.25, cash: 1000, upi: 250.25 },
      expenses: { total: 400.1, today: 400.1 },
      expensesByCategory: { Sound: 400.1 },
      balance: 850.15,
    });
    const activity = (res.data as { recentActivity: { type: string }[] })
      .recentActivity;
    expect(activity).toHaveLength(3);
    expect(activity[0].type).toBe('Expense');

    const pub = await getPublicDashboard(db);
    expect(pub.data).toMatchObject({
      committeeName: 'Our Committee',
      totalCollection: 1250.25,
      balance: 850.15,
    });
  });

  it('reads the sheet-style "Committee Name" and "Year" keys too', async () => {
    const before = await getPublicDashboard(db);
    expect(before.data).toMatchObject({
      committeeName: 'Our Committee',
      year: String(new Date().getFullYear()),
    });
    await updateSetting(db, USERS.superAdmin, {
      key: 'Committee Name',
      value: 'Ganesh Puja Committee',
    });
    await updateSetting(db, USERS.superAdmin, { key: 'Year', value: 2026 });
    expect((await getPublicDashboard(db)).data).toMatchObject({
      committeeName: 'Ganesh Puja Committee',
      year: '2026',
    });
    // The app's own keys win when both exist.
    await updateSetting(db, USERS.superAdmin, { key: 'YEAR', value: '2027' });
    expect((await getPublicDashboard(db)).data).toMatchObject({ year: '2027' });
  });

  it('shows audit logs newest first to admins only, and logs exports', async () => {
    await logExport(db, USERS.admin, { module: 'Donations', format: 'PDF' });
    expect(await getRecentLogs(db, USERS.volunteer, {})).toMatchObject({
      code: 'FORBIDDEN',
    });
    const res = await getRecentLogs(db, USERS.admin, { limit: 10 });
    expect(
      (res.data as { action: string; newValue: string }[])[0]
    ).toMatchObject({
      action: 'export',
      newValue: 'Exported PDF',
      userName: 'Admin One',
    });
  });
});
