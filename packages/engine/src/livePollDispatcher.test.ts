import { describe, expect, it } from "vitest";
import { clearDataCache } from "./cache";
import { pollAndDispatchAlerts } from "./livePollDispatcher";
import type { WebPushSubscription } from "./webPushSubscriptionSchema";

const SUBSCRIPTIONS: readonly WebPushSubscription[] = [
  {
    endpoint: "https://push.example.com/prosper-driver",
    keys: { p256dh: "p256dh-prosper", auth: "auth-prosper" },
    userCityFilter: "Prosper",
    minSeverityThreshold: "watch",
  },
  {
    endpoint: "https://push.example.com/mckinney-driver",
    keys: { p256dh: "p256dh-mckinney", auth: "auth-mckinney" },
    userCityFilter: "McKinney",
    minSeverityThreshold: "emergency",
  },
];

function makeLiveFetch(options: { failUsgs?: boolean } = {}): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.includes("waterservices.usgs.gov")) {
      if (options.failUsgs) {
        throw new Error("USGS upstream timeout");
      }
      const sites = ["08059800", "08051500", "08052800"];
      const timeSeries = sites.flatMap((site) => [
        {
          sourceInfo: { siteCode: [{ value: site }] },
          variable: { variableCode: [{ value: "00065" }] },
          values: [
            {
              value: [
                { dateTime: "2026-12-03T14:00:00Z", value: "16.5" },
                { dateTime: "2026-12-03T15:00:00Z", value: "18.2" },
              ],
            },
          ],
        },
        {
          sourceInfo: { siteCode: [{ value: site }] },
          variable: { variableCode: [{ value: "00060" }] },
          values: [
            {
              value: [{ dateTime: "2026-12-03T15:00:00Z", value: "4200" }],
            },
          ],
        },
      ]);
      return new Response(JSON.stringify({ value: { timeSeries } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.includes("api.weather.gov/points")) {
      return new Response(
        JSON.stringify({
          properties: { forecastGridData: "https://api.weather.gov/gridpoints/FWD/80,110" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("api.weather.gov/gridpoints")) {
      return new Response(
        JSON.stringify({
          properties: {
            quantitativePrecipitation: {
              values: [{ validTime: "2026-12-03T14:00:00+00:00/PT1H", value: 38.1 }],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;
}

describe("pollAndDispatchAlerts", () => {
  it("runs demo mode end-to-end and respects city filter and cooldown deduplication", async () => {
    clearDataCache();
    const now = new Date("2026-12-03T15:00:00.000Z");

    const first = await pollAndDispatchAlerts({
      mode: "demo",
      now,
      subscriptions: SUBSCRIPTIONS,
    });

    expect(first.overlayCollection.type).toBe("FeatureCollection");
    expect(first.networkSummary.totalSegments).toBe(first.predictions.length);
    expect(first.triggeredAlerts.length).toBeGreaterThan(0);

    const prosperAlerts = first.triggeredAlerts.filter((a) => a.city === "Prosper");
    expect(prosperAlerts.length).toBeGreaterThan(0);

    const prosperNotifs = first.queuedNotifications.filter(
      (n) => n.subscriptionEndpoint === "https://push.example.com/prosper-driver"
    );
    expect(prosperNotifs).toHaveLength(prosperAlerts.length);

    // Cooldown suppresses immediate duplicate notifications
    const dedupMap: Record<string, number> = {};
    for (const notif of first.queuedNotifications) {
      dedupMap[notif.dedupKey] = now.getTime();
    }

    const second = await pollAndDispatchAlerts({
      mode: "demo",
      now: new Date(now.getTime() + 5 * 60 * 1000),
      subscriptions: SUBSCRIPTIONS,
      lastDispatchedAtByKey: dedupMap,
      cooldownMs: 30 * 60 * 1000,
    });
    expect(second.queuedNotifications).toHaveLength(0);
  });

  it("polls live USGS and NWS endpoints and degrades gracefully on telemetry failure", async () => {
    clearDataCache();
    const live = await pollAndDispatchAlerts({
      mode: "live",
      now: new Date("2026-12-03T15:00:00.000Z"),
      fetchImpl: makeLiveFetch(),
      subscriptions: SUBSCRIPTIONS,
    });

    expect(live.warnings).toHaveLength(0);
    expect(live.gaugeReadings).toHaveLength(3);
    expect(live.predictions.length).toBeGreaterThan(0);

    clearDataCache();
    const degraded = await pollAndDispatchAlerts({
      mode: "live",
      now: new Date("2026-12-03T15:00:00.000Z"),
      fetchImpl: makeLiveFetch({ failUsgs: true }),
    });
    expect(degraded.gaugeReadings).toHaveLength(0);
    expect(degraded.warnings[0]).toContain("USGS gauge telemetry poll failed");
  });

  it("dispatches again at exact cooldown boundary and supports customSegmentsById and pushBaseUrl", async () => {
    clearDataCache();
    const t0 = new Date("2026-12-03T15:00:00.000Z");
    const cooldownMs = 30 * 60 * 1000;

    const first = await pollAndDispatchAlerts({
      mode: "demo",
      now: t0,
      subscriptions: SUBSCRIPTIONS,
      pushBaseUrl: "https://flood.prosper.example",
    });
    expect(first.queuedNotifications.length).toBeGreaterThan(0);

    const dedupMap: Record<string, number> = {};
    for (const notif of first.queuedNotifications) {
      dedupMap[notif.dedupKey] = t0.getTime();
      expect(notif.payload.data.url).toContain("https://flood.prosper.example");
    }

    // At exactly t0 + cooldownMs (nowMs - previousSentMs === cooldownMs), alerts re-dispatch
    const atBoundary = await pollAndDispatchAlerts({
      mode: "demo",
      now: new Date(t0.getTime() + cooldownMs),
      subscriptions: SUBSCRIPTIONS,
      lastDispatchedAtByKey: dedupMap,
      cooldownMs,
      customSegmentsById: {
        [first.predictions[0].id]: [
          [-96.81, 33.23],
          [-96.80, 33.23],
        ],
      },
    });
    expect(atBoundary.queuedNotifications).toHaveLength(first.queuedNotifications.length);
    const customFeature = atBoundary.overlayCollection.features.find(
      (f) => f.properties.crossingId === first.predictions[0].id
    );
    expect(customFeature?.geometry.coordinates).toEqual([
      [-96.81, 33.23],
      [-96.80, 33.23],
    ]);

    // Non-Error rejection in USGS fetch still degrades gracefully with string warning
    clearDataCache();
    const nonErrorFetch = (async (input: Parameters<typeof fetch>[0]) => {
      if (String(input).includes("waterservices.usgs.gov")) {
        throw "raw-string-timeout";
      }
      return makeLiveFetch()(input);
    }) as typeof fetch;

    const nonErrorResult = await pollAndDispatchAlerts({
      mode: "live",
      now: t0,
      fetchImpl: nonErrorFetch,
    });
    expect(nonErrorResult.gaugeReadings).toHaveLength(0);
    expect(nonErrorResult.warnings[0]).toContain("raw-string-timeout");
  });
});
