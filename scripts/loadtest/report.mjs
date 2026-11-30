// Markdown before/after table from two runs of scripts/loadtest/run.mjs.
//
//   node scripts/loadtest/report.mjs --size 1000 --before before --after final
//
// Reads scripts/loadtest/results/<label>-<size>.json (several labels can be
// given comma-separated for "before"; the first that has an endpoint wins,
// e.g. --before before,before-schedule).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const size = args.size;
const load = (label) => { try { return JSON.parse(fs.readFileSync(path.join(here, "results", `${label}-${size}.json`), "utf8")); } catch { return null; } };
const befores = (args.before ?? "before").split(",").map(load).filter(Boolean);
const after = load(args.after ?? "final");
if (!after) throw new Error(`no results for ${args.after}-${size}`);

const f = (n) => (n === null || n === undefined || Number.isNaN(n) ? "–" : Math.round(n).toLocaleString("en-AU"));
const kb = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`);
const beforeOf = (key) => { for (const b of befores) { const r = b.results.find((x) => x.key === key); if (r) return r; } return null; };
const C = after.concurrency;
console.log(`| Endpoint | before p95 | p50 | p95 | max | ×${C} p95 | queries (before → after) | response |`);
console.log("|---|--:|--:|--:|--:|--:|--:|--:|");
for (const r of after.results) {
  const b = beforeOf(r.key);
  const bp = !b ? "–" : b.error ? `HTTP ${b.error}` : f(b.p95);
  if (r.error) { console.log(`| ${r.name} | ${bp} | HTTP ${r.error} | | | | | |`); continue; }
  const q = b && !b.error && b.queries !== null ? `${b.queries} → ${r.queries ?? "–"}` : `${r.queries ?? "–"}`;
  console.log(`| ${r.name} | ${bp} | ${f(r.p50)} | ${f(r.p95)} | ${f(r.max)} | ${f(r.cp95)} | ${q} | ${kb(r.bytes)} |`);
}
console.log(`\n${after.iterations} sequential requests per endpoint after one warm-up, then ${C} in parallel twice. ${after.machine}.`);
