package com.agentplatform.mobile.data

import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

enum class UsagePeriod(val wire: String, val label: String) {
    TODAY("today", "今日"),
    DAYS_7("7d", "7 天"),
    DAYS_30("30d", "30 天"),
    ALL("all", "全部");

    companion object {
        fun fromWire(value: String?): UsagePeriod =
            entries.firstOrNull { it.wire == value } ?: DAYS_7
    }
}

data class RemoteUsageSeriesPoint(
    val t: Long,
    val calls: Long,
    val input: Long,
    val output: Long,
    val cacheRead: Long,
    val cacheWrite: Long,
    val tokens: Long,
    val cost: Double,
    val errors: Long,
) {
    companion object {
        fun parse(json: JSONObject): RemoteUsageSeriesPoint =
            RemoteUsageSeriesPoint(
                t = json.optLong("t", 0L),
                calls = json.optLong("calls", 0L),
                input = json.optLong("input", 0L),
                output = json.optLong("output", 0L),
                cacheRead = json.optLong("cache_read", 0L),
                cacheWrite = json.optLong("cache_write", 0L),
                tokens = json.optLong("tokens", 0L),
                cost = json.optDouble("cost", 0.0).takeIf { it.isFinite() } ?: 0.0,
                errors = json.optLong("errors", 0L),
            )
    }
}

data class RemoteUsageRankRow(
    val id: String,
    val name: String,
    val agent: String? = null,
    val calls: Long,
    val input: Long,
    val output: Long,
    val cacheRead: Long,
    val cacheWrite: Long = 0L,
    val tokens: Long,
    val cost: Double,
    val errors: Long,
) {
    companion object {
        fun parse(json: JSONObject): RemoteUsageRankRow? {
            val id = json.optStringOrEmpty("id").trim()
            if (id.isEmpty()) return null
            return RemoteUsageRankRow(
                id = id,
                name = json.optNullableString("name") ?: id,
                agent = json.optNullableString("agent"),
                calls = json.optLong("calls", 0L),
                input = json.optLong("input", 0L),
                output = json.optLong("output", 0L),
                cacheRead = json.optLong("cache_read", 0L),
                cacheWrite = json.optLong("cache_write", 0L),
                tokens = json.optLong("tokens", 0L),
                cost = json.optDouble("cost", 0.0).takeIf { it.isFinite() } ?: 0.0,
                errors = json.optLong("errors", 0L),
            )
        }
    }
}

data class RemoteUsageDayPoint(
    val date: String,
    val calls: Long,
    val tokens: Long,
    val cost: Double,
    val errors: Long,
) {
    companion object {
        fun parse(json: JSONObject): RemoteUsageDayPoint? {
            val date = json.optStringOrEmpty("date").trim()
            if (date.isEmpty()) return null
            return RemoteUsageDayPoint(
                date = date,
                calls = json.optLong("calls", 0L),
                tokens = json.optLong("tokens", 0L),
                cost = json.optDouble("cost", 0.0).takeIf { it.isFinite() } ?: 0.0,
                errors = json.optLong("errors", 0L),
            )
        }
    }
}

data class RemoteUsageSessionRow(
    val id: String,
    val agent: String,
    val agentName: String,
    val label: String,
    val workspace: String? = null,
    val calls: Long,
    val tokens: Long,
    val cost: Double,
    val errors: Long,
    val model: String,
    val context: Long,
) {
    companion object {
        fun parse(json: JSONObject): RemoteUsageSessionRow? {
            val id = json.optStringOrEmpty("id").trim()
            if (id.isEmpty()) return null
            val ws = json.optNullableString("workspace")
            return RemoteUsageSessionRow(
                id = id,
                agent = json.optStringOrEmpty("agent"),
                agentName = json.optNullableString("agent_name") ?: json.optStringOrEmpty("agent"),
                label = json.optNullableString("label") ?: ws ?: "Workspace",
                workspace = ws,
                calls = json.optLong("calls", 0L),
                tokens = json.optLong("tokens", 0L),
                cost = json.optDouble("cost", 0.0).takeIf { it.isFinite() } ?: 0.0,
                errors = json.optLong("errors", 0L),
                model = json.optStringOrEmpty("model"),
                context = json.optLong("context", 0L),
            )
        }
    }
}

