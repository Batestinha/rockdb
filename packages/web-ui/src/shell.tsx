import { BodyText, Heading, Layout, LayoutContent, LayoutHeader, Space } from "@topomare/ui";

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
      <LayoutHeader className="app-shell-header" style={{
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
        }}>
        <div id="app-shell-leading" className="app-shell-leading" style={{display:'none'}}/>
        <div className="app-shell-brand" style={{ flexShrink: 0 }}>
          <Heading level={3} style={{ color: "white", margin: 0 }}>
            {title}
          </Heading>
          <BodyText style={{ color: "#c5d9d0" }}>{subtitle}</BodyText>
        </div>
        <div id="app-shell-mobile-navigation" className="app-shell-mobile-navigation"/>
        <div className="app-shell-account"><button className="app-shell-account-trigger" aria-label="Account menu" aria-expanded={accountOpen} onClick={()=>setAccountOpen(value=>!value)}>⋮</button>
        <Space wrap className="app-header-controls app-shell-account-content" data-open={accountOpen}>
          {headerActions}
          <HubButton />
          <BodyText className="app-header-user" style={{ color: "white" }}>{userName}</BodyText>
          <SignOutButton />
        </Space></div>
      </LayoutHeader>
      <LayoutContent className="app-shell-content" style={{ padding: "clamp(20px, 5vw, 72px)" }}>{children}</LayoutContent>
    </Layout>
  );
}
