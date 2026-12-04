import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { createRoot } from "react-dom/client";
import NextApp from "./concepts/next";
import "./styles.css";

import { createBridgeApi } from "./api/engineApi";
import { connect } from "./api/hydrate";
import { createMockApi } from "./api/mock";

/** VITE_MAST_API=bridge reads the running Mast; anything else uses the mock, so tests stay deterministic. ?bare=1 makes the mock serve only the contract. */
const api = import.meta.env.VITE_MAST_API === "bridge" ? createBridgeApi() : createMockApi({ bare: new URLSearchParams(location.search).has("bare") });
connect(api).then(() => createRoot(document.getElementById("root")!).render(<NextApp />));
