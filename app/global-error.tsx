"use client";

// Last resort when the root layout itself fails, so it can't rely on the
// app's stylesheet or fonts.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", background: "#F4F6F9", color: "#16213A", fontFamily: "system-ui, sans-serif" }}>
        <div style={{ maxWidth: 360, padding: 24, background: "#fff", border: "1px solid #D8DEE8", borderRadius: 8 }}>
          <h1 style={{ margin: "0 0 8px", fontSize: 22 }}>Vigilo couldn&apos;t load</h1>
          <p style={{ margin: "0 0 16px", fontSize: 14, color: "#5A6478" }}>
            Try again in a moment.{error.digest ? ` Reference: ${error.digest}` : ""}
          </p>
          <button onClick={reset} style={{ height: 36, padding: "0 16px", border: 0, borderRadius: 6, background: "#0052EB", color: "#fff", fontSize: 14, cursor: "pointer" }}>Try again</button>
        </div>
      </body>
    </html>
  );
}
