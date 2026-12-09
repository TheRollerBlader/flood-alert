import { describe, expect, it } from "vitest";
import { buildPollHealthViewModel } from "./pollHealthViewModel";
import { DEFAULT_POLL_SCHEDULE_CONFIG, type PollRunSnapshot } from "./pollWorkerSchema";

function makeSnapshot(
  runId: string,
  status: PollRunSnapshot["status"],
  durationMs: number,
  severity: "warning" | "advisory" | null = null,
): PollRunSnapshot {
  return {
    runId,
    executionMode: "scheduled_cron",
    polledAtIso: "2026-12-09T14:00:00Z",
    durationMs,
    status,
    gaugeCount: status === "failed" ? 0 : 4,
    alertedCrossingIds: severity ? ["prosper-frontier"] : [],
    queuedNotificationCount: severity ? 2 : 0,
    auditEntries: severity
      ? [
          {
            auditId: `${runId}:prosper-frontier`,
            crossingId: "prosper-frontier",
            crossingName: "Frontier Pkwy",
            severity,
            dispatchedCount: 2,
            suppressedByCooldown: false,
            recordedAtIso: "2026-12-09T14:00:00Z",
          },
        ]
      : [],
    warnings: status === "ok" ? [] : ["timeout"],
  };
}

describe("buildPollHealthViewModel", () => {
  it("returns nominal healthy defaults when history is empty", () => {
    const vm = buildPollHealthViewModel([]);
    expect(vm.overallStatus).toBe("ok");
    expect(vm.availabilityPct).toBe(100);
    expect(vm.nextPollIntervalSec).toBe(180);
    expect(vm.runBars).toHaveLength(0);
    expect(vm.recentAudits).toHaveLength(0);
  });

  it("tightens adaptive poll cadence on warning alerts and builds scaled SVG bars", () => {
    const vm = buildPollHealthViewModel(
      [
        makeSnapshot("run-1", "ok", 180),
        makeSnapshot("run-2", "degraded", 450, "warning"),
      ],
      DEFAULT_POLL_SCHEDULE_CONFIG,
    );

    expect(vm.overallStatus).toBe("degraded");
    expect(vm.nextPollIntervalSec).toBe(60);
    expect(vm.runBars).toHaveLength(2);
    expect(vm.runBars[1].heightPct).toBe(100);
    expect(vm.recentAudits).toHaveLength(1);
    expect(vm.recentAudits[0].crossingName).toBe("Frontier Pkwy");
  });

  it("flags failed status and backs off interval when latest snapshot failed", () => {
    const vm = buildPollHealthViewModel([
      makeSnapshot("run-1", "ok", 150),
      makeSnapshot("run-2", "failed", 800),
    ]);

    expect(vm.overallStatus).toBe("failed");
    expect(vm.availabilityPct).toBe(50);
    expect(vm.nextPollIntervalSec).toBe(360);
  });
});
