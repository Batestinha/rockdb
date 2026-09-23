import type { CatalogProblemSafetyV2 } from "@topomare/rockdb-contracts";
import { Descriptions } from "antd";

const fallZoneDescriptions: Record<CatalogProblemSafetyV2["fallZone"], string> = {
  1: "1 - obstructed and/or not flat",
  2: "2 - some obstructions and/or somewhat flat",
  3: "3 - flat and unobstructed",
};

export function problemSafetyItems(safety: CatalogProblemSafetyV2 | undefined, retainExisting = false) {
  if (!safety) return [<Descriptions.Item key="safety" label="Safety">{retainExisting ? "Existing assessment will be retained" : "Not assessed"}</Descriptions.Item>];
  return [
    <Descriptions.Item key="safety" label="Safety">Assessed</Descriptions.Item>,
    <Descriptions.Item key="fall-zone" label="Fall zone">{fallZoneDescriptions[safety.fallZone]}</Descriptions.Item>,
    <Descriptions.Item key="crashpads" label="Number of crashpads needed">{safety.crashpadCount ?? "Not recorded"}</Descriptions.Item>,
    <Descriptions.Item key="sitpad-required" label="Sitpad required?">{safety.sitpadCount === null ? "No" : "Yes"}</Descriptions.Item>,
    ...(safety.sitpadCount === null ? [] : [<Descriptions.Item key="sitpads" label="Number of sitpads needed">{safety.sitpadCount}</Descriptions.Item>]),
  ];
}
