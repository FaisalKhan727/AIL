// What each background job kind does (lib/jobs.ts). A handler throws to have
// the job retried with backoff; it should be safe to run twice.

import { getSmsAdapter } from "@/lib/sms";
import { dispatchRosterSms } from "@/lib/sms/dispatch";
import { pushTo, type PushMessage, type PushRecipient } from "@/lib/push";
import type { Handlers } from "@/lib/jobs";

export interface SmsJob { to: string; body: string; guardId?: string; shiftId?: string }
export interface RosterSmsJob { rosterId: string; guardId: string; onlyUnpublished: boolean }
export interface PushJob { companyId: string; recipients: PushRecipient[]; message: PushMessage }

export const handlers = {
  /** One text message. */
  "sms.send": async (p: SmsJob) => {
    await getSmsAdapter().sendSms(p.to, p.body, p.guardId || p.shiftId ? { ...(p.guardId ? { guardId: p.guardId } : {}), ...(p.shiftId ? { shiftId: p.shiftId } : {}) } : undefined);
  },
  /** One guard's roster text: their pending shifts in the roster, worked out when the job runs. */
  "sms.roster": async (p: RosterSmsJob) => {
    const [r] = await dispatchRosterSms(p.rosterId, { onlyUnpublished: p.onlyUnpublished, guardId: p.guardId });
    if (r && !r.ok) throw new Error(r.error ?? "send failed");
    return r ?? null;
  },
  /** Push notification to a batch of people (pushTo never throws). */
  "push.send": async (p: PushJob) => pushTo(p.companyId, p.recipients, p.message),
} satisfies Record<string, (payload: never) => Promise<unknown>>;

export type JobKind = keyof typeof handlers;
export const jobHandlers: Handlers = handlers as unknown as Handlers;
