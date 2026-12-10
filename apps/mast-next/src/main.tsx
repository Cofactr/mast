import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { createRoot } from "react-dom/client";
import NextApp from "./concepts/next";
import "./styles.css";

import { startNext } from "./api/start-next";
import { startWalkthrough } from "./api/walkthrough";
import { seedWalkthrough } from "./concepts/next/tabs";

/**
 * By default Mast Next runs on its own store through the bridge. VITE_MAST_API=mock runs the walkthrough instead: the synthetic world,
 * with stand-in data only and no bridge. The walkthrough config (playwright.walkthrough.config.ts) uses it; the Next specs never do.
 */
performance.mark("startup-script");
const walkthrough = (import.meta as ImportMeta & { env?: { VITE_MAST_API?: string } }).env?.VITE_MAST_API === "mock";
const element = document.getElementById("root");
const root = element ? createRoot(element) : null;
const render = () => root?.render(<NextApp />);
const native = (window as Window & { __TAURI__?: { core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> } } }).__TAURI__;
const showError = (reason: unknown) => root?.render(
  <main style={{ padding: "2rem", fontFamily: "sans-serif" }}>
    <p>Mast Next couldn't start: {String(reason)}</p>
    <button onClick={() => void start(true)}>Retry</button>
  </main>,
);
async function start(retry = false) {
  try {
    if (native) {
      if (retry) await native.core.invoke("next_retry_startup");
      const error = await native.core.invoke<string | null>("next_startup_error");
      if (error) { showError(error); return; }
    }
    await startNext();
    render();
  } catch (error) {
    if (native) void native.core.invoke("next_log_startup_error", { error: String(error) }).catch(() => {});
    showError(error);
  }
}
if (walkthrough) {
  seedWalkthrough();
  startWalkthrough();
  render();
} else {
  void start();
}
