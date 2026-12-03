/**
 * Turns the GPMS Google Sheet (as read from its .xlsx download) into rows for
 * the Postgres tables. Pure: no database, no file system.
 *
 * Input: [{ sheet: 'Donations', data: [[cell, ...], ...] }, ...] where a cell
 * is a string, number, boolean, Date or null (what read-excel-file returns).
 *
 * The sheet stores times as India wall-clock time. read-excel-file hands them
 * back as if they were UTC, so every time is shifted back by 5h30.
 */
import { createHash } from 'node:crypto';

const IST_OFFSET_MS = 330 * 60 * 1000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = ['SuperAdmin', 'Admin', 'Volunteer', 'Viewer'];
const USER_STATUS = ['Active', 'Disabled'];
const RECORD_STATUS = ['Active', 'Cancelled'];
const PAYMENT_MODES = ['Cash', 'UPI'];
const MAX_AMOUNT = 9_999_999;

// ─── Cell helpers ──────────────────────────────────────────────────────────

export function text(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v).trim();
}

/** Text, or null when the cell is empty. */
function optText(v) {
  const t = text(v);
  return t === '' ? null : t;
}

/** IST wall-clock parts -> UTC ISO string. */
function istToIso(y, mo, d, h = 0, mi = 0, s = 0) {
  return new Date(
    Date.UTC(y, mo - 1, d, h, mi, s) - IST_OFFSET_MS
  ).toISOString();
}

/**
 * A sheet time cell -> UTC ISO string, or null if empty/unreadable.
 * Accepts Dates from the reader, "dd/MM/yyyy HH:mm:ss", "yyyy-MM-dd" and
 * Sheets serial numbers.
 */
export function sheetTime(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) {
    // The reader adds float noise (…:38.999); round to the second.
    const ms = Math.round(v.getTime() / 1000) * 1000;
    return new Date(ms - IST_OFFSET_MS).toISOString();
  }
  if (typeof v === 'number') {
    const ms = Math.round(((v - 25569) * 86400000) / 1000) * 1000;
    return new Date(ms - IST_OFFSET_MS).toISOString();
  }
  const s = String(v).trim();
  let m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (m)
    return istToIso(
      +m[3],
      +m[2],
      +m[1],
      +(m[4] ?? 0),
      +(m[5] ?? 0),
      +(m[6] ?? 0)
    );
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m)
    return istToIso(
      +m[1],
      +m[2],
      +m[3],
      +(m[4] ?? 0),
      +(m[5] ?? 0),
      +(m[6] ?? 0)
    );
  return null;
}

/** IST calendar year of a UTC ISO time. */
export function istYear(iso) {
  return new Date(new Date(iso).getTime() + IST_OFFSET_MS).getUTCFullYear();
}

/** Money cell -> integer paise, or null if not a valid amount. */
export function paise(v) {
  let n;
  if (typeof v === 'number') n = v;
  else {
    const s = text(v).replace(/[₹,\s]/g, '');
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    n = Number(s);
  }
  if (!Number.isFinite(n)) return null;
  const p = Math.round(n * 100);
  if (p <= 0 || p > MAX_AMOUNT * 100) return null;
  return p;
}

export function rupees(p) {
  return (p / 100).toFixed(2);
}

/** Phone cells are sometimes numbers; keep digits as typed. */
function phone(v) {
  if (typeof v === 'number') return String(Math.round(v));
  return optText(v);
}

/** Trailing number of an ID like DON-20260718-00015 or USR0001. */
function idNumber(id) {
  const m = String(id).match(/(\d+)$/);
  return m ? Number(m[1]) : 0;
}

/**
 * Finds the header row (the first row containing `firstHeader`) and returns
 * a column lookup plus the data rows below it.
 */
function table(sheets, name, firstHeader) {
  const sheet = sheets.find((s) => s.sheet === name);
  if (!sheet) return null;
  const rows = sheet.data;
  const h = rows.findIndex((r) => r.some((c) => text(c) === firstHeader));
  if (h === -1) return null;
  const header = rows[h].map(text);
  const col = (label) => header.indexOf(label);
  return { header, col, rows: rows.slice(h + 1), headerRow: h + 1 };
}

