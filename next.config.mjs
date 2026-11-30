const dev = process.env.NODE_ENV !== "production";

// Content Security Policy. Everything the app loads is same-origin (fonts are
// self-hosted by next/font, licence photos come from our own API or data:
// URLs). Next.js inlines bootstrap scripts and styles, so 'unsafe-inline' is
// needed without nonces; the dev server also needs 'unsafe-eval'.
// Map tiles come from the tile server (OpenStreetMap unless configured).
const tileUrl = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const tileOrigin = (() => { try { const u = new URL(tileUrl.replace(/\{[a-z]\}/g, "a")); return u.hostname.startsWith("a.") ? `${u.protocol}//*.${u.hostname.slice(2)}` : u.origin; } catch { return ""; } })();

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob:${tileOrigin ? ` ${tileOrigin}` : ""}`,
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws: wss:" : ""}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const security = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // No other site's window keeps a handle on ours (tabnabbing, XS-leaks).
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Guards share their location on clock-in and may photograph a licence.
  { key: "Permissions-Policy", value: "geolocation=(self), camera=(self), microphone=(), payment=(), usb=(), browsing-topics=()" },
  ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Self-contained server bundle for the Docker image (the Dockerfile sets
  // STANDALONE=1). Vercel and `npm start` use the normal build.
  output: process.env.STANDALONE === "1" ? "standalone" : undefined,
  experimental: { instrumentationHook: true },
  // The app doesn't use next/image; turning the optimiser off removes the
  // /_next/image endpoint, the subject of several Next 14 advisories.
  images: { unoptimized: true },
  async headers() {
    return [
      { source: "/:path*", headers: security },
      // The CSP is left off uploaded licence documents so browsers' built-in
      // PDF viewers (blocked by object-src 'none') can open them.
      { source: "/((?!api/licences/[^/]+/document).*)", headers: [{ key: "Content-Security-Policy", value: csp }] },
    ];
  },
};

export default nextConfig;
