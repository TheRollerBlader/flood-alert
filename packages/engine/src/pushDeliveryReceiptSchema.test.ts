import { describe, expect, it } from "vitest";
import {
  classifyPushHttpStatus,
  isPushDeliveryReceipt,
  shouldDeactivateSubscription,
  summarizePushBatchReceipts,
  type PushDeliveryReceipt,
} from "./pushDeliveryReceiptSchema";

describe("pushDeliveryReceiptSchema", () => {
  it("classifies Web Push HTTP status codes deterministically", () => {
    expect(classifyPushHttpStatus(201)).toBe("delivered");
    expect(classifyPushHttpStatus(410)).toBe("expired_gone");
    expect(classifyPushHttpStatus(429)).toBe("rate_limited");
    expect(classifyPushHttpStatus(503)).toBe("transient_retry");
    expect(classifyPushHttpStatus(400)).toBe("failed");
  });

  it("validates receipt payloads with strict runtime guards", () => {
    const valid: PushDeliveryReceipt = {
      receiptId: "rcpt-001",
      subscriptionEndpoint: "https://fcm.googleapis.com/fcm/send/abc123",
      crossingId: "prosper-coit-rd",
      dedupKey: "prosper-coit-rd:warning:2026-12-14",
      httpStatus: 201,
      status: "delivered",
      attempt: 1,
      dispatchedAtIso: "2026-12-14T14:30:00Z",
    };
    expect(isPushDeliveryReceipt(valid)).toBe(true);
    expect(
      isPushDeliveryReceipt({
        ...valid,
        subscriptionEndpoint: "http://insecure.example.com/push",
      })
    ).toBe(false);
    expect(
      isPushDeliveryReceipt({
        ...valid,
        httpStatus: 99,
      })
    ).toBe(false);
  });

  it("aggregates batch receipts and flags expired or chronically failing endpoints", () => {
    const receipts: PushDeliveryReceipt[] = [
      {
        receiptId: "r1",
        subscriptionEndpoint: "https://push.example.com/sub-1",
        crossingId: "c1",
        dedupKey: "k1",
        httpStatus: 201,
        status: "delivered",
        attempt: 1,
        dispatchedAtIso: "2026-12-14T14:31:00Z",
      },
      {
        receiptId: "r2",
        subscriptionEndpoint: "https://push.example.com/sub-2",
        crossingId: "c1",
        dedupKey: "k2",
        httpStatus: 410,
        status: "expired_gone",
        attempt: 1,
        dispatchedAtIso: "2026-12-14T14:31:00Z",
      },
      {
        receiptId: "r3",
        subscriptionEndpoint: "https://push.example.com/sub-3",
        crossingId: "c2",
        dedupKey: "k3",
        httpStatus: 429,
        status: "rate_limited",
        attempt: 2,
        retryAfterSec: 30,
        dispatchedAtIso: "2026-12-14T14:31:00Z",
      },
      {
        receiptId: "r4",
        subscriptionEndpoint: "https://push.example.com/sub-4",
        crossingId: "c2",
        dedupKey: "k4",
        httpStatus: 403,
        status: "failed",
        attempt: 5,
        dispatchedAtIso: "2026-12-14T14:31:00Z",
      },
    ];

    expect(shouldDeactivateSubscription(receipts[1])).toBe(true);
    expect(shouldDeactivateSubscription(receipts[0])).toBe(false);
    expect(shouldDeactivateSubscription(receipts[3], 4, 5)).toBe(true);

    const summary = summarizePushBatchReceipts(receipts, {
      "https://push.example.com/sub-4": 4,
    });
    expect(summary.totalAttempted).toBe(4);
    expect(summary.deliveredCount).toBe(1);
    expect(summary.expiredCount).toBe(1);
    expect(summary.retryableCount).toBe(1);
    expect(summary.permanentFailureCount).toBe(1);
    expect(summary.endpointsToDeactivate).toEqual([
      "https://push.example.com/sub-2",
      "https://push.example.com/sub-4",
    ]);
  });
});
