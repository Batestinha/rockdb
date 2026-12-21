import { DescriptionItem } from "@topomare/ui";
import { t } from "./i18n.js";
import type { CatalogProblemSafetyV2 } from "@topomare/rockdb-contracts";

const fallZoneDescriptions: Record<CatalogProblemSafetyV2["fallZone"], string> = {
  1: "1 - obstructed and/or not flat",
  2: "2 - some obstructions and/or somewhat flat",
  3: "3 - flat and unobstructed",
};

export function problemSafetyItems(safety: CatalogProblemSafetyV2 | undefined, retainExisting = false) {
  if (!safety) return [<DescriptionItem key="safety" label={t("Safety")}>{retainExisting ? t("Existing assessment will be retained") : t("Not assessed")}</DescriptionItem>];
  return [
    <DescriptionItem key="safety" label={t("Safety")}>{t("Assessed")}</DescriptionItem>,
    <DescriptionItem key="fall-zone" label={t("Fall zone")}>{t(fallZoneDescriptions[safety.fallZone])}</DescriptionItem>,
    <DescriptionItem key="crashpads" label={t("Number of crashpads needed")}>{safety.crashpadCount ?? t("Not recorded")}</DescriptionItem>,
    <DescriptionItem key="sitpad-required" label={t("Sitpad required?")}>{safety.sitpadCount === null ? t("No") : t("Yes")}</DescriptionItem>,
    ...(safety.sitpadCount === null ? [] : [<DescriptionItem key="sitpads" label={t("Number of sitpads needed")}>{safety.sitpadCount}</DescriptionItem>]),
  ];
}
