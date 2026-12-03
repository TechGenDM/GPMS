/**
 * Donations (Postgres). Mirrors apps-script/DonationService.gs for the actions
 * the app uses: create, cancel, search and the public receipt check.
 *
 * What the database now guarantees (Apps Script did these by hand):
 * - create is one transaction: donation ID, receipt ID, row and audit entry
 *   are saved together or not at all;
 * - a repeated transactionId can never insert twice (UNIQUE constraint);
 * - receipt numbers come from a locked counter row, so they never repeat.
 */
import { and, asc, desc, eq, gte, lte, or, sql, type SQL } from 'drizzle-orm';
import { donations, users } from '@/db/schema';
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

const donationColumns = {
  id: donations.id,
  receiptId: donations.receiptId,
  donorName: donations.donorName,
  phone: donations.phone,
  amount: donations.amount,
  paymentMode: donations.paymentMode,
  upiRef: donations.upiRef,
  collectorId: donations.collectorId,
  collectorName: users.fullName,
  purpose: donations.purpose,
  remarks: donations.remarks,
  status: donations.status,
  createdAt: donations.createdAt,
  updatedAt: donations.updatedAt,
  proofUrl: donations.proofUrl,
};

interface DonationSelect {
  id: string;
  receiptId: string;
  donorName: string;
  phone: string | null;
  amount: string;
  paymentMode: string;
  upiRef: string | null;
  collectorId: string;
  collectorName: string | null;
  purpose: string;
  remarks: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  proofUrl: string | null;
}

/** Same object shape as DonationService._mapDonation. */
function mapDonation(r: DonationSelect) {
  return {
    id: r.id,
    receiptId: r.receiptId,
    donorName: r.donorName,
    phone: r.phone ?? '',
    amount: toAmount(r.amount),
    paymentMode: r.paymentMode,
    upiRef: r.upiRef ?? '',
    collectorId: r.collectorId,
    collectorName: r.collectorName ?? '',
    purpose: r.purpose,
    remarks: r.remarks ?? '',
    status: r.status,
    createdAt: formatGpmsDate(r.createdAt),
    updatedAt: formatGpmsDate(r.updatedAt),
    paymentProofLink: fileLink(r.proofUrl),
  };
}

function selectDonations(db: Db) {
  return db
    .select(donationColumns)
    .from(donations)
    .leftJoin(users, eq(users.id, donations.collectorId));
}

function validateDonation(p: Record<string, unknown>): ActionBody | null {
  if (!str(p.donorName))
    return fail(ERROR_CODES.MISSING_FIELD, 'Donor name is required');
  if (!validAmount(p.amount)) {
    return fail(
      ERROR_CODES.INVALID_AMOUNT,
      'Amount must be a valid number between 1 and 9,999,999'
    );
  }
  const phone = str(p.phone);
  if (phone && !/^[6-9]\d{9}$/.test(phone)) {
    return fail(
      ERROR_CODES.VALIDATION_ERROR,
      'Please enter a valid 10-digit mobile number'
    );
  }
  const mode = str(p.paymentMode);
  if (!mode) return fail(ERROR_CODES.MISSING_FIELD, 'Payment mode is required');
  if (mode !== 'Cash' && mode !== 'UPI') {
    return fail(
      ERROR_CODES.VALIDATION_ERROR,
      'Payment mode must be Cash or UPI'
    );
  }
  return null;
}

async function findByTransactionId(db: Db, transactionId: string) {
  const rows = await selectDonations(db)
    .where(eq(donations.transactionId, transactionId))
    .limit(1);
  return rows[0] ? mapDonation(rows[0]) : null;
}

export async function createDonation(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>,
  files: FileStore
): Promise<ActionBody> {
  // Apps Script had no role check here, so a Viewer could create donations.
  if (!hasRole(user, ['SuperAdmin', 'Admin', 'Volunteer'])) {
    return fail(
      ERROR_CODES.ROLE_NOT_ALLOWED,
      'Your role cannot record donations'
    );
  }

  const invalid = validateDonation(payload);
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

  // Fast path: this save already happened (double tap, retry).
  const existing = await findByTransactionId(db, transactionId);
  if (existing) return ok('Donation recorded (idempotent)', existing);

  // Slow upload happens before the transaction, as in Apps Script.
  let proof: UploadedFile | null = null;
  const proofFile = payload.paymentProofFile as Record<string, unknown> | null;
  if (proofFile && proofFile.base64) {
    const fileError = validateUpload(proofFile);
    if (fileError) return fileError;
    try {
      proof = await files.save('donation-proofs', proofFile);
    } catch (e) {
      return fail(
        ERROR_CODES.UPLOAD_FAILED,
        `Failed to upload payment proof: ${e instanceof Error ? e.message : e}`
      );
    }
  }

  const now = new Date();
  try {
    const created = await db.transaction(async (tx) => {
      const eventId = await currentEventId(tx, now);
      const donationId = await nextId(tx, 'donation', now);
      const receiptId = await nextId(tx, 'receipt', now);

      const inserted = await tx
        .insert(donations)
        .values({
          id: donationId,
          receiptId,
          eventId,
          donorName: str(payload.donorName),
          phone: str(payload.phone) || null,
          amount: String(Number(payload.amount)),
          paymentMode: str(payload.paymentMode) as 'Cash' | 'UPI',
          collectorId: user.id,
          purpose: str(payload.purpose) || 'General',
          remarks: str(payload.remarks) || null,
          proofUrl: proof?.url ?? null,
          transactionId,
          createdAt: now,
          updatedAt: now,
        })
        // A concurrent save with the same transactionId won the race:
        // insert nothing, which rolls back the counters used above.
        .onConflictDoNothing({ target: donations.transactionId })
        .returning({ id: donations.id });

      if (inserted.length === 0) {
        throw new DuplicateTransaction();
      }

      await writeAudit(tx, {
        user,
        action: 'createDonation',
        module: 'Donations',
        recordId: donationId,
        newValue: JSON.stringify({
          amount: payload.amount,
          donor: payload.donorName,
          mode: payload.paymentMode,
          hasProof: !!proof,
        }),
      });

      return { id: donationId, receiptId };
    });

    return ok('Donation created successfully', {
      ...created,
      collectorName: user.fullName,
      createdAt: formatGpmsDate(now),
    });
  } catch (e) {
    if (proof) await files.remove(proof).catch(() => {});
    if (e instanceof DuplicateTransaction) {
      const again = await findByTransactionId(db, transactionId);
      if (again) return ok('Donation recorded (idempotent)', again);
    }
    throw e;
  }
}

