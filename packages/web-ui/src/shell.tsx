import { Layout, Space, Typography } from "antd";
import {useState,type ReactNode} from "react";
import { HubButton, SignOutButton } from "./auth.js";

export function AppShell({
  title,
  subtitle,
  userName,
  headerActions,
  children,
}: {
  title: string;
  subtitle: string;
  userName: string;
  headerActions?: ReactNode;
  children: ReactNode;
}) {
  const [accountOpen,setAccountOpen]=useState(false);
  return (
    <Layout style={{ minHeight: "100vh", background: "var(--topomare-app-background, #f5f5f0)" }}>
      <Layout.Header className="app-shell-header"
        style={{
          minHeight: 72,
          height: "auto",
          padding: "14px clamp(20px, 5vw, 72px)",
          background: "#17382d",
          display: "flex",
          flexWrap: "wrap",
          lineHeight: 1.4,
          alignItems: "center",
          justifyContent: "space-between",
          gap: 20,
        }}
      >
        <div id="app-shell-leading" className="app-shell-leading" style={{display:'none'}}/>
        <div className="app-shell-brand" style={{ flexShrink: 0 }}>
          <Typography.Title level={3} style={{ color: "white", margin: 0 }}>
            {title}
          </Typography.Title>
          <Typography.Text style={{ color: "#c5d9d0" }}>{subtitle}</Typography.Text>
        </div>
        <div id="app-shell-mobile-navigation" className="app-shell-mobile-navigation"/>
        <div className="app-shell-account"><button className="app-shell-account-trigger" aria-label="Account menu" aria-expanded={accountOpen} onClick={()=>setAccountOpen(value=>!value)}>⋮</button>
        <Space wrap className="app-header-controls app-shell-account-content" data-open={accountOpen}>
          {headerActions}
          <HubButton />
          <Typography.Text className="app-header-user" style={{ color: "white" }}>{userName}</Typography.Text>
          <SignOutButton />
        </Space></div>
      </Layout.Header>
      <Layout.Content className="app-shell-content" style={{ padding: "clamp(20px, 5vw, 72px)" }}>{children}</Layout.Content>
    </Layout>
  );
}
