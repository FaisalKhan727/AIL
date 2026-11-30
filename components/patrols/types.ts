// Shapes the patrol screens read from the patrol APIs.
export interface Zone {
  id: string; siteId: string; name: string; description: string | null; instructions: string | null;
  latitude: number | null; longitude: number | null; radiusM: number | null;
  accessNotes: string | null; hasAccessNotes?: boolean; position: number; active: boolean;
}
export interface Checkpoint {
  id: string; siteId: string | null; zoneId: string | null; name: string; instructions: string | null; address: string | null;
  method: "NFC" | "QR" | "GPS" | "MANUAL"; nfcUid: string | null; qrCode: string | null;
  latitude: number | null; longitude: number | null; radiusM: number | null;
  requirePhoto: boolean; requireNote: boolean; position: number; active: boolean;
  _count?: { routeItems: number };
}
export interface SiteDetail {
  id: string; name: string; address: string; latitude: number | null; longitude: number | null; geofenceM: number;
  client: { id: string; name: string } | null;
  zones: Zone[]; checkpoints: Checkpoint[]; patrolRuns: { id: string; code: string; name: string }[];
}
export interface SiteSummary {
  id: string; name: string; address: string; active: boolean; clientId: string | null; latitude: number | null; longitude: number | null;
  client: { name: string } | null; _count: { zones: number; checkpoints: number; patrolRuns: number };
}
export interface RouteItem {
  checkpointId: string; position: number; minDwellMins: number | null;
  checkpoint: { id: string; name: string; method: string; siteId: string | null; zoneId: string | null; active: boolean; nfcUid: string | null; latitude: number | null; longitude: number | null; zone: { name: string } | null; site: { name: string } | null };
}
export interface Run {
  id: string; code: string; name: string; rate: string; active: boolean; clientId: string | null; vehicleId: string | null;
  enforceOrder: boolean; randomise: boolean; toursPerDay: number; windowStart: string | null; windowEnd: string | null; days: number[]; defaultGuardId: string | null;
  client: { id: string; name: string } | null; vehicle: { id: string; code: string; rego: string } | null;
  sites: { siteId: string; position: number; site: { id: string; name: string; address: string; clientId: string | null } }[];
  routeItems: RouteItem[];
  stops: { id: string; name: string }[];
  _count: { jobs: number };
}

export const METHOD_LABEL: Record<string, string> = { NFC: "NFC tag", QR: "QR code", GPS: "GPS", MANUAL: "Manual" };
export const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
