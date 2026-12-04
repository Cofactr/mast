import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { createRoot } from "react-dom/client";
import NextApp from "./concepts/next";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<NextApp />);
