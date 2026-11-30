// Background job worker for long-running hosting (a VM, container or PaaS
// worker process next to `next start`). Polls the app's job endpoint, which
// claims and runs due jobs (lib/jobs.ts); several workers can run at once.
// On serverless hosting the every-minute cron in vercel.json does this.
//
//   APP_URL=http://localhost:3000 CRON_SECRET=… node scripts/worker.mjs
//
// JOB_POLL_MS (default 5000) sets how often it looks for work when idle; it
// polls again at once after a run that found jobs. Stops cleanly on SIGTERM.
const APP_URL = (process.env.APP_URL || process.env.NEXTAUTH_URL || "http://localhost:3000").replace(/\/$/, "");
const SECRET = process.env.CRON_SECRET;
const POLL = Math.max(1000, Number(process.env.JOB_POLL_MS || 5000));
if (!SECRET) {
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "worker.no_secret", detail: "Set CRON_SECRET." }));
  process.exit(1);
}

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { stopping = true; });
const line = (level, msg, extra = {}) => (level === "info" ? console.log : console.error)(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
line("info", "worker.start", { app: APP_URL, pollMs: POLL });
while (!stopping) {
  let delay = POLL;
  try {
    const res = await fetch(`${APP_URL}/api/cron/jobs`, { method: "POST", headers: { authorization: `Bearer ${SECRET}` }, signal: AbortSignal.timeout(120_000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.error ?? ""}`);
    failures = 0;
    if (body.claimed) { line("info", "worker.ran", body); delay = 0; }
  } catch (e) {
    failures++;
    delay = Math.min(60_000, POLL * 2 ** Math.min(failures, 4));
    line("warn", "worker.poll_failed", { error: e instanceof Error ? e.message : String(e), retryInMs: delay });
  }
  if (delay) await sleep(delay);
}
line("info", "worker.stop");
