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

/** POST /api/expenses/create — mutation, never retried. */
export async function POST(request: NextRequest) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();

    const body = await readJsonObject(request);
    const res = await runAction(
      'createExpense',
      {
        category: body.category,
        description: body.description,
        amount: body.amount,
        vendor: body.vendor || '',
        billLink: body.billLink || '',
        billFile: body.billFile || null,
        transactionId: body.transactionId,
      },
      { email: session.user.email, requestId, kind: 'mutation' }
    );
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=createExpense unexpected error:`,
      error
    );
    return internalError();
  }
}
