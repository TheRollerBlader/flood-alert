import { describe, expect, it } from 'vitest';
import {
  buildPushRetryQueue,
  computePushRetryDelayMs,
  computeSubscriptionCohortMetrics,
  reconcileSubscriptionHealth,
} from './pushSubscriptionHygieneEngine';
import type {
  PushDeliveryReceipt,
  SubscriptionHealthRecord,
} from './pushDeliveryReceiptSchema';

function makeReceipt(overrides: Partial<PushDeliveryReceipt>): PushDeliveryReceipt {
  return {
    receiptId: 'rcpt-default',
    subscriptionEndpoint: 'https://push.example.com/sub-1',
    crossingId: 'prosper-coit-rd',
    dedupKey: 'prosper-coit-rd:warning:2026-12-15',
    httpStatus: 201,
    status: 'delivered',
    attempt: 1,
    dispatchedAtIso: '2026-12-15T15:00:00.000Z',
    ...overrides,
  };
}

describe('pushSubscriptionHygieneEngine', () => {
  it('reconciles subscription health, resets on success, and prunes expired or chronically failing endpoints', () => {
    const initial: SubscriptionHealthRecord[] = [
      {
        endpoint: 'https://push.example.com/sub-recover',
        consecutiveFailures: 3,
        lastSuccessIso: '2026-12-14T10:00:00.000Z',
        lastStatusCode: 503,
        deactivated: false,
      },
      {
        endpoint: 'https://push.example.com/sub-chronic',
        consecutiveFailures: 4,
        lastSuccessIso: null,
        lastStatusCode: 403,
        deactivated: false,
      },
    ];

    const receipts: PushDeliveryReceipt[] = [
      makeReceipt({
        receiptId: 'r1',
        subscriptionEndpoint: 'https://push.example.com/sub-recover',
        httpStatus: 201,
        status: 'delivered',
        dispatchedAtIso: '2026-12-15T15:05:00.000Z',
      }),
      makeReceipt({
        receiptId: 'r2',
        subscriptionEndpoint: 'https://push.example.com/sub-chronic',
        httpStatus: 403,
        status: 'failed',
      }),
      makeReceipt({
        receiptId: 'r3',
        subscriptionEndpoint: 'https://push.example.com/sub-gone',
        httpStatus: 410,
        status: 'expired_gone',
      }),
      makeReceipt({
        receiptId: 'r4',
        subscriptionEndpoint: 'https://push.example.com/sub-degraded',
        httpStatus: 503,
        status: 'transient_retry',
      }),
    ];

    const updated = reconcileSubscriptionHealth(initial, receipts, 5);
    const recover = updated.find((r) => r.endpoint.endsWith('sub-recover'));
    const chronic = updated.find((r) => r.endpoint.endsWith('sub-chronic'));
    const gone = updated.find((r) => r.endpoint.endsWith('sub-gone'));

    expect(recover?.consecutiveFailures).toBe(0);
    expect(recover?.lastSuccessIso).toBe('2026-12-15T15:05:00.000Z');
    expect(chronic?.deactivated).toBe(true);
    expect(gone?.deactivated).toBe(true);

    const metrics = computeSubscriptionCohortMetrics(updated);
    expect(metrics.totalSubscriptions).toBe(4);
    expect(metrics.activeSubscriptions).toBe(2);
    expect(metrics.deactivatedSubscriptions).toBe(2);
    expect(metrics.degradedSubscriptions).toBe(1);
    expect(metrics.hygienePruneRate).toBe(0.5);
  });

  it('honors Retry-After headers and builds ordered retry schedules while dropping exhausted attempts', () => {
    const rateLimited = makeReceipt({
      receiptId: 'r-429',
      subscriptionEndpoint: 'https://push.example.com/sub-1',
      httpStatus: 429,
      status: 'rate_limited',
      attempt: 1,
      retryAfterSec: 45,
    });
    const transient = makeReceipt({
      receiptId: 'r-503',
      subscriptionEndpoint: 'https://push.example.com/sub-2',
      httpStatus: 503,
      status: 'transient_retry',
      attempt: 2,
    });
    const exhausted = makeReceipt({
      receiptId: 'r-max',
      subscriptionEndpoint: 'https://push.example.com/sub-3',
      httpStatus: 503,
      status: 'transient_retry',
      attempt: 4,
    });

    expect(computePushRetryDelayMs(rateLimited)).toBe(45_000);
    expect(computePushRetryDelayMs(transient)).toBe(30_000);

    const queue = buildPushRetryQueue(
      [rateLimited, transient, exhausted],
      '2026-12-15T15:10:00.000Z',
      4
    );
    expect(queue).toHaveLength(2);
    expect(queue[0].receiptId).toBe('r-503');
    expect(queue[0].nextAttempt).toBe(3);
    expect(queue[0].scheduledForIso).toBe('2026-12-15T15:10:30.000Z');
    expect(queue[1].receiptId).toBe('r-429');
    expect(queue[1].scheduledForIso).toBe('2026-12-15T15:10:45.000Z');
  });
});
