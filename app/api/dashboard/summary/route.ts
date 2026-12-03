import { auth } from '@/auth';
import { classifyError, generateRequestId } from '@/lib/resilience';
import { runAction } from '@/server/backend/runAction';
import { internalError, sendAction, unauthorized } from '@/server/backend/http';

/** POST /api/dashboard/summary — signed-in dashboard numbers. */
export async function POST() {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();
    const res = await runAction(
      'getDashboardSummary',
      {},
      { email: session.user.email, requestId, kind: 'read' }
    );
    if (!res.body.success && res.body.code) {
      console.error(
        `[GPMS] requestId=${requestId} action=getDashboardSummary backend error category=${classifyError(res.body.code)} code=${res.body.code}`
      );
    }
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=getDashboardSummary unexpected error:`,
      error
    );
    return internalError();
  }
}
