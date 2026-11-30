"use client";
// Live operations map (Leaflet). Locations show coverage now (green: everyone
// rostered is clocked in, amber: some, red: none), a red ring for open
// alarms, and their geofence; staff markers are where each person clocked in;
// patrol markers are the latest checkpoint scanned. Loaded only in the
// browser (next/dynamic with ssr: false).
import * as React from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { fmtTime } from "@/lib/date";

export interface MapData {
  security: boolean;
  unlocated: number;
  sites: { id: string; name: string; address: string; lat: number; lng: number; radius: number; rostered: number; present: number; alarms: number }[];
  staff: { shiftId: string; name: string; lat: number; lng: number; at: string; method: string | null; distanceM: number | null; offSite: boolean; siteId: string }[];
  alarms: { id: string; ref: number; siteId: string; type: string; priority: string; status: string }[];
  patrols: { id: string; code: string; name: string; guard: string | null; lat: number; lng: number; stop: string; at: string; done: number; total: number }[];
}

const TILES = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = process.env.NEXT_PUBLIC_MAP_ATTRIBUTION || "&copy; OpenStreetMap contributors";
const C = { ok: "#15803D", part: "#B45309", none: "#DC2626", idle: "#667085", staff: "#2457D6", patrol: "#7C3AED" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const hm = (iso: string) => fmtTime(iso);

export default function LiveMap({ data, height = 420 }: { data: MapData; height?: number }) {
  const el = React.useRef<HTMLDivElement>(null);
  const map = React.useRef<L.Map | null>(null);
  const layer = React.useRef<L.LayerGroup | null>(null);
  const fitted = React.useRef(false);

  React.useEffect(() => {
    if (!el.current || map.current) return;
    map.current = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([-37.8136, 144.9631], 10);
    L.tileLayer(TILES, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    return () => { map.current?.remove(); map.current = null; };
  }, []);

  React.useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const pts: L.LatLngExpression[] = [];
    for (const s of data.sites) {
      const colour = s.rostered === 0 ? C.idle : s.present >= s.rostered ? C.ok : s.present > 0 ? C.part : C.none;
      L.circle([s.lat, s.lng], { radius: s.radius, color: colour, weight: 1, fillOpacity: 0.06, interactive: false }).addTo(g);
      if (s.alarms) L.circleMarker([s.lat, s.lng], { radius: 14, color: C.none, weight: 2, fill: false }).addTo(g);
      L.circleMarker([s.lat, s.lng], { radius: 8, color: "#fff", weight: 2, fillColor: colour, fillOpacity: 1 })
        .bindPopup(`<strong>${esc(s.name)}</strong><br>${s.rostered ? `${s.present} of ${s.rostered} on site` : "No shift now"}${s.alarms ? `<br><span style="color:${C.none}">${s.alarms} open alarm${s.alarms === 1 ? "" : "s"}</span>` : ""}<br><a href="/sites/${s.id}">Open location</a>`)
        .bindTooltip(esc(s.name), { direction: "top", offset: [0, -8] })
        .addTo(g);
      pts.push([s.lat, s.lng]);
    }
    for (const p of data.staff) {
      L.circleMarker([p.lat, p.lng], { radius: 5, color: "#fff", weight: 1.5, fillColor: p.offSite ? C.part : C.staff, fillOpacity: 1 })
        .bindPopup(`<strong>${esc(p.name)}</strong><br>Clocked in ${hm(p.at)}${p.method ? ` (${esc(p.method.toLowerCase())})` : ""}${p.distanceM != null ? `<br>${p.distanceM} m from the location` : ""}${p.offSite ? `<br><span style="color:${C.part}">Off site</span>` : ""}`)
        .addTo(g);
      pts.push([p.lat, p.lng]);
    }
    for (const p of data.patrols) {
      L.marker([p.lat, p.lng], { icon: L.divIcon({ className: "", html: `<div style="width:12px;height:12px;background:${C.patrol};border:2px solid #fff;transform:rotate(45deg);box-shadow:0 0 0 1px ${C.patrol}"></div>`, iconSize: [12, 12], iconAnchor: [6, 6] }) })
        .bindPopup(`<strong>${esc(p.code)} ${esc(p.name)}</strong><br>${p.guard ? `${esc(p.guard)}<br>` : ""}Last checkpoint: ${esc(p.stop)} at ${hm(p.at)}<br>${p.done} of ${p.total} scanned`)
        .addTo(g);
      pts.push([p.lat, p.lng]);
    }
    if (!fitted.current && pts.length) {
      m.fitBounds(L.latLngBounds(pts), { padding: [32, 32], maxZoom: 15 });
      fitted.current = true;
    }
  }, [data]);

  return (
    <div>
      <div ref={el} style={{ height }} className="z-0 overflow-hidden rounded-lg border" role="region" aria-label="Map of locations and staff on duty" />
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
        <Key colour={C.ok}>Fully staffed</Key><Key colour={C.part}>Partly</Key><Key colour={C.none}>No one on site</Key><Key colour={C.idle}>No shift now</Key>
        <Key colour={C.staff} small>Clock-in position</Key>
        {data.security && <><Key colour={C.patrol} diamond>Patrol, last checkpoint</Key><span className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full border-2" style={{ borderColor: C.none }} />Open alarm</span></>}
      </div>
      <p className="mt-1 text-[12px] text-muted-foreground">Positions are recorded at clock-in and at checkpoint scans; staff aren&apos;t tracked between them.</p>
    </div>
  );
}

function Key({ colour, children, small, diamond }: { colour: string; children: React.ReactNode; small?: boolean; diamond?: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="inline-block" style={{ width: small ? 8 : 10, height: small ? 8 : 10, background: colour, borderRadius: diamond ? 1 : 999, transform: diamond ? "rotate(45deg)" : undefined }} />
      {children}
    </span>
  );
}