data class RemoteUsageDigest(
    val period: UsagePeriod,
    val from: String,
    val to: String,
    val calls: Long,
    val sessions: Long,
    val input: Long,
    val output: Long,
    val cacheRead: Long,
    val cacheWrite: Long,
    val tokens: Long,
    val cost: Double,
    val errors: Long,
    val floorOut: Long,
    val floorMs: Long,
    val floorN: Long = 0L,
    val decodeOut: Long = 0L,
    val decodeMs: Long = 0L,
    val decodeN: Long = 0L,
    val ttftMs: Long = 0L,
    val ttftN: Long = 0L,
    val series: List<RemoteUsageSeriesPoint>,
    val byModel: List<RemoteUsageRankRow>,
    val byAgent: List<RemoteUsageRankRow>,
    val heat: List<RemoteUsageDayPoint>,
    val sessionRows: List<RemoteUsageSessionRow>,
) {
    companion object {
        fun parse(json: JSONObject): RemoteUsageDigest {
            val by = json.optJSONObject("by")
            return RemoteUsageDigest(
                period = UsagePeriod.fromWire(json.optNullableString("period")),
                from = json.optStringOrEmpty("from"),
                to = json.optStringOrEmpty("to"),
                calls = json.optLong("calls", 0L),
                sessions = json.optLong("sessions", 0L),
                input = json.optLong("input", 0L),
                output = json.optLong("output", 0L),
                cacheRead = json.optLong("cache_read", 0L),
                cacheWrite = json.optLong("cache_write", 0L),
                tokens = json.optLong("tokens", 0L),
                cost = json.optDouble("cost", 0.0).takeIf { it.isFinite() } ?: 0.0,
                errors = json.optLong("errors", 0L),
                floorOut = json.optLong("floor_out", 0L),
                floorMs = json.optLong("floor_ms", 0L),
                floorN = json.optLong("floor_n", 0L),
                decodeOut = json.optLong("decode_out", 0L),
                decodeMs = json.optLong("decode_ms", 0L),
                decodeN = json.optLong("decode_n", 0L),
                ttftMs = json.optLong("ttft_ms", 0L),
                ttftN = json.optLong("ttft_n", 0L),
                series = json.optJSONArray("series").objects().map(RemoteUsageSeriesPoint::parse),
                byModel = by?.optJSONArray("model").objects().mapNotNull(RemoteUsageRankRow::parse),
                byAgent = by?.optJSONArray("agent").objects().mapNotNull(RemoteUsageRankRow::parse),
                heat = json.optJSONArray("heat").objects().mapNotNull(RemoteUsageDayPoint::parse),
                sessionRows = json.optJSONArray("session_rows").objects().mapNotNull(RemoteUsageSessionRow::parse),
            )
        }
    }
}

data class RemoteSkillItem(
    val id: String,
    val name: String,
    val description: String,
    val source: String,
    val agents: List<String>,
    val enabled: Boolean,
    val hasScripts: Boolean,
) {
    companion object {
        fun parse(json: JSONObject): RemoteSkillItem? {
            val name = json.optNullableString("name") ?: json.optNullableString("id") ?: return null
            return RemoteSkillItem(
                id = json.optNullableString("id") ?: name,
                name = name,
                description = json.optStringOrEmpty("description"),
                source = json.optStringOrEmpty("source"),
                agents = json.optJSONArray("agents")?.strings().orEmpty(),
                enabled = json.optBoolean("enabled", true),
                hasScripts = json.optBoolean("has_scripts", false),
            )
        }
    }
}

data class RemoteMcpServerItem(
    val id: String,
    val name: String,
    val transport: String,
    val command: String?,
    val args: List<String>,
    val envKeys: List<String>,
    val url: String?,
    val headerKeys: List<String>,
    val source: String,
    val agents: List<String>,
    val status: String,
) {
    companion object {
        fun parse(json: JSONObject): RemoteMcpServerItem? {
            val name = json.optNullableString("name") ?: json.optNullableString("id") ?: return null
            return RemoteMcpServerItem(
                id = json.optNullableString("id") ?: name,
                name = name,
                transport = json.optNullableString("transport") ?: "stdio",
                command = json.optNullableString("command"),
                args = json.optJSONArray("args")?.strings().orEmpty(),
                envKeys = json.optJSONArray("env_keys")?.strings().orEmpty(),
                url = json.optNullableString("url"),
                headerKeys = json.optJSONArray("header_keys")?.strings().orEmpty(),
                source = json.optStringOrEmpty("source"),
                agents = json.optJSONArray("agents")?.strings().orEmpty(),
                status = json.optNullableString("status") ?: "configured",
            )
        }
    }
}

