import enUS from "antd/locale/en_US.js";
import ptPT from "antd/locale/pt_PT.js";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import { theme as antTheme } from "antd";
import { initializePreferences } from "./workspace-preferences.js";
import "antd/dist/reset.css";
import { ConfigProvider } from "antd";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./styles.css";

initializePreferences();

function WorkspaceApp() {
  const { theme, language } = useWorkspacePreferences();
  return <ConfigProvider locale={language === "pt" ? ptPT.default : enUS.default}
    theme={{ algorithm: theme === "dark" ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
      token: { colorPrimary: theme === "dark" ? "#58c59d" : "#20624b", borderRadius: 10, fontFamily: "Inter, system-ui, sans-serif" } }}>
    <App />
  </ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><WorkspaceApp /></StrictMode>);

if(import.meta.env.PROD&&'serviceWorker' in navigator)void navigator.serviceWorker.register('/service-worker.js',{scope:'/'});
