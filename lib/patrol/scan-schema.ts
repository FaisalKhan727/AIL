// The body of a checkpoint scan from the staff app or a native app.
import { z } from "zod";
import { SCAN_METHODS } from "@/lib/patrol/rules";

const coord = z.number().finite().nullish();

export const scanBodySchema = z.object({
  method: z.enum(SCAN_METHODS),
  /** For GPS and manual check-ins, and as a hint for tag scans. */
  checkpointId: z.string().min(1).max(64).nullish(),
  qrToken: z.string().max(200).nullish(),
  nfcUid: z.string().max(64).nullish(),
  jobId: z.string().min(1).max(64).nullish(),
  lat: coord,
  lng: coord,
  accuracy: z.number().finite().nonnegative().max(100_000).nullish(),
  note: z.string().trim().max(500).nullish(),
  /** data:image/jpeg;base64,… (downscaled on the phone), 2 MB max after decoding. */
  photo: z.string().max(2_800_000, "The photo is too large (2 MB max)").nullish(),
  /** Client-generated op id: a repeat of the same id is applied once. */
  opId: z.string().trim().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/).nullish(),
  /** Phone time of the scan (offline replay), ISO 8601. */
  at: z.string().datetime({ offset: true }).nullish(),
});
export type ScanBody = z.infer<typeof scanBodySchema>;

export const OFFLINE_MAX_SCANS = 100;
export const syncSchema = z.union([
  z.array(scanBodySchema.extend({ opId: scanBodySchema.shape.opId.unwrap().unwrap() })).min(1).max(OFFLINE_MAX_SCANS),
  z.object({ scans: z.array(scanBodySchema.extend({ opId: scanBodySchema.shape.opId.unwrap().unwrap() })).min(1).max(OFFLINE_MAX_SCANS) }).transform((v) => v.scans),
]);
