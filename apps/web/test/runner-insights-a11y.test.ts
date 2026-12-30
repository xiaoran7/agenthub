import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  RemoteCapabilitiesSnapshot,
  RemoteUsageDigest,
} from "@agent-pulse/contracts/insights";

import { SegmentedToggleGroup } from "../src/components/remote/SegmentedToggleGroup";
import {
  UsageDataTable,
  formatHeatmapSummary,
  formatTrendChartSummary,
} from "../src/components/remote/RunnerInsightsChartTable";
import { RunnerInsightsCapabilitiesTab } from "../src/components/remote/RunnerInsightsCapabilitiesTab";
import { RunnerInsightsUsageTab } from "../src/components/remote/RunnerInsightsUsageTab";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(__dirname, "../src");

function makeSeriesPoint(
  t: number,
  cost: number,
  tokens: number,
  calls: number,
) {
  return {
    t,
    cost,
    tokens,
    calls,
    input: Math.round(tokens * 0.6),
    output: Math.round(tokens * 0.4),
    cache_read: 0,
    cache_write: 0,
    errors: 0,
    floor_out: 0,
    floor_ms: 0,
    floor_n: 0,
  };
}

function makeSampleDigest(): RemoteUsageDigest {
  const today = new Date();
  const iso = (daysAgo: number) => {
    const d = new Date(today);
    d.setDate(today.getDate() - daysAgo);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const ts = (daysAgo: number) => {
    const d = new Date(today);
    d.setDate(today.getDate() - daysAgo);
    d.setHours(12, 0, 0, 0);
    return d.getTime();
  };
  return {
    period: "7d",
    from: iso(6),
    to: iso(0),
    heat_from: iso(139),
    heat_to: iso(0),
    calls: 42,
    sessions: 5,
    input: 200_000,
    output: 120_000,
    cache_read: 80_000,
    cache_write: 10_000,
    tokens: 320_000,
    cost: 4.85,
    errors: 0,
    recovered: 0,
    retried: 0,
    floor_out: 0,
    floor_ms: 0,
    floor_n: 0,
    series: [
      makeSeriesPoint(ts(2), 1.2, 80_000, 10),
      makeSeriesPoint(ts(1), 2.5, 180_000, 20),
      makeSeriesPoint(ts(0), 1.15, 60_000, 12),
    ],
    by: { model: [], agent: [], provider: [] },
    heat: [
      { date: iso(2), cost: 1.2, tokens: 80_000, calls: 10, errors: 0 },
      { date: iso(1), cost: 2.5, tokens: 180_000, calls: 20, errors: 0 },
    ],
    session_rows: [],
  };
}

test("SegmentedToggleGroup renders role=group, aria-label, and accurate aria-pressed buttons", () => {
  const markup = renderToStaticMarkup(
    createElement(SegmentedToggleGroup<"cost" | "tokens" | "calls">, {
      label: "消耗趋势指标",
      options: [
        { value: "cost", label: "费用" },
        { value: "tokens", label: "Tokens" },
        { value: "calls", label: "调用" },
      ],
      value: "tokens",
      onChange: () => {},
      size: "sm",
    }),
  );

  assert.match(
    markup,
    /<div class="ri-segmented ri-segmented-sm" role="group" aria-label="消耗趋势指标">/,
  );
  assert.match(
    markup,
    /<button type="button" class="ri-seg-btn" aria-pressed="false">费用<\/button>/,
  );
  assert.match(
    markup,
    /<button type="button" class="ri-seg-btn active" aria-pressed="true">Tokens<\/button>/,
  );
  assert.match(
    markup,
    /<button type="button" class="ri-seg-btn" aria-pressed="false">调用<\/button>/,
  );
});

test("formatTrendChartSummary updates dynamically with period, metric, and empty data", () => {
  const series = [
    makeSeriesPoint(Date.UTC(2026, 11, 20, 12, 0, 0), 1.2, 80_000, 10),
    makeSeriesPoint(Date.UTC(2026, 11, 21, 12, 0, 0), 2.5, 180_000, 25),
  ];

  const costSummary = formatTrendChartSummary(series, "7d", "cost");
  const tokenSummary = formatTrendChartSummary(series, "30d", "tokens");
  const callsSummary = formatTrendChartSummary(series, "today", "calls");
  const emptySummary = formatTrendChartSummary([], "7d", "cost");

  assert.match(costSummary, /7 天按费用统计/);
  assert.match(costSummary, /共 2 个时段/);
  assert.match(costSummary, /\$3\.70/);
  assert.match(costSummary, /\$2\.50/);

  assert.match(tokenSummary, /30 天按Tokens统计/);
  assert.match(tokenSummary, /260\.0K tok/);
  assert.match(tokenSummary, /180\.0K tok/);

  assert.match(callsSummary, /今日按调用统计/);
  assert.match(callsSummary, /35 次/);
  assert.match(callsSummary, /25 次/);

  assert.equal(emptySummary, "7 天按费用统计，暂无趋势数据。");
});

test("formatHeatmapSummary updates dynamically with heatRange and active counts", () => {
  const days = [
    {
      date: "2026-12-20",
      shortLabel: "12/20",
      tokens: 80_000,
      cost: 1.2,
      calls: 10,
    },
    {
      date: "2026-12-21",
      shortLabel: "12/21",
      tokens: 180_000,
      cost: 2.5,
      calls: 20,
    },
    { date: "2026-12-22", shortLabel: "12/22", tokens: 0, cost: 0, calls: 0 },
  ];

  const summary16d = formatHeatmapSummary(days, "16d");
  const summary20w = formatHeatmapSummary(days, "20w");
  const emptySummary = formatHeatmapSummary(
    [{ date: "2026-12-22", shortLabel: "12/22", tokens: 0, cost: 0, calls: 0 }],
    "20w",
  );

  assert.match(summary16d, /近 16 天共 3 天，其中 2 天活跃/);
  assert.match(summary16d, /260\.0K tok/);
  assert.match(summary16d, /峰值日 2026-12-21/);
  assert.match(summary20w, /近 20 周共 3 天，其中 2 天活跃/);
  assert.equal(emptySummary, "近 20 周共 1 天，暂无活跃记录。");
});

test("UsageDataTable renders semantic table with caption, column headers, row headers, and formatted cells", () => {
  const markup = renderToStaticMarkup(
    createElement(UsageDataTable, {
      id: "trend-table",
      caption: "消耗趋势数据表（近 7 天 · 按费用查看）",
      firstColHeader: "时段",
      rows: [
        {
          key: "2026-12-20-0",
          label: "12/20",
          cost: 1.2,
          tokens: 80_000,
          calls: 10,
        },
      ],
    }),
  );

  assert.match(
    markup,
    /<div id="trend-table" class="ri-data-table-wrap" role="region" aria-label="消耗趋势数据表（近 7 天 · 按费用查看）" tabindex="0">/,
  );
  assert.match(
    markup,
    /<table class="ri-data-table"><caption>消耗趋势数据表（近 7 天 · 按费用查看）<\/caption>/,
  );
  assert.match(
    markup,
    /<thead><tr><th scope="col">时段<\/th><th scope="col">费用<\/th><th scope="col">Tokens<\/th><th scope="col">调用<\/th><\/tr><\/thead>/,
  );
  assert.match(
    markup,
    /<tbody><tr><th scope="row" class="ri-num">12\/20<\/th><td class="ri-num">\$1\.20<\/td><td class="ri-num">80\.0K<\/td><td class="ri-num">10 次<\/td><\/tr><\/tbody>/,
  );
});

test("RunnerInsightsUsageTab wires accessible toggle groups, summaries, region roles, and collapsed data table controls", () => {
  const markup = renderToStaticMarkup(
    createElement(RunnerInsightsUsageTab, {
      period: "7d",
      onPeriodChange: () => {},
      digest: makeSampleDigest(),
      selectedRunnerId: "all",
      onSelectRunner: () => {},
      stale: false,
      loading: false,
      indexing: false,
      onRefresh: () => {},
    }),
  );

  // Period selector uses SegmentedToggleGroup (role="group" + aria-pressed), not an orphan tablist.
  assert.match(
    markup,
    /<div class="ri-segmented" role="group" aria-label="统计周期">/,
  );
  assert.doesNotMatch(markup, /role="tablist"/);

  // Both chart toggle groups use role="group" with aria-label and aria-pressed.
  assert.match(
    markup,
    /<div class="ri-segmented ri-segmented-sm" role="group" aria-label="消耗趋势指标">/,
  );
  assert.match(
    markup,
    /<div class="ri-segmented ri-segmented-sm" role="group" aria-label="活跃热力图时间范围">/,
  );
  assert.equal((markup.match(/aria-pressed="true"/g) ?? []).length, 3);
  assert.equal((markup.match(/aria-pressed="false"/g) ?? []).length, 6);

  // Neither heatmap uses role="img".
  assert.doesNotMatch(markup, /role="img"/);

  // Both chart regions link to their dynamic summaries via aria-describedby.
  const trendRegionMatch = markup.match(
    /<div class="ri-chart-wrap" role="region" aria-label="消耗趋势图" aria-describedby="([^"]+)">/,
  );
  assert.ok(
    trendRegionMatch,
    "Expected trend chart region with aria-describedby",
  );
  assert.ok(
    markup.includes(
      `<p id="${trendRegionMatch[1]}" class="ri-chart-summary ri-num">`,
    ),
    "Expected trend summary paragraph matching aria-describedby",
  );

  const heatRegionMatch = markup.match(
    /<div class="ri-heat-grid" role="region" aria-label="近 20 周每日 Token 活跃热力图" aria-describedby="([^"]+)">/,
  );
  assert.ok(heatRegionMatch, "Expected heatmap region with aria-describedby");
  assert.ok(
    markup.includes(
      `<p id="${heatRegionMatch[1]}" class="ri-chart-summary ri-num">`,
    ),
    "Expected heatmap summary paragraph matching aria-describedby",
  );

  // Table toggle buttons start collapsed with aria-expanded="false" and aria-controls.
  const toggleMatches = [
    ...markup.matchAll(
      /<button type="button" class="ri-chart-table-toggle" aria-expanded="false" aria-controls="([^"]+)">查看数据表<\/button>/g,
    ),
  ];
  assert.equal(toggleMatches.length, 2);
  assert.doesNotMatch(
    markup,
    /<table class="ri-data-table">/,
    "Data tables should remain collapsed by default",
  );
});

