/** Small helpers shared by the record services. */

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Same rule as Validation.gs: a number > 0 and <= 9,999,999. */
export function validAmount(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return false;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= 9_999_999;
}

/** Page/limit handling and the pagination block Apps Script returned. */
export function paginate(payload: Record<string, unknown>, total: number) {
  const page = Math.max(parseInt(String(payload.page), 10) || 1, 1);
  const limit = Math.min(
    Math.max(parseInt(String(payload.limit), 10) || 50, 1),
    500
  );
  const totalPages = Math.ceil(total / limit) || 1;
  return {
    limit,
    offset: (page - 1) * limit,
    pagination: {
      totalRecords: total,
      page,
      limit,
      totalPages,
      hasNext: page < totalPages,
      hasPrevious: page > 1,
    },
  };
}
