import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, users } from '@/db/schema';
import type { Db } from '../backend/db';
import { createTestDb, seed, USERS } from '../test/testDb';
import {
  authenticate,
  createUser,
  disableUser,
  getActiveUserByEmail,
  getAllUsers,
  updateUser,
} from './users';

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  await seed(db);
});

const newUser = (over: Record<string, unknown> = {}) => ({
  fullName: 'New Person',
  email: 'New.Person@Example.com',
  phone: '9123456789',
  role: 'Admin',
  status: 'Active',
  ...over,
});

describe('users', () => {
  it('signs in an active user, case-insensitively, and audits the login', async () => {
    const res = await authenticate(db, { email: 'ADMIN@example.com' });
    expect(res).toMatchObject({
      success: true,
      data: { id: USERS.admin.id, role: 'Admin' },
    });
    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'login'));
    expect(logs).toHaveLength(1);
  });

  it('refuses unknown and disabled users', async () => {
    expect(
      await authenticate(db, { email: 'nobody@example.com' })
    ).toMatchObject({ code: 'USER_NOT_FOUND' });
    await db
      .update(users)
      .set({ status: 'Disabled' })
      .where(eq(users.id, USERS.viewer.id));
    expect(await authenticate(db, { email: USERS.viewer.email })).toMatchObject(
      { code: 'USER_DISABLED' }
    );
    expect(await getActiveUserByEmail(db, USERS.viewer.email)).toBeNull();
  });

  it('creates users with the next USR id; Admins can only create Volunteers', async () => {
    const bySuper = await createUser(db, USERS.superAdmin, newUser());
    expect(bySuper).toMatchObject({
      success: true,
      data: { id: expect.stringMatching(/^USR-\d{8}-00005$/) },
    });

    const byAdmin = await createUser(
      db,
      USERS.admin,
      newUser({ email: 'two@example.com', role: 'SuperAdmin' })
    );
    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.id, (byAdmin.data as { id: string }).id));
    expect(row.role).toBe('Volunteer');
  });

  it('rejects duplicate emails regardless of case, and bad input', async () => {
    expect(
      await createUser(
        db,
        USERS.superAdmin,
        newUser({ email: 'ADMIN@EXAMPLE.COM' })
      )
    ).toMatchObject({ code: 'EMAIL_ALREADY_EXISTS' });
    expect(
      await createUser(db, USERS.superAdmin, newUser({ phone: '123' }))
    ).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(
      await createUser(db, USERS.superAdmin, newUser({ role: 'Boss' }))
    ).toMatchObject({ code: 'INVALID_ROLE' });
    expect(await createUser(db, USERS.volunteer, newUser())).toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('Admins cannot change roles; a SuperAdmin cannot change their own', async () => {
    await updateUser(db, USERS.admin, {
      userId: USERS.volunteer.id,
      role: 'SuperAdmin',
      fullName: 'Vol Renamed',
    });
    const [v] = await db
      .select()
      .from(users)
      .where(eq(users.id, USERS.volunteer.id));
    expect(v).toMatchObject({ role: 'Volunteer', fullName: 'Vol Renamed' });

    expect(
      await updateUser(db, USERS.superAdmin, {
        userId: USERS.superAdmin.id,
        role: 'Admin',
      })
    ).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('protects self-disable and the last SuperAdmin', async () => {
    expect(
      await disableUser(db, USERS.admin, { userId: USERS.admin.id })
    ).toMatchObject({ code: 'FORBIDDEN' });
    expect(
      await disableUser(db, USERS.admin, { userId: USERS.superAdmin.id })
    ).toMatchObject({
      message: 'Cannot disable the last active SuperAdmin',
    });
    expect(
      await disableUser(db, USERS.admin, { userId: USERS.volunteer.id })
    ).toMatchObject({ success: true });
    expect(await getActiveUserByEmail(db, USERS.volunteer.email)).toBeNull();
  });

  it('lists users for admins only', async () => {
    expect(await getAllUsers(db, USERS.volunteer)).toMatchObject({
      code: 'FORBIDDEN',
    });
    const res = await getAllUsers(db, USERS.admin);
    expect((res.data as unknown[]).length).toBe(4);
  });
});
