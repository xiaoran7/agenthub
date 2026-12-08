package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.isCodexThreadId
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

internal enum class SessionFeedGrouping(val label: String) {
    DATE("日期"),
    WORKSPACE("工作区"),
    STATUS("状态"),
}

internal data class SessionFeedEntry(
    val entry: TreeEntry,
    val workspaceName: String,
    val online: Boolean,
) {
    val status: String
        get() = when {
            !online -> "电脑离线"
            entry is TreeEntry.Active && entry.executionState == ExecutionState.RUNNING ->
                if (entry.controlConnected) "正在工作" else "桌面端运行中"
            entry is TreeEntry.Active && !entry.controlConnected -> "待续接"
            entry is TreeEntry.Active -> entry.executionState.label
            entry is TreeEntry.Candidate && entry.executionState == ExecutionState.RUNNING -> "桌面端运行中"
            entry is TreeEntry.Candidate && isCodexThreadId(entry.providerSessionId) -> "历史可看"
            entry is TreeEntry.Candidate && entry.resumable -> "可接管"
            else -> "仅本地"
        }
}

internal data class SessionFeedGroup(
    val key: String,
    val label: String,
    val entries: List<SessionFeedEntry>,
)

private fun activeFeedTier(row: SessionFeedEntry): Int {
    if (!row.online) return 0
    return when (val entry = row.entry) {
        is TreeEntry.Active ->
            when {
                entry.executionState.waiting && entry.controlConnected -> 3
                entry.executionState.busy -> 2
                entry.controlConnected -> 1
                else -> 0
            }
        is TreeEntry.Candidate -> if (entry.executionState == ExecutionState.RUNNING) 2 else 0
    }
}

internal fun buildSessionFeed(
    devices: List<DeviceGroup>,
    selectedRunnerId: String?,
    query: String,
    onlineOnly: Boolean,
    grouping: SessionFeedGrouping,
    today: LocalDate,
    zone: ZoneId,
): List<SessionFeedGroup> {
    val search = query.trim()
    class IndexedFeedRow(
        val row: SessionFeedEntry,
        val tier: Int,
        val stamp: Long,
        val epochDay: Long,
    )
    val todayEpochDay = today.toEpochDay()
    val yesterdayEpochDay = todayEpochDay - 1L
    val todayYear = today.year
    val refInstant = today.atStartOfDay(zone).toInstant()
    val rules = zone.rules
    val fixedOffsetMs = rules.getOffset(refInstant).totalSeconds * 1000L
    val offsetValidFromMs = rules.previousTransition(refInstant)?.instant?.toEpochMilli() ?: Long.MIN_VALUE
    val offsetValidUntilMs = rules.nextTransition(refInstant)?.instant?.toEpochMilli() ?: Long.MAX_VALUE
    val needDate = grouping == SessionFeedGrouping.DATE

    val indexed = ArrayList<IndexedFeedRow>(64)
    for (device in devices) {
        if (selectedRunnerId != null && device.runnerId != selectedRunnerId) continue
        if (onlineOnly && !device.online) continue
        for (agent in device.agents) {
            for (workspace in agent.workspaces) {
                for (entry in workspace.entries) {
                    val online = device.online && (entry !is TreeEntry.Active || entry.online)
                    if (onlineOnly && !online) continue
                    if (
                        search.isNotEmpty() &&
                        !entry.title.contains(search, ignoreCase = true) &&
                        !workspace.label.contains(search, ignoreCase = true) &&
                        !entry.agentLabel.contains(search, ignoreCase = true) &&
                        !device.label.contains(search, ignoreCase = true)
                    ) continue
                    val row = SessionFeedEntry(entry, workspace.label, online)
                    val tier = activeFeedTier(row)
                    val stamp = entry.lastActivityAtMs ?: 0L
                    val day =
                        if (!needDate) 0L
                        else {
                            val active = entry as? TreeEntry.Active
                            val desktopRunning =
                                entry is TreeEntry.Candidate &&
                                    online &&
                                    entry.executionState == ExecutionState.RUNNING
                            if (desktopRunning ||
                                (active != null && online &&
                                    (active.executionState.busy ||
                                        (active.controlConnected &&
                                            (active.executionState.waiting || stamp <= 0L))))
                            ) {
                                todayEpochDay
                            } else if (stamp <= 0L) {
                                Long.MIN_VALUE
                            } else if (stamp >= offsetValidFromMs && stamp < offsetValidUntilMs) {
                                Math.floorDiv(stamp + fixedOffsetMs, 86_400_000L)
                            } else {
                                Instant.ofEpochMilli(stamp).atZone(zone).toLocalDate().toEpochDay()
                            }
                        }
                    indexed.add(IndexedFeedRow(row, tier, stamp, day))
                }
            }
        }
    }

    if (needDate) {
        indexed.sortWith { a, b ->
            var cmp = b.epochDay.compareTo(a.epochDay)
            if (cmp != 0) return@sortWith cmp
            cmp = b.tier.compareTo(a.tier)
            if (cmp != 0) return@sortWith cmp
            cmp = b.stamp.compareTo(a.stamp)
            if (cmp != 0) return@sortWith cmp
            cmp = a.row.entry.title.compareTo(b.row.entry.title)
            if (cmp != 0) return@sortWith cmp
            a.row.entry.key.compareTo(b.row.entry.key)
        }
    } else {
        indexed.sortWith { a, b ->
            var cmp = b.tier.compareTo(a.tier)
            if (cmp != 0) return@sortWith cmp
            cmp = b.stamp.compareTo(a.stamp)
            if (cmp != 0) return@sortWith cmp
            cmp = a.row.entry.title.compareTo(b.row.entry.title)
            if (cmp != 0) return@sortWith cmp
            a.row.entry.key.compareTo(b.row.entry.key)
        }
    }

    val groupPrefix = "${grouping.name}:"
    val buckets = LinkedHashMap<String, Pair<String, ArrayList<SessionFeedEntry>>>(16)
    val dateLabelCache = if (needDate) HashMap<Long, Pair<String, String>>(16) else null
    for (item in indexed) {
        val groupKey: String
        val label: String
        when (grouping) {
            SessionFeedGrouping.DATE -> {
                if (item.epochDay == Long.MIN_VALUE) {
                    groupKey = "DATE:unknown"
                    label = "时间未知"
                } else {
                    val cached = dateLabelCache!!.getOrPut(item.epochDay) {
                        val d = LocalDate.ofEpochDay(item.epochDay)
                        val lbl = when (item.epochDay) {
                            todayEpochDay -> "今天"
                            yesterdayEpochDay -> "昨天"
                            else -> if (d.year == todayYear) {
                                "${d.monthValue}月${d.dayOfMonth}日"
                            } else {
                                "${d.year}年${d.monthValue}月${d.dayOfMonth}日"
                            }
                        }
                        "$groupPrefix$d" to lbl
                    }
                    groupKey = cached.first
                    label = cached.second
                }
            }
            SessionFeedGrouping.WORKSPACE -> {
                groupKey = "$groupPrefix${item.row.entry.workspaceId}"
                label = item.row.workspaceName.ifBlank { "未指定工作区" }
            }
            SessionFeedGrouping.STATUS -> {
                val st = item.row.status
                groupKey = "$groupPrefix$st"
                label = st
            }
        }
        buckets.getOrPut(groupKey) { label to ArrayList(8) }.second.add(item.row)
    }
    val out = ArrayList<SessionFeedGroup>(buckets.size)
    for ((k, v) in buckets) out.add(SessionFeedGroup(key = k, label = v.first, entries = v.second))
    return out
}
