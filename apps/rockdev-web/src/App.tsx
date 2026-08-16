import { AppShell, AuthGate } from "@topomare/web-ui";
import { Alert, Button, Card, Space, Typography } from "antd";
import { ExternalLink, MapPinned } from "lucide-react";
import { DrawpileAuthPage } from "./DrawpileAuthPage.js";
import { configuredMerginProjectUrl } from "./config.js";

function RockdevHome({ userName }: { userName: string }) {
  let merginUrl: string | undefined;
  let merginConfigurationError: string | undefined;
  try {
    merginUrl = configuredMerginProjectUrl(import.meta.env.VITE_ROCKDEV_MERGIN_URL);
  } catch (error) {
    merginConfigurationError = error instanceof Error ? error.message : "Invalid Mergin URL.";
  }
  return (
    <AppShell
      title="Rock development"
      subtitle="Field observations, boulders, photos, and topo drafts"
      userName={userName}
    >
      <Typography.Title level={2}>Rockdev</Typography.Title>
      <Typography.Paragraph type="secondary">
        Mergin Maps is the offline field editor. Accepted observations appear here only after
        Rockdev validation and permission checks.
      </Typography.Paragraph>
      <Card className="mergin-card">
        <Space direction="vertical" size="middle">
          <MapPinned size={30} aria-hidden />
          <Typography.Title level={3}>Open the field project</Typography.Title>
          {merginUrl ? (
            <Button
              type="primary"
              icon={<ExternalLink size={16} />}
              href={merginUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Mergin Maps CE
            </Button>
          ) : (
            <Alert
              type="warning"
              showIcon
              message={
                merginConfigurationError ??
                "The Mergin project URL is not configured for this build."
              }
            />
          )}
        </Space>
      </Card>
    </AppShell>
  );
}

export function App() {
  const handoff = window.location.pathname === "/drawpile-auth/";
  return (
    <AuthGate>
      {(session) =>
        handoff ? (
          <DrawpileAuthPage session={session} />
        ) : (
          <RockdevHome userName={session.user.displayName} />
        )
      }
    </AuthGate>
  );
}
