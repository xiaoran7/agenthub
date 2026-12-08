package com.agentplatform.mobile.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.runtime.saveable.rememberSaveable
import kotlin.math.sqrt
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.agentplatform.mobile.data.RemoteUsageDigest
import com.agentplatform.mobile.data.RemoteUsageRankRow
import com.agentplatform.mobile.data.RemoteUsageSessionRow
import com.agentplatform.mobile.data.UsagePeriod
import com.agentplatform.mobile.data.formatCacheHitRate
import com.agentplatform.mobile.data.formatCompactTokens
import com.agentplatform.mobile.data.formatRelativeSyncTime
import com.agentplatform.mobile.data.formatThroughputFloor
import com.agentplatform.mobile.data.formatUsd
import com.agentplatform.mobile.data.staleReasonLabel
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
internal fun UsagePeriodSegmentedBar(
    selected: UsagePeriod,
    onSelect: (UsagePeriod) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(OrcaRadius.tile),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(3.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            UsagePeriod.entries.forEach { period ->
                val active = period == selected
                Surface(
                    onClick = { onSelect(period) },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(8.dp),
                    color =
                        if (active) OrcaColors.accentBlue.copy(alpha = 0.14f)
                        else MaterialTheme.colorScheme.surface,
                ) {
                    Box(
                        modifier = Modifier.padding(vertical = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = period.label,
                            style =
                                MaterialTheme.typography.labelLarge.copy(
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                ),
                            color =
                                if (active) OrcaColors.accentBlue
                                else MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun StaleCacheBanner(
    staleReason: String?,
    cachedAt: String?,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(OrcaRadius.tile),
        color = OrcaColors.accentAmber.copy(alpha = 0.10f),
        border = BorderStroke(1.dp, OrcaColors.accentAmber.copy(alpha = 0.35f)),
    ) {
        Text(
            text =
                buildString {
                    append(staleReasonLabel(staleReason))
                    append(" · 当前展示最近一次缓存快照")
                    if (!cachedAt.isNullOrBlank()) {
                        append("（同步于 ")
                        append(formatRelativeSyncTime(cachedAt))
                        append("）")
                    }
                },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.padding(horizontal = OrcaSpace.md, vertical = OrcaSpace.sm),
        )
    }
}

@Composable
internal fun UsageKpiGrid(
    digest: RemoteUsageDigest,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
        ) {
            UsageKpiCard(
                label = "估算费用",
                value = formatUsd(digest.cost),
                sub =
                    if (digest.from.isNotBlank() && digest.to.isNotBlank()) "${digest.from} – ${digest.to}"
                    else "按模型费率估算",
                modifier = Modifier.weight(1f),
            )
            UsageKpiCard(
                label = "净消耗 Tokens",
                value = formatCompactTokens(digest.tokens),
                sub = "入 ${formatCompactTokens(digest.input)} · 出 ${formatCompactTokens(digest.output)}",
                modifier = Modifier.weight(1f),
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
        ) {
            UsageKpiCard(
                label = "调用与会话",
                value = digest.calls.toString(),
                sub =
                    if (digest.errors > 0L) "${digest.sessions} 会话 · ${digest.errors} 失败"
                    else "${digest.sessions} 会话 · 无失败",
                modifier = Modifier.weight(1f),
            )
            UsageKpiCard(
                label = "缓存命中与速度",
                value = formatCacheHitRate(digest.input, digest.cacheRead, digest.cacheWrite),
                sub = "下限 ${formatThroughputFloor(digest.floorOut, digest.floorMs)}",
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun UsageKpiCard(
    label: String,
    value: String,
    sub: String,
    modifier: Modifier = Modifier,
) {
    OrcaCard(modifier) {
        Column(
            modifier = Modifier.padding(OrcaSpace.md),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = value,
                style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = sub,
                style = OrcaType.mono,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

internal enum class UsageMetric(val label: String) {
    COST("费用"),
    TOKENS("Tokens"),
    CALLS("调用"),
}

internal fun usageMetricValue(cost: Double, tokens: Long, calls: Long, metric: UsageMetric): Double =
    when (metric) {
        UsageMetric.COST -> cost
        UsageMetric.TOKENS -> tokens.toDouble()
        UsageMetric.CALLS -> calls.toDouble()
    }

internal fun sortUsageRankRows(
    rows: List<RemoteUsageRankRow>,
    metric: UsageMetric,
): List<RemoteUsageRankRow> =
    rows.sortedWith(
        when (metric) {
            UsageMetric.COST ->
                compareByDescending<RemoteUsageRankRow> { it.cost }
                    .thenByDescending { it.tokens }
                    .thenByDescending { it.calls }
            UsageMetric.TOKENS ->
                compareByDescending<RemoteUsageRankRow> { it.tokens }
                    .thenByDescending { it.cost }
                    .thenByDescending { it.calls }
            UsageMetric.CALLS ->
                compareByDescending<RemoteUsageRankRow> { it.calls }
                    .thenByDescending { it.tokens }
                    .thenByDescending { it.cost }
        },
    )

internal fun sortUsageSessionRows(
    rows: List<RemoteUsageSessionRow>,
    metric: UsageMetric,
): List<RemoteUsageSessionRow> =
    rows.sortedWith(
        when (metric) {
            UsageMetric.COST ->
                compareByDescending<RemoteUsageSessionRow> { it.cost }
                    .thenByDescending { it.tokens }
                    .thenByDescending { it.calls }
            UsageMetric.TOKENS ->
                compareByDescending<RemoteUsageSessionRow> { it.tokens }
                    .thenByDescending { it.cost }
                    .thenByDescending { it.calls }
            UsageMetric.CALLS ->
                compareByDescending<RemoteUsageSessionRow> { it.calls }
                    .thenByDescending { it.tokens }
                    .thenByDescending { it.cost }
        },
    )

internal fun formatUsageMetricPair(cost: Double, tokens: Long, calls: Long, metric: UsageMetric): String =
    when (metric) {
        UsageMetric.COST -> "${formatUsd(cost)} · ${formatCompactTokens(tokens)}"
        UsageMetric.TOKENS -> "${formatCompactTokens(tokens)} · ${formatUsd(cost)}"
        UsageMetric.CALLS -> "$calls 次 · ${formatCompactTokens(tokens)}"
    }

@Composable
internal fun UsageTrendChartCard(
    digest: RemoteUsageDigest,
    metric: UsageMetric,
    onMetricChange: (UsageMetric) -> Unit,
    modifier: Modifier = Modifier,
) {
    val barColor = OrcaColors.accentBlue
    val emptyColor = MaterialTheme.colorScheme.outline.copy(alpha = 0.55f)
    val values =
        remember(digest.series, metric) {
            digest.series.map { pt -> usageMetricValue(pt.cost, pt.tokens, pt.calls, metric) }
        }
    val maxVal = remember(values) { values.maxOrNull()?.coerceAtLeast(1e-6) ?: 1.0 }
    val zone = remember { ZoneId.systemDefault() }
    val firstLabel =
        remember(digest.series, digest.period) {
            digest.series.firstOrNull()?.t?.let { formatBucketLabel(it, digest.period, zone) }.orEmpty()
        }
    val lastLabel =
        remember(digest.series, digest.period) {
            digest.series.lastOrNull()?.t?.let { formatBucketLabel(it, digest.period, zone) }.orEmpty()
        }

    OrcaCard(modifier) {
        Column(
            modifier = Modifier.padding(OrcaSpace.md),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "消耗趋势",
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs)) {
                    UsageMetric.entries.forEach { m ->
                        OrcaFilterPill(
                            label = m.label,
                            active = m == metric,
                            onClick = { onMetricChange(m) },
                        )
                    }
                }
            }

            if (digest.series.isEmpty()) {
                Text(
                    text = "该周期内暂无趋势数据",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = OrcaSpace.md),
                )
            } else {
                Canvas(
                    modifier = Modifier.fillMaxWidth().height(124.dp),
                ) {
                    val count = values.size
                    val gap = if (count > 24) 2.dp.toPx() else 4.dp.toPx()
                    val barW = ((size.width - gap * (count - 1).coerceAtLeast(0)) / count).coerceAtLeast(2.dp.toPx())
                    val radius = CornerRadius(3.dp.toPx(), 3.dp.toPx())
                    values.forEachIndexed { idx, v ->
                        val frac = (v / maxVal).toFloat().coerceIn(0f, 1f)
                        val barH =
                            if (v <= 0.0) 3.dp.toPx()
                            else (size.height * frac).coerceAtLeast(6.dp.toPx())
                        val left = idx * (barW + gap)
                        drawRoundRect(
                            color = if (v > 0.0) barColor.copy(alpha = 0.85f) else emptyColor,
                            topLeft = Offset(left, size.height - barH),
                            size = Size(barW, barH),
                            cornerRadius = radius,
                        )
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(firstLabel, style = OrcaType.mono, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(lastLabel, style = OrcaType.mono, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

private fun formatBucketLabel(tsMs: Long, period: UsagePeriod, zone: ZoneId): String {
    if (tsMs <= 0L) return ""
    val pattern = if (period == UsagePeriod.TODAY) "HH:mm" else "M/d"
    return DateTimeFormatter.ofPattern(pattern, Locale.US)
        .withZone(zone)
        .format(Instant.ofEpochMilli(tsMs))
}

@Composable
internal fun UsageRankCard(
    title: String,
    rows: List<RemoteUsageRankRow>,
    totalCost: Double,
    metric: UsageMetric = UsageMetric.COST,
    modifier: Modifier = Modifier,
) {
    val effectiveMetric = if (metric == UsageMetric.COST && totalCost <= 0.0) UsageMetric.TOKENS else metric
    val sortedRows = remember(rows, effectiveMetric) { sortUsageRankRows(rows, effectiveMetric) }
    val maxMetric =
        remember(sortedRows, effectiveMetric) {
            sortedRows
                .maxOfOrNull { usageMetricValue(it.cost, it.tokens, it.calls, effectiveMetric) }
                ?.coerceAtLeast(1e-6) ?: 1.0
        }
    OrcaCard(modifier) {
        Column(
            modifier = Modifier.padding(OrcaSpace.md),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                Text("${sortedRows.size} 项", style = OrcaType.mono, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (sortedRows.isEmpty()) {
                Text(
                    text = "该周期暂无记录",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                sortedRows.take(8).forEach { row ->
                    val rowVal = usageMetricValue(row.cost, row.tokens, row.calls, effectiveMetric)
                    val frac =
                        if (rowVal <= 0.0) 0f
                        else (rowVal / maxMetric).toFloat().coerceIn(0.015f, 1f)
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = row.name,
                                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f).padding(end = OrcaSpace.sm),
                            )
                            Text(
                                text = formatUsageMetricPair(row.cost, row.tokens, row.calls, effectiveMetric),
                                style = OrcaType.mono,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                            )
                        }
                        Box(
                            modifier =
                                Modifier
                                    .fillMaxWidth()
                                    .height(5.dp)
                                    .clip(RoundedCornerShape(OrcaRadius.pill))
                                    .background(MaterialTheme.colorScheme.surfaceVariant),
                        ) {
                            if (frac > 0f) {
                                Box(
                                    modifier =
                                        Modifier
                                            .fillMaxWidth(frac)
                                            .height(5.dp)
                                            .background(OrcaColors.accentBlue),
                                )
                            }
                        }
                        Text(
                            text =
                                buildString {
                                    append("${row.calls} 次调用 · 缓存 ${formatCacheHitRate(row.input, row.cacheRead, row.cacheWrite)}")
                                    if (row.errors > 0L) append(" · ${row.errors} 失败")
                                },
                            style = OrcaType.mono,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

private enum class HeatmapRange(val label: String, val days: Int) {
    DAYS_16("16 天", 16),
    WEEKS_16("16 周", 16 * 7),
}

private data class HeatmapDaySlot(
    val date: String,
    val shortLabel: String,
    val tokens: Long,
    val cost: Double,
    val calls: Long,
)

private fun heatmapLevel(tokens: Long, maxTokens: Long): Int {
    if (tokens <= 0L || maxTokens <= 0L) return 0
    val ratio = sqrt(tokens.toDouble() / maxTokens.toDouble())
    return when {
        ratio >= 0.78 -> 4
        ratio >= 0.52 -> 3
        ratio >= 0.28 -> 2
        else -> 1
    }
}

private fun heatmapPalette(isLight: Boolean, emptyColor: Color): List<Color> =
    if (isLight) {
        listOf(
            emptyColor,
            Color(0xFFC6EBC9),
            Color(0xFF74C686),
            Color(0xFF2E9E53),
            Color(0xFF14532D),
        )
    } else {
        listOf(
            emptyColor,
            Color(0xFF14532D),
            Color(0xFF15803D),
            Color(0xFF22C55E),
            Color(0xFF4ADE80),
        )
    }

@Composable
internal fun UsageHeatmapCard(
    digest: RemoteUsageDigest,
    modifier: Modifier = Modifier,
) {
    var range by rememberSaveable { mutableStateOf(HeatmapRange.WEEKS_16) }
    var selectedDate by remember { mutableStateOf<String?>(null) }
    val byDate = remember(digest.heat) { digest.heat.associateBy { it.date } }
    val today = remember(digest.to, digest.heat.lastOrNull()?.date) { LocalDate.now() }
    val slots =
        remember(byDate, today, range) {
            (range.days - 1 downTo 0).map { offset ->
                val d = today.minusDays(offset.toLong())
                val iso = d.toString()
                val hit = byDate[iso]
                HeatmapDaySlot(
                    date = iso,
                    shortLabel = "${d.monthValue}/${d.dayOfMonth}",
                    tokens = hit?.tokens ?: 0L,
                    cost = hit?.cost ?: 0.0,
                    calls = hit?.calls ?: 0L,
                )
            }
        }
    val activeDays = remember(slots) { slots.count { it.tokens > 0L } }
    val maxTokens = remember(slots) { slots.maxOfOrNull { it.tokens }?.coerceAtLeast(1L) ?: 1L }
    val isLight = LocalAppearance.current.light
    val emptyColor = MaterialTheme.colorScheme.surfaceVariant
    val emptyBorder = MaterialTheme.colorScheme.outline.copy(alpha = 0.45f)
    val palette = remember(isLight, emptyColor) { heatmapPalette(isLight, emptyColor) }
    val selectedSlot = remember(slots, selectedDate) { slots.firstOrNull { it.date == selectedDate } }

    OrcaCard(modifier) {
        Column(
            modifier = Modifier.padding(OrcaSpace.md),
            verticalArrangement = Arrangement.spacedBy(OrcaSpace.sm),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (range == HeatmapRange.DAYS_16) "近 16 天活跃热力图" else "近 16 周活跃热力图",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = "$activeDays / ${range.days} 天活跃",
                        style = OrcaType.mono,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(OrcaSpace.xs)) {
                    HeatmapRange.entries.forEach { option ->
                        OrcaFilterPill(
                            label = option.label,
                            active = option == range,
                            onClick = {
                                range = option
                                selectedDate = null
                            },
                        )
                    }
                }
            }

            if (range == HeatmapRange.DAYS_16) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    slots.chunked(4).forEach { rowSlots ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            rowSlots.forEach { slot ->
                                val lv = heatmapLevel(slot.tokens, maxTokens)
                                val bg = palette[lv]
                                val darkInk = Color(0xFF0A2E1A)
                                val fg =
                                    when {
                                        isLight && lv >= 3 -> Color.White
                                        !isLight && lv >= 3 -> darkInk
                                        !isLight && lv in 1..2 -> Color.White
                                        else -> MaterialTheme.colorScheme.onSurface
                                    }
                                val subFg =
                                    when {
                                        isLight && lv >= 3 -> Color.White.copy(alpha = 0.82f)
                                        !isLight && lv >= 3 -> darkInk.copy(alpha = 0.78f)
                                        !isLight && lv in 1..2 -> Color.White.copy(alpha = 0.80f)
                                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                                    }
                                val isSelected = slot.date == selectedDate
                                Surface(
                                    onClick = { selectedDate = if (isSelected) null else slot.date },
                                    modifier = Modifier.weight(1f),
                                    shape = RoundedCornerShape(8.dp),
                                    color = bg,
                                    border =
                                        BorderStroke(
                                            if (isSelected) 1.5.dp else 0.75.dp,
                                            if (isSelected) OrcaColors.accentBlue else emptyBorder,
                                        ),
                                ) {
                                    Column(
                                        modifier = Modifier.padding(vertical = 8.dp, horizontal = 4.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(slot.shortLabel, style = OrcaType.mono, color = subFg, maxLines = 1)
                                        Text(
                                            text = if (slot.tokens > 0L) formatCompactTokens(slot.tokens) else "—",
                                            style = OrcaType.mono.copy(fontWeight = FontWeight.SemiBold),
                                            color = fg,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                if (selectedSlot != null) {
                    Text(
                        text = "${selectedSlot.date} · ${formatUsd(selectedSlot.cost)} · ${formatCompactTokens(selectedSlot.tokens)} · ${selectedSlot.calls} 次调用",
                        style = OrcaType.mono,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            } else {
                val weeks = 16
                Canvas(modifier = Modifier.fillMaxWidth().height(98.dp)) {
                    val gap = 3.dp.toPx()
                    val cellW = ((size.width - gap * (weeks - 1)) / weeks).coerceAtLeast(4.dp.toPx())
                    val cellH = ((size.height - gap * 6) / 7f).coerceAtLeast(4.dp.toPx())
                    val side = minOf(cellW, cellH)
                    val xOffset = ((size.width - (side * weeks + gap * (weeks - 1))) / 2f).coerceAtLeast(0f)
                    val radius = CornerRadius(2.5.dp.toPx(), 2.5.dp.toPx())
                    val borderStroke = Stroke(width = 0.75.dp.toPx())
                    slots.forEachIndexed { index, slot ->
                        val col = index / 7
                        val row = index % 7
                        val lv = heatmapLevel(slot.tokens, maxTokens)
                        val tl = Offset(xOffset + col * (side + gap), row * (side + gap))
                        val sz = Size(side, side)
                        drawRoundRect(color = palette[lv], topLeft = tl, size = sz, cornerRadius = radius)
                        if (lv == 0) {
                            drawRoundRect(
                                color = emptyBorder,
                                topLeft = tl,
                                size = sz,
                                cornerRadius = radius,
                                style = borderStroke,
                            )
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${slots.firstOrNull()?.shortLabel.orEmpty()} – ${slots.lastOrNull()?.shortLabel.orEmpty()}",
                    style = OrcaType.mono,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text("少", style = OrcaType.mono, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    palette.forEachIndexed { idx, swatch ->
                        Box(
                            modifier =
                                Modifier
                                    .size(10.dp)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(swatch)
                                    .then(
                                        if (idx == 0) Modifier.border(0.75.dp, emptyBorder, RoundedCornerShape(2.dp))
                                        else Modifier
                                    ),
                        )
                    }
                    Text("多", style = OrcaType.mono, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

@Composable
internal fun UsageTopSessionsCard(
    sessions: List<RemoteUsageSessionRow>,
    metric: UsageMetric = UsageMetric.COST,
    modifier: Modifier = Modifier,
) {
    if (sessions.isNotEmpty()) {
        val effectiveMetric = if (metric == UsageMetric.COST && sessions.none { it.cost > 0.0 }) UsageMetric.TOKENS else metric
        val sortedSessions = remember(sessions, effectiveMetric) { sortUsageSessionRows(sessions, effectiveMetric) }
        OrcaCard(modifier) {
        Column(modifier = Modifier.padding(OrcaSpace.md)) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(bottom = OrcaSpace.sm),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("高消耗会话", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                Text("Top ${sortedSessions.take(10).size}", style = OrcaType.mono, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            sortedSessions.take(10).forEachIndexed { idx, row ->
                if (idx > 0) {
                    Spacer(Modifier.height(OrcaSpace.xs))
                    OrcaRowDivider(startInset = 0.dp)
                    Spacer(Modifier.height(OrcaSpace.xs))
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f).padding(end = OrcaSpace.sm)) {
                        Text(
                            text = row.label,
                            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text =
                                buildString {
                                    append(row.agentName.ifBlank { row.agent })
                                    if (!row.workspace.isNullOrBlank() && row.workspace != row.label) {
                                        append(" · ${row.workspace}")
                                    }
                                    if (row.model.isNotBlank()) append(" · ${row.model}")
                                },
                            style = OrcaType.mono,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    val primaryVal =
                        when (effectiveMetric) {
                            UsageMetric.COST -> formatUsd(row.cost)
                            UsageMetric.TOKENS -> formatCompactTokens(row.tokens)
                            UsageMetric.CALLS -> "${row.calls} 次"
                        }
                    val secondaryVal =
                        when (effectiveMetric) {
                            UsageMetric.COST -> "${formatCompactTokens(row.tokens)} · ${row.calls} 次"
                            UsageMetric.TOKENS -> "${formatUsd(row.cost)} · ${row.calls} 次"
                            UsageMetric.CALLS -> "${formatCompactTokens(row.tokens)} · ${formatUsd(row.cost)}"
                        }
                    Column(horizontalAlignment = Alignment.End) {
                        Text(
                            text = primaryVal,
                            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = secondaryVal,
                            style = OrcaType.mono,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
        }
    }
}
