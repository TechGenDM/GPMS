import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { generateRequestId, fetchWithRetry } from '@/lib/resilience';
import { getAppsScriptUrl } from '@/lib/appsScript';

export async function POST(req: NextRequest) {
  const requestId = generateRequestId();

  try {
    const session = await auth();

    if (!session || !session.user) {
      return NextResponse.json(
        { success: false, message: 'Unauthorized' },
        { status: 401 }
      );
    }

    const payload = await req.json();

    const appsScriptUrl = getAppsScriptUrl();
    if (!appsScriptUrl) {
      return NextResponse.json(
        { success: false, message: 'Server configuration error' },
        { status: 500 }
      );
    }

    let response: Response;
    try {
      response = await fetchWithRetry(
        appsScriptUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'searchDonations',
            payload: {
              ...payload,
              userEmail: session.user.email,
              requestId,
            },
          }),
          redirect: 'follow',
        },
        requestId,
        'searchDonations'
      );
    } catch (networkErr: unknown) {
      const msg =
        networkErr instanceof Error ? networkErr.message : 'Network failure';
      console.error(
        `[GPMS] requestId=${requestId} action=searchDonations network failure: ${msg}`
      );
      return NextResponse.json(
        { success: false, message: 'Backend unavailable — please try again' },
        { status: 503 }
      );
    }

    const rawText = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(rawText);
      console.log(`[GPMS] /api/records/donations Search Query Payload:`, payload);
      console.log(`[GPMS] /api/records/donations Response Data Length:`, (data as any)?.data?.length || 0);
    } catch {
      console.error(
        `[GPMS] requestId=${requestId} action=searchDonations failed to parse JSON response`
      );
      return NextResponse.json(
        { success: false, message: 'Invalid response from backend' },
        { status: 502 }
      );
    }

    return NextResponse.json(data, { status: response.status });
  } catch (error: unknown) {
    const msg =
      error instanceof Error ? error.message : 'Internal server error';
    console.error(
      `[GPMS] requestId=${requestId} action=searchDonations unexpected error:`,
      error
    );
    return NextResponse.json({ success: false, message: msg }, { status: 500 });
  }
}
