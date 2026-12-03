import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { generateRequestId } from '@/lib/resilience';
import { runAction } from '@/server/backend/runAction';
import {
  internalError,
  readJsonObject,
  sendAction,
  unauthorized,
} from '@/server/backend/http';

/** POST /api/donations/create — mutation, never retried. */
export async function POST(request: NextRequest) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();

    const body = await readJsonObject(request);
    const res = await runAction(
      'createDonation',
      {
        donorName: body.donorName,
        phone: body.phone || '',
        amount: body.amount,
        paymentMode: body.paymentMode,
        purpose: body.purpose || '',
        remarks: body.remarks || '',
        transactionId: body.transactionId, // backend idempotency key
        paymentProofFile: body.paymentProofFile || null, // UPI proof (base64)
      },
      { email: session.user.email, requestId, kind: 'mutation' }
    );
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=createDonation unexpected error:`,
      error
    );
    return internalError();
  }
}
