import { NextResponse } from 'next/server';
import { generateRequestId } from '@/lib/resilience';
import { runAction } from '@/server/backend/runAction';
import { internalError, sendAction } from '@/server/backend/http';

/**
 * Public, unauthenticated proxy used by the /verify pages.
 *
 * SECURITY: only the read-only public actions below may pass. Every other
 * action must go through its own authenticated API route, which passes the
 * signed-in user's email server-side. Forwarding arbitrary actions here would
 * let anyone act as any user.
 */
const PUBLIC_ACTIONS = new Set([
  'verifyReceipt',
  'verifyExpense',
  'getPublicDashboard',
]);

export async function POST(request: Request) {
  const requestId = generateRequestId();
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, message: 'Invalid request body' },
        { status: 400 }
      );
    }

    const { action, payload } = (body ?? {}) as {
      action?: unknown;
      payload?: unknown;
    };

    if (typeof action !== 'string' || !PUBLIC_ACTIONS.has(action)) {
      return NextResponse.json(
        { success: false, message: 'Action not allowed' },
        { status: 403 }
      );
    }

    const safePayload =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};

    const res = await runAction(action, safePayload, {
      email: null,
      requestId,
      kind: 'read',
    });
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS Proxy] requestId=${requestId} unexpected error:`,
      error
    );
    return internalError();
  }
}
