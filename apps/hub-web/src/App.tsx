import type { LaunchableApplication } from "@topomare/contracts";
import { apiRequest, AppShell, AuthGate } from "@topomare/web-ui";
import { Alert, Card, Col, Empty, Row, Skeleton, Typography } from "antd";
import { ArrowUpRight, Images, MapPinned, Mountain, Settings, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

const icons = {
  gallery: Images,
  rockdev: MapPinned,
  catalog: Mountain,
  "operator-console": Settings,
  "climbing-ingest": Upload,
} as const;

function ApplicationChooser({ userName }: { userName: string }) {
  const [applications, setApplications] = useState<LaunchableApplication[]>();
  const [error, setError] = useState<string>();
  const chooserRequested = useMemo(() => new URLSearchParams(window.location.search).get("chooser") === "1", []);

  useEffect(() => {
    void (async () => {
      try {
        const response = await apiRequest("/v1/me/applications");
        if (!response.ok) throw new Error(`application request failed (${response.status})`);
        const body = (await response.json()) as { applications: LaunchableApplication[] };
        const eligible = body.applications.filter((application) => application.autoRedirectEligible);
        if (!chooserRequested && eligible.length === 1 && eligible[0]) {
          window.location.replace(eligible[0].launchUrl);
          return;
        }
        setApplications(body.applications);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Applications could not be loaded");
      }
    })();
  }, [chooserRequested]);

  return (
    <AppShell title="Topo Maré" subtitle="Your climbing workspace" userName={userName}>
      <Typography.Title level={2}>Applications</Typography.Title>
      <Typography.Paragraph type="secondary">
        Only services granted to your account appear here.
      </Typography.Paragraph>
      {error ? <Alert type="error" showIcon message="Could not load applications" description={error} /> : null}
      {!applications && !error ? <Skeleton active /> : null}
      {applications?.length === 0 ? (
        <Empty description="Your account does not currently have access to an application." />
      ) : null}
      <Row gutter={[20, 20]}>
        {applications?.map((application) => {
          const Icon = icons[application.key as keyof typeof icons] ?? Mountain;
          return (
            <Col xs={24} sm={12} lg={8} key={application.key}>
              <Card
                hoverable
                className="app-card"
                onClick={() => window.location.assign(application.launchUrl)}
                styles={{ body: { minHeight: 170 } }}
              >
                <div className="app-card-icon"><Icon size={30} /></div>
                <Typography.Title level={3}>{application.label}</Typography.Title>
                <Typography.Text type="secondary">Open application</Typography.Text>
                <ArrowUpRight className="app-card-arrow" size={20} aria-hidden />
              </Card>
            </Col>
          );
        })}
      </Row>
    </AppShell>
  );
}

export function App() {
  return <AuthGate>{(session) => <ApplicationChooser userName={session.user.displayName} />}</AuthGate>;
}
