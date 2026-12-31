package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.HostDevice
import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException

internal const val HOST_PAIRING_POLL_INTERVAL_MS: Long = 2_000L
internal const val HOST_PAIRING_TICK_INTERVAL_MS: Long = 1_000L
internal const val HOST_PAIRED_BANNER_DURATION_MS: Long = 5_000L

internal sealed interface PairingCountdownState {
    data object FallbackStatic : PairingCountdownState

    data class Active(
        val remainingSeconds: Long,
    ) : PairingCountdownState

    data object Expired : PairingCountdownState
}

internal fun parseBindingExpiresAtEpochMs(expiresAt: String?): Long? {
    val trimmed = expiresAt?.trim().orEmpty()
    if (trimmed.isEmpty()) return null
    return try {
        Instant.parse(trimmed).toEpochMilli()
    } catch (_: DateTimeParseException) {
        try {
            OffsetDateTime.parse(trimmed).toInstant().toEpochMilli()
        } catch (_: DateTimeParseException) {
            null
        }
    }
}

internal fun resolvePairingCountdown(
    expiresAtEpochMs: Long?,
    nowEpochMs: Long,
): PairingCountdownState {
    if (expiresAtEpochMs == null) return PairingCountdownState.FallbackStatic
    val remainingMs = expiresAtEpochMs - nowEpochMs
    if (remainingMs <= 0L) return PairingCountdownState.Expired
    val remainingSeconds = ((remainingMs + 999L) / 1_000L).coerceAtLeast(1L)
    return PairingCountdownState.Active(remainingSeconds)
}

internal fun formatPairingCountdownHeader(state: PairingCountdownState): String =
    when (state) {
        PairingCountdownState.FallbackStatic -> "一次性设备绑定码（10 分钟内有效）"
        is PairingCountdownState.Active -> {
            val minutes = state.remainingSeconds / 60L
            val seconds = state.remainingSeconds % 60L
            "一次性设备绑定码（剩余 $minutes:${seconds.toString().padStart(2, '0')}）"
        }
        PairingCountdownState.Expired -> "一次性设备绑定码已过期"
    }

internal fun activeRunnerIds(hosts: List<HostDevice>): Set<String> =
    hosts.asSequence().filterNot { it.revoked }.map { it.runnerId }.toSet()

internal fun detectNewlyPairedHost(
    hosts: List<HostDevice>,
    baselineRunnerIds: Set<String>,
): HostDevice? = hosts.firstOrNull { !it.revoked && it.runnerId !in baselineRunnerIds }

internal fun formatPairedHostBanner(host: HostDevice): String =
    "已配对新电脑：${deviceLabel(host.runnerId, host.hello?.deviceName)}"
