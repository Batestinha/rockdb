import { Layout, Space, Typography } from "antd";
import type { ReactNode } from "react";
import { SignOutButton } from "./auth.js";

export function AppShell({
  title,
  subtitle,
  userName,
  children,
}: {
  title: string;
  subtitle: string;
  userName: string;
  children: ReactNode;
}) {
  return (
    <Layout style={{ minHeight: "100vh", background: "#f5f5f0" }}>
      <Layout.Header
        style={{
          minHeight: 72,
          height: "auto",
          padding: "14px clamp(20px, 5vw, 72px)",
          background: "#17382d",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 20,
        }}
      >
        <div>
          <Typography.Title level={3} style={{ color: "white", margin: 0 }}>
            {title}
          </Typography.Title>
          <Typography.Text style={{ color: "#c5d9d0" }}>{subtitle}</Typography.Text>
        </div>
        <Space wrap>
          <Typography.Text style={{ color: "white" }}>{userName}</Typography.Text>
          <SignOutButton />
        </Space>
      </Layout.Header>
      <Layout.Content style={{ padding: "clamp(20px, 5vw, 72px)" }}>{children}</Layout.Content>
    </Layout>
  );
}
