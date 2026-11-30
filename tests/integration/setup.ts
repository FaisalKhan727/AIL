// Runs before each integration test file: points Prisma at the test schema
// and replaces the request-scoped Next.js and NextAuth functions so route
// handlers can be called directly. Tests choose who is calling with
// tests/integration/harness.ts (asAdmin, asClient, …).
import { inject, vi } from "vitest";

process.env.DATABASE_URL = inject("databaseUrl");
process.env.NEXTAUTH_SECRET ||= "integration-test-secret-integration-test-secret";
process.env.NEXTAUTH_URL ||= "http://localhost:3000";
process.env.SMS_MODE = "mock";

type G = { __session: unknown; __headers: Headers };
const g = globalThis as unknown as G;
g.__session = null;
g.__headers = new Headers();

vi.mock("next-auth", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, getServerSession: vi.fn(async () => (globalThis as unknown as G).__session) };
});

vi.mock("next/headers", () => ({
  headers: () => (globalThis as unknown as G).__headers,
  cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
}));
