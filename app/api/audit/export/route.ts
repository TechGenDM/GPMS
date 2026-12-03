import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { appsScriptFetch, getAppsScriptUrl } from '@/lib/appsScript';

export async function POST(req: NextRequest) {
  try {
    const session = await auth();

    if (!session || !session.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (session.user.role === 'Volunteer') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const payload = await req.json();

    const appsScriptUrl = getAppsScriptUrl();
    if (!appsScriptUrl) {
      return NextResponse.json(
        { error: 'Server configuration error' },
        { status: 500 }
      );
    }

    const response = await appsScriptFetch(appsScriptUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'logExport',
        payload: {
          userEmail: session.user.email,
          module: payload.module || 'Audit Logs',
          format: payload.format || 'CSV',
        },
      }),
    });

    const data = await response.json();
    return NextResponse.json(data);
  } catch (error) {
    console.error('Audit Export API Error:', error);
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}
