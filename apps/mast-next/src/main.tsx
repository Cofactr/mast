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
const walkthrough = (import.meta as ImportMeta & { env?: { VITE_MAST_API?: string } }).env?.VITE_MAST_API === "mock";
const render = () => createRoot(document.getElementById("root")!).render(<NextApp />);
if (walkthrough) {
  seedWalkthrough();
  startWalkthrough();
  render();
} else {
  startNext().then(render);
}
