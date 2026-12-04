import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { createRoot } from "react-dom/client";
import NextApp from "./concepts/next";
import "./styles.css";

import { setDomainStore } from "./api/domain";
import { createSyntheticDomain } from "./api/domain-synthetic";
import { selectMastApi } from "./api/engine";
import { connect } from "./api/hydrate";
import { bridge } from "./api/bridge";
import { startNext } from "./api/start-next";
import { seedWalkthrough } from "./concepts/next/tabs";
import { createMockApi } from "./api/mock";
import { withActions } from "./api/bridge-actions";

/**
 * By default Mast Next runs on its own store through the bridge. VITE_MAST_API=mock runs the walkthrough instead: the mock bridge and the
 * synthetic world, with stand-in data only. The legacy specs (playwright.config.ts) use it; the Next specs (playwright.next.config.ts) never do.
 */
const walkthrough = (import.meta as ImportMeta & { env?: { VITE_MAST_API?: string } }).env?.VITE_MAST_API === "mock";
const render = () => createRoot(document.getElementById("root")!).render(<NextApp />);
if (walkthrough) {
  const api = withActions(
    selectMastApi(
      createMockApi({
        bare: new URLSearchParams(location.search).has("bare"),
        loading: new URLSearchParams(location.search).has("loading"),
        patch: new URLSearchParams(location.search).has("patch"),
        long: new URLSearchParams(location.search).has("long"),
        scale: new URLSearchParams(location.search).has("scale"),
      }),
    ),
    () => bridge.get().snapshot.items,
  );
  seedWalkthrough();
  setDomainStore(createSyntheticDomain());
  connect(api).then(render);
} else {
  startNext().then(render);
}
