/**
 * Core scheduling, adaptive cadence, exponential retry backoff, and worker health
 * analytics built on top of `pollWorkerSchema.ts`.
 */

import type { GaugePollScheduleConfig, PollRunSnapshot } from "./pollWorkerSchema";

export const MIN_USGS_POLL_INTERVAL_MS = 15_000;
export const MAX_ADAPTIVE_POLL_INTERVAL_MS = 900_000;

export interface AdaptiveCadenceOptions {
  readonly maxStageRiseFtPerHr?: number;
  readonly minIntervalMs?: number;
  readonly maxIntervalMs?: number;
}

export interface PollWorkerHealthSummary {
  readonly totalRuns: number;
  readonly okCount: number;
  readonly degradedCount: number;
  readonly failedCount: number;
  readonly availabilityRatio: number;
  readonly consecutiveFailures: number;
  readonly p95DurationMs: number;
  readonly totalNotificationsQueued: number;
  readonly totalAlertsSuppressed: number;
}

/**
 * Computes an adaptive USGS polling interval in milliseconds:
 * - Tightens cadence when active warning/emergency alerts or rapid stage rise are observed
 * - Backs off on failed runs while always enforcing the 15s USGS rate-limit floor
 */
export function computeAdaptivePollIntervalMs(
  config: GaugePollScheduleConfig,
  latestSnapshot: PollRunSnapshot | null,
  options: AdaptiveCadenceOptions = {}
): number {
  const floorMs = Math.max(MIN_USGS_POLL_INTERVAL_MS, options.minIntervalMs ?? MIN_USGS_POLL_INTERVAL_MS);
  const ceilingMs = Math.max(floorMs, options.maxIntervalMs ?? MAX_ADAPTIVE_POLL_INTERVAL_MS);
  const baseMs = Math.min(ceilingMs, Math.max(floorMs, Math.round(config.pollIntervalMs)));

  if (!latestSnapshot) {
    return baseMs;
  }

  if (latestSnapshot.status === "failed") {
    return Math.min(ceilingMs, baseMs * 2);
  }

  const hasSevereAlert = latestSnapshot.auditEntries.some(
    (entry) => entry.severity === "emergency" || entry.severity === "warning"
  );
  const riseRate = options.maxStageRiseFtPerHr ?? 0;

  if (hasSevereAlert || riseRate >= 0.75) {
    return Math.max(floorMs, Math.round(baseMs / 3));
  }

  const hasAdvisory = latestSnapshot.auditEntries.some((entry) => entry.severity === "advisory");
  if (hasAdvisory || riseRate >= 0.25) {
    return Math.max(floorMs, Math.round(baseMs / 2));
  }

  return baseMs;
}

/**
 * Computes bounded exponential backoff delay in milliseconds for failed USGS/NWS polls.
 */
export function computeExponentialRetryDelayMs(
  attempt: number,
  options: {
    readonly baseDelayMs?: number;
    readonly maxDelayMs?: number;
    readonly jitterRatio?: number;
  } = {}
): number {
  const safeAttempt = Math.max(0, Math.floor(Number.isFinite(attempt) ? attempt : 0));
  const baseDelayMs = Math.max(100, options.baseDelayMs ?? 1_000);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 60_000);
  const jitter = Math.min(0.5, Math.max(0, options.jitterRatio ?? 0));

  const raw = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, safeAttempt));
  return Math.round(raw * (1 + jitter));
}

/**
 * Computes reliability, latency p95, and cooldown suppression metrics across poll runs.
 */
export function summarizePollRunHealth(
  history: readonly PollRunSnapshot[]
): PollWorkerHealthSummary {
  if (history.length === 0) {
    return {
      totalRuns: 0,
      okCount: 0,
      degradedCount: 0,
      failedCount: 0,
      availabilityRatio: 1,
      consecutiveFailures: 0,
      p95DurationMs: 0,
      totalNotificationsQueued: 0,
      totalAlertsSuppressed: 0,
    };
  }

  let okCount = 0;
  let degradedCount = 0;
  let failedCount = 0;
  let totalNotificationsQueued = 0;
  let totalAlertsSuppressed = 0;
  const durations: number[] = [];

  for (const run of history) {
    if (run.status === "ok") okCount += 1;
    else if (run.status === "degraded") degradedCount += 1;
    else failedCount += 1;

    totalNotificationsQueued += run.queuedNotificationCount;
    for (const entry of run.auditEntries) {
      if (entry.suppressedByCooldown) {
        totalAlertsSuppressed += 1;
      }
    }
    durations.push(Math.max(0, run.durationMs));
  }

  let consecutiveFailures = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].status === "failed") {
      consecutiveFailures += 1;
    } else {
      break;
    }
  }

  durations.sort((a, b) => a - b);
  const p95Idx = Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1);

  return {
    totalRuns: history.length,
    okCount,
    degradedCount,
    failedCount,
    availabilityRatio: Number(((okCount + degradedCount) / history.length).toFixed(4)),
    consecutiveFailures,
    p95DurationMs: durations[p95Idx],
    totalNotificationsQueued,
    totalAlertsSuppressed,
  };
}

/**
 * Evicts cooldown map entries whose expiration window has already elapsed.
 */
export function pruneExpiredCooldowns(
  lastDispatchedAtByKey: Readonly<Record<string, number>>,
  nowMs: number,
  cooldownMs: number
): Record<string, number> {
  const safeCooldown = Math.max(0, cooldownMs);
  const pruned: Record<string, number> = {};
  for (const [key, dispatchedAt] of Object.entries(lastDispatchedAtByKey)) {
    if (Number.isFinite(dispatchedAt) && nowMs - dispatchedAt < safeCooldown) {
      pruned[key] = dispatchedAt;
    }
  }
  return pruned;
}
