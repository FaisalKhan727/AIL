// Cursor pagination for list endpoints, backwards compatible: a request
// without `limit` or `cursor` gets the endpoint's usual response (capped at
// its maximum), and one with them gets a page. The next page's cursor is in
// the `X-Next-Cursor` header (array responses) or a `nextCursor` field
// (object responses); no cursor means the last page.
//
// The cursor is the last row's id, opaque to clients. Queries order by their
// usual columns plus id, so a page boundary never skips or repeats a row.

export interface PageParams {
  /** Rows to return. */
  limit: number;
  /** Row id to continue after, or null for the first page. */
  after: string | null;
  /** The client asked for a page (sent limit or cursor). */
  paged: boolean;
}

export class CursorError extends Error {}

export function encodeCursor(id: string): string {
  return Buffer.from(JSON.stringify({ id }), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): string {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { id?: unknown };
    if (typeof v?.id === "string" && v.id.length > 0 && v.id.length <= 64 && /^[A-Za-z0-9_-]+$/.test(v.id)) return v.id;
  } catch { /* fall through */ }
  throw new CursorError("Invalid cursor");
}

/**
 * Read limit/cursor from a URL. `unpaged` is the row count when neither is
 * given (the endpoint's old behaviour, now with a ceiling); `max` caps limit.
 */
export function pageParams(url: URL | URLSearchParams, opts: { defaultLimit?: number; max: number; unpaged: number }): PageParams {
  const sp = url instanceof URL ? url.searchParams : url;
  const rawLimit = sp.get("limit");
  const rawCursor = sp.get("cursor");
  const paged = rawLimit !== null || rawCursor !== null;
  const n = rawLimit !== null ? parseInt(rawLimit, 10) : NaN;
  const limit = paged ? Math.min(opts.max, Math.max(1, Number.isFinite(n) ? n : opts.defaultLimit ?? 100)) : opts.unpaged;
  return { limit, after: rawCursor ? decodeCursor(rawCursor) : null, paged };
}

/** Prisma findMany arguments for the page: one extra row tells whether there's another page. */
export function pageArgs(p: PageParams) {
  return { take: p.limit + 1, ...(p.after ? { cursor: { id: p.after }, skip: 1 } : {}) };
}

/** Split the fetched rows into this page and the cursor for the next. */
export function pageOf<T extends { id: string }>(rows: T[], p: PageParams): { items: T[]; nextCursor: string | null } {
  if (rows.length <= p.limit) return { items: rows, nextCursor: null };
  const items = rows.slice(0, p.limit);
  return { items, nextCursor: encodeCursor(items[items.length - 1].id) };
}

/** Response headers for an array response. */
export function pageHeaders(nextCursor: string | null, total?: number): Record<string, string> {
  return {
    ...(nextCursor ? { "x-next-cursor": nextCursor } : {}),
    ...(total !== undefined ? { "x-total-count": String(total) } : {}),
    "access-control-expose-headers": "x-next-cursor, x-total-count",
  };
}
