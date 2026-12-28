import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Root from "./Root";
import { TooltipLayer } from "./components/TooltipLayer";
import { getLocale } from "./lib/i18n";
import "./styles.css";
import "./mobile.css";

document.documentElement.lang = getLocale();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
    {window.acpRemote?.platform !== "android" && <TooltipLayer />}
  </StrictMode>,
);
