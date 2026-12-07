/**
 * Architecture contracts and snapshot builders for the automated USGS gauge
 * polling worker schedule and Web Push alert audit trail.
 */

import type { AlertSeverity } from "./alertSchema";
import type { LivePollDispatchResult } from "./livePollDispatcher";
import type { Mode } from "./types";

export type WorkerExecutionMode = "scheduled_cron" | "manual_dispatch" | "webhook_trigger";

export type PollRunStatus = "ok" | "degraded" | "failed";

export interface GaugePollScheduleConfig {
  readonly pollIntervalMs: number;
  readonly cooldownMs: number;
  readonly mode: Mode;
  readonly targetGaugeIds: readonly string[];
  readonly maxRetries: number;
  readonly dryRun: boolean;
}

export interface AlertAuditEntry {
  readonly auditId: string;
  readonly crossingId: string;
  readonly crossingName: string;
  readonly severity: AlertSeverity;
  readonly dispatchedCount: number;
  readonly suppressedByCooldown: boolean;
  readonly recordedAtIso: string;
}

export interface PollRunSnapshot {
  readonly runId: string;
  readonly executionMode: WorkerExecutionMode;
  readonly polledAtIso: string;
  readonly durationMs: number;
  readonly status: PollRunStatus;
  readonly gaugeCount: number;
  readonly alertedCrossingIds: readonly string[];
  readonly queuedNotificationCount: number;
  readonly auditEntries: readonly AlertAuditEntry[];
  readonly warnings: readonly string[];
}

export const DEFAULT_POLL_SCHEDULE_CONFIG: GaugePollScheduleConfig = {
  pollIntervalMs: 180_000,
  cooldownMs: 900_000,
  mode: "live",
  targetGaugeIds: [],
  maxRetries: 2,
  dryRun: false,
};

/**
 * Validates a GaugePollScheduleConfig and returns human-readable validation errors.
 */
export function validatePollScheduleConfig(config: GaugePollScheduleConfig): string[] {
  const errors: string[] = [];

  if (!Number.isFinite(config.pollIntervalMs) || config.pollIntervalMs < 15_000) {
    errors.push("pollIntervalMs must be at least 15000 ms to respect USGS rate limits");
  }
  if (!Number.isFinite(config.cooldownMs) || config.cooldownMs < 0) {
    errors.push("cooldownMs must be a non-negative finite number");
  }
  if (!Number.isInteger(config.maxRetries) || config.maxRetries < 0 || config.maxRetries > 10) {
    errors.push("maxRetries must be an integer between 0 and 10");
  }
  for (const id of config.targetGaugeIds) {
    if (!/^\d{8,15}$/.test(id.trim())) {
      errors.push(`Invalid USGS site ID '${id}': expected 8-15 numeric digits`);
    }
  }

  return errors;
}

/**
 * Builds a structured PollRunSnapshot and AlertAuditEntry trail from a LivePollDispatchResult.
 */
export function buildPollRunSnapshot(
  result: LivePollDispatchResult,
  options: {
    readonly runId: string;
    readonly executionMode: WorkerExecutionMode;
    readonly durationMs: number;
  }
): PollRunSnapshot {
  const dispatchCountByCrossing = new Map<string, number>();
  for (const queued of result.queuedNotifications) {
    dispatchCountByCrossing.set(
      queued.crossingId,
      (dispatchCountByCrossing.get(queued.crossingId) ?? 0) + 1
    );
  }

  const auditEntries: AlertAuditEntry[] = result.triggeredAlerts.map((alert) => {
    const dispatchedCount = dispatchCountByCrossing.get(alert.crossingId) ?? 0;
    return {
      auditId: `${options.runId}:${alert.crossingId}`,
      crossingId: alert.crossingId,
      crossingName: alert.crossingName,
      severity: alert.severity,
      dispatchedCount,
      suppressedByCooldown: dispatchedCount === 0,
      recordedAtIso: alert.triggerTimeIso,
    };
  });

  const status: PollRunStatus =
    result.gaugeReadings.length === 0 && result.warnings.length > 0
      ? "failed"
      : result.warnings.length > 0
        ? "degraded"
        : "ok";

  return {
    runId: options.runId,
    executionMode: options.executionMode,
    polledAtIso: result.polledAtIso,
    durationMs: Math.max(0, Math.round(options.durationMs)),
    status,
    gaugeCount: result.gaugeReadings.length,
    alertedCrossingIds: result.triggeredAlerts.map((a) => a.crossingId),
    queuedNotificationCount: result.queuedNotifications.length,
    auditEntries,
    warnings: result.warnings,
  };
}
