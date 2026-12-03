/**
 * The three settings routes (live darshan, announcement, UPI) share one shape:
 * GET reads a config action, POST writes one or more keys via updateSetting.
 */
import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { generateRequestId } from '@/lib/resilience';
import { runAction } from './runAction';
import {
  badRequest,
  internalError,
  readJsonObject,
  sendAction,
  unauthorized,
} from './http';

export async function getSettingConfig(action: string) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();
    const res = await runAction(
      action,
      {},
      { email: session.user.email, requestId, kind: 'read' }
    );
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=${action} unexpected error:`,
      error
    );
    return internalError();
  }
}

/**
 * pickKey returns the setting key to write, or a 400 message if the body
 * is not acceptable for this route.
 */
export async function postSetting(
  req: NextRequest,
  pickKey: (
    body: Record<string, unknown>
  ) => { key: string } | { error: string }
) {
  const requestId = generateRequestId();
  try {
    const session = await auth();
    if (!session?.user?.email) return unauthorized();

    const body = await readJsonObject(req);
    const picked = pickKey(body);
    if ('error' in picked) return badRequest(picked.error);

    const res = await runAction(
      'updateSetting',
      { key: picked.key, value: body.value },
      { email: session.user.email, requestId, kind: 'mutation' }
    );
    return sendAction(res);
  } catch (error) {
    console.error(
      `[GPMS] requestId=${requestId} action=updateSetting unexpected error:`,
      error
    );
    return internalError();
  }
}
