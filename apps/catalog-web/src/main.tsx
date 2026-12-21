import { AppearanceProvider, Application } from "@topomare/ui";
import {initializeApplicationShell} from './application-shell.js';
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import { initializePreferences } from "./workspace-preferences.js";
import "./ui.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./styles.css";

initializePreferences();

function WorkspaceApp() {
  const { theme } = useWorkspacePreferences();
  return <AppearanceProvider app="topomare-rockdb" theme={theme}>
    <Application component={false}><App /></Application>
  </AppearanceProvider>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><WorkspaceApp /></StrictMode>);

initializeApplicationShell();
