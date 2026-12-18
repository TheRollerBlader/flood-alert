import { describe, expect, it } from 'vitest';
import {
  classifyPushHttpStatus,
  isPushDeliveryReceipt,
  summarizePushBatchReceipts,
  type PushDeliveryReceipt,
} from './pushDeliveryReceiptSchema';
import {
  buildPushRetryQueue,
  computePushRetryDelayMs,
  computeSubscriptionCohortMetrics,
  reconcileSubscriptionHealth,
} from './pushSubscriptionHygieneEngine';

function receipt(overrides: Partial<PushDeliveryReceipt> = {}): PushDeliveryReceipt {
  return {
    receiptId: 'rcpt-1',
    subscriptionEndpoint: 'https://push.example.com/sub-a',
    crossingId: 'frisco-panther-creek',
    dedupKey: 'frisco-panther-creek:watch:2026-12-18',
    httpStatus: 201,
    status: 'delivered',
    attempt: 1,
    dispatchedAtIso: '2026-12-18T14:00:00.000Z',
    ...overrides,
  };
}

describe('pushSubscriptionHygiene boundaries', () => {
  it('classifies all HTTP status categories and validates PushDeliveryReceipt payloads', () => {
    expect(classifyPushHttpStatus(201)).toBe('delivered');
    expect(classifyPushHttpStatus(404)).toBe('expired_gone');
    expect(classifyPushHttpStatus(410)).toBe('expired_gone');
    expect(classifyPushHttpStatus(429)).toBe('rate_limited');
    expect(classifyPushHttpStatus(408)).toBe('transient_retry');
    expect(classifyPushHttpStatus(502)).toBe('transient_retry');
    expect(classifyPushHttpStatus(401)).toBe('failed');

    expect(isPushDeliveryReceipt(receipt())).toBe(true);
    expect(
      isPushDeliveryReceipt(
        receipt({ subscriptionEndpoint: 'http://insecure.example.com/sub' })
      )
    ).toBe(false);
    expect(isPushDeliveryReceipt(receipt({ attempt: 0 }))).toBe(false);
    expect(isPushDeliveryReceipt(receipt({ httpStatus: 99 }))).toBe(false);
    expect(isPushDeliveryReceipt(receipt({ retryAfterSec: -1 }))).toBe(false);
  });

  it('caps Retry-After and exponential backoff within bounds and rejects invalid delay args', () => {
    const huge429 = receipt({
      httpStatus: 429,
      status: 'rate_limited',
      retryAfterSec: 9999,
    });
    expect(computePushRetryDelayMs(huge429, 10_000, 120_000)).toBe(120_000);

    const tiny429 = receipt({
      httpStatus: 429,
      status: 'rate_limited',
      retryAfterSec: 1,
    });
    expect(computePushRetryDelayMs(tiny429, 10_000, 120_000)).toBe(10_000);

    const highAttempt = receipt({
      httpStatus: 503,
      status: 'transient_retry',
      attempt: 12,
    });
    expect(computePushRetryDelayMs(highAttempt, 5_000, 60_000)).toBe(60_000);

    expect(() => computePushRetryDelayMs(highAttempt, 0, 60_000)).toThrow();
    expect(() => computePushRetryDelayMs(highAttempt, 5_000, 1_000)).toThrow();
  });

  it('handles empty cohorts, invalid retry reference timestamps, and batch summary pruning', () => {
    const emptyMetrics = computeSubscriptionCohortMetrics([]);
    expect(emptyMetrics).toEqual({
      totalSubscriptions: 0,
      activeSubscriptions: 0,
      deactivatedSubscriptions: 0,
      degradedSubscriptions: 0,
      activeRatio: 1,
      hygienePruneRate: 0,
    });

    expect(() => buildPushRetryQueue([], 'not-an-iso-timestamp')).toThrow();

    const batch = summarizePushBatchReceipts(
      [
        receipt({ receiptId: 'r-ok', subscriptionEndpoint: 'https://push.example.com/ok', status: 'delivered' }),
        receipt({ receiptId: 'r-410', subscriptionEndpoint: 'https://push.example.com/gone', httpStatus: 410, status: 'expired_gone' }),
        receipt({ receiptId: 'r-fail', subscriptionEndpoint: 'https://push.example.com/fail', httpStatus: 400, status: 'failed' }),
      ],
      { 'https://push.example.com/fail': 4 }
    );
    expect(batch.deliveredCount).toBe(1);
    expect(batch.expiredCount).toBe(1);
    expect(batch.permanentFailureCount).toBe(1);
    expect(batch.endpointsToDeactivate).toEqual([
      'https://push.example.com/gone',
      'https://push.example.com/fail',
    ]);

    const reconciled = reconcileSubscriptionHealth([], [
      receipt({ subscriptionEndpoint: 'https://push.example.com/gone', httpStatus: 410, status: 'expired_gone' }),
    ]);
    expect(reconciled[0]?.deactivated).toBe(true);
  });
});
