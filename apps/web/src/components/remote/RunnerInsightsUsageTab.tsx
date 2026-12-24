import { useId, useMemo, useState } from "react";
import type {
  RemoteUsageDigest,
  RemoteUsageRankRow,
  RemoteUsageSummaryRunnerItem,
  UsagePeriod,
} from "@agent-pulse/contracts/insights";
import {
  USAGE_PERIOD_OPTIONS,
  formatCacheHitRate,
  formatCompactTokens,
  formatSeriesBucketLabel,
  formatSyncTimestamp,
  formatOutputSpeed,
  formatUsd,
  staleReasonLabel,
} from "@xiaoran7/agenthub-remote-core/cache";
import { useRovingTablist } from "../../lib/useRovingTablist";
import {
  SegmentedToggleGroup,
  type SegmentedToggleOption,
} from "./SegmentedToggleGroup";
import {
  UsageDataTable,
  formatHeatmapSummary,
  formatTrendChartSummary,
  getUsageMetricLabel,
  getUsagePeriodLabel,
  type UsageChartMetric,
  type UsageHeatmapRange,
} from "./RunnerInsightsChartTable";

const USAGE_PERIOD_TABS: readonly UsagePeriod[] = USAGE_PERIOD_OPTIONS.map(
  (opt) => opt.value,
);

const CHART_METRIC_OPTIONS: ReadonlyArray<
  SegmentedToggleOption<UsageChartMetric>
> = [
  { value: "cost", label: "费用" },
  { value: "tokens", label: "Tokens" },
  { value: "calls", label: "调用" },
];

const HEATMAP_RANGE_OPTIONS: ReadonlyArray<
  SegmentedToggleOption<UsageHeatmapRange>
> = [
  { value: "16d", label: "16 天" },
  { value: "20w", label: "20 周" },
];

export interface RunnerInsightsUsageTabProps {
  period: UsagePeriod;
  onPeriodChange: (next: UsagePeriod) => void;
  digest: RemoteUsageDigest | undefined;
  summaryRunners?: RemoteUsageSummaryRunnerItem[] | undefined;
  selectedRunnerId: string;
  onSelectRunner: (runnerId: string) => void;
  stale: boolean;
  staleReason?: string | undefined;
  cachedAt?: string | undefined;
  loading: boolean;
  indexing: boolean;
  error?: string | undefined;
  onRefresh: () => void;
}

function heatLevel(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  // Sqrt scaling keeps mid-usage days distinct when one day has a massive spike.
  const ratio = Math.sqrt(value / max);
  if (ratio >= 0.78) return 4;
  if (ratio >= 0.52) return 3;
  if (ratio >= 0.28) return 2;
  return 1;
}

export type UsageMetric = "cost" | "tokens" | "calls";

export function usageMetricNumber(
  row: { cost: number; tokens: number; calls: number },
  metric: UsageMetric,
): number {
  if (metric === "cost") return row.cost;
  if (metric === "tokens") return row.tokens;
  return row.calls;
}

export function sortUsageRowsByMetric<
  T extends { cost: number; tokens: number; calls: number },
>(rows: ReadonlyArray<T>, metric: UsageMetric): T[] {
  return [...rows].sort((a, b) => {
    if (metric === "tokens") {
      return b.tokens - a.tokens || b.cost - a.cost || b.calls - a.calls;
    }
    if (metric === "calls") {
      return b.calls - a.calls || b.tokens - a.tokens || b.cost - a.cost;
    }
    return b.cost - a.cost || b.tokens - a.tokens || b.calls - a.calls;
  });
}

export function formatUsageMetricPair(
  row: { cost: number; tokens: number; calls: number },
  metric: UsageMetric,
): string {
  if (metric === "tokens") {
    return `${formatCompactTokens(row.tokens)} · ${formatUsd(row.cost)}`;
  }
  if (metric === "calls") {
    return `${row.calls} 次 · ${formatCompactTokens(row.tokens)}`;
  }
  return `${formatUsd(row.cost)} · ${formatCompactTokens(row.tokens)}`;
}

