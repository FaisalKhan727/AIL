// Fast reads of many shifts. Prisma's findMany costs ~18 µs a row, and
// ~70 µs with nested relations (guard, site); a large company's month is
// 200k rows. The hot paths (schedule, conflicts, profitability, live,
// timesheets) read the shift columns with one plain SQL query instead
// (~7 µs a row) and look up the few hundred or thousand related guards and
// sites separately. Columns come from a fixed list, never from input.

import { Prisma, type Shift } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type ShiftCol = keyof Shift;
const COLS = new Set<string>(Object.values(Prisma.ShiftScalarFieldEnum));

/**
 * Shift rows with just these columns, matching `where` (SQL on table alias
 * s), in `orderBy` order. Values have the same JS types as Prisma's.
 */
export async function shiftRows<K extends ShiftCol>(cols: readonly K[], where: Prisma.Sql, orderBy: Prisma.Sql = Prisma.sql`s."startAt", s.id`): Promise<Pick<Shift, K>[]> {
  for (const c of cols) if (!COLS.has(c)) throw new Error(`Unknown shift column ${String(c)}`);
  const list = Prisma.raw(cols.map((c) => `s."${String(c)}"`).join(", "));
  return prisma.$queryRaw<Pick<Shift, K>[]>`SELECT ${list} FROM "Shift" s WHERE ${where} ORDER BY ${orderBy}`;
}

/** A timestamp parameter compared with a timestamp(3) column (stored as UTC, like Prisma does). */
export const sqlTime = (d: Date) => Prisma.sql`${d.toISOString()}::timestamp(3)`;

/** `col IN (...)` for text values, as one array parameter (no bind-variable limit). */
export const sqlIn = (col: Prisma.Sql, values: string[]) => (values.length ? Prisma.sql`${col} = ANY(${values}::text[])` : Prisma.sql`FALSE`);

/** id -> row for the distinct non-null ids, loaded with findMany in chunks. */
export async function byIds<T extends { id: string }>(ids: (string | null | undefined)[], load: (chunk: string[]) => Promise<T[]>): Promise<Map<string, T>> {
  const unique = Array.from(new Set(ids.filter((x): x is string => Boolean(x))));
  const out = new Map<string, T>();
  for (let i = 0; i < unique.length; i += 10_000) for (const r of await load(unique.slice(i, i + 10_000))) out.set(r.id, r);
  return out;
}
