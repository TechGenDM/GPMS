/**
 * Settings (Postgres). Mirrors apps-script/SettingsService.gs for the
 * actions the app uses: updateSetting and the three scoped config reads.
 */
import { inArray } from 'drizzle-orm';
import { settings } from '@/db/schema';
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
import { formatGpmsDate } from '../backend/format';
import { writeAudit } from './common';

type SettingRow = typeof settings.$inferSelect;

const YT_PATTERN =
  /^https?:\/\/(www\.)?(youtube\.com\/(watch\?v=|live\/|@[\w.-]+\/live)|youtu\.be\/)/i;

/** Settings values were plain cell text; keep handing them out as strings. */
export function settingText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
}

export async function readSettings(
  db: Db,
  keys: string[]
): Promise<Map<string, SettingRow>> {
  const rows = await db
    .select()
    .from(settings)
    .where(inArray(settings.key, keys));
  return new Map(rows.map((r) => [r.key, r]));
}

export async function updateSetting(
  db: Db,
  user: AuthUser,
  payload: Record<string, unknown>
): Promise<ActionBody> {
  const key = typeof payload.key === 'string' ? payload.key : '';
  const allowed: Role[] = ['SuperAdmin'];
  if (key === 'YOUTUBE_LIVE_URL' || key === 'PUBLIC_ANNOUNCEMENT') {
    allowed.push('Admin', 'Volunteer');
  }
  if (
    key === 'UPI_PAYMENT_ID' ||
    key === 'UPI_PAYEE_NAME' ||
    key === 'UPI_PAYMENT_ENABLED'
  ) {
    allowed.push('Admin');
  }
  if (!hasRole(user, allowed)) {
    return fail(
      ERROR_CODES.FORBIDDEN,
      'Insufficient permissions to update this setting'
    );
  }
  if (!key) return fail(ERROR_CODES.MISSING_FIELD, 'Setting key is required');
  if (payload.value === undefined || payload.value === null) {
    return fail(ERROR_CODES.MISSING_FIELD, 'Setting value is required');
  }

  // Stored as text, like the sheet cell it replaces.
  let value: string = settingText(payload.value);

  if (key === 'YOUTUBE_LIVE_URL' && value !== '') {
    const url = value.trim();
    if (!YT_PATTERN.test(url)) {
      return fail(
        ERROR_CODES.VALIDATION_ERROR,
        'Invalid YouTube URL. Accepted formats: youtube.com/watch?v=, youtube.com/live/, youtu.be/'
      );
    }
    value = url;
  }

  if (key === 'PUBLIC_ANNOUNCEMENT' && value !== '') {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed.text !== 'string' || parsed.text.length > 500) {
        return fail(ERROR_CODES.VALIDATION_ERROR, 'Invalid announcement text');
      }
      if (typeof parsed.date !== 'string' || parsed.date.length > 50) {
        return fail(ERROR_CODES.VALIDATION_ERROR, 'Invalid announcement date');
      }
    } catch {
      return fail(
        ERROR_CODES.VALIDATION_ERROR,
        'Invalid announcement payload format'
      );
    }
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    const existing = await readSettings(tx, [key]);
    const oldValue = existing.get(key)?.value;
    await tx
      .insert(settings)
      .values({
        key,
        value,
        updatedAt: now,
        updatedBy: user.fullName || 'System',
      })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value, updatedAt: now, updatedBy: user.fullName || 'System' },
      });
    await writeAudit(tx, {
      user,
      action: 'updateSetting',
      module: 'Settings',
      recordId: key,
      oldValue: settingText(oldValue),
      newValue: settingText(value),
    });
  });

  return ok('Setting updated', { key, value });
}

const CONFIG_READERS: Role[] = ['SuperAdmin', 'Admin', 'Volunteer'];

export async function getLiveDarshanConfig(
  db: Db,
  user: AuthUser
): Promise<ActionBody> {
  if (!hasRole(user, CONFIG_READERS)) {
    return fail(ERROR_CODES.FORBIDDEN, 'Insufficient permissions');
  }
  const row = (await readSettings(db, ['YOUTUBE_LIVE_URL'])).get(
    'YOUTUBE_LIVE_URL'
  );
  return ok('Live Darshan config retrieved', {
    youtubeUrl: row ? settingText(row.value) : '',
    updatedAt: row ? formatGpmsDate(row.updatedAt) : '',
    updatedBy: row?.updatedBy ?? '',
  });
}

export function parseAnnouncement(value: unknown): unknown {
  const text = settingText(value);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function getAnnouncementConfig(
  db: Db,
  user: AuthUser
): Promise<ActionBody> {
  if (!hasRole(user, CONFIG_READERS)) {
    return fail(ERROR_CODES.FORBIDDEN, 'Insufficient permissions');
  }
  const row = (await readSettings(db, ['PUBLIC_ANNOUNCEMENT'])).get(
    'PUBLIC_ANNOUNCEMENT'
  );
  return ok('Announcement config retrieved', {
    announcement: row ? parseAnnouncement(row.value) : null,
    updatedAt: row ? formatGpmsDate(row.updatedAt) : '',
    updatedBy: row?.updatedBy ?? '',
  });
}

export async function getUpiPaymentConfig(
  db: Db,
  user: AuthUser
): Promise<ActionBody> {
  if (!hasRole(user, CONFIG_READERS)) {
    return fail(ERROR_CODES.FORBIDDEN, 'Insufficient permissions');
  }
  const keys = ['UPI_PAYMENT_ID', 'UPI_PAYEE_NAME', 'UPI_PAYMENT_ENABLED'];
  const rows = await readSettings(db, keys);

  // "Last updated" = the most recently changed of the three settings.
  let latest: SettingRow | undefined;
  for (const k of keys) {
    const r = rows.get(k);
    if (r && (!latest || r.updatedAt > latest.updatedAt)) latest = r;
  }

  return ok('UPI config retrieved', {
    upiId: settingText(rows.get('UPI_PAYMENT_ID')?.value),
    payeeName: settingText(rows.get('UPI_PAYEE_NAME')?.value),
    enabled:
      settingText(rows.get('UPI_PAYMENT_ENABLED')?.value)
        .trim()
        .toUpperCase() === 'TRUE',
    updatedAt: latest ? formatGpmsDate(latest.updatedAt) : '',
    updatedBy: latest?.updatedBy ?? '',
  });
}
