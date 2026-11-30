// Geofence checks for clock-in and clock-out. Pure functions: no database,
// no clock, so they can be unit-tested and shared by the app and the server.

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance between two points, in metres. */
export function haversineMetres(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** A phone's reported accuracy counts in the guard's favour, up to this much. */
export const MAX_ACCURACY_ALLOWANCE_M = 100;

export type GeofenceMode = "off" | "flag" | "block";
export const GEOFENCE_MODES: readonly GeofenceMode[] = ["off", "flag", "block"];
export const DEFAULT_GEOFENCE_MODE: GeofenceMode = "flag";
/** Setting key holding the company's GeofenceMode. */
export const GEOFENCE_SETTING_KEY = "geofence_mode";

export function parseGeofenceMode(v: string | null | undefined): GeofenceMode {
  return (GEOFENCE_MODES as readonly string[]).includes(v ?? "") ? (v as GeofenceMode) : DEFAULT_GEOFENCE_MODE;
}

export interface LocationInput {
  siteLat: number;
  siteLng: number;
  radiusM: number;
  lat: number;
  lng: number;
  /** Reported accuracy (metres, 68% confidence). Missing or junk counts as 0. */
  accuracyM?: number | null;
}

export interface LocationCheck {
  /** Rounded distance from the site, in metres. */
  distanceM: number;
  /** How far away still counts as on site for this fix. */
  allowedM: number;
  onSite: boolean;
}

export function checkLocation({ siteLat, siteLng, radiusM, lat, lng, accuracyM }: LocationInput): LocationCheck {
  const distance = haversineMetres(siteLat, siteLng, lat, lng);
  const acc = typeof accuracyM === "number" && Number.isFinite(accuracyM) && accuracyM > 0 ? accuracyM : 0;
  const allowedM = Math.max(0, radiusM) + Math.min(acc, MAX_ACCURACY_ALLOWANCE_M);
  return { distanceM: Math.round(distance), allowedM: Math.round(allowedM), onSite: distance <= allowedM };
}

export function isValidFix(lat: unknown, lng: unknown): lat is number {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/** "350 m", "1.2 km", "15 km". */
export function formatDistance(m: number): string {
  if (m < 1000) return `${Math.round(m / 10) * 10 || Math.round(m)} m`;
  if (m < 10_000) return `${(Math.round(m / 100) / 10).toFixed(1)} km`;
  return `${Math.round(m / 1000)} km`;
}

/** The message a guard sees when a clock-in is refused for being off site. */
export function offSiteMessage(distanceM: number, siteName: string, action: "clock-in" | "clock-out"): string {
  const verb = action === "clock-in" ? "Clock in" : "Clock out";
  return `You're ${formatDistance(distanceM)} from ${siteName}. ${verb} when you're on site, or ask your supervisor.`;
}
