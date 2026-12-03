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
});
