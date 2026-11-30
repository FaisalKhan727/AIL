// Removes a load-test company and everything in it.
//
//   npx tsx scripts/loadtest/cleanup.ts 1000        # co_load_1000
//   npx tsx scripts/loadtest/cleanup.ts all         # every co_load_* company
//
// Only companies whose id starts with co_load_ can be removed this way.
// Rows that hang off a company without a companyId column are deleted
// through their parent first; then every table with a companyId column is
// emptied for that company (retrying in a later pass when a foreign key
// still points at a row), so tables added later are covered too.

import { PrismaClient } from "@prisma/client";

export async function cleanupCompany(prisma: PrismaClient, companyId: string) {
  if (!companyId.startsWith("co_load_")) throw new Error(`Refusing to remove ${companyId}: only co_load_* companies are load-test data.`);
  const exists = await prisma.company.findUnique({ where: { id: companyId }, select: { id: true } });
  if (!exists) return false;
  const t = Date.now();
  // Children without a companyId of their own (and no cascade from one).
  await prisma.$executeRaw`DELETE FROM "SmsLog" WHERE "guardId" IN (SELECT id FROM "Guard" WHERE "companyId" = ${companyId}) OR "shiftId" IN (SELECT id FROM "Shift" WHERE "companyId" = ${companyId})`;
  await prisma.$executeRaw`DELETE FROM "Timesheet" WHERE "guardId" IN (SELECT id FROM "Guard" WHERE "companyId" = ${companyId})`;
  await prisma.$executeRaw`DELETE FROM "GuardOtp" WHERE phone IN (SELECT phone FROM "Guard" WHERE "companyId" = ${companyId})`;
  // Big tables first, in dependency order, so the generic pass is quick.
  await prisma.$executeRaw`DELETE FROM "ShiftChange" WHERE "companyId" = ${companyId}`;
  await prisma.$executeRaw`DELETE FROM "Shift" WHERE "companyId" = ${companyId} OR "rosterId" IN (SELECT id FROM "Roster" WHERE "companyId" = ${companyId})`;

  const tables = (await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'companyId' AND table_name <> 'Company'`).map((r) => r.table_name);
  let pending = tables;
  for (let pass = 0; pending.length && pass < 10; pass++) {
    const failed: string[] = [];
    for (const table of pending) {
      try {
        await prisma.$executeRawUnsafe(`DELETE FROM "${table.replace(/"/g, "")}" WHERE "companyId" = $1`, companyId);
      } catch {
        failed.push(table);
      }
    }
    pending = failed;
  }
  if (pending.length) throw new Error(`Could not empty ${pending.join(", ")} for ${companyId}`);
  await prisma.company.delete({ where: { id: companyId } });
  console.log(`  removed ${companyId} in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  return true;
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const args = process.argv.slice(2);
    if (!args.length) throw new Error("Usage: tsx scripts/loadtest/cleanup.ts <size|all> [size…]");
    const ids = args.includes("all")
      ? (await prisma.company.findMany({ where: { id: { startsWith: "co_load_" } }, select: { id: true } })).map((c) => c.id)
      : args.map((a) => `co_load_${a}`);
    for (const id of ids) if (!(await cleanupCompany(prisma, id))) console.log(`  ${id} not found`);
    const [{ size }] = await prisma.$queryRaw<{ size: string }[]>`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`;
    console.log(`Database size now ${size}`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) main().catch((e) => { console.error(e); process.exitCode = 1; });
