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
import type { ActionResponse } from '@/server/backend/types';

/** This route has always answered a failed action with 400. */
function send(res: ActionResponse) {
  const status = res.status !== 200 ? res.status : res.body.success ? 200 : 400;
  return sendAction(res, { status });
}

async function handle(
  action: string,
  kind: 'read' | 'mutation',
  payload: (req: NextRequest) => Promise<Record<string, unknown>>,
  req: NextRequest
) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();
    const res = await runAction(action, await payload(req), {
      email: session.user.email,
      requestId,
      kind,
    });
    return send(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=${action} unexpected error:`,
      error
    );
    return internalError();
  }
}

/** GET /api/users — list users (Admin/SuperAdmin). */
export function GET(req: NextRequest) {
  return handle('getAllUsers', 'read', async () => ({}), req);
}

/** POST /api/users — create a user. */
export function POST(req: NextRequest) {
  return handle('createUser', 'mutation', readJsonObject, req);
}

/** PUT /api/users — update a user. */
export function PUT(req: NextRequest) {
  return handle('updateUser', 'mutation', readJsonObject, req);
}

/** DELETE /api/users — disable a user. */
export function DELETE(req: NextRequest) {
  return handle(
    'disableUser',
    'mutation',
    async (r) => ({ userId: (await readJsonObject(r)).userId }),
    req
  );
}
