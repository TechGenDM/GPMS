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

/** POST /api/records/donations — search donations. */
export async function POST(req: NextRequest) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();
    const res = await runAction('searchDonations', await readJsonObject(req), {
      email: session.user.email,
      requestId,
      kind: 'read',
    });
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=searchDonations unexpected error:`,
      error
    );
    return internalError();
  }
}
