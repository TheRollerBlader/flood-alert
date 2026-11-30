import { describe, expect, it } from "vitest";
import {
  buildCrossingInundationFeature,
  isRoadSegmentGeoJSONFeature,
  mapHazardToClosureStatus,
} from "./inundationOverlaySchema";
import type { CrossingPrediction } from "./types";

const SAMPLE_PREDICTION: CrossingPrediction = {
  id: "prosper-doe-branch",
  name: "Doe Branch Low Water Crossing",
  road: "Fishtrails Rd",
  creek: "Doe Branch",
  city: "Prosper",
  latitude: 33.2185,
  longitude: -96.8152,
  placeDetail: "Near Windsong Ranch",
  lwxType: "LWC",
  sourceObjectId: 101,
  gaugeId: "08053000",
  gaugeName: "Elm Fork Trinity Rv",
  gaugeNote: "Live USGS",
  depthFt: 1.8,
  depthInches: 21.6,
  status: "warning",
  statusLabel: "Warning",
  vehicleNote: "High water across roadway",
  dischargeCfs: 1450,
  dischargeAt: "2026-11-30T14:00:00Z",
  rainfallInches: 2.1,
  rainfallLabel: "2.10 in",
  rainfallNote: null,
  updatedAt: "2026-11-30T14:05:00Z",
  mode: "live",
  disclaimer: "Advisory only",
};

describe("inundationOverlaySchema", () => {
  it("maps hazard statuses to road closure levels", () => {
    expect(mapHazardToClosureStatus("clear")).toBe("open");
    expect(mapHazardToClosureStatus("watch")).toBe("caution");
    expect(mapHazardToClosureStatus("warning")).toBe("impassable");
    expect(mapHazardToClosureStatus("critical")).toBe("impassable");
    expect(mapHazardToClosureStatus("unknown")).toBe("unmonitored");
  });

  it("constructs and validates a GeoJSON LineString road overlay feature", () => {
    const feature = buildCrossingInundationFeature(SAMPLE_PREDICTION);
    expect(isRoadSegmentGeoJSONFeature(feature)).toBe(true);
    expect(feature.properties.closureStatus).toBe("impassable");
    expect(feature.properties.style.strokeColor).toBe("#ef4444");
    expect(feature.geometry.coordinates).toHaveLength(2);
  });

  it("rejects out-of-range coordinates and malformed GeoJSON features", () => {
    expect(() =>
      buildCrossingInundationFeature(SAMPLE_PREDICTION, [
        [-200, 33.2],
        [-96.8, 33.2],
      ])
    ).toThrow(/Invalid GeoJSON coordinates/);

    expect(
      isRoadSegmentGeoJSONFeature({
        type: "Feature",
        id: "",
        geometry: { type: "LineString", coordinates: [[-96.8, 33.2]] },
      })
    ).toBe(false);
  });
});
