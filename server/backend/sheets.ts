/**
 * Sheets backend: sends an action to the Apps Script web app.
 *
 * This is the code that used to be copied into every API route. Behaviour is
 * unchanged: reads retry on transient failures, mutations are sent once and
 * never retried (a retry could create a duplicate money record).
 */
import { appsScriptFetch, getAppsScriptUrl } from '@/lib/appsScript';
import { createMutationTimeout, fetchWithRetry } from '@/lib/resilience';
import type { ActionBody, ActionResponse } from './types';

export interface SheetsCallOptions {
  action: string;
  payload: Record<string, unknown>;
  /** Signed-in user's email; omitted for public actions. */
  email: string | null;
  requestId: string;
  kind: 'read' | 'mutation';
}

function failure(status: number, message: string): ActionResponse {
  return { status, body: { success: false, message } };
}

export async function callAppsScript(
  opts: SheetsCallOptions
): Promise<ActionResponse> {
  const { action, email, requestId, kind } = opts;

  const url = getAppsScriptUrl();
  if (!url) {
    console.error(
      `[GPMS] requestId=${requestId} action=${action} APPS_SCRIPT_URL is not set`
    );
    return failure(500, 'Server configuration error');
  }

  // userEmail always comes from the session and is set LAST, so a value in
  // the request body can never override it.
  const payload: Record<string, unknown> = { ...opts.payload, requestId };
  if (email) payload.userEmail = email;
  else delete payload.userEmail;

  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, payload }),
    redirect: 'follow',
    cache: 'no-store',
  };

  let response: Response;
  if (kind === 'read') {
    try {
      response = await fetchWithRetry(url, init, requestId, action);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Network failure';
      console.error(
        `[GPMS] requestId=${requestId} action=${action} network failure: ${msg}`
      );
      return failure(503, 'Backend unavailable — please try again');
    }
  } else {
    const { controller, timeoutId } = createMutationTimeout();
    const start = Date.now();
    try {
      response = await appsScriptFetch(url, {
        ...init,
        signal: controller.signal,
      });
      console.log(
        `[GPMS] requestId=${requestId} action=${action} status=${response.status} duration=${Date.now() - start}ms ${response.ok ? 'OK' : 'FAILED'}`
      );
    } catch (err: unknown) {
      const name = err instanceof Error ? err.name : 'UnknownError';
      console.error(
        `[GPMS] requestId=${requestId} action=${action} error=${name} duration=${Date.now() - start}ms FAILED`
      );
      return failure(500, 'Internal server error');
    } finally {
      clearTimeout(timeoutId);
    }
  }

  const rawText = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    console.error(
      `[GPMS] requestId=${requestId} action=${action} failed to parse JSON response`
    );
    return failure(502, 'Invalid response from backend');
  }

  if (typeof body !== 'object' || body === null || !('success' in body)) {
    console.error(
      `[GPMS] requestId=${requestId} action=${action} malformed response shape`
    );
    return failure(502, 'Invalid response from backend');
  }

  return { status: 200, body: body as ActionBody };
}
