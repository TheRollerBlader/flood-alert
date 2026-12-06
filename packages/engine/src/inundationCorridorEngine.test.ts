import { describe, expect, it } from "vitest";
import {
  buildInundationOverlayCollection,
  computeSegmentLengthMiles,
  findNearestPassableCrossings,
  summarizeCorridorInundation,
} from "./inundationCorridorEngine";
import type { CrossingPrediction } from "./types";

function makePrediction(overrides: Partial<CrossingPrediction>): CrossingPrediction {
  const depthFt = overrides.depthFt ?? 0.0;
  return {
    id: "cx-1",
    name: "Preston Rd Low Water Crossing",
    road: "Preston Rd",
    creek: "Rowlett Creek",
    city: "Frisco",
    latitude: 33.15,
    longitude: -96.8,
    placeDetail: "Near Preston Rd",
    lwxType: "LWC",
    sourceObjectId: 100,
    gaugeId: "08057200",
    gaugeName: "Rowlett Creek nr Plano",
    gaugeNote: "Live USGS",
    depthFt,
    depthInches: depthFt === null ? null : Math.round(depthFt * 120) / 10,
    status: "clear",
    statusLabel: "Clear",
    vehicleNote: "Passable",
    dischargeCfs: 120,
    dischargeAt: "2026-12-01T15:00:00Z",
    rainfallInches: 0.0,
    rainfallLabel: "0.00 in",
    rainfallNote: null,
    updatedAt: "2026-12-01T15:00:00Z",
    mode: "live",
    disclaimer: "Advisory only",
    ...overrides,
  };
}

describe("inundationCorridorEngine", () => {
  it("computes positive polyline mileage and orders GeoJSON features by severity", () => {
    const miles = computeSegmentLengthMiles([
      [-96.8012, 33.1495],
      [-96.7988, 33.1505],
    ]);
    expect(miles).toBeGreaterThan(0.1);
    expect(miles).toBeLessThan(0.3);

    const predictions = [
      makePrediction({ id: "open-1", road: "Coit Rd", status: "clear", depthFt: 0.0 }),
      makePrediction({
        id: "crit-1",
        road: "FM 423",
        creek: "Cottonwood Creek",
        status: "critical",
        depthFt: 2.6,
      }),
      makePrediction({
        id: "watch-1",
        road: "Main St",
        creek: "Rowlett Creek",
        status: "watch",
        depthFt: 0.35,
      }),
    ];

    const collection = buildInundationOverlayCollection(
      predictions,
      undefined,
      "2026-12-01T15:05:00Z"
    );

    expect(collection.type).toBe("FeatureCollection");
    expect(collection.features.map((f) => f.properties.crossingId)).toEqual([
      "crit-1",
      "watch-1",
      "open-1",
    ]);

    const summary = summarizeCorridorInundation(collection);
    expect(summary.totalSegments).toBe(3);
    expect(summary.countsByClosure).toEqual({
      open: 1,
      caution: 1,
      impassable: 1,
      unmonitored: 0,
    });
    expect(summary.impassableMiles).toBeGreaterThan(0);
    expect(summary.totalAffectedMiles).toBeGreaterThan(summary.impassableMiles);
    expect(summary.creekCorridors[0].creekName).toBe("Cottonwood Creek");
    expect(summary.creekCorridors[0].impassableCount).toBe(1);
  });

  it("ranks nearest open crossings for emergency detours", () => {
    const predictions = [
      makePrediction({
        id: "blocked",
        latitude: 33.1501,
        longitude: -96.8001,
        status: "critical",
        depthFt: 2.5,
      }),
      makePrediction({
        id: "far-open",
        latitude: 33.25,
        longitude: -96.8,
        status: "clear",
      }),
      makePrediction({
        id: "near-open",
        latitude: 33.16,
        longitude: -96.8,
        status: "clear",
      }),
    ];

    const detours = findNearestPassableCrossings(
      { latitude: 33.15, longitude: -96.8 },
      predictions,
      2
    );
    expect(detours.map((d) => d.crossing.id)).toEqual(["near-open", "far-open"]);
    expect(detours[0].distanceMiles).toBeLessThan(detours[1].distanceMiles);
  });
});
