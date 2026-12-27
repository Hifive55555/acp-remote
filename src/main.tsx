import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Root from "./Root";
import { getLocale } from "./lib/i18n";
import "./styles.css";

document.documentElement.lang = getLocale();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
