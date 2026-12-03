/**
 * End-to-end live polling orchestrator uniting USGS stream telemetry,
 * crossing hazard predictions, GeoJSON inundation summaries, and
 * cooldown-deduplicated Web Push notification dispatch batches.
 */

import {
  formatCrossingAlertMessage,
  mapHazardToSeverity,
  type HydrologyAlertPayload,
} from "./alertSchema";
import {
  buildInundationOverlayCollection,
  summarizeCorridorInundation,
  type InundationNetworkSummary,
} from "./inundationCorridorEngine";
import type { InundationOverlayCollection } from "./inundationOverlaySchema";
import { predictCrossings } from "./predict";
import type { CrossingPrediction, HazardStatus, Mode } from "./types";
import {
  fetchUsgsGaugeTelemetry,
  type GaugeTelemetryReading,
} from "./usgsStreamTelemetry";
import {
  buildWebPushPayload,
  isSubscriberEligible,
  type WebPushNotificationPayload,
  type WebPushSubscription,
} from "./webPushSubscriptionSchema";

export interface PollDispatchOptions {
  readonly mode?: Mode;
  readonly now?: Date;
  readonly fetchImpl?: typeof fetch;
  readonly subscriptions?: readonly WebPushSubscription[];
  readonly lastDispatchedAtByKey?: Readonly<Record<string, number>>;
  readonly cooldownMs?: number;
  readonly pushBaseUrl?: string;
  readonly customSegmentsById?: Readonly<Record<string, readonly [number, number][]>>;
}

export interface QueuedWebPushNotification {
  readonly subscriptionEndpoint: string;
  readonly crossingId: string;
  readonly dedupKey: string;
  readonly payload: WebPushNotificationPayload;
}

export interface LivePollDispatchResult {
  readonly polledAtIso: string;
  readonly mode: Mode;
  readonly gaugeReadings: readonly GaugeTelemetryReading[];
  readonly predictions: readonly CrossingPrediction[];
  readonly overlayCollection: InundationOverlayCollection;
  readonly networkSummary: InundationNetworkSummary;
  readonly triggeredAlerts: readonly HydrologyAlertPayload[];
  readonly queuedNotifications: readonly QueuedWebPushNotification[];
  readonly warnings: readonly string[];
}

function isHazardStatus(status: CrossingPrediction["status"]): status is HazardStatus {
  return status !== "unknown";
}

function toHydrologyAlert(
  prediction: CrossingPrediction,
  triggerTimeIso: string
): HydrologyAlertPayload | null {
  if (!isHazardStatus(prediction.status) || prediction.status === "clear") {
    return null;
  }

  const severity = mapHazardToSeverity(prediction.status);
  return {
    crossingId: prediction.id,
    crossingName: prediction.name,
    city: prediction.city,
    severity,
    hazardStatus: prediction.status,
    currentDepthInches: prediction.depthInches ?? 0,
    dischargeCfs: prediction.dischargeCfs ?? 0,
    triggerTimeIso,
    message: formatCrossingAlertMessage(prediction),
    actionRequired: severity === "warning" || severity === "emergency",
  };
}

/**
 * Polls crossing predictions + USGS stream gauges, aggregates the GeoJSON road
 * inundation corridor summary, and plans cooldown-deduplicated Web Push payloads.
 */
export async function pollAndDispatchAlerts(
  options: PollDispatchOptions = {}
): Promise<LivePollDispatchResult> {
  const mode = options.mode ?? "live";
  const now = options.now ?? new Date();
  const polledAtIso = now.toISOString();
  const nowMs = now.getTime();
  const cooldownMs = Math.max(0, options.cooldownMs ?? 30 * 60 * 1000);
  const warnings: string[] = [];

  const [predictions, gaugeReadings] = await Promise.all([
    predictCrossings(mode, { now, fetchImpl: options.fetchImpl }),
    mode === "live"
      ? fetchUsgsGaugeTelemetry(undefined, { fetchImpl: options.fetchImpl }).catch(
          (err: unknown) => {
            warnings.push(
              `USGS gauge telemetry poll failed: ${err instanceof Error ? err.message : String(err)}`
            );
            return [] as GaugeTelemetryReading[];
          }
        )
      : Promise.resolve([] as GaugeTelemetryReading[]),
  ]);

  const overlayCollection = buildInundationOverlayCollection(
    predictions,
    options.customSegmentsById,
    polledAtIso
  );
  const networkSummary = summarizeCorridorInundation(overlayCollection);

  const triggeredAlerts: HydrologyAlertPayload[] = [];
  for (const prediction of predictions) {
    const alert = toHydrologyAlert(prediction, polledAtIso);
    if (alert) {
      triggeredAlerts.push(alert);
    }
  }

  const queuedNotifications: QueuedWebPushNotification[] = [];
  const lastDispatched = options.lastDispatchedAtByKey ?? {};
  const subscriptions = options.subscriptions ?? [];

  for (const alert of triggeredAlerts) {
    for (const sub of subscriptions) {
      if (!isSubscriberEligible(sub, alert)) continue;

      const dedupKey = `${sub.endpoint}::${alert.crossingId}::${alert.severity}`;
      const previousSentMs = lastDispatched[dedupKey];
      if (
        typeof previousSentMs === "number" &&
        nowMs - previousSentMs < cooldownMs
      ) {
        continue;
      }

      queuedNotifications.push({
        subscriptionEndpoint: sub.endpoint,
        crossingId: alert.crossingId,
        dedupKey,
        payload: buildWebPushPayload(alert, options.pushBaseUrl),
      });
    }
  }

  return {
    polledAtIso,
    mode,
    gaugeReadings,
    predictions,
    overlayCollection,
    networkSummary,
    triggeredAlerts,
    queuedNotifications,
    warnings,
  };
}
