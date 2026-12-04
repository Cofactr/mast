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
import { createMockApi } from "./api/mock";
import { withActions } from "./api/bridge-actions";

/** VITE_MAST_API=bridge (or running inside the Tauri shell) reads the running Mast; VITE_MAST_API=mock or no setting uses the mock, so tests stay deterministic. ?bare=1 makes the mock serve only the contract. */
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
// stand-in data only: the screens read the domain, and for now the synthetic world serves it
setDomainStore(createSyntheticDomain());
connect(api).then(() => createRoot(document.getElementById("root")!).render(<NextApp />));
