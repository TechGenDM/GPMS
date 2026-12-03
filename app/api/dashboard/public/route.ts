import { classifyError, generateRequestId } from '@/lib/resilience';
import { runAction } from '@/server/backend/runAction';
import { internalError, sendAction } from '@/server/backend/http';

/** GET /api/dashboard/public — public totals, no sign-in. */
export async function GET() {
  const requestId = generateRequestId();
  try {
    const res = await runAction(
      'getPublicDashboard',
      {},
      { email: null, requestId, kind: 'read' }
    );
    if (!res.body.success && res.body.code) {
      console.error(
        `[GPMS] requestId=${requestId} action=getPublicDashboard backend error category=${classifyError(res.body.code)} code=${res.body.code}`
      );
    }
    return sendAction(res, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=getPublicDashboard unexpected error:`,
      error
    );
    return internalError();
  }
}
