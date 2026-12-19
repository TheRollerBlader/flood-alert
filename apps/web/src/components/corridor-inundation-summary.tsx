import {
  buildInundationOverlayCollection,
  findNearestPassableCrossings,
  formatDepth,
  formatNumber,
  summarizeCorridorInundation,
  type CrossingPrediction,
} from "@flood/engine";

const SEGMENT_COLORS = [
  { key: "impassable", label: "Impassable", color: "#dc2626" },
  { key: "caution", label: "Caution", color: "#d97706" },
  { key: "open", label: "Open", color: "#15803d" },
  { key: "unmonitored", label: "Unmonitored", color: "#64748b" },
] as const;

export function CorridorInundationSummary({
  crossings,
}: {
  crossings: readonly CrossingPrediction[];
}) {
  const collection = buildInundationOverlayCollection(crossings);
  const summary = summarizeCorridorInundation(collection);
  const total = Math.max(1, summary.totalSegments);
  const activeCreeks = summary.creekCorridors.filter(
    (c) => c.impassableCount > 0 || c.cautionCount > 0,
  );

  const barSegments = SEGMENT_COLORS.reduce<
    Array<(typeof SEGMENT_COLORS)[number] & { count: number; xPct: number; widthPct: number }>
  >((acc, seg) => {
    const count = summary.countsByClosure[seg.key];
    const widthPct = (count / total) * 100;
    const prev = acc[acc.length - 1];
    const xPct = prev ? prev.xPct + prev.widthPct : 0;
    if (count > 0) {
      acc.push({ ...seg, count, xPct, widthPct });
    }
    return acc;
  }, []);

  return (
    <section
      aria-label="Corridor inundation network summary"
      className="border-b border-line bg-white/55 px-4 py-3"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[11px] font-semibold tracking-[0.14em] text-muted uppercase">
          Corridor Network
        </h3>
        <span className="text-xs font-medium text-ink">
          {formatNumber(summary.totalAffectedMiles, 2)} mi affected
        </span>
      </div>

      <svg
        viewBox="0 0 240 10"
        className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-200"
        role="img"
        aria-label={`Road segment status: ${summary.countsByClosure.impassable} impassable, ${summary.countsByClosure.caution} caution, ${summary.countsByClosure.open} open`}
      >
        {barSegments.map((seg) => (
          <rect
            key={seg.key}
            x={(seg.xPct / 100) * 240}
            y={0}
            width={Math.max(2, (seg.widthPct / 100) * 240)}
            height={10}
            fill={seg.color}
          />
        ))}
      </svg>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
        <span>{summary.countsByClosure.impassable} impassable</span>
        <span>{summary.countsByClosure.caution} caution</span>
        <span>{summary.countsByClosure.open} open</span>
      </div>

      {activeCreeks.length > 0 ? (
        <ul className="mt-2 space-y-1 border-t border-line/70 pt-2 text-xs">
          {activeCreeks.slice(0, 2).map((creek) => (
            <li key={creek.creekName} className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-ink">{creek.creekName}</span>
              <span className="shrink-0 text-muted">
                {creek.impassableCount} closed
                {creek.maxDepthFeet != null ? ` · max ${formatDepth(creek.maxDepthFeet).feet}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function NearestDetoursCard({
  crossing,
  allCrossings,
  onSelect,
}: {
  crossing: CrossingPrediction;
  allCrossings: readonly CrossingPrediction[];
  onSelect: (id: string) => void;
}) {
  if (crossing.status === "clear") return null;

  const detours = findNearestPassableCrossings(crossing, allCrossings, 2);
  if (detours.length === 0) return null;

  return (
    <section
      aria-label="Nearest passable crossings"
      className="rounded-lg border border-line bg-white/60 p-3"
    >
      <h3 className="text-xs font-semibold tracking-[0.14em] text-muted uppercase">
        Nearest Clear Detours
      </h3>
      <ul className="mt-2 space-y-1.5">
        {detours.map(({ crossing: alt, distanceMiles }) => (
          <li key={alt.id}>
            <button
              type="button"
              onClick={() => onSelect(alt.id)}
              className="flex w-full items-center justify-between gap-2 rounded-md border border-line/80 bg-white px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-slate-50"
            >
              <span className="min-w-0 truncate font-semibold text-ink">{alt.name}</span>
              <span className="shrink-0 font-medium text-brand">
                {formatNumber(distanceMiles, 1)} mi
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
