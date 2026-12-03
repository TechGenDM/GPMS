import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { generateRequestId } from '@/lib/resilience';
import { runAction } from '@/server/backend/runAction';
import { readJsonObject } from '@/server/backend/http';

/** POST /api/audit/export — records that someone exported data. */
export async function POST(req: NextRequest) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (session.user.role === 'Volunteer') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await readJsonObject(req);
    const res = await runAction(
      'logExport',
      {
        module: body.module || 'Audit Logs',
        format: body.format || 'CSV',
      },
      { email: session.user.email, requestId, kind: 'mutation' }
    );
    if (res.status !== 200) {
      return NextResponse.json(
        { error: res.body.message },
        { status: res.status }
      );
    }
    return NextResponse.json(res.body);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=logExport unexpected error:`,
      error
    );
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}
