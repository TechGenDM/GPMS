/**
 * Small helpers the API routes share.
 */
import { NextResponse } from 'next/server';
import type { ActionResponse } from './types';

/** Request JSON body as an object; {} if the body is missing or not an object. */
export async function readJsonObject(
  req: Request
): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function unauthorized() {
  return NextResponse.json(
    { success: false, message: 'Unauthorized' },
    { status: 401 }
  );
}

export function badRequest(message: string) {
  return NextResponse.json({ success: false, message }, { status: 400 });
}

export function internalError() {
  return NextResponse.json(
    { success: false, message: 'Internal server error' },
    { status: 500 }
  );
}

/** Sends an action's result with its HTTP status (or an override). */
export function sendAction(
  res: ActionResponse,
  init: { status?: number; headers?: HeadersInit } = {}
) {
  return NextResponse.json(res.body, {
    status: init.status ?? res.status,
    headers: init.headers,
  });
}
