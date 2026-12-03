// Checks the server's configuration when it starts (see instrumentation.ts),
// so a production deploy with a missing secret fails at boot with a clear
// message instead of on the first sign-in or SMS.
//
// Strict checks apply when NODE_ENV=production and NEXTAUTH_URL is a real
// host. Running the production build on localhost (for testing) only warns.
import { z } from "zod";

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;

export interface EnvReport {
  errors: string[];
  warnings: string[];
}

export function checkEnv(env: Record<string, string | undefined> = process.env): EnvReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const prod = env.NODE_ENV === "production";

  let base: URL | null = null;
  if (z.string().url().safeParse(env.NEXTAUTH_URL).success) base = new URL(env.NEXTAUTH_URL!);
  else errors.push("NEXTAUTH_URL must be the full URL the app is served on, e.g. https://roster.example.com.au");
  const strict = prod && !!base && !LOCAL.test(base.hostname);
  // In strict mode these problems stop the server; otherwise they're reported.
  const problem = (m: string) => (strict ? errors : warnings).push(m);
  // A staging deploy may run without Twilio: texts are logged, never sent.
  const staging = env.DEPLOY_STAGE === "staging";

  if (!env.DATABASE_URL || !/^postgres(ql)?:\/\//.test(env.DATABASE_URL)) errors.push("DATABASE_URL must be a postgresql:// connection string");

  const secret = env.NEXTAUTH_SECRET ?? "";
  if (!secret) errors.push("NEXTAUTH_SECRET is not set. Generate one with: openssl rand -base64 32");
  else if (secret.length < 32 || secret === "change-me") problem("NEXTAUTH_SECRET is too short; use at least 32 random characters (openssl rand -base64 32)");

  if (strict && base?.protocol !== "https:") errors.push("NEXTAUTH_URL must use https in production");
  if (env.PUBLIC_BASE_URL && !z.string().url().safeParse(env.PUBLIC_BASE_URL).success) errors.push("PUBLIC_BASE_URL must be a full URL");

  if (staging) {
    if (env.SMS_MODE !== "mock" && (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM_NUMBER)) errors.push("DEPLOY_STAGE=staging without Twilio needs SMS_MODE=mock");
    else if (env.SMS_MODE === "mock") warnings.push("Staging: texts (rosters, guard sign-in codes) are only logged, never sent");
  } else if (env.SMS_MODE === "mock") problem("SMS_MODE=mock: text messages (rosters and guard sign-in codes) are only logged, never sent");
  else if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM_NUMBER)
    problem("Twilio is not configured (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER): rosters and guard sign-in codes can't be sent");

  // SaaS billing: without STRIPE_SECRET_KEY nothing is limited (self-hosted / demo).
  if (env.STRIPE_SECRET_KEY) {
    if (!env.STRIPE_WEBHOOK_SECRET) warnings.push("STRIPE_SECRET_KEY is set but STRIPE_WEBHOOK_SECRET isn't: payments made in Stripe won't update subscriptions");
    if (!env.STRIPE_PRICE_STARTER && !env.STRIPE_PRICE_PROFESSIONAL && !env.STRIPE_PRICE_ENTERPRISE) warnings.push("No Stripe prices are set (STRIPE_PRICE_STARTER, STRIPE_PRICE_PROFESSIONAL, STRIPE_PRICE_ENTERPRISE): customers can't choose a plan");
  }
  if (prod) {
    if (!env.CRON_SECRET) warnings.push("CRON_SECRET is not set: scheduled tasks (licence reminders, attendance alerts) and the background job runner are disabled; queued texts only go out from this server process");
    if (env.SENTRY_DSN && !/^https?:\/\/[^@\s]+@[^/\s]+\/.+/.test(env.SENTRY_DSN)) warnings.push("SENTRY_DSN doesn't look like a Sentry DSN (https://<key>@<host>/<project>): errors won't be reported");
    if (!env.INTEGRATIONS_KEY) warnings.push("INTEGRATIONS_KEY is not set: Xero tokens are encrypted with NEXTAUTH_SECRET, so rotating that secret means reconnecting Xero");
    if (Boolean(env.XERO_CLIENT_ID) !== Boolean(env.XERO_CLIENT_SECRET)) warnings.push("Set both XERO_CLIENT_ID and XERO_CLIENT_SECRET, or neither");
    // lib/rate-limit.ts: without a trusted proxy header there are no per-IP limits (per-account limits still apply).
    if (!env.TRUST_PROXY && !env.VERCEL) warnings.push("TRUST_PROXY is not set: per-IP rate limits are off. Set TRUST_PROXY=true when a proxy in front of the app sets X-Forwarded-For (or TRUST_PROXY_HEADER)");
  }
  return { errors, warnings };
}

/** Log the report; throw when there are errors so the server refuses to start. */
export function assertEnv(env: Record<string, string | undefined> = process.env): void {
  if (env.SKIP_ENV_VALIDATION === "1") return;
  const { errors, warnings } = checkEnv(env);
  for (const w of warnings) console.warn(`[vigilo] config warning: ${w}`);
  if (errors.length) {
    const text = `Vigilo can't start. Fix these environment variables:\n${errors.map((e) => `  - ${e}`).join("\n")}`;
    console.error(text);
    throw new Error(text);
  }
}
