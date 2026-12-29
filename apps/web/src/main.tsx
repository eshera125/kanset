import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initAppearance } from "./lib/appearance";
import { initPwaRuntime, registerAppServiceWorker } from "./lib/pwa-runtime";
import { initTheme } from "./lib/theme";
import "./styles.css";

initTheme();
initAppearance();
initPwaRuntime();

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element not found");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void registerAppServiceWorker();
  });
}
