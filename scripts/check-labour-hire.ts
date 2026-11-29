// Live check of the register integrations: npx tsx scripts/check-labour-hire.ts
// Prints what each register returns for known public licences.
import { checkLabourHire, lookupAbn } from "../lib/labour-hire";

async function main() {
  const cases: [Parameters<typeof checkLabourHire>[0], Parameters<typeof checkLabourHire>[1]][] = [
    ["VIC", { licenceNumber: "VICLHL01163" }],
    ["VIC", { abn: "39 004 366 634" }],
    ["VIC", { licenceNumber: "VICLHL01041" }],
    ["VIC", { licenceNumber: "VICLHL99999" }],
    ["QLD", { licenceNumber: "LHL-02181-X7P0X" }],
    ["QLD", { name: "adecco" }],
    ["QLD", { licenceNumber: "LHL-00000-AAAAA" }],
    ["SA", { licenceNumber: "X" }],
  ];
  for (const [state, q] of cases) {
    const t = Date.now();
    const r = await checkLabourHire(state, q);
    console.log(state, JSON.stringify(q), "→", r.status, "|", r.licenceNumber ?? "", "|", r.holder ?? "", "|", r.expiresAt ?? "", "|", r.registerStatus ?? "", "|", r.message, `(${Date.now() - t} ms)`);
  }
  console.log("ABN", JSON.stringify(await lookupAbn("39004366634", process.env.ABR_GUID || "00000000-0000-0000-0000-000000000000")));
}
main();
