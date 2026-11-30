// Load test against a running server, as the admin, a client portal user and
// a staff-app bearer token of a load-test company (scripts/loadtest/seed.ts).
//
//   QUERY_STATS=1 NEXTAUTH_URL=http://localhost:3900 npx next start -p 3900 &
//   node scripts/loadtest/run.mjs --size 1000 [--iterations 10] [--concurrency 10]
//        [--base http://localhost:3900] [--label before] [--only schedule,live] [--skip cover]
//
// For each endpoint: one warm-up request, N sequential requests (p50 / p95 /
// max, response size, database queries per request when the server runs
// with QUERY_STATS=1), then `concurrency` requests in parallel, twice
// (p50 / p95 / max under load). Results are printed as a Markdown table and
// saved to scripts/loadtest/results/<label>-<size>.json.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : "true"]] : acc), []));
const SIZE = Number(args.size ?? 1000);
const N = Number(args.iterations ?? 10);
const C = Number(args.concurrency ?? 10);
const BASE = args.base ?? process.env.BASE_URL ?? "http://localhost:3900";
const LABEL = args.label ?? "run";
const ONLY = args.only ? new Set(args.only.split(",")) : null;
const SKIP = new Set((args.skip ?? "").split(",").filter(Boolean));
const creds = JSON.parse(fs.readFileSync(path.join(here, `.credentials-${SIZE}.json`), "utf8"));

function cronSecret() {
  if (process.env.CRON_SECRET) return process.env.CRON_SECRET;
  try {
    const env = fs.readFileSync(path.join(here, "../../.env"), "utf8");
    return /^CRON_SECRET="?([^"\n]*)"?/m.exec(env)?.[1];
  } catch { return undefined; }
}
const SECRET = cronSecret();

// ---- tiny cookie-jar client
function client() {
  const jar = new Map();
  const cookieHeader = () => Array.from(jar, ([k, v]) => `${k}=${v}`).join("; ");
  const keep = (res) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
  };
  const req = async (method, p, { body, form, headers = {} } = {}) => {
    const h = { ...headers, ...(jar.size ? { cookie: cookieHeader() } : {}) };
    let payload;
    if (form) { h["content-type"] = "application/x-www-form-urlencoded"; payload = new URLSearchParams(form).toString(); }
    else if (body !== undefined) { h["content-type"] = "application/json"; payload = JSON.stringify(body); }
    const res = await fetch(`${BASE}${p}`, { method, headers: h, body: payload, redirect: "manual" });
    keep(res);
    return res;
  };
  return { req, jar };
}

async function signIn(email, password) {
  const c = client();
  const { csrfToken } = await (await c.req("GET", "/api/auth/csrf")).json();
  await c.req("POST", "/api/auth/callback/credentials", { form: { email, password, csrfToken, json: "true" } });
  const s = await (await c.req("GET", "/api/auth/session")).json();
  if (!s?.user) throw new Error(`sign-in failed for ${email}`);
  return c;
}

