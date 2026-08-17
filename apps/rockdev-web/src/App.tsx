import { AppShell, AuthGate } from "@topomare/web-ui";
import { DrawpileAuthPage } from "./DrawpileAuthPage.js";
import {
  configuredCatalogReviewUrl,
  configuredDrawpileClientUrl,
  configuredMerginProjectUrl,
  configuredRockdevMapTiles,
} from "./config.js";
import { RockdevWorkspace } from "./RockdevWorkspace.js";

function RockdevHome({ userName }: { userName: string }) {
  let merginUrl: string | undefined;
  let merginConfigurationError: string | undefined;
  let tileConfig: ReturnType<typeof configuredRockdevMapTiles>;
  let tileConfigurationError: string | undefined;
  let drawpileClientOrigin: string | undefined;
  let drawpileConfigurationError: string | undefined;
  let catalogReviewUrlTemplate: string | undefined;
  let catalogReviewConfigurationError: string | undefined;
  try {
    merginUrl = configuredMerginProjectUrl(import.meta.env.VITE_ROCKDEV_MERGIN_URL);
  } catch (error) {
    merginConfigurationError = error instanceof Error ? error.message : "Invalid Mergin URL.";
  }
  try {
    drawpileClientOrigin = configuredDrawpileClientUrl(
      import.meta.env.VITE_ROCKDEV_DRAWPILE_CLIENT_URL,
    );
    if (!drawpileClientOrigin) {
      drawpileConfigurationError = "The self-hosted Drawpile client origin is not configured for this build.";
    }
  } catch (error) {
    drawpileConfigurationError = error instanceof Error ? error.message : "Invalid Drawpile client origin.";
  }
  try {
    const configuredTemplate = import.meta.env.VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE;
    if (typeof configuredTemplate === "string" && configuredTemplate !== "") {
      configuredCatalogReviewUrl(
        configuredTemplate,
        "00000000-0000-4000-8000-000000000001",
      );
      catalogReviewUrlTemplate = configuredTemplate;
    }
  } catch (error) {
    catalogReviewConfigurationError = error instanceof Error
      ? error.message
      : "Invalid Catalog review URL template.";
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
        {...(drawpileClientOrigin ? { drawpileClientOrigin } : {})}
        {...(drawpileConfigurationError ? { drawpileConfigurationError } : {})}
        {...(catalogReviewUrlTemplate ? { catalogReviewUrlTemplate } : {})}
        {...(catalogReviewConfigurationError ? { catalogReviewConfigurationError } : {})}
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
