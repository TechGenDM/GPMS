/**
 * Shared types for the data layer.
 *
 * Every action, whichever backend runs it, answers with the same JSON shape
 * the Apps Script backend has always used, so the frontend does not change:
 *   success: { success: true,  message, data }
 *   failure: { success: false, message, code }
 */

export type Role = 'SuperAdmin' | 'Admin' | 'Volunteer' | 'Viewer';

export interface ActionBody {
  success: boolean;
  message: string;
  data?: unknown;
  code?: string;
}

/** An action's answer plus the HTTP status the API route should send. */
export interface ActionResponse {
  status: number;
  body: ActionBody;
}

/** The signed-in user, as the services see them (loaded from the database). */
export interface AuthUser {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  status: 'Active' | 'Disabled';
}

/** Same codes as apps-script/Response.gs, so the frontend can keep switching on them. */
export const ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  USER_DISABLED: 'USER_DISABLED',
  ROLE_NOT_ALLOWED: 'ROLE_NOT_ALLOWED',
  INVALID_ROLE: 'INVALID_ROLE',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_AMOUNT: 'INVALID_AMOUNT',
  INVALID_CATEGORY: 'INVALID_CATEGORY',
  MISSING_FIELD: 'MISSING_FIELD',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  EMAIL_ALREADY_EXISTS: 'EMAIL_ALREADY_EXISTS',
  DONATION_NOT_FOUND: 'DONATION_NOT_FOUND',
  EXPENSE_NOT_FOUND: 'EXPENSE_NOT_FOUND',
  SETTING_NOT_FOUND: 'SETTING_NOT_FOUND',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  INVALID_FILE_TYPE: 'INVALID_FILE_TYPE',
  UPLOAD_FAILED: 'UPLOAD_FAILED',
  INVALID_STATE: 'INVALID_STATE',
  MISSING_ACTION: 'MISSING_ACTION',
  UNKNOWN_ACTION: 'UNKNOWN_ACTION',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export function ok(message: string, data?: unknown): ActionBody {
  // Apps Script sends `data: {}` when there is no data; keep that.
  return { success: true, message, data: data ?? {} };
}

export function fail(code: ErrorCode, message: string): ActionBody {
  return { success: false, code, message };
}

/** Same rule as UserService.authorize in Apps Script. */
export function hasRole(user: AuthUser | null, roles: Role[]): boolean {
  if (!user || user.status !== 'Active') return false;
  return roles.length === 0 || roles.includes(user.role);
}
