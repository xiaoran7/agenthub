package com.agentplatform.mobile.data

import com.agentplatform.mobile.shouldWaitForSummaryIndex
import com.agentplatform.mobile.ui.UsageMetric
import com.agentplatform.mobile.ui.compactTokens
import com.agentplatform.mobile.ui.formatUsageMetricPair
import com.agentplatform.mobile.ui.sortUsageRankRows
import java.util.Locale
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteInsightsModelsTest {
    @Test
    fun parsesUsageSummaryAndFormatsMetrics() {
        val json =
            JSONObject(
                """
                {
                  "ok": true,
                  "period": "7d",
                  "runners": [
                    {
                      "runner": "dev_runner_a",
                      "device_name": "Workstation A",
                      "online": false,
                      "stale": true,
                      "stale_reason": "runner_offline",
                      "cached_at": "2026-11-30T10:00:00Z",
                      "usage": {
                        "period": "7d",
                        "from": "2026-11-24",
                        "to": "2026-11-30",
                        "calls": 18,
                        "sessions": 4,
                        "input": 40000,
                        "output": 10000,
                        "cache_read": 20000,
                        "cache_write": 0,
                        "tokens": 50000,
                        "cost": 1.25,
                        "errors": 1,
                        "floor_out": 2000,
                        "floor_ms": 4000,
                        "series": [{"t": 1795910400000, "calls": 18, "tokens": 50000, "cost": 1.25}],
                        "by": {
                          "model": [{"id": "claude-sonnet-4-6", "name": "claude-sonnet-4-6", "calls": 18, "input": 40000, "output": 10000, "cache_read": 20000, "tokens": 50000, "cost": 1.25}],
                          "agent": [{"id": "claude_code", "name": "Claude Code", "calls": 18, "input": 40000, "output": 10000, "cache_read": 20000, "tokens": 50000, "cost": 1.25}]
                        },
                        "heat": [{"date": "2026-11-30", "calls": 18, "tokens": 50000, "cost": 1.25}],
                        "session_rows": [{"id": "s1", "agent": "claude_code", "agent_name": "Claude Code", "label": "修复移动端统计卡片", "workspace": "agenthub", "calls": 18, "tokens": 50000, "cost": 1.25, "model": "claude-sonnet-4-6"}]
                      }
                    }
                  ],
                  "aggregate": {
                    "period": "7d",
                    "calls": 18,
                    "sessions": 4,
                    "input": 40000,
                    "output": 10000,
                    "cache_read": 20000,
                    "tokens": 50000,
                    "cost": 1.25,
                    "floor_out": 2000,
                    "floor_ms": 4000
                  }
                }
                """.trimIndent(),
            )
        val parsed = RemoteUsageSummaryResponse.parse(json)
        assertEquals(UsagePeriod.DAYS_7, parsed.period)
        assertEquals(1, parsed.runners.size)
        assertTrue(parsed.runners[0].stale)
        assertFalse(parsed.runners[0].online)
        assertEquals("Workstation A", parsed.runners[0].deviceName)
        assertEquals(1.25, parsed.aggregate.cost, 0.0001)
        assertEquals("$1.25", formatUsd(parsed.aggregate.cost))
        assertEquals("50.0K", formatCompactTokens(parsed.aggregate.tokens))
        // 20000 / (40000 + 20000) = 33.3% (input is uncached input, not total prompt)
        assertEquals("33.3%", formatCacheHitRate(parsed.aggregate.input, parsed.aggregate.cacheRead, parsed.aggregate.cacheWrite))
        // When cacheRead >> input (typical long context), must NOT falsely clamp to 100%.
        assertEquals("91.6%", formatCacheHitRate(6_302_626L, 68_289_792L, 0L))
        assertEquals("修复移动端统计卡片", parsed.runners[0].usage?.sessionRows?.first()?.label)
        assertEquals("agenthub", parsed.runners[0].usage?.sessionRows?.first()?.workspace)
        assertEquals("99.9%", formatCacheHitRate(1L, 100_000L, 0L))
        assertEquals("100%", formatCacheHitRate(0L, 10_000L, 0L))
        assertEquals("500 tok/s", formatThroughputFloor(parsed.aggregate.floorOut, parsed.aggregate.floorMs))
        assertEquals("下限 ≥500 tok/s", formatOutputSpeedSub(parsed.aggregate))
        assertEquals("电脑离线", staleReasonLabel(parsed.runners[0].staleReason))
    }

    @Test
    fun parsesCapabilitiesSnapshotWithSanitizedKeys() {
        val json =
            JSONObject(
                """
                {
                  "ok": true,
                  "runner": "dev_runner_a",
                  "stale": false,
                  "cached_at": "2026-11-30T10:00:00Z",
                  "capabilities": {
                    "skills": [{"id": "sk1", "name": "ui-design", "description": "Design guide", "source": "claude", "agents": ["claude_code"], "enabled": true, "has_scripts": true}],
                    "mcp_servers": [{"id": "m1", "name": "github", "transport": "stdio", "command": "npx", "args": ["-y", "server-github"], "env_keys": ["GITHUB_TOKEN"], "header_keys": [], "source": "claude", "agents": ["claude_code"], "status": "active"}],
                    "hooks": [{"id": "h1", "name": "lint", "event": "PostToolUse", "event_display": "PostToolUse", "matcher": "Edit", "command_preview": "check.sh", "timeout_sec": 10, "source": "claude", "agents": ["claude_code"], "enabled": true}],
                    "total_skills": 1,
                    "total_mcp_servers": 1,
                    "total_hooks": 1
                  },
                  "agents": [
                    {"id": "claude_code", "label": "Claude Code", "kind": "native", "available": true, "launchable": true}
                  ]
                }
                """.trimIndent(),
            )
        val parsed = RemoteRunnerCapabilitiesResponse.parse(json)
        assertEquals(1, parsed.capabilities.totalMcpServers)
        assertEquals(listOf("GITHUB_TOKEN"), parsed.capabilities.mcpServers[0].envKeys)
        assertTrue(parsed.capabilities.skills[0].hasScripts)
        assertEquals("PostToolUse", parsed.capabilities.hooks[0].eventDisplay)
        assertEquals("claude_code", parsed.agents[0].id)
    }

    @Test
    fun sortUsageRankRowsRespectsSelectedMetricAndFormatsCompactTokensUnderNonUsLocale() {
        val hy4 = RemoteUsageRankRow(id = "hy4-free", name = "hy4-free", calls = 1225L, input = 100L, output = 100L, cacheRead = 0L, tokens = 230_880_000L, cost = 605.7, errors = 0L)
        val step5 = RemoteUsageRankRow(id = "step-5-preview", name = "step-5-preview", calls = 6514L, input = 100L, output = 100L, cacheRead = 0L, tokens = 1_060_000_000L, cost = 419.6, errors = 0L)
        val flash = RemoteUsageRankRow(id = "gemini-3.8-flash-n", name = "gemini-3.8-flash-n", calls = 14840L, input = 100L, output = 100L, cacheRead = 0L, tokens = 2_600_000_000L, cost = 288.2, errors = 0L)
        val rows = listOf(hy4, step5, flash)

        assertEquals(listOf("hy4-free", "step-5-preview", "gemini-3.8-flash-n"), sortUsageRankRows(rows, UsageMetric.COST).map { it.id })
        assertEquals(listOf("gemini-3.8-flash-n", "step-5-preview", "hy4-free"), sortUsageRankRows(rows, UsageMetric.TOKENS).map { it.id })
        assertEquals(listOf("gemini-3.8-flash-n", "step-5-preview", "hy4-free"), sortUsageRankRows(rows, UsageMetric.CALLS).map { it.id })
        assertEquals("2.60B · $288.2", formatUsageMetricPair(288.2, 2_600_000_000L, 14840L, UsageMetric.TOKENS))

        val originalLocale = Locale.getDefault()
        try {
            Locale.setDefault(Locale.GERMANY)
            assertEquals("500", compactTokens(500))
            assertEquals("128k", compactTokens(128_000))
            assertEquals("1.2M", compactTokens(1_200_000))
            assertEquals("12M", compactTokens(12_400_000))
        } finally {
            Locale.setDefault(originalLocale)
        }
    }

    @Test
    fun shouldWaitForSummaryIndexDoesNotBlockWhenOtherRunnerHasData() {
        val emptyDigest =
            RemoteUsageDigest(
                period = UsagePeriod.DAYS_7,
                from = "",
                to = "",
                calls = 0,
                sessions = 0,
                input = 0,
                output = 0,
                cacheRead = 0,
                cacheWrite = 0,
                tokens = 0,
                cost = 0.0,
                errors = 0,
                floorOut = 0,
                floorMs = 0,
                series = emptyList(),
                byModel = emptyList(),
                byAgent = emptyList(),
                heat = emptyList(),
                sessionRows = emptyList(),
            )
        val allIndexing =
            RemoteUsageSummaryResponse(
                period = UsagePeriod.DAYS_7,
                runners =
                    listOf(
                        RemoteUsageSummaryRunnerItem(
                            runner = "r1",
                            deviceName = "PC1",
                            online = true,
                            stale = true,
                            staleReason = "usage_indexing",
                            cachedAt = null,
                            usage = null,
                        ),
                    ),
                aggregate = emptyDigest,
            )
        assertTrue(shouldWaitForSummaryIndex(allIndexing))

        val partialReady =
            allIndexing.copy(
                runners =
                    allIndexing.runners +
                        RemoteUsageSummaryRunnerItem(
                            runner = "r2",
                            deviceName = "PC2",
                            online = true,
                            stale = false,
                            staleReason = null,
                            cachedAt = "2026-12-04T16:00:00Z",
                            usage = emptyDigest.copy(cost = 2.5, tokens = 12_000L),
                        ),
            )
        assertFalse(shouldWaitForSummaryIndex(partialReady))
    }

    @Test
    fun parsesAndFormatsMeasuredDecodeSpeed() {
        val digest =
            RemoteUsageDigest.parse(
                JSONObject(
                    """
                    {
                      "period": "today",
                      "calls": 10,
                      "decode_out": 1800,
                      "decode_ms": 9000,
                      "decode_n": 8,
                      "ttft_ms": 24000,
                      "ttft_n": 8,
                      "floor_out": 1000,
                      "floor_ms": 20000,
                      "floor_n": 2
                    }
                    """.trimIndent(),
                ),
            )
        assertEquals(1800L, digest.decodeOut)
        assertEquals(9000L, digest.decodeMs)
        assertEquals(8L, digest.decodeN)
        assertEquals("实测 200 tok/s", formatOutputSpeedSub(digest))
    }
}
