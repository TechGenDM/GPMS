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

/** POST /api/records/expenses — search expenses (admins only). */
export async function POST(req: NextRequest) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();
    if (session.user.role !== 'Admin' && session.user.role !== 'SuperAdmin') {
      return NextResponse.json(
        {
          success: false,
          message: 'Forbidden. Only admins can search expenses.',
        },
        { status: 403 }
      );
    }
    const res = await runAction('searchExpenses', await readJsonObject(req), {
      email: session.user.email,
      requestId,
      kind: 'read',
    });
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=searchExpenses unexpected error:`,
      error
    );
    return internalError();
  }
}
