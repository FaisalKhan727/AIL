// Creates a throwaway schema, applies the migrations to it, and drops it at
// the end. Tests get its URL through inject("databaseUrl").
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import type { GlobalSetupContext } from "vitest/node";

function withSchema(url: string, schema: string): string {
  const u = new URL(url);
  u.searchParams.set("schema", schema);
  return u.toString();
}

export default async function setup({ provide }: GlobalSetupContext) {
  // Local runs read .env (CI sets the variables itself).
  if (!process.env.DATABASE_URL_TEST && !process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const base = process.env.DATABASE_URL_TEST || process.env.DATABASE_URL;
  if (!base) throw new Error("Set DATABASE_URL_TEST (or DATABASE_URL) for the integration tests.");
  const schema = `vitest_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
  const url = withSchema(base, schema);
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: "pipe" });
  provide("databaseUrl", url);

  return async () => {
    const { PrismaClient } = await import("@prisma/client");
    const p = new PrismaClient({ datasources: { db: { url: base } } });
    try {
      await p.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await p.$disconnect();
    }
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