function isBlank(row) {
  return row.every((c) => text(c) === '');
}

// ─── Main transform ────────────────────────────────────────────────────────

export function transformWorkbook(sheets) {
  const errors = [];
  const warnings = [];
  const err = (where, msg) => errors.push(`${where}: ${msg}`);
  const warn = (where, msg) => warnings.push(`${where}: ${msg}`);

  // Users ------------------------------------------------------------------
  const users = [];
  const ut = table(sheets, 'Users', 'User ID');
  if (!ut) err('Users', 'tab or "User ID" header not found');
  else {
    const c = {
      id: ut.col('User ID'),
      name: ut.col('Full Name'),
      email: ut.col('Email'),
      phone: ut.col('Phone'),
      role: ut.col('Role'),
      status: ut.col('Status'),
      created: ut.col('Created At'),
      login: ut.col('Last Login'),
    };
    const emails = new Set();
    ut.rows.forEach((r, i) => {
      if (isBlank(r)) return;
      const where = `Users row ${ut.headerRow + i + 1}`;
      const id = text(r[c.id]);
      const email = text(r[c.email]).toLowerCase();
      const role = text(r[c.role]);
      const status = text(r[c.status]) || 'Active';
      if (!id) return err(where, 'missing User ID');
      if (!email) return err(where, 'missing Email');
      if (emails.has(email)) return err(where, `duplicate email ${email}`);
      if (!ROLES.includes(role)) return err(where, `unknown role "${role}"`);
      if (!USER_STATUS.includes(status))
        return err(where, `unknown status "${status}"`);
      emails.add(email);
      let createdAt = sheetTime(r[c.created]);
      if (!createdAt) {
        warn(where, 'no Created At; using the import time');
        createdAt = null;
      }
      users.push({
        id,
        full_name: text(r[c.name]) || email,
        email,
        phone: phone(r[c.phone]),
        role,
        status,
        created_at: createdAt,
        last_login: c.login === -1 ? null : sheetTime(r[c.login]),
      });
    });
  }
  const userIds = new Set(users.map((u) => u.id));
  if (
    users.length &&
    !users.some((u) => u.role === 'SuperAdmin' && u.status === 'Active')
  ) {
    err('Users', 'no active SuperAdmin; nobody could manage the app');
  }

  // Categories ---------------------------------------------------------------
  const categories = [];
  const ct = table(sheets, 'Categories', 'Category');
  if (!ct) err('Categories', 'tab or "Category" header not found');
  else {
    const ci = ct.col('Category');
    for (const r of ct.rows) {
      const name = text(r[ci]);
      if (name && !categories.includes(name)) categories.push(name);
    }
  }

  // Audit logs (read before expenses: they hold expense cancel reasons) -----
  const auditLogs = [];
  const at = table(sheets, 'AuditLogs', 'Log ID');
  if (!at) err('AuditLogs', 'tab or "Log ID" header not found');
  else {
    const c = {
      id: at.col('Log ID'),
      userId: at.col('User ID'),
      userName: at.col('User Name'),
      action: at.col('Action'),
      module: at.col('Module'),
      recordId: at.col('Record ID'),
      oldValue: at.col('Old Value'),
      newValue: at.col('New Value'),
      at: at.col('Timestamp'),
    };
    const seen = new Set();
    let unknownUsers = 0;
    at.rows.forEach((r, i) => {
      if (isBlank(r)) return;
      const where = `AuditLogs row ${at.headerRow + i + 1}`;
      const id = text(r[c.id]);
      if (!id) return warn(where, 'no Log ID; skipped');
      if (seen.has(id)) return warn(where, `duplicate Log ID ${id}; skipped`);
      seen.add(id);
      const when = sheetTime(r[c.at]);
      if (!when) return err(where, 'unreadable Timestamp');
      let userId = optText(r[c.userId]);
      if (userId && !userIds.has(userId)) {
        unknownUsers++;
        userId = null;
      }
      auditLogs.push({
        id,
        at: when,
        user_id: userId,
        user_name: text(r[c.userName]) || 'System',
        action: text(r[c.action]),
        module: text(r[c.module]),
        record_id: optText(r[c.recordId]),
        old_value: optText(r[c.oldValue]),
        new_value: optText(r[c.newValue]),
      });
    });
    if (unknownUsers) {
      warn(
        'AuditLogs',
        `${unknownUsers} rows name a user ID not in Users; kept with their name, without the link`
      );
    }
  }

  // Donations ----------------------------------------------------------------
  const donations = [];
  const dt = table(sheets, 'Donations', 'Donation ID');
  if (!dt) err('Donations', 'tab or "Donation ID" header not found');
  else {
    const c = {
      id: dt.col('Donation ID'),
      receipt: dt.col('Receipt ID'),
      donor: dt.col('Donor Name'),
      phone: dt.col('Phone'),
      amount: dt.col('Amount'),
      mode: dt.col('Payment Mode'),
      upiRef: dt.col('UPI Ref'),
      collector: dt.col('Collector ID'),
      purpose: dt.col('Purpose'),
      remarks: dt.col('Remarks'),
      status: dt.col('Status'),
      created: dt.col('Created At'),
      updated: dt.col('Updated At'),
    };
    // Columns O and P have no header in the sheet.
    c.tx =
      dt.col('Transaction ID') !== -1
        ? dt.col('Transaction ID')
        : c.updated + 1;
    c.proof =
      dt.col('Payment Proof Link') !== -1
        ? dt.col('Payment Proof Link')
        : c.tx + 1;
    const ids = new Set();
    const receipts = new Set();
    const txs = new Set();
    dt.rows.forEach((r, i) => {
      if (isBlank(r)) return;
      const where = `Donations row ${dt.headerRow + i + 1}`;
      const id = text(r[c.id]);
      const receiptId = text(r[c.receipt]);
      if (!id) return err(where, 'missing Donation ID');
      if (!receiptId) return err(where, `${id} has no Receipt ID`);
      if (ids.has(id)) return err(where, `duplicate Donation ID ${id}`);
      if (receipts.has(receiptId))
        return err(where, `duplicate Receipt ID ${receiptId}`);
      ids.add(id);
      receipts.add(receiptId);
      const amount = paise(r[c.amount]);
      if (amount === null)
        return err(where, `${id} has an invalid amount "${text(r[c.amount])}"`);
      const mode = text(r[c.mode]);
      if (!PAYMENT_MODES.includes(mode))
        return err(where, `${id} has unknown payment mode "${mode}"`);
      const status = text(r[c.status]) || 'Active';
      if (!RECORD_STATUS.includes(status))
        return err(where, `${id} has unknown status "${status}"`);
      const collector = text(r[c.collector]);
      if (!userIds.has(collector))
        return err(where, `${id} collector "${collector}" is not in Users`);
      const createdAt = sheetTime(r[c.created]);
      if (!createdAt) return err(where, `${id} has no readable Created At`);
      const updatedAt = sheetTime(r[c.updated]) ?? createdAt;
      let tx = optText(r[c.tx]);
      if (tx && !UUID_RE.test(tx)) {
        warn(where, `${id} transaction ID "${tx}" is not a UUID; left empty`);
        tx = null;
      }
      if (tx && txs.has(tx.toLowerCase())) {
        warn(where, `${id} repeats a transaction ID; left empty`);
        tx = null;
      }
      if (tx) txs.add(tx.toLowerCase());
      const remarks = optText(r[c.remarks]);
      let cancelReason = null;
      if (status === 'Cancelled') {
        const m = (remarks ?? '').match(/(?:^|\|\s*)Cancelled:\s*(.*)$/);
        cancelReason = m ? m[1].trim() || null : null;
      }
      donations.push({
        id,
        receipt_id: receiptId,
        year: istYear(createdAt),
        donor_name: text(r[c.donor]) || 'Unknown',
        phone: phone(r[c.phone]),
        amount: rupees(amount),
        paise: amount,
        payment_mode: mode,
        upi_ref: c.upiRef === -1 ? null : optText(r[c.upiRef]),
        collector_id: collector,
        purpose: text(r[c.purpose]) || 'General',
        remarks,
        proof_url: optText(r[c.proof]),
        status,
        cancel_reason: cancelReason,
        transaction_id: tx,
        created_at: createdAt,
        updated_at: updatedAt,
      });
    });
  }

  // Expenses -----------------------------------------------------------------
  const expenses = [];
  const et = table(sheets, 'Expenses', 'Expense ID');
  if (!et) err('Expenses', 'tab or "Expense ID" header not found');
  else {
    const c = {
      id: et.col('Expense ID'),
      category: et.col('Category'),
      description: et.col('Description'),
      vendor: et.col('Vendor'),
      amount: et.col('Amount'),
      paidBy: et.col('Paid By ID'),
      bill: et.col('Bill Link'),
      status: et.col('Status'),
      created: et.col('Created At'),
      updated: et.col('Updated At'),
    };
    c.tx =
      et.col('Transaction ID') !== -1
        ? et.col('Transaction ID')
        : c.updated + 1;
    // Apps Script kept expense cancel reasons only in the audit log.
    const cancelReasons = new Map();
    for (const l of auditLogs) {
      if (l.action === 'cancelExpense' && l.record_id)
        cancelReasons.set(l.record_id, l.new_value);
    }
    const ids = new Set();
    const txs = new Set();
    et.rows.forEach((r, i) => {
      if (isBlank(r)) return;
      const where = `Expenses row ${et.headerRow + i + 1}`;
      const id = text(r[c.id]);
      if (!id) {
        // The tab has a total formula off to the side; ignore rows without an ID
        // unless they look like real data.
        if (text(r[c.amount]) || text(r[c.description]))
          err(where, 'missing Expense ID');
        return;
      }
      if (ids.has(id)) return err(where, `duplicate Expense ID ${id}`);
      ids.add(id);
      const amount = paise(r[c.amount]);
      if (amount === null)
        return err(where, `${id} has an invalid amount "${text(r[c.amount])}"`);
      const category = text(r[c.category]);
      if (!category) return err(where, `${id} has no category`);
      if (!categories.includes(category)) {
        warn(
          where,
          `${id} uses category "${category}", which is not in Categories; it will be added`
        );
        categories.push(category);
      }
      const status = text(r[c.status]) || 'Active';
      if (!RECORD_STATUS.includes(status))
        return err(where, `${id} has unknown status "${status}"`);
      const paidBy = text(r[c.paidBy]);
      if (!userIds.has(paidBy))
        return err(where, `${id} paid-by "${paidBy}" is not in Users`);
      const createdAt = sheetTime(r[c.created]);
      if (!createdAt) return err(where, `${id} has no readable Created At`);
      let tx = optText(r[c.tx]);
      if (tx && (!UUID_RE.test(tx) || txs.has(tx.toLowerCase()))) {
        warn(where, `${id} transaction ID is not a unique UUID; left empty`);
        tx = null;
      }
      if (tx) txs.add(tx.toLowerCase());
      expenses.push({
        id,
        year: istYear(createdAt),
        category,
        description: text(r[c.description]) || '-',
        vendor: optText(r[c.vendor]),
        amount: rupees(amount),
        paise: amount,
        paid_by_id: paidBy,
        bill_url: optText(r[c.bill]),
        status,
        cancel_reason:
          status === 'Cancelled' ? (cancelReasons.get(id) ?? null) : null,
        transaction_id: tx,
        created_at: createdAt,
        updated_at: sheetTime(r[c.updated]) ?? createdAt,
      });
    });
  }

  // Settings -----------------------------------------------------------------
  const settings = [];
  const st = table(sheets, 'Settings', 'Key');
  if (!st) err('Settings', 'tab or "Key" header not found');
  else {
    const keys = new Set();
    st.rows.forEach((r, i) => {
      const key = text(r[0]);
      if (!key) return;
      if (keys.has(key))
        return warn(
          `Settings row ${st.headerRow + i + 1}`,
          `duplicate key ${key}; first kept`
        );
      keys.add(key);
      settings.push({
        key,
        value: r[1] instanceof Date ? (sheetTime(r[1]) ?? '') : text(r[1]),
        updated_at: sheetTime(r[2]),
        updated_by: text(r[3]) || 'System',
      });
    });
  }

  // Counters (Metadata tab: key in column A, number in column B) -------------
  const counters = {};
  const meta = sheets.find((s) => s.sheet === 'Metadata');
  for (const r of meta?.data ?? []) {
    const key = text(r[0]);
    if (/Counter$/.test(key) && typeof r[1] === 'number') counters[key] = r[1];
  }
  const highest = {
    donationCounter: Math.max(0, ...donations.map((d) => idNumber(d.id))),
    receiptCounter: Math.max(
      0,
      ...donations.map((d) => idNumber(d.receipt_id))
    ),
    expenseCounter: Math.max(0, ...expenses.map((e) => idNumber(e.id))),
    userCounter: Math.max(0, ...users.map((u) => idNumber(u.id))),
  };
  for (const [key, max] of Object.entries(highest)) {
    if (counters[key] === undefined) {
      warn('Metadata', `${key} missing; using the highest ID number, ${max}`);
      counters[key] = max;
    } else if (counters[key] < max) {
      warn(
        'Metadata',
        `${key} is ${counters[key]} but an ID already uses ${max}; using ${max} so new IDs never repeat`
      );
      counters[key] = max;
    }
  }

  // Events: one per IST year that has records, plus the Settings "Year".
  const years = new Set([...donations, ...expenses].map((x) => x.year));
  const settingYear = Number(
    settings.find((s) => s.key === 'Year' || s.key === 'YEAR')?.value
  );
  if (Number.isInteger(settingYear) && settingYear > 2000)
    years.add(settingYear);
  const events = [...years]
    .sort()
    .map((year) => ({ year, name: `Ganesh Puja ${year}` }));

  const data = {
    users,
    categories,
    events,
    donations,
    expenses,
    settings,
    auditLogs,
    counters,
  };
  return { data, summary: summarize(data), errors, warnings };
}

