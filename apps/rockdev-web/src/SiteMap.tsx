import type { RockdevSiteRecord, RockdevSiteState } from "@topomare/contracts";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type { RockdevMapTileConfig } from "./config.js";
import { ROCKDEV_TILE_LAYER_OPTIONS } from "./map-policy.js";

const stateColors: Record<RockdevSiteState, string> = {
  POTENTIAL_UNVISITED: "#1677ff",
  SCOUTED: "#722ed1",
  BUSTED: "#8c8c8c",
  DEVELOPMENT_STARTED: "#d46b08",
  DEVELOPMENT_ADVANCED: "#237804",
};

export function SiteMap({
  sites,
  selectedSiteId,
  tileConfig,
  coordinatePicking,
  onSelect,
  onCoordinatePick,
}: {
  sites: RockdevSiteRecord[];
  selectedSiteId?: string;
  tileConfig?: RockdevMapTileConfig;
  coordinatePicking: boolean;
  onSelect: (siteId: string) => void;
  onCoordinatePick: (longitude: number, latitude: number) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const markers = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelect);
  const onCoordinatePickRef = useRef(onCoordinatePick);
  const coordinatePickingRef = useRef(coordinatePicking);

  onSelectRef.current = onSelect;
  onCoordinatePickRef.current = onCoordinatePick;
  coordinatePickingRef.current = coordinatePicking;

  useEffect(() => {
    if (!container.current) return;
    const instance = L.map(container.current, { zoomControl: true }).setView([39.4, -8.2], 7);
    if (tileConfig) {
      L.tileLayer(tileConfig.urlTemplate, ROCKDEV_TILE_LAYER_OPTIONS).addTo(instance);
    }
    const markerLayer = L.layerGroup().addTo(instance);
    instance.on("click", (event: L.LeafletMouseEvent) => {
      if (coordinatePickingRef.current) {
        onCoordinatePickRef.current(event.latlng.lng, event.latlng.lat);
      }
    });
    map.current = instance;
    markers.current = markerLayer;
    return () => {
      instance.remove();
      map.current = null;
      markers.current = null;
    };
  }, [tileConfig]);

  useEffect(() => {
    const instance = map.current;
    const markerLayer = markers.current;
    if (!instance || !markerLayer) return;
    markerLayer.clearLayers();
    const coordinates: L.LatLngExpression[] = [];
    for (const site of sites) {
      const [longitude, latitude] = site.location.coordinates;
      const coordinate: L.LatLngExpression = [latitude, longitude];
      coordinates.push(coordinate);
      const selected = site.id === selectedSiteId;
      L.circleMarker(coordinate, {
        radius: selected ? 10 : 7,
        weight: selected ? 4 : 2,
        color: selected ? "#102a43" : "#ffffff",
        fillColor: stateColors[site.state],
        fillOpacity: 0.95,
      })
        .bindTooltip(site.name, { direction: "top" })
        .on("click", () => onSelectRef.current(site.id))
        .addTo(markerLayer);
    }
    if (selectedSiteId) {
      const selected = sites.find((site) => site.id === selectedSiteId);
      if (selected) {
        const [longitude, latitude] = selected.location.coordinates;
        instance.panTo([latitude, longitude]);
      }
    } else if (coordinates.length === 1) {
      instance.setView(coordinates[0]!, 14);
    } else if (coordinates.length > 1) {
      instance.fitBounds(L.latLngBounds(coordinates), { padding: [28, 28], maxZoom: 15 });
    }
  }, [selectedSiteId, sites]);

  return (
    <div
      ref={container}
      className={`site-map${coordinatePicking ? " site-map--picking" : ""}`}
      role="region"
      aria-label={coordinatePicking ? "Choose coordinates for the new location" : "Rockdev locations map"}
    />
  );
}
