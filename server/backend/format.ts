/**
 * Formatting helpers that keep Postgres answers identical to Apps Script's.
 */

export const TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MINUTES = 330; // Asia/Kolkata has no daylight saving

/** Parts of a date as seen on an IST wall clock. */
function istParts(date: Date) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MINUTES * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hours: shifted.getUTCHours(),
    minutes: shifted.getUTCMinutes(),
    seconds: shifted.getUTCSeconds(),
  };
}

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** "dd/MM/yyyy HH:mm:ss" in IST — the format the frontend's parseGPMSDate reads. */
export function formatGpmsDate(date: Date | null | undefined): string {
  if (!date) return '';
  const p = istParts(date);
  return `${pad(p.day)}/${pad(p.month)}/${p.year} ${pad(p.hours)}:${pad(p.minutes)}:${pad(p.seconds)}`;
}

/** "yyyyMMdd" in IST, used inside generated IDs. */
export function idDatePart(date: Date): string {
  const p = istParts(date);
  return `${p.year}${pad(p.month)}${pad(p.day)}`;
}

/** Calendar year in IST. */
export function istYear(date: Date): number {
  return istParts(date).year;
}

/** Start of the IST day that contains `date`, as a UTC instant. */
export function istStartOfDay(date: Date): Date {
  const p = istParts(date);
  return new Date(
    Date.UTC(p.year, p.month - 1, p.day) - IST_OFFSET_MINUTES * 60_000
  );
}

/**
 * Parses a filter date ("2026-08-20" or any Date-parsable string) and returns
 * the start or end of that IST day. Returns null if it can't be parsed.
 */
export function istDayBoundary(
  value: unknown,
  edge: 'start' | 'end'
): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  let start: Date;
  if (m) {
    start = new Date(
      Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) -
        IST_OFFSET_MINUTES * 60_000
    );
  } else {
    const d = new Date(value);
    if (isNaN(d.getTime())) return null;
    start = istStartOfDay(d);
  }
  return edge === 'start'
    ? start
    : new Date(start.getTime() + 24 * 60 * 60_000 - 1);
}

/** PREFIX-yyyyMMdd-00001, same as generateID() in Helpers.gs. */
export function formatId(prefix: string, counter: number, at: Date): string {
  return `${prefix}-${idDatePart(at)}-${pad(counter, 5)}`;
}

/** numeric columns come back as strings; the API has always sent numbers. */
export function toAmount(value: string | number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