// ─── Reconciliation figures ────────────────────────────────────────────────

/** md5 of the sorted, comma-joined IDs (matches the SQL in reconcile.mjs). */
export function idHash(ids) {
  return createHash('md5')
    .update([...ids].sort().join(','))
    .digest('hex');
}

function byStatus(rows) {
  const out = {};
  for (const s of RECORD_STATUS) {
    const list = rows.filter((r) => r.status === s);
    out[s] = {
      count: list.length,
      total: rupees(list.reduce((a, r) => a + r.paise, 0)),
    };
  }
  return out;
}

function sumBy(rows, key) {
  const out = {};
  for (const r of rows) out[r[key]] = (out[r[key]] ?? 0) + r.paise;
  return Object.fromEntries(
    Object.entries(out)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([k, v]) => [k, rupees(v)])
  );
}

/** Figures computed from the sheet; reconcile.mjs computes the same from Neon. */
export function summarize(d) {
  return {
    'users: count': d.users.length,
    'users: ID hash': idHash(d.users.map((u) => u.id)),
    'categories: count': d.categories.length,
    'settings: count': d.settings.length,
    'audit logs: count': d.auditLogs.length,
    'audit logs: ID hash': idHash(d.auditLogs.map((l) => l.id)),
    'donations: count': d.donations.length,
    'donations: Active': byStatus(d.donations).Active,
    'donations: Cancelled': byStatus(d.donations).Cancelled,
    'donations: by collector (all)': sumBy(d.donations, 'collector_id'),
    'donations: ID hash': idHash(d.donations.map((x) => x.id)),
    'donations: receipt ID hash': idHash(d.donations.map((x) => x.receipt_id)),
    'expenses: count': d.expenses.length,
    'expenses: Active': byStatus(d.expenses).Active,
    'expenses: Cancelled': byStatus(d.expenses).Cancelled,
    'expenses: by category (all)': sumBy(d.expenses, 'category'),
    'expenses: ID hash': idHash(d.expenses.map((x) => x.id)),
    counters: Object.fromEntries(Object.entries(d.counters).sort()),
  };
}
