import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient; queryStats?: QueryStats };

export interface QueryStats { count: number; ms: number; slow: number }

/** Running totals of database queries in this process (read by the load tests). */
export const queryStats: QueryStats = globalForPrisma.queryStats ?? (globalForPrisma.queryStats = { count: 0, ms: 0, slow: 0 });

/** Queries slower than this are logged (SLOW_QUERY_MS, default 500; 0 turns it off). */
const slowMs = () => {
  const v = Number(process.env.SLOW_QUERY_MS ?? 500);
  return Number.isFinite(v) ? v : 500;
};

function create() {
  const client = new PrismaClient({
    log: [
      { emit: "event", level: "query" },
      { emit: "stdout", level: "error" },
      ...(process.env.NODE_ENV === "development" ? [{ emit: "stdout" as const, level: "warn" as const }] : []),
    ],
  });
  client.$on("query", (e) => {
    queryStats.count++;
    queryStats.ms += e.duration;
    const limit = slowMs();
    if (limit > 0 && e.duration >= limit) {
      queryStats.slow++;
      // Parameters are left out: they can hold personal details.
      process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: "warn", msg: "db.slow_query", ms: e.duration, query: e.query.slice(0, 600) }) + "\n");
    }
  });
  return client;
}

export const prisma = globalForPrisma.prisma ?? create();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
