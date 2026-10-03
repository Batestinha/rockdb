import { t } from "./i18n.js";
import type { CatalogProblemSafetyV2 } from "@topomare/rockdb-contracts";
import { Descriptions } from "antd";

const fallZoneDescriptions: Record<CatalogProblemSafetyV2["fallZone"], string> = {
  1: "1 - obstructed and/or not flat",
  2: "2 - some obstructions and/or somewhat flat",
  3: "3 - flat and unobstructed",
};

export function problemSafetyItems(safety: CatalogProblemSafetyV2 | undefined, retainExisting = false) {
  if (!safety) return [<Descriptions.Item key="safety" label={t("Safety")}>{retainExisting ? t("Existing assessment will be retained") : t("Not assessed")}</Descriptions.Item>];
  return [
    <Descriptions.Item key="safety" label={t("Safety")}>{t("Assessed")}</Descriptions.Item>,
    <Descriptions.Item key="fall-zone" label={t("Fall zone")}>{t(fallZoneDescriptions[safety.fallZone])}</Descriptions.Item>,
    <Descriptions.Item key="crashpads" label={t("Number of crashpads needed")}>{safety.crashpadCount ?? t("Not recorded")}</Descriptions.Item>,
    <Descriptions.Item key="sitpad-required" label={t("Sitpad required?")}>{safety.sitpadCount === null ? t("No") : t("Yes")}</Descriptions.Item>,
    ...(safety.sitpadCount === null ? [] : [<Descriptions.Item key="sitpads" label={t("Number of sitpads needed")}>{safety.sitpadCount}</Descriptions.Item>]),
  ];
}
