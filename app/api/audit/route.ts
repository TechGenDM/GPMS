import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { generateRequestId } from '@/lib/resilience';
import { runAction } from '@/server/backend/runAction';

/** GET /api/audit?limit=500 — recent audit log rows (not for Volunteers). */
export async function GET(req: NextRequest) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (session.user.role === 'Volunteer') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const limit = parseInt(req.nextUrl.searchParams.get('limit') || '500', 10);
    const res = await runAction(
      'getRecentLogs',
      { limit },
      { email: session.user.email, requestId, kind: 'read' }
    );
    // This route has always reported transport failures as { error }.
    if (res.status !== 200) {
      return NextResponse.json(
        { error: res.body.message },
        { status: res.status }
      );
    }
    return NextResponse.json(res.body);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=getRecentLogs unexpected error:`,
      error
    );
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}
