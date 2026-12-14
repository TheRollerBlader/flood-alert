/**
 * Strict TypeScript contracts, HTTP status classifiers, and batch receipt
 * aggregators for Web Push notification delivery and subscription hygiene.
 */

export type PushDeliveryStatus =
  | 'delivered'
  | 'transient_retry'
  | 'rate_limited'
  | 'expired_gone'
  | 'failed';

export interface PushDeliveryReceipt {
  readonly receiptId: string;
  readonly subscriptionEndpoint: string;
  readonly crossingId: string;
  readonly dedupKey: string;
  readonly httpStatus: number;
  readonly status: PushDeliveryStatus;
  readonly attempt: number;
  readonly dispatchedAtIso: string;
  readonly retryAfterSec?: number;
  readonly errorDetail?: string;
}

export interface SubscriptionHealthRecord {
  readonly endpoint: string;
  readonly consecutiveFailures: number;
  readonly lastSuccessIso: string | null;
  readonly lastStatusCode: number | null;
  readonly deactivated: boolean;
}

export interface PushDeliveryBatchSummary {
  readonly totalAttempted: number;
  readonly deliveredCount: number;
  readonly retryableCount: number;
  readonly expiredCount: number;
  readonly permanentFailureCount: number;
  readonly endpointsToDeactivate: readonly string[];
}

const VALID_STATUSES: readonly PushDeliveryStatus[] = [
  'delivered',
  'transient_retry',
  'rate_limited',
  'expired_gone',
  'failed',
];

/**
 * Maps a Web Push endpoint HTTP response code into a canonical PushDeliveryStatus.
 */
export function classifyPushHttpStatus(httpStatus: number): PushDeliveryStatus {
  if (httpStatus >= 200 && httpStatus < 300) return 'delivered';
  if (httpStatus === 404 || httpStatus === 410) return 'expired_gone';
  if (httpStatus === 429) return 'rate_limited';
  if (httpStatus >= 500 || httpStatus === 408) return 'transient_retry';
  return 'failed';
}

/**
 * Runtime type guard for PushDeliveryReceipt payloads.
 */
export function isPushDeliveryReceipt(val: unknown): val is PushDeliveryReceipt {
  if (!val || typeof val !== 'object') return false;
  const r = val as Record<string, unknown>;

  if (typeof r.receiptId !== 'string' || r.receiptId.trim().length === 0) return false;
  if (typeof r.subscriptionEndpoint !== 'string' || !r.subscriptionEndpoint.startsWith('https://')) {
    return false;
  }
  if (typeof r.crossingId !== 'string' || r.crossingId.trim().length === 0) return false;
  if (typeof r.dedupKey !== 'string' || r.dedupKey.trim().length === 0) return false;
  if (
    typeof r.httpStatus !== 'number' ||
    !Number.isInteger(r.httpStatus) ||
    r.httpStatus < 100 ||
    r.httpStatus > 599
  ) {
    return false;
  }
  if (!VALID_STATUSES.includes(r.status as PushDeliveryStatus)) return false;
  if (typeof r.attempt !== 'number' || !Number.isInteger(r.attempt) || r.attempt < 1) {
    return false;
  }
  if (typeof r.dispatchedAtIso !== 'string' || Number.isNaN(Date.parse(r.dispatchedAtIso))) {
    return false;
  }
  if (
    r.retryAfterSec !== undefined &&
    (typeof r.retryAfterSec !== 'number' || !Number.isFinite(r.retryAfterSec) || r.retryAfterSec < 0)
  ) {
    return false;
  }
  return true;
}

/**
 * Determines whether a subscription should be pruned/deactivated based on delivery status
 * or repeated consecutive failures.
 */
export function shouldDeactivateSubscription(
  receipt: PushDeliveryReceipt,
  priorConsecutiveFailures = 0,
  maxConsecutiveFailures = 5
): boolean {
  if (receipt.status === 'expired_gone') return true;
  if (receipt.status === 'delivered') return false;
  if (receipt.status === 'failed' && priorConsecutiveFailures + 1 >= maxConsecutiveFailures) {
    return true;
  }
  return false;
}

/**
 * Summarizes a batch of Web Push delivery receipts and identifies stale endpoints to prune.
 */
export function summarizePushBatchReceipts(
  receipts: readonly PushDeliveryReceipt[],
  priorFailuresByEndpoint: Readonly<Record<string, number>> = {}
): PushDeliveryBatchSummary {
  let deliveredCount = 0;
  let retryableCount = 0;
  let expiredCount = 0;
  let permanentFailureCount = 0;
  const deactivateSet = new Set<string>();

  for (const receipt of receipts) {
    if (receipt.status === 'delivered') {
      deliveredCount += 1;
    } else if (receipt.status === 'transient_retry' || receipt.status === 'rate_limited') {
      retryableCount += 1;
    } else if (receipt.status === 'expired_gone') {
      expiredCount += 1;
    } else {
      permanentFailureCount += 1;
    }

    const priorFailures = priorFailuresByEndpoint[receipt.subscriptionEndpoint] ?? 0;
    if (shouldDeactivateSubscription(receipt, priorFailures)) {
      deactivateSet.add(receipt.subscriptionEndpoint);
    }
  }

  return {
    totalAttempted: receipts.length,
    deliveredCount,
    retryableCount,
    expiredCount,
    permanentFailureCount,
    endpointsToDeactivate: Array.from(deactivateSet),
  };
}
