import {
  computeAdaptivePollIntervalMs,
  summarizePollRunHealth,
  type AdaptiveCadenceOptions,
  type PollWorkerHealthSummary,
} from "./pollSchedulerMath";
import {
  DEFAULT_POLL_SCHEDULE_CONFIG,
  type AlertAuditEntry,
  type GaugePollScheduleConfig,
  type PollRunSnapshot,
  type PollRunStatus,
} from "./pollWorkerSchema";

export interface PollRunBarItem {
  readonly runId: string;
  readonly status: PollRunStatus;
  readonly color: string;
  readonly heightPct: number;
  readonly durationMs: number;
  readonly polledAtIso: string;
}

export interface PollHealthViewModel {
  readonly overallStatus: PollRunStatus;
  readonly availabilityPct: number;
  readonly nextPollIntervalSec: number;
  readonly summary: PollWorkerHealthSummary;
  readonly runBars: readonly PollRunBarItem[];
  readonly recentAudits: readonly AlertAuditEntry[];
}

const STATUS_BAR_COLOR: Readonly<Record<PollRunStatus, string>> = {
  ok: "#15803d",
  degraded: "#d97706",
  failed: "#dc2626",
};

/**
 * Builds a UI-ready view model from recent USGS polling worker snapshots.
 */
export function buildPollHealthViewModel(
  snapshots: readonly PollRunSnapshot[],
  config: GaugePollScheduleConfig = DEFAULT_POLL_SCHEDULE_CONFIG,
  options: AdaptiveCadenceOptions = {},
): PollHealthViewModel {
  const summary = summarizePollRunHealth(snapshots);
  const latest = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
  const nextPollMs = computeAdaptivePollIntervalMs(config, latest, options);

  const overallStatus: PollRunStatus =
    summary.consecutiveFailures >= 2 || latest?.status === "failed"
      ? "failed"
      : summary.degradedCount > 0 || latest?.status === "degraded"
        ? "degraded"
        : "ok";

  const recentRuns = snapshots.slice(-12);
  const maxDurationMs = Math.max(100, ...recentRuns.map((r) => r.durationMs));
  const runBars: PollRunBarItem[] = recentRuns.map((run) => ({
    runId: run.runId,
    status: run.status,
    color: STATUS_BAR_COLOR[run.status],
    heightPct: Math.min(100, Math.max(20, Math.round((run.durationMs / maxDurationMs) * 100))),
    durationMs: run.durationMs,
    polledAtIso: run.polledAtIso,
  }));

  const recentAudits: AlertAuditEntry[] = [];
  for (let i = snapshots.length - 1; i >= 0 && recentAudits.length < 4; i--) {
    for (const entry of snapshots[i].auditEntries) {
      recentAudits.push(entry);
      if (recentAudits.length >= 4) break;
    }
  }

  return {
    overallStatus,
    availabilityPct: Number((summary.availabilityRatio * 100).toFixed(1)),
    nextPollIntervalSec: Math.round(nextPollMs / 1000),
    summary,
    runBars,
    recentAudits,
  };
}
