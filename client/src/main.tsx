import { spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js");
  });
}

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

/** Last-resort net: if anything in the tree throws while rendering, show a
 *  friendly recovery screen (her chats and training are saved on the
 *  server, so a reload loses nothing) instead of a blank, dead page. */
class RootErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "12px",
          padding: "24px",
          textAlign: "center",
          background: "var(--bg)",
          color: "var(--text)",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <p style={{ fontSize: "40px" }} aria-hidden="true">🤖</p>
        <p style={{ fontSize: "18px", fontWeight: 700 }}>She hit a snag and stopped.</p>
        <p style={{ fontSize: "14px", color: "var(--dim)", maxWidth: "300px" }}>
          Your chats, training, and memories are saved — restarting her won't lose anything.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            marginTop: "8px",
            borderRadius: "999px",
            background: "var(--accent)",
            color: "var(--accent-ink)",
            padding: "10px 28px",
            fontSize: "15px",
            fontWeight: 700,
            border: "none",
            cursor: "pointer",
          }}
        >
          Restart her
        </button>
      </div>
    );
  }
}

// If you edit this file: keep `<QueryClientProvider client={spaceQueryClient}>`
// wrapping the app (every space shares the SDK's QueryClient), and keep
// BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div. The SDK styles select on
// `.hatch-space-root[data-hatch-space-root]` to apply mobile safe-area
// insets (notches, gesture bars, etc.), correct viewport sizing, and the
// hosting header/chrome offsets — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <RootErrorBoundary>
          <App />
        </RootErrorBoundary>
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
