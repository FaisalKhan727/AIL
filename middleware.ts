import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { withAuth, type NextRequestWithAuth } from "next-auth/middleware";

// SaaS read-only mode: route handlers can't see the request method through
// next/headers, so pass it (and the path) on. Always overwritten, so a
// client can't send its own. Read by lib/server/subscription.ts.
function withRequestInfo(req: NextRequest) {
  const h = new Headers(req.headers);
  h.set("x-vigilo-method", req.method);
  h.set("x-vigilo-path", req.nextUrl.pathname);
  return NextResponse.next({ request: { headers: h } });
}

const adminAuth = withAuth((req) => withRequestInfo(req), { pages: { signIn: "/login" } });

// The guard app (/m, /api/m) shares the NextAuth session cookie but handles
// its own sign-in: its layout and route handlers check for a guard session,
// so an unauthenticated guard lands on /m/login rather than the admin login.
function isGuardApp(pathname: string): boolean {
  // /c/<token>: a patrol checkpoint's QR label, opened by a phone camera (app/c).
  return pathname === "/m" || pathname.startsWith("/m/") || pathname.startsWith("/api/m/") || pathname.startsWith("/c/");
}

// A site tablet's kiosk page shows the rotating QR code without anyone
// signing in; its random token in the URL is the credential.
function isKiosk(pathname: string): boolean {
  return pathname.startsWith("/kiosk/") || pathname.startsWith("/api/kiosk/");
}

// A client's view of a quote (/q) or an issued invoice (/i). The random token
// in the URL is the credential and opens only that one document.
function isClientDocument(pathname: string): boolean {
  return pathname.startsWith("/q/") || pathname.startsWith("/api/q/") || pathname.startsWith("/i/") || pathname.startsWith("/r/");
}

// Messaging and the native-app API are used with a cookie (console, /m) or a
// bearer token (native apps); every route handler checks who is calling.
function isSelfAuthenticatedApi(pathname: string): boolean {
  return pathname.startsWith("/api/messaging/") || pathname.startsWith("/api/mobile/") || isPublicApi(pathname);
}

// The public integrations API authenticates every call with an API key
// (lib/server/api-v1.ts), never the session cookie.
function isPublicApi(pathname: string): boolean {
  return pathname === "/api/v1" || pathname.startsWith("/api/v1/");
}

export default function middleware(req: NextRequest, event: NextFetchEvent) {
  const path = req.nextUrl.pathname;
  if (isGuardApp(path) || isKiosk(path) || isClientDocument(path) || isSelfAuthenticatedApi(path)) return withRequestInfo(req);
  return adminAuth(req as NextRequestWithAuth, event);
}

export const config = {
  matcher: [
    /*
     * Run on every route EXCEPT:
     *   - /login
     *   - /signup, /api/signup/* (self-serve sign-up and email verification)
     *   - /api/auth/*
     *   - /api/sms/* (Twilio webhooks; verified by adapter)
     *   - /api/billing/webhook (Stripe; verified by signature)
     *   - /api/cron/* (authenticated with CRON_SECRET)
     *   - /api/health (uptime checks; reports only whether the DB is reachable)
     *   - static files, the PWA manifests, staff-app service worker and icons, robots.txt
     */
    "/((?!login|signup|api/signup|api/auth|api/sms|api/billing/webhook|api/cron|api/health|_next/static|_next/image|favicon.ico|manifest.json|guard.webmanifest|m-sw.js|icon-|robots.txt).*)",
  ],
};
