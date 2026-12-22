package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.DiscoveryCandidate
import com.agentplatform.mobile.data.EngineKind
import com.agentplatform.mobile.data.ExecutionState
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.PendingApproval
import com.agentplatform.mobile.data.PendingQuestion
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.displayEngineLabel
import com.agentplatform.mobile.data.engineOfSession

// =========================================================================
// Session tree
//
// Four-level hierarchy aligned with Web `session-tree.ts`:
//   device -> agent -> workspace -> session
//
// Zero-regex fast paths for workspace decoding and title sanitization,
// precomputed group activities, and O(active) attention queue builder.
// =========================================================================

private val providerOrder =
    mapOf(
        EngineKind.CODEX to 0,
        EngineKind.CLAUDE_CODE to 1,
        EngineKind.CLAUDE_DESKTOP to 2,
        EngineKind.ANTIGRAVITY to 3,
        EngineKind.DEEPSEEK_HARNESS to 4,
        EngineKind.PLUGIN to 5,
    )

private fun isFastTreeWs(c: Char): Boolean =
    if (c <= ' ') (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000B' || c == '\u000C' || c >= '\u001C')
    else if (c < '\u1680' || c > '\u3000') false
    else (c == '\u3000' || c == '\u1680' || c in '\u2000'..'\u200A' || c == '\u2028' || c == '\u2029' || c == '\u205F')

private val META_BLOCK_TAGS = arrayOf(
    "command-message",
    "command-name",
    "command-args",
    "local-command-stdout",
    "local-command-caveat",
    "user_settings_change",
    "environment_context",
    "turn_aborted",
    "context_summary",
)

private fun isLowerHex16(s: String, start: Int): Boolean {
    for (i in start until start + 16) {
        val c = s[i]
        if (c !in '0'..'9' && c !in 'a'..'f') return false
    }
    return true
}

/**
 * Matches `^ws-(.+)-([0-9a-f]{16})$` without Regex.
 * Returns index of the `-` separating slug and 16-hex hash, or `-1`.
 */
private fun wsTokenHashDashIndex(raw: String): Int {
    val len = raw.length
    if (len < 21 || !raw.startsWith("ws-")) return -1
    val dash = len - 17
    if (raw[dash] != '-' || dash <= 3) return -1
    return if (isLowerHex16(raw, dash + 1)) dash else -1
}

private fun hasLetterOrDigit(s: String): Boolean {
    for (i in 0 until s.length) {
        if (Character.isLetterOrDigit(s[i])) return true
    }
    return false
}

/** Extracts the last segment after collapsing runs of 3+ underscores to `/`. */
private fun lastSegmentAfterTripleUnderscores(slug: String): String {
    val len = slug.length
    var segStart = 0
    var i = 0
    var lastNonEmptyStart = 0
    var lastNonEmptyEnd = 0
    while (i < len) {
        val c = slug[i]
        if (c == '/' || c == '\\') {
            if (i > segStart) {
                lastNonEmptyStart = segStart
                lastNonEmptyEnd = i
            }
            i++
            segStart = i
        } else if (c == '_' && i + 2 < len && slug[i + 1] == '_' && slug[i + 2] == '_') {
            if (i > segStart) {
                lastNonEmptyStart = segStart
                lastNonEmptyEnd = i
            }
            var j = i + 3
            while (j < len && slug[j] == '_') j++
            i = j
            segStart = j
        } else {
            i++
        }
    }
    if (len > segStart) {
        lastNonEmptyStart = segStart
        lastNonEmptyEnd = len
    }
    return if (lastNonEmptyEnd > lastNonEmptyStart) slug.substring(lastNonEmptyStart, lastNonEmptyEnd) else ""
}

/**
 * Decodes a daemon `ws-...-<16hex>` workspace token or filesystem path into a
 * clean folder basename.
 */
fun workspaceLabel(workspaceId: String): String {
    val raw = workspaceId.trim()
    if (raw.isEmpty()) return workspaceId
    if (raw.startsWith("ws-")) {
        val dash = wsTokenHashDashIndex(raw)
        val slugPart = if (dash > 0) raw.substring(3, dash) else raw.substring(3)
        val normalizedSlug =
            (if (slugPart.contains("___")) lastSegmentAfterTripleUnderscores(slugPart) else slugPart).trim()
        if (normalizedSlug.isEmpty() || !hasLetterOrDigit(normalizedSlug)) {
            return if (dash > 0) "本地目录 · ${raw.substring(dash + 1, dash + 5)}" else "本地目录"
        }
        return normalizedSlug
    }
    val cleaned = raw.removePrefix("\\\\?\\").trimEnd('/', '\\')
    if (cleaned.isEmpty()) return raw
    val slash = maxOf(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'))
    return if (slash >= 0 && slash + 1 < cleaned.length) cleaned.substring(slash + 1) else cleaned
}

fun workspaceDisplayPath(
    workspaceId: String,
    workspaceLabels: Map<String, String> = emptyMap(),
): String? {
    val raw = workspaceId.trim()
    if (raw.isEmpty()) return null
    workspaceLabels[raw]?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
    if (raw.startsWith("ws-")) {
        val dash = wsTokenHashDashIndex(raw)
        if (dash <= 0) return null
        val slugPart = raw.substring(3, dash)
        if (slugPart.contains("___")) {
            val parts = ArrayList<String>(6)
            val len = slugPart.length
            var segStart = 0
            var i = 0
            while (i <= len) {
                val isSep = i == len || slugPart[i] == '/' ||
                    (slugPart[i] == '_' && i + 2 < len && slugPart[i + 1] == '_' && slugPart[i + 2] == '_')
                if (isSep) {
                    val seg = slugPart.substring(segStart, i).trim('_').trim()
                    if (seg.isNotEmpty()) parts.add(seg)
                    if (i < len && slugPart[i] == '_') {
                        i += 3
                        while (i < len && slugPart[i] == '_') i++
                    } else {
                        i++
                    }
                    segStart = i
                } else {
                    i++
                }
            }
            if (parts.size >= 2) {
                return if (parts[0].length == 1 && parts[0][0].isLetter()) {
                    "${parts[0].uppercase()}: ${parts.drop(1).joinToString("/")}"
                } else {
                    parts.joinToString("/")
                }
            }
        }
        return null
    }
    val cleaned = raw.removePrefix("\\\\?\\").replace('\\', '/').trimEnd('/')
    return cleaned.takeIf { it.isNotEmpty() }
}

fun workspaceShortHash(workspaceId: String): String? {
    val raw = workspaceId.trim()
    val dash = wsTokenHashDashIndex(raw)
    return if (dash > 0) raw.substring(dash + 1, dash + 5) else null
}

fun workspaceChoiceSubtitle(
    workspaceId: String,
    workspaceLabels: Map<String, String>,
    deviceName: String,
    sessionCount: Int = 0,
    duplicated: Boolean = false,
): String {
    val path = workspaceDisplayPath(workspaceId, workspaceLabels)
    val hashTag = if (duplicated) workspaceShortHash(workspaceId)?.let { "#$it" } else null
    val parts = buildList {
        if (deviceName.isNotBlank()) add(deviceName)
        if (!path.isNullOrBlank()) add(path)
        else if (sessionCount > 0) add("$sessionCount 个历史会话")
        else add("已授权目录")
        if (hashTag != null) add(hashTag)
    }
    return parts.joinToString(" · ")
}

/**
 * Strips Claude/CLI internal XML tags, Markdown links/backticks, and heading markers.
 * Uses a zero-regex fast path for plain titles (the 85%+ common case).
 */
fun sanitizeSessionTitle(raw: String?): String {
    if (raw.isNullOrEmpty()) return ""
    val n = raw.length
    var s = 0
    while (s < n && isFastTreeWs(raw[s])) s++
    if (s == n) return ""
    var e = n
    while (e > s && isFastTreeWs(raw[e - 1])) e--

    var hasAngle = false
    var hasBracket = false
    var hasBacktick = false
    var needsWhitespaceCollapse = false
    var prevSpace = false
    for (i in s until e) {
        val c = raw[i]
        when {
            c == '<' -> hasAngle = true
            c == '[' -> hasBracket = true
            c == '`' -> hasBacktick = true
            c == ' ' -> {
                if (prevSpace) needsWhitespaceCollapse = true
                prevSpace = true
            }
            isFastTreeWs(c) -> {
                needsWhitespaceCollapse = true
                prevSpace = true
            }
            else -> prevSpace = false
        }
    }
    val hasLeadingHash = raw[s] == '#'
    if (!hasAngle && !hasBracket && !hasBacktick && !hasLeadingHash && !needsWhitespaceCollapse) {
        return if (s == 0 && e == n) raw else raw.substring(s, e)
    }

    var commandName = ""
    val sb = StringBuilder(e - s)
    var i = s
    while (i < e) {
        val c = raw[i]
        if (hasAngle && c == '<') {
            val metaEnd = matchMetaBlockTagEnd(raw, i, e)
            if (metaEnd > i) {
                if (commandName.isEmpty() && raw.regionMatches(i + 1, "command-name>", 0, 13, ignoreCase = true)) {
                    val innerStart = i + 14
                    val innerEnd = metaEnd - 15 // "</command-name>".length
                    if (innerEnd > innerStart) {
                        commandName = raw.substring(innerStart, innerEnd).trim()
                    }
                }
                sb.append(' ')
                i = metaEnd
                continue
            }
            val xmlEnd = matchSimpleXmlTagEnd(raw, i, e)
            if (xmlEnd > i) {
                sb.append(' ')
                i = xmlEnd
                continue
            }
        }
        if (hasBracket && c == '[') {
            val closeBracket = raw.indexOf(']', i + 1)
            if (closeBracket in (i + 2) until e && closeBracket + 1 < e && raw[closeBracket + 1] == '(') {
                val closeParen = raw.indexOf(')', closeBracket + 2)
                if (closeParen in (closeBracket + 2) until e) {
                    // Append inner link label (stripping backticks if any)
                    for (k in i + 1 until closeBracket) {
                        val lc = raw[k]
                        if (!hasBacktick || lc != '`') sb.append(lc)
                    }
                    i = closeParen + 1
                    continue
                }
            }
        }
        if (hasBacktick && c == '`') {
            i++
            continue
        }
        sb.append(c)
        i++
    }
    val cleaned = stripHeadingAndCollapseSpaces(sb.toString())
    if (cleaned.isNotEmpty()) return cleaned
    return commandName
}

private fun matchMetaBlockTagEnd(raw: String, start: Int, end: Int): Int {
    val afterLt = start + 1
    for (tag in META_BLOCK_TAGS) {
        val tLen = tag.length
        val openClose = afterLt + tLen
        if (openClose >= end || raw[openClose] != '>') continue
        if (!raw.regionMatches(afterLt, tag, 0, tLen, ignoreCase = true)) continue
        // Locate matching closing `</tag>` case-insensitively
        var p = openClose + 1
        while (p + tLen + 2 < end) {
            if (raw[p] == '<' && raw[p + 1] == '/' && raw[p + 2 + tLen] == '>' &&
                raw.regionMatches(p + 2, tag, 0, tLen, ignoreCase = true)
            ) {
                return p + 3 + tLen
            }
            p++
        }
    }
    return -1
}

private fun matchSimpleXmlTagEnd(raw: String, start: Int, end: Int): Int {
    var p = start + 1
    if (p < end && raw[p] == '/') p++
    if (p >= end) return -1
    val first = raw[p]
    if (!((first in 'a'..'z') || (first in 'A'..'Z'))) return -1
    p++
    while (p < end) {
        val ch = raw[p]
        if ((ch in 'a'..'z') || (ch in 'A'..'Z') || (ch in '0'..'9') || ch == '_' || ch == '-') p++
        else break
    }
    if (p >= end) return -1
    if (raw[p] == '>') return p + 1
    if (!isFastTreeWs(raw[p])) return -1
    val closeGt = raw.indexOf('>', p + 1)
    return if (closeGt in (p + 1) until end) closeGt + 1 else -1
}

private fun stripHeadingAndCollapseSpaces(input: String): String {
    val n = input.length
    var i = 0
    while (i < n && isFastTreeWs(input[i])) i++
    if (i == n) return ""
    var e = n
    while (e > i && isFastTreeWs(input[e - 1])) e--
    if (input[i] == '#') {
        while (i < e && input[i] == '#') i++
        while (i < e && isFastTreeWs(input[i])) i++
        if (i >= e) return ""
    }
    val sb = StringBuilder(e - i)
    var inSpace = false
    for (p in i until e) {
        val c = input[p]
        if (isFastTreeWs(c)) {
            if (!inSpace) {
                sb.append(' ')
                inSpace = true
            }
        } else {
            sb.append(c)
            inSpace = false
        }
    }
    return sb.toString()
}

fun deviceLabel(runnerId: String, deviceName: String?): String {
    val named = deviceName?.trim().orEmpty()
    if (named.isNotEmpty()) return named
    return "电脑 · ${runnerId.takeLast(6)}"
}

sealed interface TreeEntry {
    val key: String
    val runnerId: String
    val providerSessionId: String
    val workspaceId: String
    val provider: EngineKind
    val title: String
    val lastActivityAtMs: Long?
    val deviceNameLabel: String
    val agentLabel: String

    data class Active(
        override val key: String,
        override val runnerId: String,
        override val providerSessionId: String,
        override val workspaceId: String,
        override val provider: EngineKind,
        override val title: String,
        override val lastActivityAtMs: Long?,
        val hubSessionId: String,
        val online: Boolean,
        val controlConnected: Boolean,
        val executionState: ExecutionState,
        override val deviceNameLabel: String = "",
        override val agentLabel: String = provider.label,
    ) : TreeEntry

    data class Candidate(
        override val key: String,
        override val runnerId: String,
        override val providerSessionId: String,
        override val workspaceId: String,
        override val provider: EngineKind,
        override val title: String,
        override val lastActivityAtMs: Long?,
        val resumable: Boolean,
        val executionState: ExecutionState = ExecutionState.UNKNOWN,
        val model: String? = null,
        val totalTokens: Long? = null,
        override val deviceNameLabel: String = "",
        override val agentLabel: String = provider.label,
    ) : TreeEntry
}

fun entryActivity(entry: TreeEntry): Long {
    val stamp = entry.lastActivityAtMs?.takeIf { it > 0 } ?: 0L
    return when (entry) {
        is TreeEntry.Active ->
            when {
                entry.controlConnected -> CONTROL_CONNECTED_TIER + stamp
                entry.online -> HOST_ONLINE_TIER + stamp
                else -> stamp
            }
        is TreeEntry.Candidate -> stamp
    }
}

private const val CONTROL_CONNECTED_TIER = 2_000_000_000_000_000L
private const val HOST_ONLINE_TIER = 1_000_000_000_000_000L

data class WorkspaceGroup(
    val id: String,
    val label: String,
    val entries: List<TreeEntry>,
)

data class AgentGroup(
    val provider: EngineKind,
    val label: String,
    val workspaces: List<WorkspaceGroup>,
    val count: Int,
)

data class DeviceGroup(
    val runnerId: String,
    val label: String,
    val online: Boolean,
    val agents: List<AgentGroup>,
    val count: Int,
)

data class AttentionItem(
    val entry: TreeEntry.Active,
    val approval: PendingApproval?,
    val question: PendingQuestion?,
)

internal fun mergeHostPlugins(
    hostPlugins: List<AgentPlugin>?,
    controllerPlugins: List<AgentPlugin>,
): List<AgentPlugin> {
    if (hostPlugins.isNullOrEmpty()) return controllerPlugins
    if (controllerPlugins.isEmpty()) return hostPlugins
    val byId = LinkedHashMap<String, AgentPlugin>(hostPlugins.size + controllerPlugins.size)
    for (plugin in hostPlugins) byId[plugin.id] = plugin
    for (plugin in controllerPlugins) byId.putIfAbsent(plugin.id, plugin)
    return byId.values.toList()
}

private class SortableWorkspace(
    val group: WorkspaceGroup,
    val maxActivity: Long,
)

fun buildSessionTree(
    snapshot: Snapshot,
    providerFilter: EngineKind? = null,
    plugins: List<AgentPlugin> = emptyList(),
): List<DeviceGroup> {
    val hostCount = snapshot.hosts.size
    val revoked = HashSet<String>(hostCount)
    val hostMap = HashMap<String, HostDevice>(hostCount * 2 + 1)
    val pluginsByRunner = HashMap<String, List<AgentPlugin>>(hostCount * 2 + 1)
    val devLabelByRunner = HashMap<String, String>(hostCount * 2 + 1)
    val devices = LinkedHashMap<String, HostDevice>(hostCount * 2 + 1)
    val wsLabelCache = HashMap<String, String>(64)

    var totalCandidates = 0
    for (host in snapshot.hosts) {
        if (host.revoked) {
            revoked.add(host.runnerId)
            continue
        }
        hostMap[host.runnerId] = host
        devices[host.runnerId] = host
        pluginsByRunner[host.runnerId] = mergeHostPlugins(host.hello?.plugins, plugins)
        devLabelByRunner[host.runnerId] = deviceLabel(host.runnerId, host.hello?.deviceName)
        totalCandidates += host.hello?.candidates?.size ?: 0
    }

    val activeIdsByRunner = HashMap<String, HashSet<String>>(hostCount * 2 + 1)
    for (session in snapshot.sessions) {
        if (session.runnerId in revoked) continue
        val pid = session.binding.providerSessionId
        if (pid.isNotBlank()) activeIdsByRunner.getOrPut(session.runnerId) { HashSet(16) }.add(pid)
    }

    val discovery = HashMap<String, HashMap<String, DiscoveryCandidate>>(activeIdsByRunner.size * 2 + 1)
    if (activeIdsByRunner.isNotEmpty()) {
        for (host in snapshot.hosts) {
            val needed = activeIdsByRunner[host.runnerId] ?: continue
            val cands = host.hello?.candidates ?: continue
            val matched = HashMap<String, DiscoveryCandidate>(needed.size * 2 + 1)
            for (i in cands.indices) {
                val c = cands[i]
                if (c.providerSessionId in needed) matched[c.providerSessionId] = c
            }
            if (matched.isNotEmpty()) discovery[host.runnerId] = matched
        }
    }

    val subagentIndex = buildSubagentIndex(snapshot)
    val grouped =
        LinkedHashMap<String, LinkedHashMap<EngineKind, LinkedHashMap<String, ArrayList<TreeEntry>>>>(hostCount * 2 + 1)
    val seenActiveKeys = HashSet<String>(snapshot.sessions.size * 2 + 1)

    fun addGrouped(entry: TreeEntry) {
        grouped
            .getOrPut(entry.runnerId) { LinkedHashMap(8) }
            .getOrPut(entry.provider) { LinkedHashMap(16) }
            .getOrPut(entry.workspaceId) { ArrayList(8) }
            .add(entry)
    }

    for (session in snapshot.sessions) {
        if (session.runnerId in revoked) continue
        val binding = session.binding
        if (isKnownSubagentSession(subagentIndex, session.runnerId, binding.providerSessionId)) continue
        val activeKey = "active:${session.runnerId}/${binding.hubSessionId}"
        if (!seenActiveKeys.add(activeKey)) continue
        val effectivePlugins = pluginsByRunner[session.runnerId] ?: plugins
        val discovered = discovery[session.runnerId]?.get(binding.providerSessionId)
        val reportedProvider = session.provider ?: discovered?.provider
        val provider = engineOfSession(binding.providerSessionId, reportedProvider, effectivePlugins)
        if (providerFilter != null && providerFilter != provider) continue
        val cleanTitle =
            sanitizeSessionTitle(binding.title)
                .ifBlank { sanitizeSessionTitle(discovered?.title) }
                .ifBlank { FALLBACK_TITLE }
        addGrouped(
            TreeEntry.Active(
                key = activeKey,
                runnerId = session.runnerId,
                providerSessionId = binding.providerSessionId,
                workspaceId = binding.workspacePath,
                provider = provider,
                title = cleanTitle,
                lastActivityAtMs = discovered?.lastActivityAtMs,
                hubSessionId = binding.hubSessionId,
                online = session.online,
                controlConnected = binding.controlConnected,
                executionState = binding.executionState,
                deviceNameLabel = devLabelByRunner[session.runnerId] ?: deviceLabel(session.runnerId, null),
                agentLabel = displayEngineLabel(provider, binding.providerSessionId, reportedProvider, effectivePlugins),
            ),
        )
    }

    val seenByRunner = HashMap<String, HashSet<String>>(hostCount * 2 + 1)
    for (host in snapshot.hosts) {
        if (host.revoked) continue
        val cands = host.hello?.candidates ?: continue
        if (cands.isEmpty()) continue
        val runnerId = host.runnerId
        val devName = devLabelByRunner[runnerId]!!
        val effectivePlugins = pluginsByRunner[runnerId]!!
        val activeIds = activeIdsByRunner[runnerId]
        val seenInHost = seenByRunner.getOrPut(runnerId) { HashSet(cands.size * 2 + 1) }
        val byProvider = grouped.getOrPut(runnerId) { LinkedHashMap(8) }
        val keyPrefix = "candidate:$runnerId/"
        for (i in cands.indices) {
            val candidate = cands[i]
            val pid = candidate.providerSessionId
            if (activeIds != null && pid in activeIds) continue
            if (!seenInHost.add(pid)) continue
            val provider = engineOfSession(pid, candidate.provider, effectivePlugins)
            if (providerFilter != null && providerFilter != provider) continue
            val cleanTitle = sanitizeSessionTitle(candidate.title).ifBlank { FALLBACK_TITLE }
            byProvider
                .getOrPut(provider) { LinkedHashMap(32) }
                .getOrPut(candidate.workspacePath) { ArrayList(8) }
                .add(
                    TreeEntry.Candidate(
                        key = keyPrefix + pid,
                        runnerId = runnerId,
                        providerSessionId = pid,
                        workspaceId = candidate.workspacePath,
                        provider = provider,
                        title = cleanTitle,
                        lastActivityAtMs = candidate.lastActivityAtMs,
                        resumable = candidate.resumable,
                        executionState = candidate.executionState,
                        model = candidate.model,
                        totalTokens = candidate.totalTokens,
                        deviceNameLabel = devName,
                        agentLabel = displayEngineLabel(provider, pid, candidate.provider, effectivePlugins),
                    ),
                )
        }
    }

    for (runnerId in grouped.keys) {
        if (runnerId in revoked) continue
        devices.putIfAbsent(runnerId, HostDevice(runnerId, false, false, null))
    }

    val result = ArrayList<DeviceGroup>(devices.size)
    for (host in devices.values) {
        val byProvider = grouped[host.runnerId]
        val agents =
            if (byProvider == null || byProvider.isEmpty()) {
                emptyList()
            } else {
                val sortedProviders =
                    byProvider.entries.sortedWith(
                        compareBy<Map.Entry<EngineKind, LinkedHashMap<String, ArrayList<TreeEntry>>>> {
                            providerOrder[it.key] ?: Int.MAX_VALUE
                        }.thenBy { it.key.label },
                    )
                val agentList = ArrayList<AgentGroup>(sortedProviders.size)
                for ((provider, workspaces) in sortedProviders) {
                    val sortable = ArrayList<SortableWorkspace>(workspaces.size)
                    var agentCount = 0
                    for ((wsId, items) in workspaces) {
                        items.sortWith(ENTRY_ORDER)
                        val maxAct = if (items.isEmpty()) 0L else entryActivity(items[0])
                        val wsLabel = wsLabelCache.getOrPut(wsId) { workspaceLabel(wsId) }
                        sortable.add(SortableWorkspace(WorkspaceGroup(wsId, wsLabel, items), maxAct))
                        agentCount += items.size
                    }
                    sortable.sortWith(WORKSPACE_ORDER)
                    val groups = ArrayList<WorkspaceGroup>(sortable.size)
                    for (s in sortable) groups.add(s.group)
                    agentList.add(AgentGroup(provider, provider.label, groups, agentCount))
                }
                agentList
            }
        var total = 0
        for (a in agents) total += a.count
        result.add(
            DeviceGroup(
                runnerId = host.runnerId,
                label = devLabelByRunner[host.runnerId] ?: deviceLabel(host.runnerId, host.hello?.deviceName),
                online = host.online,
                agents = agents,
                count = total,
            ),
        )
    }
    result.sortWith(DEVICE_ORDER)
    return result
}

private val ENTRY_ORDER: Comparator<TreeEntry> =
    Comparator { a, b ->
        val cmp = entryActivity(b).compareTo(entryActivity(a))
        if (cmp != 0) cmp else a.title.compareTo(b.title)
    }

private val WORKSPACE_ORDER: Comparator<SortableWorkspace> =
    Comparator { a, b ->
        val cmp = b.maxActivity.compareTo(a.maxActivity)
        if (cmp != 0) cmp else a.group.label.compareTo(b.group.label)
    }

private val DEVICE_ORDER: Comparator<DeviceGroup> =
    Comparator { a, b ->
        val cmp = b.online.compareTo(a.online)
        if (cmp != 0) cmp else a.label.compareTo(b.label)
    }

private const val FALLBACK_TITLE = "新会话"

fun entryKeyOf(entry: TreeEntry): String =
    when (entry) {
        is TreeEntry.Active -> "${entry.runnerId}/${entry.hubSessionId}"
        is TreeEntry.Candidate -> entry.key
    }

fun flattenTree(devices: List<DeviceGroup>): List<TreeEntry> =
    devices.flatMap { device -> device.agents.flatMap { it.workspaces.flatMap { it.entries } } }

/**
 * Builds the global cross-device attention queue directly from active sessions
 * and inline approvals/questions in O(activeSessions), completely avoiding a
 * full [buildSessionTree] traversal over thousands of discovery candidates.
 */
fun buildAttentionQueue(
    snapshot: Snapshot,
    plugins: List<AgentPlugin> = emptyList(),
): List<AttentionItem> {
    if (snapshot.sessions.isEmpty()) return emptyList()
    val hostMap = HashMap<String, HostDevice>(snapshot.hosts.size * 2 + 1)
    val revoked = HashSet<String>()
    val approvalsByKey = HashMap<String, PendingApproval>(8)
    val questionsByKey = HashMap<String, PendingQuestion>(8)
    for (host in snapshot.hosts) {
        if (host.revoked) {
            revoked.add(host.runnerId)
            continue
        }
        hostMap[host.runnerId] = host
        val hello = host.hello ?: continue
        for (appr in hello.pendingApprovalsList) {
            approvalsByKey.putIfAbsent("${host.runnerId}/${appr.hubSessionId}", appr)
        }
        for (q in hello.pendingQuestionsList) {
            questionsByKey.putIfAbsent("${host.runnerId}/${q.hubSessionId}", q)
        }
    }

    val seenHubKeys = HashSet<String>(16)
    val selected = ArrayList<AttentionItem>(8)
    for (session in snapshot.sessions) {
        if (!session.online || session.runnerId in revoked) continue
        val binding = session.binding
        if (!binding.controlConnected) continue
        val hubKey = "${session.runnerId}/${binding.hubSessionId}"
        val appr = approvalsByKey[hubKey]
        val q = questionsByKey[hubKey]
        if (!binding.executionState.waiting && appr == null && q == null) continue
        if (!seenHubKeys.add(hubKey)) continue

        val host = hostMap[session.runnerId]
        val discovered =
            if (binding.providerSessionId.isNotBlank()) {
                host?.hello?.candidates?.firstOrNull { it.providerSessionId == binding.providerSessionId }
            } else null
        val effectivePlugins = mergeHostPlugins(host?.hello?.plugins, plugins)
        val reportedProvider = session.provider ?: discovered?.provider
        val provider = engineOfSession(binding.providerSessionId, reportedProvider, effectivePlugins)
        val cleanTitle =
            sanitizeSessionTitle(binding.title)
                .ifBlank { sanitizeSessionTitle(discovered?.title) }
                .ifBlank { FALLBACK_TITLE }
        val active =
            TreeEntry.Active(
                key = "active:$hubKey",
                runnerId = session.runnerId,
                providerSessionId = binding.providerSessionId,
                workspaceId = binding.workspacePath,
                provider = provider,
                title = cleanTitle,
                lastActivityAtMs = discovered?.lastActivityAtMs,
                hubSessionId = binding.hubSessionId,
                online = session.online,
                controlConnected = binding.controlConnected,
                executionState = binding.executionState,
                deviceNameLabel = deviceLabel(session.runnerId, host?.hello?.deviceName),
                agentLabel = displayEngineLabel(provider, binding.providerSessionId, reportedProvider, effectivePlugins),
            )
        selected.add(AttentionItem(entry = active, approval = appr, question = q))
    }
    if (selected.size > 1) {
        selected.sortWith(Comparator { a, b -> entryActivity(b.entry).compareTo(entryActivity(a.entry)) })
    }
    return selected
}
