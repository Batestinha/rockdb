import "antd/dist/reset.css";
import { ConfigProvider } from "antd";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConfigProvider
      theme={{ token: { colorPrimary: "#20624b", borderRadius: 10, fontFamily: "Inter, system-ui, sans-serif" } }}
    >
      <App />
    </ConfigProvider>
  </StrictMode>,
);