const bearer = { req: (method, p, { body } = {}) => fetch(`${BASE}${p}`, { method, headers: { authorization: `Bearer ${creds.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined }) };

async function queryCount() {
  if (!SECRET) return null;
  const r = await fetch(`${BASE}/api/health/queries`, { headers: { authorization: `Bearer ${SECRET}` } }).catch(() => null);
  if (!r?.ok) return null;
  return (await r.json()).count;
}

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN; };
const kb = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`);

async function main() {
  console.log(`Load test: ${creds.companyId} (${creds.counts.guards} employees, ${creds.counts.shifts} shifts) at ${BASE}, ${N} iterations, concurrency ${C}`);
  const admin = await signIn(creds.adminEmail, creds.password);
  const portal = await signIn(creds.clientEmail, creds.password);
  const w = creds.weeks, r = creds.rosters;

  /** name, who, method, path, body; concurrent:false skips the parallel phase; after() undoes a write. */
  const scenarios = [
    { name: "dashboard (overview)", key: "overview", who: admin, path: "/api/overview" },
    { name: "nav badges (dashboard)", key: "dashboard", who: admin, path: "/api/dashboard" },
    { name: "schedule week", key: "schedule", who: admin, path: `/api/schedule/${r["0"]}` },
    { name: "timesheets (pay period)", key: "timesheets", who: admin, path: `/api/timesheets?start=${w["-1"].start}&end=${w["-1"].end}` },
    {
      name: "pay run build", key: "payrun", who: admin, method: "POST", path: "/api/pay-runs", body: { periodStart: w["-2"].start, periodEnd: w["-2"].end, payDate: w["-1"].end }, concurrent: false,
      after: async (res) => { const j = await res.clone().json().catch(() => null); if (j?.id) await admin.req("DELETE", `/api/pay-runs/${j.id}`); },
    },
    { name: "profitability (4 weeks)", key: "profitability", who: admin, path: `/api/reports/profitability?start=${w["-4"].start}&end=${w["-1"].end}` },
    { name: "recommend (open shifts)", key: "recommend", who: admin, method: "POST", path: `/api/rosters/${r["1"]}/recommend`, body: {} },
    { name: "cover list", key: "cover", who: admin, path: "/api/cover" },
    { name: "live", key: "live", who: admin, path: "/api/live" },
    { name: "live map", key: "livemap", who: admin, path: "/api/live/map" },
    { name: "employee list", key: "guards", who: admin, path: "/api/guards" },
    { name: "employee list (page)", key: "guardspage", who: admin, path: "/api/guards?limit=100" },
    { name: "licences", key: "licences", who: admin, path: "/api/licences" },
    { name: "incidents", key: "incidents", who: admin, path: "/api/incidents" },
    { name: "invoices", key: "invoices", who: admin, path: "/api/invoices" },
    { name: "sms log", key: "smslog", who: admin, path: "/api/sms-log" },
    { name: "analytics (30 days)", key: "analytics", who: admin, path: "/api/analytics?days=30" },
    { name: "search", key: "search", who: admin, path: "/api/search?q=smi" },
    { name: "messaging unread", key: "unread", who: admin, path: "/api/messaging/unread" },
    { name: "client portal overview", key: "client", who: portal, path: "/api/client/overview" },
    { name: "staff app: shifts", key: "mshifts", who: bearer, path: "/api/m/shifts" },
    { name: "staff app: me", key: "mme", who: bearer, path: "/api/m/me" },
    { name: "staff app: open shifts", key: "mopen", who: bearer, path: "/api/m/open-shifts" },
  ].filter((s) => (!ONLY || ONLY.has(s.key)) && !SKIP.has(s.key));

  const results = [];
  for (const s of scenarios) {
    const call = async () => {
      const t = performance.now();
      const res = await s.who.req(s.method ?? "GET", s.path, { body: s.body });
      const buf = await res.clone().arrayBuffer();
      const ms = performance.now() - t;
      if (s.after) await s.after(res);
      return { ms, status: res.status, bytes: buf.byteLength };
    };
    const warm = await call();
    if (warm.status >= 400) {
      console.log(`  ${s.name}: HTTP ${warm.status} on warm-up, skipped`);
      results.push({ ...s, who: undefined, error: warm.status });
      continue;
    }
    const seq = [], queries = [];
    let bytes = warm.bytes;
    for (let i = 0; i < N; i++) {
      const q0 = await queryCount();
      const x = await call();
      const q1 = await queryCount();
      if (x.status >= 400) throw new Error(`${s.name}: HTTP ${x.status}`);
      seq.push(x.ms); bytes = x.bytes;
      if (q0 !== null && q1 !== null) queries.push(q1 - q0);
    }
    let par = [];
    if (s.concurrent !== false && C > 1) {
      for (let round = 0; round < 2; round++) {
        const xs = await Promise.all(Array.from({ length: C }, call));
        par.push(...xs.map((x) => x.ms));
        const bad = xs.find((x) => x.status >= 400);
        if (bad) console.log(`  ${s.name}: HTTP ${bad.status} under concurrency`);
      }
    }
    const row = {
      name: s.name, key: s.key, bytes,
      p50: pct(seq, 50), p95: pct(seq, 95), max: Math.max(...seq),
      queries: queries.length ? Math.max(0, Math.round(queries.reduce((a, b) => a + b, 0) / queries.length)) : null,
      cp50: par.length ? pct(par, 50) : null, cp95: par.length ? pct(par, 95) : null, cmax: par.length ? Math.max(...par) : null,
    };
    results.push(row);
    console.log(`  ${s.name.padEnd(26)} p50 ${row.p50.toFixed(0).padStart(6)} ms  p95 ${row.p95.toFixed(0).padStart(6)} ms  max ${row.max.toFixed(0).padStart(6)} ms  ${kb(bytes).padStart(8)}  q ${row.queries ?? "-"}${row.cp95 !== null ? `   x${C}: p50 ${row.cp50.toFixed(0)} p95 ${row.cp95.toFixed(0)} max ${row.cmax.toFixed(0)}` : ""}`);
  }

  const machine = `${os.cpus().length} × ${os.cpus()[0]?.model ?? "CPU"}, ${Math.round(os.totalmem() / 1e9)} GB RAM, Node ${process.version}`;
  fs.mkdirSync(path.join(here, "results"), { recursive: true });
  const out = { label: LABEL, size: SIZE, at: new Date().toISOString(), base: BASE, iterations: N, concurrency: C, machine, counts: creds.counts, results };
  fs.writeFileSync(path.join(here, "results", `${LABEL}-${SIZE}.json`), JSON.stringify(out, null, 2));

  const f = (n) => (n === null || n === undefined || Number.isNaN(n) ? "–" : Math.round(n).toLocaleString("en-AU"));
  console.log(`\n| Endpoint | p50 ms | p95 ms | max ms | size | queries | ×${C} p50 | ×${C} p95 | ×${C} max |`);
  console.log("|---|--:|--:|--:|--:|--:|--:|--:|--:|");
  for (const x of results) {
    if (x.error) { console.log(`| ${x.name} | HTTP ${x.error} | | | | | | | |`); continue; }
    console.log(`| ${x.name} | ${f(x.p50)} | ${f(x.p95)} | ${f(x.max)} | ${kb(x.bytes)} | ${x.queries ?? "–"} | ${f(x.cp50)} | ${f(x.cp95)} | ${f(x.cmax)} |`);
  }
  console.log(`\n${machine}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
