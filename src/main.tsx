import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { startUpdateChecks } from "./app/update";
import { forgetDeletedDoses } from "./db/db";
import { I18nProvider } from "./i18n/react";
import { sync } from "./sync/switch";
import { App } from "./ui/App";
import { AppProvider } from "./ui/state";

const root = document.getElementById("root");
if (!root) throw new Error("No #root element");

startUpdateChecks();
forgetDeletedDoses().catch(() => {});
// Offline, or updated since this page was loaded: a change of the data asks for it again.
if (sync.isSetUp()) sync.load().catch(() => {});

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <AppProvider>
        <App />
      </AppProvider>
    </I18nProvider>
  </StrictMode>,
);
