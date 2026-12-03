import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { generateRequestId } from '@/lib/resilience';
import { runAction } from '@/server/backend/runAction';
import {
  internalError,
  readJsonObject,
  sendAction,
  unauthorized,
} from '@/server/backend/http';

/** POST /api/records/cancel — cancel a donation or expense (admins only). */
export async function POST(req: NextRequest) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();

    if (session.user.role !== 'Admin' && session.user.role !== 'SuperAdmin') {
      return NextResponse.json(
        {
          success: false,
          message: 'Forbidden. Only admins can cancel records.',
        },
        { status: 403 }
      );
    }

    const body = await readJsonObject(req);
    const action = body.type === 'expense' ? 'cancelExpense' : 'cancelDonation';
    const res = await runAction(
      action,
      {
        donationId: body.donationId,
        expenseId: body.expenseId,
        cancellationReason: body.cancellationReason,
      },
      { email: session.user.email, requestId, kind: 'mutation' }
    );
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=cancel unexpected error:`,
      error
    );
    return internalError();
  }
}