class DuplicateTransaction extends Error {}

export async function cancelDonation(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  const donationId = str(payload.donationId);
  if (!donationId)
    return fail(ERROR_CODES.MISSING_FIELD, 'Donation ID is required');
  const reason = str(payload.cancellationReason);
  if (!reason)
    return fail(ERROR_CODES.MISSING_FIELD, 'Cancellation reason is required');
  if (!hasRole(user, ['Admin', 'SuperAdmin'])) {
    return fail(
      ERROR_CODES.ROLE_NOT_ALLOWED,
      'Only admins can cancel donations'
    );
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ status: donations.status, remarks: donations.remarks })
      .from(donations)
      .where(eq(donations.id, donationId))
      .for('update');
    if (!row) return fail(ERROR_CODES.DONATION_NOT_FOUND, 'Donation not found');
    if (row.status === 'Cancelled') {
      return fail(ERROR_CODES.INVALID_STATE, 'Donation is already cancelled');
    }

    // Keep the "Cancelled: reason" note in remarks, as the sheet did.
    const remarks = row.remarks
      ? `${row.remarks} | Cancelled: ${reason}`
      : `Cancelled: ${reason}`;

    await tx
      .update(donations)
      .set({
        status: 'Cancelled',
        cancelReason: reason,
        remarks,
        updatedAt: new Date(),
      })
      .where(eq(donations.id, donationId));

    await writeAudit(tx, {
      user,
      action: 'cancelDonation',
      module: 'Donations',
      recordId: donationId,
      newValue: reason,
    });
    return ok('Donation cancelled successfully');
  });
}

const SORTABLE = {
  createdAt: donations.createdAt,
  amount: donations.amount,
  donorName: donations.donorName,
  receiptId: donations.receiptId,
  paymentMode: donations.paymentMode,
  purpose: donations.purpose,
  status: donations.status,
  collectorName: users.fullName,
  id: donations.id,
} as const;

export async function searchDonations(
  db: Db,
  _user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  const where: SQL[] = [];
  const status = str(payload.status);
  if (status === 'Active' || status === 'Cancelled') {
    where.push(eq(donations.status, status));
  } else if (status) {
    where.push(sql`false`);
  }
  if (str(payload.purpose))
    where.push(eq(donations.purpose, str(payload.purpose)));
  const mode = str(payload.paymentMode);
  if (mode === 'Cash' || mode === 'UPI') {
    where.push(eq(donations.paymentMode, mode));
  } else if (mode) {
    where.push(sql`false`);
  }
  const start = istDayBoundary(payload.startDate, 'start');
  if (start) where.push(gte(donations.createdAt, start));
  const end = istDayBoundary(payload.endDate, 'end');
  if (end) where.push(lte(donations.createdAt, end));

  const q = str(payload.searchQuery);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(
      or(
        sql`${donations.receiptId} ilike ${like}`,
        sql`${donations.donorName} ilike ${like}`,
        sql`coalesce(${donations.phone}, '') ilike ${like}`
      )!
    );
  }

  const sortKey = (str(payload.sortBy) || 'createdAt') as keyof typeof SORTABLE;
  const sortCol = SORTABLE[sortKey] ?? SORTABLE.createdAt;
  const dir = str(payload.sortOrder) === 'asc' ? asc : desc;

  const filtered = and(...where);
  const base = selectDonations(db)
    .where(filtered)
    .orderBy(dir(sortCol), dir(donations.id));

  if (payload.exportAll) {
    const rows = await base;
    return ok('Donations retrieved for export', {
      data: rows.map(mapDonation),
      pagination: null,
    });
  }

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(donations)
    .leftJoin(users, eq(users.id, donations.collectorId))
    .where(filtered);

  const { limit, offset, pagination } = paginate(payload, total);
  const rows = await base.limit(limit).offset(offset);
  return ok('Donations retrieved', {
    data: rows.map(mapDonation),
    pagination,
  });
}

/** Public receipt check (QR code). Returns only safe fields — no phone. */
export async function verifyReceipt(
  db: Db,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  const receiptId = str(payload.receiptId);
  if (!receiptId)
    return fail(ERROR_CODES.MISSING_FIELD, 'Receipt ID is required');

  const [r] = await selectDonations(db)
    .where(sql`lower(${donations.receiptId}) = lower(${receiptId})`)
    .limit(1);
  if (!r) return fail(ERROR_CODES.DONATION_NOT_FOUND, 'Receipt not found');

  const safe = {
    donationId: r.id,
    receiptId: r.receiptId,
    donorName: r.donorName,
    amount: toAmount(r.amount),
    paymentMode: r.paymentMode,
    collectorName: r.collectorName ?? '',
    purpose: r.purpose,
    status: r.status,
    createdAt: formatGpmsDate(r.createdAt),
  };
  return ok(
    safe.status === 'Cancelled' ? 'Receipt is cancelled' : 'Receipt verified',
    safe
  );
}