function RankCard({
  title,
  rows,
  totalCost,
  metric,
}: {
  title: string;
  rows: RemoteUsageRankRow[];
  totalCost: number;
  metric: UsageMetric;
}) {
  const effectiveMetric: UsageMetric =
    metric === "cost" && totalCost <= 0 ? "tokens" : metric;
  const sortedRows = useMemo(
    () => sortUsageRowsByMetric(rows, effectiveMetric),
    [rows, effectiveMetric],
  );
  const maxVal = Math.max(
    ...sortedRows.map((r) => usageMetricNumber(r, effectiveMetric)),
    1e-6,
  );
  return (
    <section className="ri-card">
      <div className="ri-card-head">
        <h3>{title}</h3>
        <span className="ri-muted">{sortedRows.length} 项</span>
      </div>
      {sortedRows.length === 0 ? (
        <div className="ri-empty-inline">该周期暂无记录</div>
      ) : (
        <div className="ri-rank-list">
          {sortedRows.slice(0, 10).map((row) => {
            const val = usageMetricNumber(row, effectiveMetric);
            const pct =
              val <= 0 ? 0 : Math.min(100, Math.max(1.5, (val / maxVal) * 100));
            return (
              <div className="ri-rank-item" key={row.id}>
                <div className="ri-rank-top">
                  <span className="ri-rank-name" title={row.name}>
                    {row.name}
                  </span>
                  <span className="ri-rank-val ri-num">
                    {formatUsageMetricPair(row, effectiveMetric)}
                  </span>
                </div>
                <div className="ri-bar-track">
                  <div
                    className="ri-bar-fill"
                    style={{ width: `${pct.toFixed(1)}%` }}
                  />
                </div>
                <div className="ri-rank-sub ri-num">
                  <span>{row.calls} 次调用</span>
                  <span>
                    缓存{" "}
                    {formatCacheHitRate(
                      row.input,
                      row.cache_read,
                      row.cache_write,
                    )}
                  </span>
                  {row.errors > 0 && (
                    <span className="ri-warn">{row.errors} 失败</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function RunnerInsightsUsageTab({
  period,
  onPeriodChange,
  digest,
  summaryRunners,
  selectedRunnerId,
  onSelectRunner,
  stale,
  staleReason,
  cachedAt,
  loading,
  indexing,
  error,
  onRefresh,
}: RunnerInsightsUsageTabProps) {
  const [metric, setMetric] = useState<UsageChartMetric>("cost");
  const [heatRange, setHeatRange] = useState<UsageHeatmapRange>("20w");
  const [showTrendTable, setShowTrendTable] = useState(false);
  const [showHeatTable, setShowHeatTable] = useState(false);
  const chartIdPrefix = useId();
  const trendSummaryId = `${chartIdPrefix}-trend-summary`;
  const trendTableId = `${chartIdPrefix}-trend-table`;
  const heatSummaryId = `${chartIdPrefix}-heat-summary`;
  const heatTableId = `${chartIdPrefix}-heat-table`;

  const seriesMax = useMemo(() => {
    if (!digest || digest.series.length === 0) return 1;
    const vals = digest.series.map((p) =>
      metric === "cost" ? p.cost : metric === "tokens" ? p.tokens : p.calls,
    );
    return Math.max(...vals, 1e-6);
  }, [digest, metric]);

  const heatDays = useMemo(() => {
    if (!digest) return [];
    const byDate = new Map(digest.heat.map((d) => [d.date, d]));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const totalDays = heatRange === "16d" ? 16 : 140;
    const list: Array<{
      date: string;
      shortLabel: string;
      tokens: number;
      cost: number;
      calls: number;
    }> = [];
    for (let i = totalDays - 1; i >= 0; i -= 1) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const hit = byDate.get(iso);
      list.push({
        date: iso,
        shortLabel: `${d.getMonth() + 1}/${d.getDate()}`,
        tokens: hit?.tokens ?? 0,
        cost: hit?.cost ?? 0,
        calls: hit?.calls ?? 0,
      });
    }
    return list;
  }, [digest, heatRange]);

  const heatMax = useMemo(
    () => Math.max(...heatDays.map((d) => d.tokens), 1),
    [heatDays],
  );
  const heatActiveCount = useMemo(
    () => heatDays.filter((d) => d.tokens > 0).length,
    [heatDays],
  );
  const trendSummary = useMemo(
    () => formatTrendChartSummary(digest?.series ?? [], period, metric),
    [digest?.series, period, metric],
  );
  const heatSummary = useMemo(
    () => formatHeatmapSummary(heatDays, heatRange),
    [heatDays, heatRange],
  );
  const trendTableRows = useMemo(
    () =>
      (digest?.series ?? []).map((pt, idx) => ({
        key: `${pt.t}-${idx}`,
        label: formatSeriesBucketLabel(pt.t, period),
        cost: pt.cost,
        tokens: pt.tokens,
        calls: pt.calls,
      })),
    [digest?.series, period],
  );
  const heatTableRows = useMemo(
    () =>
      heatDays.map((day) => ({
        key: day.date,
        label: day.date,
        cost: day.cost,
        tokens: day.tokens,
        calls: day.calls,
      })),
    [heatDays],
  );

  const runnerShares = useMemo(() => {
    if (selectedRunnerId !== "all" || !summaryRunners) return [];
    const effectiveMetric: UsageMetric =
      metric === "cost" && (digest?.cost ?? 0) <= 0 ? "tokens" : metric;
    return [...summaryRunners].sort((a, b) => {
      const av = a.usage ? usageMetricNumber(a.usage, effectiveMetric) : -1;
      const bv = b.usage ? usageMetricNumber(b.usage, effectiveMetric) : -1;
      return bv - av || (b.usage?.tokens ?? 0) - (a.usage?.tokens ?? 0);
    });
  }, [selectedRunnerId, summaryRunners, metric, digest?.cost]);

  const { getTabProps } = useRovingTablist<UsagePeriod>({
    tabs: USAGE_PERIOD_TABS,
    activeTab: period,
    onSelectTab: onPeriodChange,
    hasPanel: false,
  });

  return (
    <div className="ri-stack">
      <div className="ri-toolbar">
        <div className="ri-segmented" role="tablist" aria-label="统计周期">
          {USAGE_PERIOD_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              {...getTabProps(opt.value)}
              className={`ri-seg-btn${period === opt.value ? " active" : ""}`}
              onClick={() => onPeriodChange(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ri-action-btn"
          onClick={onRefresh}
          disabled={loading}
        >
          {loading ? "同步中…" : "立即刷新"}
        </button>
      </div>

      {indexing && (
        <div className="ri-muted" role="status">
          电脑正在整理历史用量，完成后会自动显示。
        </div>
      )}

      {stale && (
        <div className="ri-banner ri-banner-warn" role="status">
          <span>
            {staleReasonLabel(staleReason)} · 当前展示最近一次缓存快照
            {cachedAt ? `（同步于 ${formatSyncTimestamp(cachedAt)}）` : ""}
          </span>
        </div>
      )}

      {error && (
        <div className="ri-banner ri-banner-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {loading && !digest ? (
        <div className="ri-kpi-grid" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="ri-kpi-card ri-skeleton" />
          ))}
        </div>
      ) : digest ? (
        <>
          <div className="ri-kpi-grid">
            <div className="ri-kpi-card">
              <div className="ri-kpi-label">估算费用</div>
              <div className="ri-kpi-value ri-num">
                {formatUsd(digest.cost)}
              </div>
              <div className="ri-kpi-sub ri-num">
                {digest.from && digest.to
                  ? `${digest.from} 至 ${digest.to}`
                  : "按模型费率表核算"}
              </div>
            </div>
            <div className="ri-kpi-card">
              <div className="ri-kpi-label">净消耗 Tokens</div>
              <div className="ri-kpi-value ri-num">
                {formatCompactTokens(digest.tokens)}
              </div>
              <div className="ri-kpi-sub ri-num">
                入 {formatCompactTokens(digest.input)} · 出{" "}
                {formatCompactTokens(digest.output)}
              </div>
            </div>
            <div className="ri-kpi-card">
              <div className="ri-kpi-label">调用与会话</div>
              <div className="ri-kpi-value ri-num">{digest.calls}</div>
              <div className="ri-kpi-sub ri-num">
                {digest.sessions} 会话
                {digest.errors > 0 ? ` · ${digest.errors} 失败` : " · 无失败"}
              </div>
            </div>
            <div className="ri-kpi-card">
              <div className="ri-kpi-label">缓存命中与速度</div>
              <div className="ri-kpi-value ri-num">
                {formatCacheHitRate(
                  digest.input,
                  digest.cache_read,
                  digest.cache_write,
                )}
              </div>
              <div className="ri-kpi-sub ri-num">
                {(() => {
                  const spd = formatOutputSpeed(digest);
                  return `${spd.label} ${spd.value}`;
                })()}
              </div>
            </div>
          </div>

          {runnerShares.length > 0 && (
            <section className="ri-card">
              <div className="ri-card-head">
                <h3>各电脑消耗分布</h3>
                <span className="ri-muted">点击切换单机视角</span>
              </div>
              <div className="ri-runner-share-list">
                {runnerShares.map((item) => {
                  const shareMetric: UsageMetric =
                    metric === "cost" && digest.cost <= 0 ? "tokens" : metric;
                  const totalVal = Math.max(
                    usageMetricNumber(digest, shareMetric),
                    1e-6,
                  );
                  const rowVal = item.usage
                    ? usageMetricNumber(item.usage, shareMetric)
                    : 0;
                  const pct =
                    rowVal > 0
                      ? Math.max(4, Math.round((rowVal / totalVal) * 100))
                      : 0;
                  return (
                    <button
                      key={item.runner}
                      type="button"
                      className="ri-runner-share-row"
                      onClick={() => onSelectRunner(item.runner)}
                    >
                      <div className="ri-rank-top">
                        <span className="ri-runner-title">
                          <span
                            className={`ri-dot ${item.online ? "online" : "offline"}`}
                          />
                          {item.device_name ||
                            `Runner · ${item.runner.slice(-6)}`}
                          {item.stale && (
                            <span className="ri-pill ri-pill-muted">
                              {item.usage
                                ? "缓存"
                                : staleReasonLabel(item.stale_reason)}
                            </span>
                          )}
                        </span>
                        <span className="ri-rank-val ri-num">
                          {item.usage
                            ? formatUsageMetricPair(
                                item.usage,
                                metric === "cost" && digest.cost <= 0
                                  ? "tokens"
                                  : metric,
                              )
                            : "暂无数据"}
                        </span>
                      </div>
                      <div className="ri-bar-track">
                        <div
                          className="ri-bar-fill"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section className="ri-card">
            <div className="ri-card-head">
              <h3>消耗趋势</h3>
              <div className="ri-card-head-actions">
                <SegmentedToggleGroup
                  label="消耗趋势指标"
                  options={CHART_METRIC_OPTIONS}
                  value={metric}
                  onChange={setMetric}
                  size="sm"
                />
                {digest.series.length > 0 && (
                  <button
                    type="button"
                    className="ri-chart-table-toggle"
                    aria-expanded={showTrendTable}
                    aria-controls={trendTableId}
                    onClick={() => setShowTrendTable((prev) => !prev)}
                  >
                    {showTrendTable ? "收起数据表" : "查看数据表"}
                  </button>
                )}
              </div>
            </div>
            <p id={trendSummaryId} className="ri-chart-summary ri-num">
              {trendSummary}
            </p>
            {digest.series.length === 0 ? (
              <div className="ri-empty-inline">该周期内暂无趋势数据</div>
            ) : (
              <>
                <div
                  className="ri-chart-wrap"
                  role="region"
                  aria-label="消耗趋势图"
                  aria-describedby={trendSummaryId}
                >
                  <div className="ri-chart-bars">
                    {digest.series.map((pt, idx) => {
                      const val =
                        metric === "cost"
                          ? pt.cost
                          : metric === "tokens"
                            ? pt.tokens
                            : pt.calls;
                      const h = Math.max(
                        val > 0 ? 6 : 2,
                        Math.round((val / seriesMax) * 100),
                      );
                      const label = formatSeriesBucketLabel(pt.t, period);
                      const tip = `${label} · ${formatUsd(pt.cost)} · ${formatCompactTokens(pt.tokens)} tok · ${pt.calls} 次`;
                      return (
                        <div
                          className="ri-chart-col"
                          key={`${pt.t}-${idx}`}
                          title={tip}
                        >
                          <div className="ri-chart-bar-box">
                            <div
                              className={`ri-chart-bar${val === 0 ? " zero" : ""}`}
                              style={{ height: `${h}%` }}
                            />
                          </div>
                          {(idx === 0 ||
                            idx === digest.series.length - 1 ||
                            idx %
                              Math.max(
                                1,
                                Math.ceil(digest.series.length / 6),
                              ) ===
                              0) && (
                            <span className="ri-chart-label ri-num">
                              {label}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
                {showTrendTable && (
                  <UsageDataTable
                    id={trendTableId}
                    caption={`消耗趋势数据表（${getUsagePeriodLabel(period)} · 按${getUsageMetricLabel(metric)}查看）`}
                    firstColHeader="时段"
                    rows={trendTableRows}
                  />
                )}
              </>
            )}
          </section>

          <div className="ri-two-col">
            <RankCard
              title="模型消耗排行"
              rows={digest.by.model}
              totalCost={digest.cost}
              metric={metric}
            />
            <RankCard
              title="智能体分布"
              rows={digest.by.agent}
              totalCost={digest.cost}
              metric={metric}
            />
          </div>

          <section className="ri-card">
            <div className="ri-card-head">
              <div>
                <h3>
                  {heatRange === "16d"
                    ? "近 16 天活跃热力图"
                    : "近 20 周活跃热力图"}
                </h3>
                <span className="ri-muted ri-num">
                  {heatActiveCount} / {heatDays.length} 天活跃
                </span>
              </div>
              <div className="ri-card-head-actions">
                <SegmentedToggleGroup
                  label="活跃热力图时间范围"
                  options={HEATMAP_RANGE_OPTIONS}
                  value={heatRange}
                  onChange={setHeatRange}
                  size="sm"
                />
                {heatDays.length > 0 && (
                  <button
                    type="button"
                    className="ri-chart-table-toggle"
                    aria-expanded={showHeatTable}
                    aria-controls={heatTableId}
                    onClick={() => setShowHeatTable((prev) => !prev)}
                  >
                    {showHeatTable ? "收起数据表" : "查看数据表"}
                  </button>
                )}
              </div>
            </div>
            <p id={heatSummaryId} className="ri-chart-summary ri-num">
              {heatSummary}
            </p>
            {heatRange === "16d" ? (
              <div
                className="ri-heat-grid-16d"
                role="region"
                aria-label="近 16 天每日 Token 活跃热力图"
                aria-describedby={heatSummaryId}
              >
                {heatDays.map((day) => {
                  const lv = heatLevel(day.tokens, heatMax);
                  return (
                    <div
                      key={day.date}
                      className={`ri-heat-tile lv-${lv}`}
                      title={`${day.date} · ${formatUsd(day.cost)} · ${formatCompactTokens(day.tokens)} tok · ${day.calls} 次`}
                    >
                      <span className="ri-heat-tile-date ri-num">
                        {day.shortLabel}
                      </span>
                      <span className="ri-heat-tile-val ri-num">
                        {day.tokens > 0 ? formatCompactTokens(day.tokens) : "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                className="ri-heat-grid"
                role="region"
                aria-label="近 20 周每日 Token 活跃热力图"
                aria-describedby={heatSummaryId}
              >
                {heatDays.map((day) => (
                  <span
                    key={day.date}
                    className={`ri-heat-cell lv-${heatLevel(day.tokens, heatMax)}`}
                    title={`${day.date} · ${formatUsd(day.cost)} · ${formatCompactTokens(day.tokens)} tok · ${day.calls} 次`}
                  />
                ))}
              </div>
            )}
            <div className="ri-heat-legend">
              <span className="ri-muted">少</span>
              {[0, 1, 2, 3, 4].map((lv) => (
                <span key={lv} className={`ri-heat-cell lv-${lv}`} />
              ))}
              <span className="ri-muted">多</span>
            </div>
            {showHeatTable && heatDays.length > 0 && (
              <UsageDataTable
                id={heatTableId}
                caption={
                  heatRange === "16d"
                    ? "近 16 天活跃热力图数据表"
                    : "近 20 周活跃热力图数据表"
                }
                firstColHeader="日期"
                rows={heatTableRows}
              />
            )}
          </section>

          {digest.session_rows.length > 0 &&
            (() => {
              const effectiveSessionMetric: UsageMetric =
                metric === "cost" && digest.cost <= 0 ? "tokens" : metric;
              return (
                <section className="ri-card">
                  <div className="ri-card-head">
                    <h3>
                      高消耗会话 Top {Math.min(12, digest.session_rows.length)}
                    </h3>
                    <span className="ri-muted">
                      {effectiveSessionMetric === "tokens"
                        ? "按 Tokens 排序"
                        : effectiveSessionMetric === "calls"
                          ? "按调用排序"
                          : "按费用排序"}
                    </span>
                  </div>
                  <div className="ri-session-list">
                    {sortUsageRowsByMetric(
                      digest.session_rows,
                      effectiveSessionMetric,
                    )
                      .slice(0, 12)
                      .map((s, idx) => (
                        <div className="ri-session-row" key={`${s.id}-${idx}`}>
                          <div className="ri-session-main">
                            <span className="ri-session-label" title={s.label}>
                              {s.label}
                            </span>
                            <div className="ri-session-meta">
                              <span className="ri-pill">
                                {s.agent_name || s.agent}
                              </span>
                              {s.workspace && s.workspace !== s.label && (
                                <span className="ri-muted">{s.workspace}</span>
                              )}
                              {s.model && (
                                <span className="ri-muted ri-mono">
                                  {s.model}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="ri-session-stats ri-num">
                            <strong>
                              {effectiveSessionMetric === "tokens"
                                ? formatCompactTokens(s.tokens)
                                : effectiveSessionMetric === "calls"
                                  ? `${s.calls} 次`
                                  : formatUsd(s.cost)}
                            </strong>
                            <span className="ri-muted">
                              {effectiveSessionMetric === "tokens"
                                ? `${formatUsd(s.cost)} · ${s.calls} 次`
                                : effectiveSessionMetric === "calls"
                                  ? `${formatCompactTokens(s.tokens)} · ${formatUsd(s.cost)}`
                                  : `${formatCompactTokens(s.tokens)} · ${s.calls} 次`}
                            </span>
                          </div>
                        </div>
                      ))}
                  </div>
                </section>
              );
            })()}
        </>
      ) : summaryRunners && summaryRunners.length > 0 ? (
        (() => {
          const singleMode = selectedRunnerId !== "all";
          const visibleRows = singleMode
            ? summaryRunners.filter((item) => item.runner === selectedRunnerId)
            : summaryRunners;
          const rowsToShow =
            visibleRows.length > 0 ? visibleRows : summaryRunners;
          return (
            <section className="ri-card ri-offline-card">
              <div className="ri-card-head">
                <h3>电脑未连接</h3>
                <span className="ri-muted">等待 Runner 上线后自动同步</span>
              </div>
              <p className="ri-muted">
                {singleMode
                  ? "所选电脑当前离线且暂无历史缓存快照，启动电脑端 AgentHub Runner 后即可查看用量统计。"
                  : "当前没有在线电脑且暂无历史缓存快照，启动电脑端 AgentHub Runner 后即可查看用量统计。"}
              </p>
              <div className="ri-runner-share-list">
                {rowsToShow.map((item) => (
                  <div key={item.runner} className="ri-runner-share-row">
                    <div className="ri-rank-top">
                      <span className="ri-runner-title">
                        <span
                          className={`ri-dot ${item.online ? "online" : "offline"}`}
                        />
                        {item.device_name ||
                          `Runner · ${item.runner.slice(-6)}`}
                      </span>
                      <span className="ri-muted ri-num">
                        {staleReasonLabel(item.stale_reason)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          );
        })()
      ) : (
        <div className="ri-empty-box">
          暂未连接到电脑端 Runner，绑定并上线后即可同步用量统计。
        </div>
      )}
    </div>
  );
}