data class RemoteHookItem(
    val id: String,
    val name: String,
    val event: String,
    val eventDisplay: String,
    val matcher: String?,
    val commandPreview: String?,
    val timeoutSec: Int,
    val source: String,
    val agents: List<String>,
    val enabled: Boolean,
) {
    companion object {
        fun parse(json: JSONObject): RemoteHookItem? {
            val name = json.optNullableString("name") ?: json.optNullableString("id") ?: return null
            val ev = json.optStringOrEmpty("event")
            return RemoteHookItem(
                id = json.optNullableString("id") ?: name,
                name = name,
                event = ev,
                eventDisplay = json.optNullableString("event_display") ?: ev,
                matcher = json.optNullableString("matcher"),
                commandPreview = json.optNullableString("command_preview"),
                timeoutSec = json.optInt("timeout_sec", 0),
                source = json.optStringOrEmpty("source"),
                agents = json.optJSONArray("agents")?.strings().orEmpty(),
                enabled = json.optBoolean("enabled", true),
            )
        }
    }
}

data class RemoteCapabilitiesSnapshot(
    val skills: List<RemoteSkillItem>,
    val mcpServers: List<RemoteMcpServerItem>,
    val hooks: List<RemoteHookItem>,
    val totalSkills: Int,
    val totalMcpServers: Int,
    val totalHooks: Int,
) {
    companion object {
        fun parse(json: JSONObject): RemoteCapabilitiesSnapshot {
            val skills = json.optJSONArray("skills").objects().mapNotNull(RemoteSkillItem::parse)
            val mcp = json.optJSONArray("mcp_servers").objects().mapNotNull(RemoteMcpServerItem::parse)
            val hooks = json.optJSONArray("hooks").objects().mapNotNull(RemoteHookItem::parse)
            return RemoteCapabilitiesSnapshot(
                skills = skills,
                mcpServers = mcp,
                hooks = hooks,
                totalSkills = maxOf(skills.size, json.optInt("total_skills", skills.size)),
                totalMcpServers = maxOf(mcp.size, json.optInt("total_mcp_servers", mcp.size)),
                totalHooks = maxOf(hooks.size, json.optInt("total_hooks", hooks.size)),
            )
        }
    }
}

data class RemoteRunnerUsageResponse(
    val runner: String,
    val period: UsagePeriod,
    val stale: Boolean,
    val staleReason: String?,
    val cachedAt: String?,
    val usage: RemoteUsageDigest,
) {
    companion object {
        fun parse(json: JSONObject): RemoteRunnerUsageResponse =
            RemoteRunnerUsageResponse(
                runner = json.optStringOrEmpty("runner"),
                period = UsagePeriod.fromWire(json.optNullableString("period")),
                stale = json.optBoolean("stale", false),
                staleReason = json.optNullableString("stale_reason"),
                cachedAt = json.optNullableString("cached_at"),
                usage = RemoteUsageDigest.parse(json.optJSONObject("usage") ?: JSONObject()),
            )
    }
}

data class RemoteRunnerCapabilitiesResponse(
    val runner: String,
    val stale: Boolean,
    val staleReason: String?,
    val cachedAt: String?,
    val capabilities: RemoteCapabilitiesSnapshot,
    val agents: List<AvailableAgent>,
) {
    companion object {
        fun parse(json: JSONObject): RemoteRunnerCapabilitiesResponse =
            RemoteRunnerCapabilitiesResponse(
                runner = json.optStringOrEmpty("runner"),
                stale = json.optBoolean("stale", false),
                staleReason = json.optNullableString("stale_reason"),
                cachedAt = json.optNullableString("cached_at"),
                capabilities = RemoteCapabilitiesSnapshot.parse(json.optJSONObject("capabilities") ?: JSONObject()),
                agents = json.optJSONArray("agents").objects().mapNotNull(AvailableAgent::parse),
            )
    }
}

data class RemoteUsageSummaryRunnerItem(
    val runner: String,
    val deviceName: String?,
    val online: Boolean,
    val stale: Boolean,
    val staleReason: String?,
    val cachedAt: String?,
    val usage: RemoteUsageDigest?,
) {
    companion object {
        fun parse(json: JSONObject): RemoteUsageSummaryRunnerItem? {
            val runner = json.optStringOrEmpty("runner").trim()
            if (runner.isEmpty()) return null
            return RemoteUsageSummaryRunnerItem(
                runner = runner,
                deviceName = json.optNullableString("device_name"),
                online = json.optBoolean("online", false),
                stale = json.optBoolean("stale", false),
                staleReason = json.optNullableString("stale_reason"),
                cachedAt = json.optNullableString("cached_at"),
                usage = json.optJSONObject("usage")?.let(RemoteUsageDigest::parse),
            )
        }
    }
}

