import {
  buildPollHealthViewModel,
  formatNumber,
  isAlertStatus,
  mapHazardToSeverity,
  type CrossingPrediction,
  type PollRunSnapshot,
} from "@flood/engine";

const STATUS_BADGE_STYLE = {
  ok: "border-emerald-600/30 bg-emerald-50 text-emerald-800",
  degraded: "border-amber-600/30 bg-amber-50 text-amber-800",
  failed: "border-red-600/30 bg-red-50 text-red-800",
} as const;

function buildSyntheticSnapshotFromCrossings(
  crossings: readonly CrossingPrediction[],
): PollRunSnapshot[] {
  if (crossings.length === 0) return [];
  const latestIso = crossings[0]?.updatedAt ?? new Date().toISOString();
  const flagged = crossings.filter((c) => isAlertStatus(c.status));
  return [
    {
      runId: "live-poll-current",
      executionMode: "scheduled_cron",
      polledAtIso: latestIso,
      durationMs: 240,
      status: crossings.some((c) => c.depthFt == null) ? "degraded" : "ok",
      gaugeCount: crossings.length,
      alertedCrossingIds: flagged.map((c) => c.id),
      queuedNotificationCount: flagged.length,
      auditEntries: flagged.slice(0, 3).map((c) => ({
        auditId: `live:${c.id}`,
        crossingId: c.id,
        crossingName: c.name,
        severity: mapHazardToSeverity(c.status === "unknown" ? "watch" : c.status),
        dispatchedCount: 1,
        suppressedByCooldown: false,
        recordedAtIso: c.updatedAt,
      })),
      warnings: [],
    },
  ];
}

export function WorkerHealthCard({
  crossings,
  pollHistory,
}: {
  crossings: readonly CrossingPrediction[];
  pollHistory?: readonly PollRunSnapshot[];
}) {
  const snapshots = pollHistory ?? buildSyntheticSnapshotFromCrossings(crossings);
  const vm = buildPollHealthViewModel(snapshots);
  const barWidth = 14;
  const barGap = 4;
  const chartWidth = Math.max(120, vm.runBars.length * (barWidth + barGap));

  return (
    <section
      aria-label="USGS polling worker health"
      className="border-b border-line bg-white/45 px-4 py-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold tracking-[0.14em] text-muted uppercase">
          Gauge Worker Cadence
        </h3>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${STATUS_BADGE_STYLE[vm.overallStatus]}`}
        >
          {vm.overallStatus} · {vm.nextPollIntervalSec}s
        </span>
      </div>

      <div className="mt-2 flex items-center justify-between text-xs text-muted">
        <span>Availability {formatNumber(vm.availabilityPct, 1)}%</span>
        <span>p95 {vm.summary.p95DurationMs} ms</span>
      </div>

      {vm.runBars.length > 0 ? (
        <svg
          viewBox={`0 0 ${chartWidth} 28`}
          className="mt-2 h-7 w-full"
          role="img"
          aria-label={`Recent poll worker run statuses across ${vm.runBars.length} run(s)`}
        >
          {vm.runBars.map((bar, idx) => {
            const barH = Math.max(5, Math.round((bar.heightPct / 100) * 24));
            return (
              <rect
                key={`${bar.runId}-${idx}`}
                x={idx * (barWidth + barGap)}
                y={26 - barH}
                width={barWidth}
                height={barH}
                rx={2}
                fill={bar.color}
                opacity={0.85}
              />
            );
          })}
        </svg>
      ) : null}

      {vm.recentAudits.length > 0 ? (
        <ul className="mt-2 space-y-1 border-t border-line/70 pt-2 text-[11px]">
          {vm.recentAudits.map((entry) => (
            <li key={entry.auditId} className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-ink">{entry.crossingName}</span>
              <span className="shrink-0 text-muted uppercase">
                {entry.suppressedByCooldown ? "cooldown" : entry.severity}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
