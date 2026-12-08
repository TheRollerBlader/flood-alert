import { describe, expect, it } from "vitest";
import {
  computeAdaptivePollIntervalMs,
  computeExponentialRetryDelayMs,
  MIN_USGS_POLL_INTERVAL_MS,
  pruneExpiredCooldowns,
  summarizePollRunHealth,
} from "./pollSchedulerMath";
import {
  DEFAULT_POLL_SCHEDULE_CONFIG,
  type PollRunSnapshot,
} from "./pollWorkerSchema";

function makeSnapshot(overrides: Partial<PollRunSnapshot> = {}): PollRunSnapshot {
  return {
    runId: "run_1",
    executionMode: "scheduled_cron",
    polledAtIso: "2026-12-08T15:00:00.000Z",
    durationMs: 240,
    status: "ok",
    gaugeCount: 4,
    alertedCrossingIds: [],
    queuedNotificationCount: 0,
    auditEntries: [],
    warnings: [],
    ...overrides,
  };
}

describe("pollSchedulerMath adaptive cadence and health analytics", () => {
  it("tightens cadence during warnings/rapid stage rise and backs off on failures", () => {
    expect(computeAdaptivePollIntervalMs(DEFAULT_POLL_SCHEDULE_CONFIG, null)).toBe(180_000);

    const warningSnap = makeSnapshot({
      auditEntries: [
        {
          auditId: "run_1:c1",
          crossingId: "c1",
          crossingName: "Fish Trap Rd",
          severity: "warning",
          dispatchedCount: 2,
          suppressedByCooldown: false,
          recordedAtIso: "2026-12-08T15:00:00.000Z",
        },
      ],
    });
    expect(computeAdaptivePollIntervalMs(DEFAULT_POLL_SCHEDULE_CONFIG, warningSnap)).toBe(60_000);

    const lowConfig = { ...DEFAULT_POLL_SCHEDULE_CONFIG, pollIntervalMs: 30_000 };
    expect(
      computeAdaptivePollIntervalMs(lowConfig, makeSnapshot(), { maxStageRiseFtPerHr: 1.1 })
    ).toBe(MIN_USGS_POLL_INTERVAL_MS);

    expect(
      computeAdaptivePollIntervalMs(
        DEFAULT_POLL_SCHEDULE_CONFIG,
        makeSnapshot({ status: "failed" })
      )
    ).toBe(360_000);
  });

  it("computes bounded exponential retry delays and prunes expired cooldowns", () => {
    expect(computeExponentialRetryDelayMs(0)).toBe(1_000);
    expect(computeExponentialRetryDelayMs(3)).toBe(8_000);
    expect(computeExponentialRetryDelayMs(10, { maxDelayMs: 30_000 })).toBe(30_000);
    expect(computeExponentialRetryDelayMs(1, { baseDelayMs: 1_000, jitterRatio: 0.2 })).toBe(2_400);

    const pruned = pruneExpiredCooldowns(
      { active: 900_000, boundary: 100_000, stale: 50_000 },
      1_000_000,
      900_000
    );
    expect(pruned).toEqual({ active: 900_000 });
  });

  it("summarizes worker availability, p95 duration, failures, and suppressed alerts", () => {
    const history: PollRunSnapshot[] = [
      makeSnapshot({ runId: "r1", durationMs: 120, status: "ok", queuedNotificationCount: 2 }),
      makeSnapshot({
        runId: "r2",
        durationMs: 450,
        status: "degraded",
        queuedNotificationCount: 1,
        auditEntries: [
          {
            auditId: "r2:c1",
            crossingId: "c1",
            crossingName: "Doe Branch",
            severity: "advisory",
            dispatchedCount: 0,
            suppressedByCooldown: true,
            recordedAtIso: "2026-12-08T15:03:00.000Z",
          },
        ],
      }),
      makeSnapshot({ runId: "r3", durationMs: 900, status: "failed" }),
      makeSnapshot({ runId: "r4", durationMs: 1100, status: "failed" }),
    ];

    const summary = summarizePollRunHealth(history);
    expect(summary.totalRuns).toBe(4);
    expect(summary.okCount).toBe(1);
    expect(summary.degradedCount).toBe(1);
    expect(summary.failedCount).toBe(2);
    expect(summary.availabilityRatio).toBe(0.5);
    expect(summary.consecutiveFailures).toBe(2);
    expect(summary.p95DurationMs).toBe(1100);
    expect(summary.totalNotificationsQueued).toBe(3);
    expect(summary.totalAlertsSuppressed).toBe(1);
  });
});
