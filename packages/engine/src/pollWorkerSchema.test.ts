import { describe, expect, it } from "vitest";
import type { LivePollDispatchResult } from "./livePollDispatcher";
import {
  DEFAULT_POLL_SCHEDULE_CONFIG,
  buildPollRunSnapshot,
  validatePollScheduleConfig,
} from "./pollWorkerSchema";

describe("pollWorkerSchema contracts and snapshot builder", () => {
  it("validates USGS polling schedule rate limits, retries, and site IDs", () => {
    expect(validatePollScheduleConfig(DEFAULT_POLL_SCHEDULE_CONFIG)).toEqual([]);

    const errors = validatePollScheduleConfig({
      pollIntervalMs: 5_000,
      cooldownMs: -10,
      mode: "live",
      targetGaugeIds: ["08055500", "bad-id"],
      maxRetries: 12,
      dryRun: true,
    });

    expect(errors).toHaveLength(4);
    expect(errors[0]).toContain("15000 ms");
    expect(errors[3]).toContain("bad-id");
  });

  it("builds PollRunSnapshot with degraded status and cooldown audit flags", () => {
    const mockResult: LivePollDispatchResult = {
      polledAtIso: "2026-12-07T15:00:00.000Z",
      mode: "live",
      gaugeReadings: [
        {
          siteId: "08055500",
          timestamp: "2026-12-07T14:55:00.000Z",
          gageHeightFt: 12.4,
          dischargeCfs: 820,
          rateOfRiseFtPerHr: 0.4,
          severity: "MODERATE",
        },
      ],
      predictions: [],
      overlayCollection: {
        type: "FeatureCollection",
        features: [],
        generatedAtIso: "2026-12-07T15:00:00.000Z",
      },
      networkSummary: {
        generatedAtIso: "2026-12-07T15:00:00.000Z",
        totalSegments: 1,
        countsByClosure: {
          open: 0,
          caution: 0,
          impassable: 1,
          unmonitored: 0,
        },
        totalAffectedMiles: 0.5,
        impassableMiles: 0.5,
        creekCorridors: [],
      },
      triggeredAlerts: [
        {
          crossingId: "c1",
          crossingName: "Fish Trap Rd",
          city: "Prosper",
          severity: "warning",
          hazardStatus: "warning",
          currentDepthInches: 14,
          dischargeCfs: 820,
          triggerTimeIso: "2026-12-07T15:00:00.000Z",
          message: "Flood warning at Fish Trap Rd",
          actionRequired: true,
        },
        {
          crossingId: "c2",
          crossingName: "Doe Branch",
          city: "Frisco",
          severity: "watch",
          hazardStatus: "watch",
          currentDepthInches: 6,
          dischargeCfs: 310,
          triggerTimeIso: "2026-12-07T15:00:00.000Z",
          message: "Watch at Doe Branch",
          actionRequired: false,
        },
      ],
      queuedNotifications: [
        {
          subscriptionEndpoint: "https://push.example.com/sub1",
          crossingId: "c1",
          dedupKey: "https://push.example.com/sub1:c1:warning",
          payload: {
            title: "Flood Alert",
            body: "Warning",
            icon: "/icon.png",
            badge: "/badge.png",
            tag: "c1",
            timestamp: 1700000000000,
            data: {
              url: "/crossings/c1",
              crossingId: "c1",
              severity: "warning",
              depthInches: 14,
            },
            requireInteraction: true,
          },
        },
      ],
      warnings: ["Gauge 08057200 timeout"],
    };

    const snapshot = buildPollRunSnapshot(mockResult, {
      runId: "run_20261207_0900",
      executionMode: "scheduled_cron",
      durationMs: 412.6,
    });

    expect(snapshot.status).toBe("degraded");
    expect(snapshot.durationMs).toBe(413);
    expect(snapshot.gaugeCount).toBe(1);
    expect(snapshot.alertedCrossingIds).toEqual(["c1", "c2"]);
    expect(snapshot.queuedNotificationCount).toBe(1);
    expect(snapshot.auditEntries).toEqual([
      {
        auditId: "run_20261207_0900:c1",
        crossingId: "c1",
        crossingName: "Fish Trap Rd",
        severity: "warning",
        dispatchedCount: 1,
        suppressedByCooldown: false,
        recordedAtIso: "2026-12-07T15:00:00.000Z",
      },
      {
        auditId: "run_20261207_0900:c2",
        crossingId: "c2",
        crossingName: "Doe Branch",
        severity: "watch",
        dispatchedCount: 0,
        suppressedByCooldown: true,
        recordedAtIso: "2026-12-07T15:00:00.000Z",
      },
    ]);
  });
});
