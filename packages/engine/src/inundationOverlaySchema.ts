/**
 * GeoJSON LineString & road-segment inundation overlay contracts for Leaflet/Mapbox
 * flood hazard map layers across North Texas low-water crossings.
 */

import type { CrossingPrediction, DisplayStatus } from "./types";

export type RoadClosureStatus = "open" | "caution" | "impassable" | "unmonitored";

export interface InundationStyleTokens {
  readonly strokeColor: string;
  readonly strokeWidthPx: number;
  readonly fillOpacity: number;
  readonly dashArray?: string;
}

export interface RoadSegmentOverlayProperties {
  readonly crossingId: string;
  readonly roadName: string;
  readonly creekName: string;
  readonly city: CrossingPrediction["city"];
  readonly gaugeId: string;
  readonly hazardStatus: DisplayStatus;
  readonly closureStatus: RoadClosureStatus;
  readonly depthFeet: number | null;
  readonly style: InundationStyleTokens;
  readonly updatedAtIso: string;
}

export interface RoadSegmentGeoJSONFeature {
  readonly type: "Feature";
  readonly id: string;
  readonly geometry: {
    readonly type: "LineString";
    readonly coordinates: readonly [number, number][];
  };
  readonly properties: RoadSegmentOverlayProperties;
}

export interface InundationOverlayCollection {
  readonly type: "FeatureCollection";
  readonly generatedAtIso: string;
  readonly features: readonly RoadSegmentGeoJSONFeature[];
}

export function mapHazardToClosureStatus(status: DisplayStatus): RoadClosureStatus {
  switch (status) {
    case "clear":
      return "open";
    case "watch":
      return "caution";
    case "warning":
    case "severe":
    case "critical":
      return "impassable";
    default:
      return "unmonitored";
  }
}

export function styleTokensForClosure(closure: RoadClosureStatus): InundationStyleTokens {
  switch (closure) {
    case "open":
      return { strokeColor: "#10b981", strokeWidthPx: 4, fillOpacity: 0.25 };
    case "caution":
      return { strokeColor: "#f59e0b", strokeWidthPx: 5, fillOpacity: 0.45, dashArray: "6 4" };
    case "impassable":
      return { strokeColor: "#ef4444", strokeWidthPx: 6, fillOpacity: 0.65 };
    default:
      return { strokeColor: "#64748b", strokeWidthPx: 3, fillOpacity: 0.2, dashArray: "4 4" };
  }
}

export function isValidLonLatPair(coord: unknown): coord is [number, number] {
  if (!Array.isArray(coord) || coord.length !== 2) return false;
  const [lon, lat] = coord;
  return (
    typeof lon === "number" &&
    Number.isFinite(lon) &&
    lon >= -180 &&
    lon <= 180 &&
    typeof lat === "number" &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90
  );
}

/**
 * Runtime type guard validating a RoadSegmentGeoJSONFeature payload.
 */
export function isRoadSegmentGeoJSONFeature(val: unknown): val is RoadSegmentGeoJSONFeature {
  if (!val || typeof val !== "object") return false;
  const f = val as Record<string, unknown>;
  if (f.type !== "Feature" || typeof f.id !== "string" || f.id.trim().length === 0) {
    return false;
  }

  const geom = f.geometry as Record<string, unknown> | undefined;
  if (
    !geom ||
    geom.type !== "LineString" ||
    !Array.isArray(geom.coordinates) ||
    geom.coordinates.length < 2 ||
    !geom.coordinates.every((c) => isValidLonLatPair(c))
  ) {
    return false;
  }

  const props = f.properties as Record<string, unknown> | undefined;
  if (!props || typeof props !== "object") return false;
  const validClosures: readonly RoadClosureStatus[] = [
    "open",
    "caution",
    "impassable",
    "unmonitored",
  ];

  return (
    typeof props.crossingId === "string" &&
    props.crossingId.length > 0 &&
    typeof props.roadName === "string" &&
    typeof props.gaugeId === "string" &&
    validClosures.includes(props.closureStatus as RoadClosureStatus) &&
    (props.depthFeet === null ||
      (typeof props.depthFeet === "number" && Number.isFinite(props.depthFeet)))
  );
}

/**
 * Builds a styled GeoJSON LineString feature around a crossing prediction center
 * or custom polyline vertices.
 */
export function buildCrossingInundationFeature(
  prediction: CrossingPrediction,
  segmentCoordinates?: readonly [number, number][]
): RoadSegmentGeoJSONFeature {
  const coords: readonly [number, number][] =
    segmentCoordinates && segmentCoordinates.length >= 2
      ? segmentCoordinates
      : [
          [prediction.longitude - 0.0012, prediction.latitude - 0.0005],
          [prediction.longitude + 0.0012, prediction.latitude + 0.0005],
        ];

  if (!coords.every((c) => isValidLonLatPair(c))) {
    throw new Error(`Invalid GeoJSON coordinates for crossing ${prediction.id}`);
  }

  const closureStatus = mapHazardToClosureStatus(prediction.status);
  return {
    type: "Feature",
    id: `road-overlay-${prediction.id}`,
    geometry: {
      type: "LineString",
      coordinates: coords,
    },
    properties: {
      crossingId: prediction.id,
      roadName: prediction.road,
      creekName: prediction.creek,
      city: prediction.city,
      gaugeId: prediction.gaugeId,
      hazardStatus: prediction.status,
      closureStatus,
      depthFeet: prediction.depthFt,
      style: styleTokensForClosure(closureStatus),
      updatedAtIso: prediction.updatedAt,
    },
  };
}
