import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { createRoot } from "react-dom/client";
import NextApp from "./concepts/next";
import "./styles.css";

import { connect } from "./api/hydrate";
import { createMockApi } from "./api/mock";

connect(createMockApi()).then(() => createRoot(document.getElementById("root")!).render(<NextApp />));
