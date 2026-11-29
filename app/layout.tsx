import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import { Providers } from "./providers";
import { THEME_SCRIPT } from "@/lib/theme-script";

// Brand typeface: Geist (by Vercel, SIL Open Font Licence), self-hosted from
// the geist package so there's no third-party request and no layout shift.
// One family for everything; Geist Mono only for references and codes.
// globals.css maps --font-sans / --font-display / --font-mono onto these.

export const metadata: Metadata = {
  title: { default: "Vigilo", template: "%s · Vigilo" },
  description: "Security workforce operations: rostering, licence compliance and timesheets",
  manifest: "/manifest.json",
  applicationName: "Vigilo",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Vigilo",
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#FFFFFF",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className={`${GeistSans.variable} ${GeistMono.variable} font-sans antialiased`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
