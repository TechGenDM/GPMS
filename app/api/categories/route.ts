import { auth } from '@/auth';
import { generateRequestId } from '@/lib/resilience';
import { runAction } from '@/server/backend/runAction';
import { internalError, sendAction, unauthorized } from '@/server/backend/http';

/** GET /api/categories — expense category names. */
export async function GET() {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();
    const res = await runAction(
      'getCategories',
      {},
      { email: session.user.email, requestId, kind: 'read' }
    );
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=getCategories unexpected error:`,
      error
    );
    return internalError();
  }
}
