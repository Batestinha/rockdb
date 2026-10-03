import { t } from "./i18n.js";
import { getPreferences } from "./workspace-preferences.js";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import {CHARACTERISTIC_DEFINITIONS} from "@topomare/rockdb-contracts";
import type {CatalogCharacteristicV3} from "@topomare/rockdb-contracts";
import {Space,Tag,Typography} from "antd";

const stars=(value:number)=>"★".repeat(value);
export function characteristicLabel(value:CatalogCharacteristicV3):string{
  const label=CHARACTERISTIC_DEFINITIONS[value.key].presentation.label;
  if(value.key==="LANDING")return `${stars(value.value.stars)} · ${label.toLowerCase()} · ${value.value.stars} of 3 stars`;
  if(value.key==="HIGHBALL")return value.value.heightMetres?`${label} · ${value.value.heightMetres} m`:label;
  if(value.key==="TIDE_DEPENDENT")return value.value.maximumUsableHeightMetres
    ?`Tide ≤ ${value.value.maximumUsableHeightMetres} m · ${value.value.referenceStation} · chart datum`:label;
  if(value.key==="APPROACH_DISTANCE")return `${stars(value.value.stars)} · ${label.toLowerCase()} · ${Math.round(value.value.distanceMetres)} m · ${value.value.stars} of 3 stars`;
  return `${stars(value.value.stars)} · ${label.toLowerCase()} · ${value.value.stars} of 3 stars`;
}
export function CharacteristicTags({values}:{values:readonly CatalogCharacteristicV3[]}){
  useWorkspacePreferences();
  if(values.length===0)return <Typography.Text type="secondary">{t("No characteristics recorded")}</Typography.Text>;
  return <Space wrap>{values.map(value=><Tag key={value.key} aria-label={characteristicLabel(value)}>{characteristicLabel(value)}</Tag>)}</Space>;
}
