/**
 * Postgres backend: runs an action with the services in server/services.
 *
 * Who the user is comes ONLY from the signed-in session's email, looked up in
 * the users table here. Nothing in the request body can change it.
 */
import type { Db } from './db';
import {
  ERROR_CODES,
  fail,
  type ActionBody,
  type ActionResponse,
  type AuthUser,
} from './types';
import * as usersSvc from '../services/users';
import * as settingsSvc from '../services/settings';
import * as donationsSvc from '../services/donations';
import * as expensesSvc from '../services/expenses';
import * as dashboardSvc from '../services/dashboard';
import type { FileStore } from '../services/files';

type Payload = Record<string, unknown>;

export interface PostgresDeps {
  db: Db;
  files: FileStore;
}

type UserHandler = (
  deps: PostgresDeps,
  user: AuthUser,
  payload: Payload
) => Promise<ActionBody>;
type PublicHandler = (
  deps: PostgresDeps,
  payload: Payload
) => Promise<ActionBody>;

/** Actions that need a signed-in, active user. */
const USER_ACTIONS: Record<string, UserHandler> = {
  createDonation: ({ db, files }, u, p) =>
    donationsSvc.createDonation(db, u, p, files),
  cancelDonation: ({ db }, u, p) => donationsSvc.cancelDonation(db, u, p),
  searchDonations: ({ db }, u, p) => donationsSvc.searchDonations(db, u, p),

  createExpense: ({ db, files }, u, p) =>
    expensesSvc.createExpense(db, u, p, files),
  cancelExpense: ({ db }, u, p) => expensesSvc.cancelExpense(db, u, p),
  searchExpenses: ({ db }, u, p) => expensesSvc.searchExpenses(db, u, p),
  getCategories: ({ db }) => expensesSvc.getCategories(db),

  createUser: ({ db }, u, p) => usersSvc.createUser(db, u, p),
  updateUser: ({ db }, u, p) => usersSvc.updateUser(db, u, p),
  disableUser: ({ db }, u, p) => usersSvc.disableUser(db, u, p),
  getAllUsers: ({ db }, u) => usersSvc.getAllUsers(db, u),

  updateSetting: ({ db }, u, p) => settingsSvc.updateSetting(db, u, p),
  getLiveDarshanConfig: ({ db }, u) => settingsSvc.getLiveDarshanConfig(db, u),
  getAnnouncementConfig: ({ db }, u) =>
    settingsSvc.getAnnouncementConfig(db, u),
  getUpiPaymentConfig: ({ db }, u) => settingsSvc.getUpiPaymentConfig(db, u),

  getDashboardSummary: ({ db }, u) => dashboardSvc.getDashboardSummary(db, u),
  getRecentLogs: ({ db }, u, p) => dashboardSvc.getRecentLogs(db, u, p),
  logExport: ({ db }, u, p) => dashboardSvc.logExport(db, u, p),
};

/** Actions that run without a user (public pages, and the sign-in check). */
const PUBLIC_ACTIONS: Record<string, PublicHandler> = {
  verifyReceipt: ({ db }, p) => donationsSvc.verifyReceipt(db, p),
  verifyExpense: ({ db }, p) => expensesSvc.verifyExpense(db, p),
  getPublicDashboard: ({ db }) => dashboardSvc.getPublicDashboard(db),
  authenticate: ({ db }, p) => usersSvc.authenticate(db, p),
};

export function isKnownAction(action: string): boolean {
  return action in USER_ACTIONS || action in PUBLIC_ACTIONS;
}

export async function runPostgresAction(
  deps: PostgresDeps,
  action: string,
  payload: Payload,
  email: string | null,
  requestId: string
): Promise<ActionResponse> {
  const start = Date.now();
  try {
    let body: ActionBody;
    const publicHandler = PUBLIC_ACTIONS[action];
    const userHandler = USER_ACTIONS[action];

    if (publicHandler) {
      body = await publicHandler(deps, payload);
    } else if (userHandler) {
      const user = await usersSvc.getActiveUserByEmail(deps.db, email);
      body = user
        ? await userHandler(deps, user, payload)
        : fail(
            ERROR_CODES.UNAUTHORIZED,
            'Authentication required: User not found or inactive'
          );
    } else {
      body = fail(ERROR_CODES.UNKNOWN_ACTION, `Unknown action: ${action}`);
    }

    console.log(
      `[GPMS] requestId=${requestId} action=${action} backend=postgres duration=${Date.now() - start}ms ${body.success ? 'OK' : `FAILED code=${body.code ?? ''}`}`
    );
    return { status: 200, body };
  } catch (err) {
    console.error(
      `[GPMS] requestId=${requestId} action=${action} backend=postgres duration=${Date.now() - start}ms error:`,
      err
    );
    return {
      status: 500,
      body: { success: false, message: 'Internal server error' },
    };
  }
}
