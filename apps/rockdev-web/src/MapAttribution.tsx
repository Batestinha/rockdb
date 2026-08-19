import { Typography } from "antd";
import { OPENSTREETMAP_COPYRIGHT_URL } from "./map-policy.js";

export function MapAttribution({ credit }: { credit: string }) {
  return (
    <Typography.Link
      className="map-attribution"
      href={OPENSTREETMAP_COPYRIGHT_URL}
      target="_blank"
      rel="noopener noreferrer"
    >
      {credit}
    </Typography.Link>
  );
}
