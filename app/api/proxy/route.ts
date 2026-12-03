import { NextResponse } from 'next/server';
import { appsScriptFetch, getAppsScriptUrl } from '@/lib/appsScript';

/**
 * Public, unauthenticated proxy used by the /verify pages.
 *
 * SECURITY: only the read-only public actions below may pass. Every other
 * action must go through its own authenticated API route, which injects the
 * signed-in user's email server-side. Forwarding arbitrary actions here would
 * let anyone act as any user.
 */
const PUBLIC_ACTIONS = new Set([
  'verifyReceipt',
  'verifyExpense',
  'getPublicDashboard',
]);

export async function POST(request: Request) {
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
        ? payload
        : {};

    const appsScriptUrl = getAppsScriptUrl();
    if (!appsScriptUrl) {
      console.error('[GPMS Proxy] APPS_SCRIPT_URL is not set.');
      return NextResponse.json(
        { success: false, message: 'Server configuration error' },
        { status: 500 }
      );
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    let response;
    try {
      response = await appsScriptFetch(appsScriptUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        // Rebuild the body so only {action, payload} reach Apps Script.
        body: JSON.stringify({ action, payload: safePayload }),
        redirect: 'follow', // Apps Script redirects on deploy — follow it
        signal: controller.signal,
      });
    } catch (e: unknown) {
      if (e instanceof Error && e.name === 'AbortError') {
        return NextResponse.json(
          { success: false, message: 'Request timed out' },
          { status: 504 }
        );
      }
      throw e;
    } finally {
      clearTimeout(timeoutId);
    }

    const rawText = await response.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      console.error(
        '[GPMS Proxy] Failed to parse Apps Script response as JSON.'
      );
      return NextResponse.json(
        { success: false, message: 'Invalid response from backend' },
        { status: 502 }
      );
    }

    return NextResponse.json(data);
  } catch (error) {
    console.error('[GPMS Proxy] Unexpected error:', error);
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}
