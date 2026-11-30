// Push notifications to the native apps (and, later, web push via FCM).
//
// Same pattern as lib/sms: a provider adapter, and a mock that only logs
// when the provider isn't configured. The live adapter is Firebase Cloud
// Messaging HTTP v1, which also delivers to iOS through APNs once the APNs
// key is uploaded to the Firebase project. Configure with:
//   FCM_PROJECT_ID           the Firebase project id
//   FCM_SERVICE_ACCOUNT_JSON the service account key file's JSON (one line)
// Device tokens are never logged.
import { createSign } from "node:crypto";
import { prisma } from "@/lib/prisma";

export interface PushMessage {
  title: string;
  body: string;
  /** String key/values delivered to the app (conversationId, messageId, type). */
  data?: Record<string, string>;
  /** Groups notifications for one conversation on the lock screen. */
  threadId?: string;
}

export interface PushDevice { id: string; token: string; platform: string; label: string }

/** ok: delivered to the provider. gone: the token is no longer valid and should be deleted. */
export type PushResult = "ok" | "gone" | "failed";

export interface PushAdapter {
  readonly mode: "mock" | "fcm";
  send(device: PushDevice, msg: PushMessage): Promise<PushResult>;
}

export class MockPushAdapter implements PushAdapter {
  readonly mode = "mock" as const;
  async send(device: PushDevice, msg: PushMessage): Promise<PushResult> {
    console.log(`[push] -> ${device.label} (${device.platform}, device ${device.id}) ${msg.title}: ${msg.body}`);
    return "ok";
  }
}

interface ServiceAccount { client_email: string; private_key: string; token_uri?: string }

export class FcmPushAdapter implements PushAdapter {
  readonly mode = "fcm" as const;
  private accessToken: { value: string; expiresAt: number } | null = null;

  constructor(private projectId: string, private account: ServiceAccount, private fetchImpl: typeof fetch = fetch) {}

  /** OAuth2 access token from a JWT signed with the service account key (RFC 7523). */
  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > Date.now() + 60_000) return this.accessToken.value;
    const tokenUri = this.account.token_uri || "https://oauth2.googleapis.com/token";
    const assertion = signServiceAccountJwt(this.account, tokenUri, Math.floor(Date.now() / 1000));
    const res = await this.fetchImpl(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
    });
    if (!res.ok) throw new Error(`FCM auth failed (${res.status})`);
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    this.accessToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  async send(device: PushDevice, msg: PushMessage): Promise<PushResult> {
    const access = await this.token();
    const res = await this.fetchImpl(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.projectId)}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
      body: JSON.stringify({ message: fcmPayload(device.token, msg) }),
    });
    if (res.ok) return "ok";
    const err = (await res.json().catch(() => null)) as { error?: { status?: string; details?: { errorCode?: string }[] } } | null;
    const code = err?.error?.details?.find((d) => d.errorCode)?.errorCode || err?.error?.status;
    if (res.status === 404 || code === "UNREGISTERED") return "gone";
    console.error(`[push] fcm send failed (${res.status} ${code ?? ""}) for device ${device.id}`);
    return "failed";
  }
}

export function fcmPayload(token: string, msg: PushMessage) {
  return {
    token,
    notification: { title: msg.title, body: msg.body },
    data: msg.data ?? {},
    android: { priority: "HIGH", notification: { tag: msg.threadId } },
    apns: { payload: { aps: { sound: "default", "thread-id": msg.threadId } } },
  };
}

export function signServiceAccountJwt(account: ServiceAccount, audience: string, nowSec: number): string {
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: "RS256", typ: "JWT" });
  const claims = enc({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: audience,
    iat: nowSec,
    exp: nowSec + 3600,
  });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${claims}`);
  return `${head}.${claims}.${signer.sign(account.private_key).toString("base64url")}`;
}

let cached: PushAdapter | null = null;

export function pushConfigured(): boolean {
  return Boolean(process.env.FCM_PROJECT_ID && process.env.FCM_SERVICE_ACCOUNT_JSON);
}

export function getPushAdapter(): PushAdapter {
  if (cached) return cached;
  if (pushConfigured()) {
    try {
      const account = JSON.parse(process.env.FCM_SERVICE_ACCOUNT_JSON as string) as ServiceAccount;
      cached = new FcmPushAdapter(process.env.FCM_PROJECT_ID as string, account);
      return cached;
    } catch {
      console.error("[push] FCM_SERVICE_ACCOUNT_JSON isn't valid JSON; push notifications are only logged.");
    }
  }
  cached = new MockPushAdapter();
  return cached;
}

export function setPushAdapterForTests(a: PushAdapter | null) {
  cached = a;
}

export interface PushRecipient { type: "ADMIN" | "GUARD"; id: string }

/**
 * Send one notification to every registered device of these people.
 * Tokens the provider reports as gone are deleted. Never throws.
 */
export async function pushTo(companyId: string, recipients: PushRecipient[], msg: PushMessage): Promise<number> {
  if (!recipients.length) return 0;
  const guardIds = recipients.filter((r) => r.type === "GUARD").map((r) => r.id);
  const adminIds = recipients.filter((r) => r.type === "ADMIN").map((r) => r.id);
  try {
    const devices = await prisma.deviceToken.findMany({
      where: { companyId, OR: [{ guardId: { in: guardIds } }, { adminUserId: { in: adminIds } }] },
      take: 500,
    });
    if (!devices.length) return 0;
    const adapter = getPushAdapter();
    const results = await Promise.all(
      devices.map(async (d) => {
        const label = d.guardId ? `guard ${d.guardId}` : `admin ${d.adminUserId}`;
        const r = await adapter.send({ id: d.id, token: d.token, platform: d.platform, label }, msg).catch(() => "failed" as const);
        if (r === "gone") await prisma.deviceToken.delete({ where: { id: d.id } }).catch(() => {});
        return r;
      }),
    );
    return results.filter((r) => r === "ok").length;
  } catch (e) {
    console.error("[push] dispatch failed:", e instanceof Error ? e.message : e);
    return 0;
  }
}
