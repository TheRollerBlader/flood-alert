/**
 * Web Push Subscription Hygiene, Retry Scheduling, and Cohort Health Engine.
 *
 * Advances the Web Push delivery contracts in `pushDeliveryReceiptSchema.ts`
 * with stateful failure tracking, Retry-After / exponential backoff scheduling,
 * and subscription pool health telemetry.
 */

import {
  shouldDeactivateSubscription,
  type PushDeliveryReceipt,
  type SubscriptionHealthRecord,
} from './pushDeliveryReceiptSchema';

export interface ScheduledPushRetry {
  readonly receiptId: string;
  readonly subscriptionEndpoint: string;
  readonly crossingId: string;
  readonly dedupKey: string;
  readonly nextAttempt: number;
  readonly delayMs: number;
  readonly scheduledForIso: string;
}

export interface SubscriptionCohortMetrics {
  readonly totalSubscriptions: number;
  readonly activeSubscriptions: number;
  readonly deactivatedSubscriptions: number;
  readonly degradedSubscriptions: number;
  readonly activeRatio: number;
  readonly hygienePruneRate: number;
}

const DEFAULT_BASE_RETRY_DELAY_MS = 15_000;
const DEFAULT_MAX_RETRY_DELAY_MS = 15 * 60 * 1000;

/**
 * Computes retry delay in milliseconds, honoring server `retryAfterSec` on 429
 * responses before falling back to capped exponential backoff.
 */
export function computePushRetryDelayMs(
  receipt: PushDeliveryReceipt,
  baseDelayMs = DEFAULT_BASE_RETRY_DELAY_MS,
  maxDelayMs = DEFAULT_MAX_RETRY_DELAY_MS
): number {
  if (!Number.isFinite(baseDelayMs) || baseDelayMs <= 0) {
    throw new Error('baseDelayMs must be a positive finite number.');
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs < baseDelayMs) {
    throw new Error('maxDelayMs must be >= baseDelayMs.');
  }

  if (
    receipt.status === 'rate_limited' &&
    receipt.retryAfterSec !== undefined &&
    Number.isFinite(receipt.retryAfterSec)
  ) {
    const serverDelayMs = Math.max(0, Math.round(receipt.retryAfterSec * 1000));
    return Math.min(maxDelayMs, Math.max(baseDelayMs, serverDelayMs));
  }

  const exponent = Math.max(0, receipt.attempt - 1);
  const expDelay = baseDelayMs * Math.pow(2, exponent);
  return Math.min(maxDelayMs, Math.round(expDelay));
}

/**
 * Reconciles existing subscription health records against a new batch of push receipts.
 */
export function reconcileSubscriptionHealth(
  existingRecords: readonly SubscriptionHealthRecord[],
  receipts: readonly PushDeliveryReceipt[],
  maxConsecutiveFailures = 5
): SubscriptionHealthRecord[] {
  const byEndpoint = new Map<string, SubscriptionHealthRecord>();
  for (const record of existingRecords) {
    byEndpoint.set(record.endpoint, record);
  }

  for (const receipt of receipts) {
    const current = byEndpoint.get(receipt.subscriptionEndpoint) ?? {
      endpoint: receipt.subscriptionEndpoint,
      consecutiveFailures: 0,
      lastSuccessIso: null,
      lastStatusCode: null,
      deactivated: false,
    };

    if (receipt.status === 'delivered') {
      byEndpoint.set(receipt.subscriptionEndpoint, {
        endpoint: receipt.subscriptionEndpoint,
        consecutiveFailures: 0,
        lastSuccessIso: receipt.dispatchedAtIso,
        lastStatusCode: receipt.httpStatus,
        deactivated: false,
      });
      continue;
    }

    const nextFailures = current.consecutiveFailures + 1;
    const deactivated =
      current.deactivated ||
      shouldDeactivateSubscription(
        receipt,
        current.consecutiveFailures,
        maxConsecutiveFailures
      );

    byEndpoint.set(receipt.subscriptionEndpoint, {
      endpoint: receipt.subscriptionEndpoint,
      consecutiveFailures: nextFailures,
      lastSuccessIso: current.lastSuccessIso,
      lastStatusCode: receipt.httpStatus,
      deactivated,
    });
  }

  return Array.from(byEndpoint.values());
}

/**
 * Builds the retry dispatch queue for transient or rate-limited Web Push failures.
 */
export function buildPushRetryQueue(
  receipts: readonly PushDeliveryReceipt[],
  referenceIso: string,
  maxAttempts = 4,
  baseDelayMs = DEFAULT_BASE_RETRY_DELAY_MS,
  maxDelayMs = DEFAULT_MAX_RETRY_DELAY_MS
): ScheduledPushRetry[] {
  const refTimeMs = Date.parse(referenceIso);
  if (Number.isNaN(refTimeMs)) {
    throw new Error(`Invalid referenceIso timestamp: ${referenceIso}`);
  }

  const queue: ScheduledPushRetry[] = [];
  for (const receipt of receipts) {
    const isRetryable =
      receipt.status === 'transient_retry' || receipt.status === 'rate_limited';
    if (!isRetryable || receipt.attempt >= maxAttempts) {
      continue;
    }

    const delayMs = computePushRetryDelayMs(receipt, baseDelayMs, maxDelayMs);
    queue.push({
      receiptId: receipt.receiptId,
      subscriptionEndpoint: receipt.subscriptionEndpoint,
      crossingId: receipt.crossingId,
      dedupKey: receipt.dedupKey,
      nextAttempt: receipt.attempt + 1,
      delayMs,
      scheduledForIso: new Date(refTimeMs + delayMs).toISOString(),
    });
  }

  return queue.sort((a, b) => a.delayMs - b.delayMs);
}

/**
 * Computes overall health ratios and churn telemetry for the push subscription cohort.
 */
export function computeSubscriptionCohortMetrics(
  records: readonly SubscriptionHealthRecord[]
): SubscriptionCohortMetrics {
  const totalSubscriptions = records.length;
  if (totalSubscriptions === 0) {
    return {
      totalSubscriptions: 0,
      activeSubscriptions: 0,
      deactivatedSubscriptions: 0,
      degradedSubscriptions: 0,
      activeRatio: 1,
      hygienePruneRate: 0,
    };
  }

  let deactivatedSubscriptions = 0;
  let degradedSubscriptions = 0;
  for (const rec of records) {
    if (rec.deactivated) {
      deactivatedSubscriptions += 1;
    } else if (rec.consecutiveFailures > 0) {
      degradedSubscriptions += 1;
    }
  }

  const activeSubscriptions = totalSubscriptions - deactivatedSubscriptions;
  return {
    totalSubscriptions,
    activeSubscriptions,
    deactivatedSubscriptions,
    degradedSubscriptions,
    activeRatio: Number((activeSubscriptions / totalSubscriptions).toFixed(4)),
    hygienePruneRate: Number((deactivatedSubscriptions / totalSubscriptions).toFixed(4)),
  };
}
