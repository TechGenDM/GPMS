/**
 * Apps Script backend access (server-only).
 * ==========================================
 * Every call from Next.js to the Apps Script web app goes through here so that:
 *   1. The backend URL comes from a server-only env var (APPS_SCRIPT_URL).
 *   2. Every request carries the shared secret (APPS_SCRIPT_SECRET), which
 *      Code.gs doPost() checks before dispatching. Without it, anyone who
 *      learns the Apps Script URL could call any action as any user.
 *
 * Apps Script web apps cannot read request headers, so the secret travels
 * as a top-level `secret` field in the JSON body, next to `action`/`payload`.
 *
 * Never import this file from a client component.
 */

/**
 * Returns the Apps Script web app URL.
 *
 * NEXT_PUBLIC_API_URL is accepted as a temporary fallback so the app keeps
 * working until the Vercel env var is renamed. Remove the fallback after that.
 */
export function getAppsScriptUrl(): string | undefined {
  return process.env.APPS_SCRIPT_URL || process.env.NEXT_PUBLIC_API_URL;
}

/**
 * Adds the shared backend secret to a JSON request body.
 * Bodies that are not JSON strings are returned unchanged.
 */
export function withBackendSecret(init: RequestInit): RequestInit {
  const secret = process.env.APPS_SCRIPT_SECRET;
  if (!secret || typeof init.body !== 'string') {
    if (!secret) {
      console.error(
        '[GPMS] APPS_SCRIPT_SECRET is not set; Apps Script will reject this request.'
      );
    }
    return init;
  }

  try {
    const parsed = JSON.parse(init.body);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...init, body: JSON.stringify({ ...parsed, secret }) };
    }
  } catch {
    // Not JSON — leave as is.
  }
  return init;
}

/**
 * fetch() for Apps Script calls: same signature, adds the shared secret.
 * Use for mutations (single attempt). Reads use fetchWithRetry, which also
 * adds the secret.
 */
export function appsScriptFetch(
  url: string,
  init: RequestInit
): Promise<Response> {
  return fetch(url, withBackendSecret(init));
}
