/**
 * Geospatial corridor aggregation, road-segment mileage calculation, and
 * detour proximity ranking built on top of InundationOverlayCollection contracts.
 */

import { compareBySeverity, haversineMiles } from "./presentation";
import {
  buildCrossingInundationFeature,
  type InundationOverlayCollection,
  type RoadClosureStatus,
  type RoadSegmentGeoJSONFeature,
} from "./inundationOverlaySchema";
import type { CrossingPrediction } from "./types";

export interface CreekCorridorSummary {
  readonly creekName: string;
  readonly crossingCount: number;
  readonly impassableCount: number;
  readonly cautionCount: number;
  readonly maxDepthFeet: number | null;
  readonly affectedMiles: number;
}

export interface InundationNetworkSummary {
  readonly generatedAtIso: string;
  readonly totalSegments: number;
  readonly countsByClosure: Record<RoadClosureStatus, number>;
  readonly totalAffectedMiles: number;
  readonly impassableMiles: number;
  readonly creekCorridors: readonly CreekCorridorSummary[];
}

export interface PassableDetourCandidate {
  readonly crossing: CrossingPrediction;
  readonly distanceMiles: number;
}

/**
 * Computes total polyline length in statute miles from GeoJSON [lon, lat] vertices.
 */
export function computeSegmentLengthMiles(
  coordinates: readonly [number, number][]
): number {
  if (coordinates.length < 2) return 0;

  let total = 0;
  for (let i = 1; i < coordinates.length; i++) {
    const [lon1, lat1] = coordinates[i - 1];
    const [lon2, lat2] = coordinates[i];
    total += haversineMiles(
      { latitude: lat1, longitude: lon1 },
      { latitude: lat2, longitude: lon2 }
    );
  }
  return Number(total.toFixed(4));
}

/**
 * Builds a severity-ordered GeoJSON InundationOverlayCollection from crossing predictions.
 */
export function buildInundationOverlayCollection(
  predictions: readonly CrossingPrediction[],
  customSegmentsById?: Readonly<Record<string, readonly [number, number][]>>,
  generatedAtIso: string = new Date().toISOString()
): InundationOverlayCollection {
  const ordered = [...predictions].sort(compareBySeverity);
  const features: RoadSegmentGeoJSONFeature[] = ordered.map((pred) =>
    buildCrossingInundationFeature(pred, customSegmentsById?.[pred.id])
  );

  return {
    type: "FeatureCollection",
    generatedAtIso,
    features,
  };
}

/**
 * Aggregates road closure counts, affected road mileage, and creek-level hazard corridors.
 */
export function summarizeCorridorInundation(
  collection: InundationOverlayCollection
): InundationNetworkSummary {
  const countsByClosure: Record<RoadClosureStatus, number> = {
    open: 0,
    caution: 0,
    impassable: 0,
    unmonitored: 0,
  };

  let totalAffectedMiles = 0;
  let impassableMiles = 0;

  const byCreek = new Map<
    string,
    {
      crossingCount: number;
      impassableCount: number;
      cautionCount: number;
      maxDepthFeet: number | null;
      affectedMiles: number;
    }
  >();

  for (const feature of collection.features) {
    const { closureStatus, creekName, depthFeet } = feature.properties;
    countsByClosure[closureStatus]++;

    const miles = computeSegmentLengthMiles(feature.geometry.coordinates);
    const isAffected = closureStatus === "caution" || closureStatus === "impassable";
    if (isAffected) {
      totalAffectedMiles += miles;
    }
    if (closureStatus === "impassable") {
      impassableMiles += miles;
    }

    const existing = byCreek.get(creekName) ?? {
      crossingCount: 0,
      impassableCount: 0,
      cautionCount: 0,
      maxDepthFeet: null,
      affectedMiles: 0,
    };

    existing.crossingCount++;
    if (closureStatus === "impassable") existing.impassableCount++;
    if (closureStatus === "caution") existing.cautionCount++;
    if (isAffected) existing.affectedMiles += miles;
    if (
      depthFeet !== null &&
      (existing.maxDepthFeet === null || depthFeet > existing.maxDepthFeet)
    ) {
      existing.maxDepthFeet = depthFeet;
    }

    byCreek.set(creekName, existing);
  }

  const creekCorridors: CreekCorridorSummary[] = [...byCreek.entries()]
    .map(([creekName, stats]) => ({
      creekName,
      crossingCount: stats.crossingCount,
      impassableCount: stats.impassableCount,
      cautionCount: stats.cautionCount,
      maxDepthFeet: stats.maxDepthFeet,
      affectedMiles: Number(stats.affectedMiles.toFixed(4)),
    }))
    .sort((a, b) => {
      if (b.impassableCount !== a.impassableCount) {
        return b.impassableCount - a.impassableCount;
      }
      return (b.maxDepthFeet ?? -1) - (a.maxDepthFeet ?? -1);
    });

  return {
    generatedAtIso: collection.generatedAtIso,
    totalSegments: collection.features.length,
    countsByClosure,
    totalAffectedMiles: Number(totalAffectedMiles.toFixed(4)),
    impassableMiles: Number(impassableMiles.toFixed(4)),
    creekCorridors,
  };
}

/**
 * Finds the nearest clear (open) crossings relative to an origin coordinate.
 */
export function findNearestPassableCrossings(
  origin: { readonly latitude: number; readonly longitude: number },
  predictions: readonly CrossingPrediction[],
  maxResults = 3
): PassableDetourCandidate[] {
  if (maxResults <= 0) return [];

  return predictions
    .filter((p) => p.status === "clear")
    .map((crossing) => ({
      crossing,
      distanceMiles: Number(
        haversineMiles(
          { latitude: origin.latitude, longitude: origin.longitude },
          { latitude: crossing.latitude, longitude: crossing.longitude }
        ).toFixed(3)
      ),
    }))
    .sort((a, b) => a.distanceMiles - b.distanceMiles)
    .slice(0, maxResults);
}