data class RemoteUsageSummaryResponse(
    val period: UsagePeriod,
    val runners: List<RemoteUsageSummaryRunnerItem>,
    val aggregate: RemoteUsageDigest,
) {
    companion object {
        fun parse(json: JSONObject): RemoteUsageSummaryResponse =
            RemoteUsageSummaryResponse(
                period = UsagePeriod.fromWire(json.optNullableString("period")),
                runners = json.optJSONArray("runners").objects().mapNotNull(RemoteUsageSummaryRunnerItem::parse),
                aggregate = RemoteUsageDigest.parse(json.optJSONObject("aggregate") ?: JSONObject()),
            )
    }
}

fun formatUsd(cost: Double): String {
    if (!cost.isFinite() || cost <= 0.0) return "$0.00"
    return when {
        cost < 0.01 -> String.format(Locale.US, "$%.4f", cost)
        cost < 100.0 -> String.format(Locale.US, "$%.2f", cost)
        else -> String.format(Locale.US, "$%.1f", cost)
    }
}

fun formatCompactTokens(tokens: Long): String =
    when {
        tokens <= 0L -> "0"
        tokens >= 1_000_000_000L -> String.format(Locale.US, "%.2fB", tokens / 1_000_000_000.0)
        tokens >= 1_000_000L -> String.format(Locale.US, "%.2fM", tokens / 1_000_000.0)
        tokens >= 1_000L -> String.format(Locale.US, "%.1fK", tokens / 1_000.0)
        else -> tokens.toString()
    }

fun formatCacheHitRate(input: Long, cacheRead: Long, cacheWrite: Long = 0L): String {
    val safeIn = input.coerceAtLeast(0L)
    val safeRead = cacheRead.coerceAtLeast(0L)
    val safeWrite = cacheWrite.coerceAtLeast(0L)
    val prompt = safeIn + safeRead + safeWrite
    if (prompt <= 0L || safeRead <= 0L) return "0%"
    if (safeIn == 0L && safeWrite == 0L) return "100%"
    val pct = (safeRead.toDouble() / prompt.toDouble()) * 100.0
    if (pct >= 99.95) return "99.9%"
    if (pct < 0.1) return "<0.1%"
    return String.format(Locale.US, "%.1f%%", pct)
}

fun formatThroughputFloor(floorOut: Long, floorMs: Long): String {
    if (floorOut <= 0L || floorMs <= 0L) return "--"
    val tps = floorOut.toDouble() / (floorMs.toDouble() / 1000.0)
    return if (tps >= 100.0) "${tps.toInt()} tok/s" else String.format(Locale.US, "%.1f tok/s", tps)
}

fun formatOutputSpeedSub(digest: RemoteUsageDigest): String {
    val hasDec = digest.decodeOut > 0L && digest.decodeMs > 0L
    val hasFl = digest.floorOut > 0L && digest.floorMs > 0L
    if (hasDec && (!hasFl || digest.decodeN >= digest.floorN)) {
        return "实测 ${formatThroughputFloor(digest.decodeOut, digest.decodeMs)}"
    }
    if (hasFl) {
        return "下限 ≥${formatThroughputFloor(digest.floorOut, digest.floorMs)}"
    }
    return "速度 --"
}

fun formatRelativeSyncTime(iso: String?): String {
    if (iso.isNullOrBlank()) return "未知时间"
    val parsed = runCatching { Instant.parse(iso) }.getOrNull() ?: return iso
    val diffSec = ((System.currentTimeMillis() - parsed.toEpochMilli()) / 1000L).coerceAtLeast(0L)
    return when {
        diffSec < 60L -> "刚刚"
        diffSec < 3600L -> "${diffSec / 60L} 分钟前"
        diffSec < 86_400L -> "${diffSec / 3600L} 小时前"
        else ->
            DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.US)
                .withZone(ZoneId.systemDefault())
                .format(parsed)
    }
}

fun staleReasonLabel(reason: String?): String =
    when (reason) {
        "runner_offline" -> "电脑离线"
        "runner_upgrade_required" -> "Runner 版本较旧"
        "insights_action_timeout" -> "查询超时"
        "usage_indexing" -> "正在整理历史用量"
        else -> "缓存数据"
    }
