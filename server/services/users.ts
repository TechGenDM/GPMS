/**
 * Users and sign-in (Postgres). Mirrors apps-script/UserService.gs.
 */
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { users } from '@/db/schema';
import type { Db } from '../backend/db';
import {
  ERROR_CODES,
  fail,
  hasRole,
  ok,
  type ActionBody,
  type AuthUser,
  type Role,
} from '../backend/types';
import { formatGpmsDate, istStartOfDay } from '../backend/format';
import { nextId, str, writeAudit } from './common';

const ROLES: Role[] = ['SuperAdmin', 'Admin', 'Volunteer', 'Viewer'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type UserRow = typeof users.$inferSelect;

function mapUser(row: UserRow) {
  return {
    id: row.id,
    fullName: row.fullName,
    email: row.email,
    phone: row.phone ?? '',
    role: row.role,
    status: row.status,
    createdAt: formatGpmsDate(row.createdAt),
    lastLogin: formatGpmsDate(row.lastLogin),
  };
}

async function findByEmail(db: Db, email: string): Promise<UserRow | null> {
  const rows = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`)
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The signed-in user for an API request, or null if unknown or disabled.
 * (Apps Script cached this for 5 minutes; an indexed lookup is fast enough.)
 */
export async function getActiveUserByEmail(
  db: Db,
  email: string | null | undefined
): Promise<AuthUser | null> {
  if (!email) return null;
  const row = await findByEmail(db, email);
  if (!row || row.status !== 'Active') return null;
  return {
    id: row.id,
    fullName: row.fullName,
    email: row.email,
    role: row.role,
    status: row.status,
  };
}

/** Sign-in check from auth.ts. Records last login (once a day) and a login audit row. */
export async function authenticate(
  db: Db,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  const email = str(payload.email);
  if (!email) return fail(ERROR_CODES.MISSING_FIELD, 'Email is required');

  const row = await findByEmail(db, email);
  if (!row) {
    return fail(
      ERROR_CODES.USER_NOT_FOUND,
      'User not found. You do not have access to GPMS.'
    );
  }
  if (row.status !== 'Active') {
    return fail(ERROR_CODES.USER_DISABLED, 'Your account has been disabled.');
  }

  const now = new Date();
  let lastLogin = row.lastLogin;
  await db.transaction(async (tx) => {
    // Throttle LastLogin writes to once per IST day, as Apps Script did.
    if (!lastLogin || lastLogin < istStartOfDay(now)) {
      await tx
        .update(users)
        .set({ lastLogin: now })
        .where(eq(users.id, row.id));
      lastLogin = now;
    }
    await writeAudit(tx, {
      user: row,
      action: 'login',
      module: 'Auth',
      newValue: 'User authenticated via Google OAuth',
    });
  });

  return ok('Authentication successful', mapUser({ ...row, lastLogin }));
}

function validateUserPayload(p: Record<string, unknown>): ActionBody | null {
  if (!str(p.fullName))
    return fail(ERROR_CODES.MISSING_FIELD, 'Full name is required');
  const email = str(p.email);
  if (!email) return fail(ERROR_CODES.MISSING_FIELD, 'Email is required');
  if (!EMAIL_RE.test(email))
    return fail(ERROR_CODES.VALIDATION_ERROR, 'Invalid email format');
  if (!str(p.phone))
    return fail(ERROR_CODES.MISSING_FIELD, 'Phone number is required');
  if (str(p.phone).replace(/\D/g, '').length !== 10)
    return fail(ERROR_CODES.VALIDATION_ERROR, 'Phone must be 10 digits');
  const role = str(p.role);
  if (!role) return fail(ERROR_CODES.MISSING_FIELD, 'Role is required');
  if (!ROLES.includes(role as Role)) {
    return fail(
      ERROR_CODES.INVALID_ROLE,
      `Invalid role specified: ${role} (Valid: ${ROLES.join(',')})`
    );
  }
  const status = str(p.status) || 'Active';
  if (status !== 'Active' && status !== 'Disabled')
    return fail(ERROR_CODES.VALIDATION_ERROR, 'Invalid status specified');
  return null;
}

export async function createUser(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  if (!hasRole(user, ['Admin', 'SuperAdmin'])) {
    return fail(
      ERROR_CODES.FORBIDDEN,
      'Insufficient permissions to create users'
    );
  }
  const p = { ...payload };
  // Admins can only create Volunteers (prevents privilege escalation).
  if (user.role === 'Admin') p.role = 'Volunteer';

  const invalid = validateUserPayload(p);
  if (invalid) return invalid;

  const email = str(p.email).toLowerCase();
  if (await findByEmail(db, email)) {
    return fail(ERROR_CODES.EMAIL_ALREADY_EXISTS, 'Email already exists');
  }

  const now = new Date();
  const id = await db.transaction(async (tx) => {
    const userId = await nextId(tx, 'user', now);
    await tx.insert(users).values({
      id: userId,
      fullName: str(p.fullName),
      email,
      phone: str(p.phone),
      role: str(p.role) as Role,
      status: (str(p.status) || 'Active') as 'Active' | 'Disabled',
      createdAt: now,
    });
    await writeAudit(tx, {
      user,
      action: 'createUser',
      module: 'Users',
      recordId: userId,
      newValue: JSON.stringify({ email, role: p.role }),
    });
    return userId;
  });

  return ok('User created successfully', { id });
}

export async function updateUser(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  if (!hasRole(user, ['Admin', 'SuperAdmin'])) {
    return fail(
      ERROR_CODES.FORBIDDEN,
      'Insufficient permissions to update users'
    );
  }
  const userId = str(payload.userId);
  if (!userId) return fail(ERROR_CODES.MISSING_FIELD, 'User ID is required');

  const [target] = await db.select().from(users).where(eq(users.id, userId));
  if (!target) return fail(ERROR_CODES.USER_NOT_FOUND, 'User not found');

  // Admins cannot change roles.
  let role = user.role === 'Admin' ? '' : str(payload.role);
  if (role && !ROLES.includes(role as Role)) {
    return fail(ERROR_CODES.INVALID_ROLE, `Invalid role specified: ${role}`);
  }
  if (
    user.role === 'SuperAdmin' &&
    userId === user.id &&
    role &&
    role !== target.role
  ) {
    return fail(ERROR_CODES.FORBIDDEN, 'You cannot change your own role');
  }
  if (role === target.role) role = '';

  const changes: Partial<typeof users.$inferInsert> = {};
  if (str(payload.fullName)) changes.fullName = str(payload.fullName);
  if (str(payload.phone)) changes.phone = str(payload.phone);
  if (role) changes.role = role as Role;

  await db.transaction(async (tx) => {
    if (Object.keys(changes).length > 0) {
      await tx.update(users).set(changes).where(eq(users.id, userId));
    }
    await writeAudit(tx, {
      user,
      action: 'updateUser',
      module: 'Users',
      recordId: userId,
      newValue: JSON.stringify({
        fullName: payload.fullName,
        role: role || target.role,
      }),
    });
  });

  return ok('User updated successfully');
}

export async function disableUser(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  if (!hasRole(user, ['Admin', 'SuperAdmin'])) {
    return fail(
      ERROR_CODES.FORBIDDEN,
      'Insufficient permissions to disable users'
    );
  }
  const userId = str(payload.userId);
  if (!userId) return fail(ERROR_CODES.MISSING_FIELD, 'User ID is required');

  return db.transaction(async (tx) => {
    // Lock the target row so two admins can't race past the checks below.
    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (!target) return fail(ERROR_CODES.USER_NOT_FOUND, 'User not found');
    if (userId === user.id) {
      return fail(ERROR_CODES.FORBIDDEN, 'You cannot disable yourself');
    }
    if (target.role === 'SuperAdmin' && target.status === 'Active') {
      const [{ count }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(
          and(
            eq(users.role, 'SuperAdmin'),
            eq(users.status, 'Active'),
            ne(users.id, userId)
          )
        );
      if (count < 1) {
        return fail(
          ERROR_CODES.FORBIDDEN,
          'Cannot disable the last active SuperAdmin'
        );
      }
    }
    await tx
      .update(users)
      .set({ status: 'Disabled' })
      .where(eq(users.id, userId));
    await writeAudit(tx, {
      user,
      action: 'disableUser',
      module: 'Users',
      recordId: userId,
    });
    return ok('User disabled successfully');
  });
}

export async function getAllUsers(db: Db, user: AuthUser): Promise<ActionBody> {
  if (!hasRole(user, ['Admin', 'SuperAdmin'])) {
    return fail(
      ERROR_CODES.FORBIDDEN,
      'Insufficient permissions to view users'
    );
  }
  const rows = await db.select().from(users).orderBy(asc(users.createdAt));
  return ok('Users retrieved', rows.map(mapUser));
}
