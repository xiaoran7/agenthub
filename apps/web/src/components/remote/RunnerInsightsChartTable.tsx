import type {
  RemoteUsageSeriesPoint,
  UsagePeriod,
} from "@agent-pulse/contracts/insights";
import {
  USAGE_PERIOD_OPTIONS,
  formatCompactTokens,
  formatSeriesBucketLabel,
  formatUsd,
} from "@xiaoran7/agenthub-remote-core/cache";

export type UsageChartMetric = "cost" | "tokens" | "calls";
export type UsageHeatmapRange = "16d" | "20w";

export interface UsageHeatDayRow {
  date: string;
  shortLabel: string;
  tokens: number;
  cost: number;
  calls: number;
}

export interface UsageTableRow {
  key: string;
  label: string;
  cost: number;
  tokens: number;
  calls: number;
}

const METRIC_LABELS: Record<UsageChartMetric, string> = {
  cost: "费用",
  tokens: "Tokens",
  calls: "调用",
};

export function getUsagePeriodLabel(period: UsagePeriod): string {
  return (
    USAGE_PERIOD_OPTIONS.find((opt) => opt.value === period)?.label ?? period
  );
}

export function getUsageMetricLabel(metric: UsageChartMetric): string {
  return METRIC_LABELS[metric];
}

function formatMetricValue(
  row: { cost: number; tokens: number; calls: number },
  metric: UsageChartMetric,
): string {
  if (metric === "cost") return formatUsd(row.cost);
  if (metric === "tokens") return `${formatCompactTokens(row.tokens)} tok`;
  return `${row.calls} 次`;
}

export function formatTrendChartSummary(
  series: ReadonlyArray<RemoteUsageSeriesPoint>,
  period: UsagePeriod,
  metric: UsageChartMetric,
): string {
  const periodLabel = getUsagePeriodLabel(period);
  const metricLabel = getUsageMetricLabel(metric);
  if (series.length === 0) {
    return `${periodLabel}按${metricLabel}统计，暂无趋势数据。`;
  }
  let totalCost = 0;
  let totalTokens = 0;
  let totalCalls = 0;
  let peak = series[0]!;
  const metricOf = (pt: RemoteUsageSeriesPoint) =>
    metric === "cost" ? pt.cost : metric === "tokens" ? pt.tokens : pt.calls;
  for (const pt of series) {
    totalCost += pt.cost;
    totalTokens += pt.tokens;
    totalCalls += pt.calls;
    if (metricOf(pt) > metricOf(peak)) {
      peak = pt;
    }
  }
  const totalText = formatMetricValue(
    { cost: totalCost, tokens: totalTokens, calls: totalCalls },
    metric,
  );
  const peakLabel = formatSeriesBucketLabel(peak.t, period);
  const peakText = formatMetricValue(peak, metric);
  return `${periodLabel}按${metricLabel}统计，共 ${series.length} 个时段，合计 ${totalText}，峰值 ${peakLabel}（${peakText}）。`;
}

export function formatHeatmapSummary(
  heatDays: ReadonlyArray<UsageHeatDayRow>,
  heatRange: UsageHeatmapRange,
): string {
  const rangeLabel = heatRange === "16d" ? "近 16 天" : "近 20 周";
  if (heatDays.length === 0) {
    return `${rangeLabel}暂无活跃记录。`;
  }
  let activeDays = 0;
  let totalTokens = 0;
  let totalCost = 0;
  let totalCalls = 0;
  let peak: UsageHeatDayRow | undefined;
  for (const day of heatDays) {
    totalTokens += day.tokens;
    totalCost += day.cost;
    totalCalls += day.calls;
    if (day.tokens > 0) {
      activeDays += 1;
      if (!peak || day.tokens > peak.tokens) {
        peak = day;
      }
    }
  }
  if (activeDays === 0 || !peak) {
    return `${rangeLabel}共 ${heatDays.length} 天，暂无活跃记录。`;
  }
  return `${rangeLabel}共 ${heatDays.length} 天，其中 ${activeDays} 天活跃，累计 ${formatCompactTokens(totalTokens)} tok、${formatUsd(totalCost)}、${totalCalls} 次调用；峰值日 ${peak.date}（${formatCompactTokens(peak.tokens)} tok）。`;
}

export interface UsageDataTableProps {
  id: string;
  caption: string;
  firstColHeader: string;
  rows: ReadonlyArray<UsageTableRow>;
}

export function UsageDataTable({
  id,
  caption,
  firstColHeader,
  rows,
}: UsageDataTableProps) {
  return (
    <div
      id={id}
      className="ri-data-table-wrap"
      role="region"
      aria-label={caption}
      tabIndex={0}
    >
      <table className="ri-data-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{firstColHeader}</th>
            <th scope="col">费用</th>
            <th scope="col">Tokens</th>
            <th scope="col">调用</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className="ri-num">
                {row.label}
              </th>
              <td className="ri-num">{formatUsd(row.cost)}</td>
              <td className="ri-num">{formatCompactTokens(row.tokens)}</td>
              <td className="ri-num">{row.calls} 次</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
