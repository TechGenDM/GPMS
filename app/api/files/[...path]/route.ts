import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getDataBackend } from '@/server/backend/runAction';
import { hasRole, type Role } from '@/server/backend/types';

/**
 * GET /api/files/<folder>/<name> — streams a private bill or payment proof.
 *
 * Files live in a private Vercel Blob store and are only reachable here, after
 * sign-in and the same role rules as the records they belong to:
 *   donation-proofs  any active user (anyone who can search donations)
 *   expense-bills    Admin / SuperAdmin (who can search expenses)
 */
const FOLDER_ROLES: Record<string, Role[]> = {
  'donation-proofs': [],
  'expense-bills': ['Admin', 'SuperAdmin'],
};

function notFound() {
  return NextResponse.json(
    { success: false, message: 'File not found' },
    { status: 404 }
  );
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  const session = await auth();
  if (!session?.user?.email) {
    return NextResponse.json(
      { success: false, message: 'Unauthorized' },
      { status: 401 }
    );
  }
  // Blob links only exist in Postgres mode.
  if (getDataBackend() !== 'postgres') return notFound();

  const { path } = await ctx.params;
  const [folder, ...rest] = path;
  if (
    !Object.hasOwn(FOLDER_ROLES, folder) ||
    rest.length !== 1 ||
    !/^[\w-][\w.-]*$/.test(rest[0])
  ) {
    return notFound();
  }
  const pathname = `${folder}/${rest[0]}`;

  // Role comes from the database, not the sign-in cookie.
  const [{ getDb }, { getActiveUserByEmail }] = await Promise.all([
    import('@/db'),
    import('@/server/services/users'),
  ]);
  const user = await getActiveUserByEmail(getDb(), session.user.email);
  if (!user) {
    return NextResponse.json(
      { success: false, message: 'Unauthorized' },
      { status: 401 }
    );
  }
  if (!hasRole(user, FOLDER_ROLES[folder])) {
    return NextResponse.json(
      { success: false, message: 'Forbidden' },
      { status: 403 }
    );
  }

  try {
    const { get } = await import('@vercel/blob');
    const result = await get(pathname, { access: 'private' });
    if (!result || result.statusCode !== 200) return notFound();
    return new NextResponse(result.stream, {
      headers: {
        'Content-Type': result.blob.contentType,
        'Content-Length': String(result.blob.size),
        'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error(`[GPMS] files: failed to read ${pathname}:`, error);
    return notFound();
  }
}