test("RunnerInsightsCapabilitiesTab uses SegmentedToggleGroup and exposes full runner status via sr-only", () => {
  const capabilities: RemoteCapabilitiesSnapshot = {
    skills: [],
    mcp_servers: [],
    hooks: [],
    total_skills: 2,
    total_mcp_servers: 3,
    total_hooks: 1,
  };
  const markup = renderToStaticMarkup(
    createElement(RunnerInsightsCapabilitiesTab, {
      runnerLabel: "Workstation-A",
      runnerOnline: true,
      capabilities,
      stale: false,
      loading: false,
      onRefresh: () => {},
    }),
  );

  assert.match(
    markup,
    /<div class="ri-segmented" role="group" aria-label="能力分类">/,
  );
  assert.doesNotMatch(markup, /role="tablist"/);
  assert.match(
    markup,
    /<button type="button" class="ri-seg-btn active" aria-pressed="true">全部<\/button>/,
  );
  assert.match(
    markup,
    /<button type="button" class="ri-seg-btn" aria-pressed="false">MCP \(3\)<\/button>/,
  );
  assert.match(
    markup,
    /<button type="button" class="ri-seg-btn" aria-pressed="false">技能 \(2\)<\/button>/,
  );
  assert.match(
    markup,
    /<button type="button" class="ri-seg-btn" aria-pressed="false">钩子 \(1\)<\/button>/,
  );
  assert.equal((markup.match(/aria-pressed="true"/g) ?? []).length, 1);
  assert.equal((markup.match(/aria-pressed="false"/g) ?? []).length, 3);

  assert.doesNotMatch(markup, /aria-label="当前电脑"/);
  assert.match(
    markup,
    /<span class="ri-pill ri-pill-accent"><span class="sr-only">当前电脑：<\/span>Workstation-A · 在线<\/span>/,
  );
});

test("14-runner-insights-a11y.css provides focus-visible and forced-colors focus rings for usage tab controls", () => {
  const css = fs.readFileSync(
    path.join(
      WEB_SRC_DIR,
      "components/remote/styles/14-runner-insights-a11y.css",
    ),
    "utf8",
  );
  for (const selector of [
    ".ri-seg-btn:focus-visible",
    ".ri-action-btn:focus-visible",
    ".ri-runner-share-row:focus-visible",
    ".ri-chart-table-toggle:focus-visible",
    ".ri-data-table-wrap:focus-visible",
  ]) {
    assert.ok(
      css.includes(selector),
      `Expected ${selector} in a11y stylesheet`,
    );
  }
  assert.match(css, /@media \(forced-colors: active\)/);
  assert.match(css, /outline:\s*2px solid Highlight/);
});
