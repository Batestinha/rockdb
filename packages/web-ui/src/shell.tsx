import { Layout, Space, Typography } from "antd";
import type { ReactNode } from "react";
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
  return (
    <Layout style={{ minHeight: "100vh", background: "var(--topomare-app-background, #f5f5f0)" }}>
      <Layout.Header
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
        <div style={{ flexShrink: 0 }}>
          <Typography.Title level={3} style={{ color: "white", margin: 0 }}>
            {title}
          </Typography.Title>
          <Typography.Text style={{ color: "#c5d9d0" }}>{subtitle}</Typography.Text>
        </div>
        <Space wrap className="app-header-controls">
          {headerActions}
          <HubButton />
          <Typography.Text className="app-header-user" style={{ color: "white" }}>{userName}</Typography.Text>
          <SignOutButton />
        </Space>
      </Layout.Header>
      <Layout.Content style={{ padding: "clamp(20px, 5vw, 72px)" }}>{children}</Layout.Content>
    </Layout>
  );
}
