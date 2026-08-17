import { AppShell, AuthGate } from "@topomare/web-ui";
import { DrawpileAuthPage } from "./DrawpileAuthPage.js";
import {
  configuredMerginProjectUrl,
  configuredRockdevMapTiles,
} from "./config.js";
import { RockdevWorkspace } from "./RockdevWorkspace.js";

function RockdevHome({ userName }: { userName: string }) {
  let merginUrl: string | undefined;
  let merginConfigurationError: string | undefined;
  let tileConfig: ReturnType<typeof configuredRockdevMapTiles>;
  let tileConfigurationError: string | undefined;
  try {
    merginUrl = configuredMerginProjectUrl(import.meta.env.VITE_ROCKDEV_MERGIN_URL);
  } catch (error) {
    merginConfigurationError = error instanceof Error ? error.message : "Invalid Mergin URL.";
  }
  try {
    tileConfig = configuredRockdevMapTiles(
      import.meta.env.VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE,
      import.meta.env.VITE_ROCKDEV_MAP_TILE_ATTRIBUTION,
    );
    if (!tileConfig) {
      tileConfigurationError = "The map tile URL template and attribution are not configured for this build.";
    }
  } catch (error) {
    tileConfigurationError = error instanceof Error ? error.message : "Invalid map tile configuration.";
  }
  return (
    <AppShell
      title="Rock development"
      subtitle="Field observations, boulders, photos, and topo drafts"
      userName={userName}
    >
      <RockdevWorkspace
        {...(merginUrl ? { merginUrl } : {})}
        {...(merginConfigurationError ? { merginError: merginConfigurationError } : {})}
        {...(tileConfig ? { tileConfig } : {})}
        {...(tileConfigurationError ? { tileError: tileConfigurationError } : {})}
      />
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
