import { prisma } from "@/lib/prisma";

export const PLATFORMS = ["IOS", "ANDROID", "WEB", "OTHER"] as const;

/** The guard as the native apps see it, with the other companies the same mobile number works for. */
export async function mobileGuard(guardId: string) {
  const guard = await prisma.guard.findUniqueOrThrow({ where: { id: guardId }, include: { company: true } });
  const [nameSetting, others] = await Promise.all([
    prisma.setting.findUnique({ where: { companyId_key: { companyId: guard.companyId, key: "company_name" } } }),
    prisma.guard.findMany({ where: { phone: guard.phone, active: true, id: { not: guard.id } }, include: { company: true } }),
  ]);
  return {
    guard: { id: guard.id, firstName: guard.firstName, lastName: guard.lastName, phone: guard.phone, email: guard.email, companyId: guard.companyId },
    company: { id: guard.companyId, name: nameSetting?.value || guard.company.name },
    otherCompanies: others.map((g) => ({ guardId: g.id, companyName: g.company.name })),
  };
}
