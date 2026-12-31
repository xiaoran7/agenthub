package com.agentplatform.mobile.ui

import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.HostHello
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

class HostPairingLifecycleTest {
    private fun sampleHost(
        runnerId: String,
        deviceName: String? = null,
        revoked: Boolean = false,
        online: Boolean = true,
    ): HostDevice =
        HostDevice(
            runnerId = runnerId,
            online = online,
            revoked = revoked,
            hello = deviceName?.let { HostHello.Empty.copy(deviceName = it) },
        )

    @Test
    fun `parseBindingExpiresAtEpochMs parses UTC and offset ISO-8601 timestamps`() {
        val expectedUtc = Instant.parse("2026-12-30T16:30:00.250Z").toEpochMilli()
        assertEquals(expectedUtc, parseBindingExpiresAtEpochMs("2026-12-30T16:30:00.250Z"))
        assertEquals(expectedUtc, parseBindingExpiresAtEpochMs("  2026-12-30T16:30:00.250Z  "))

        val expectedOffset = Instant.parse("2026-12-30T08:30:00Z").toEpochMilli()
        assertEquals(expectedOffset, parseBindingExpiresAtEpochMs("2026-12-30T16:30:00+08:00"))
    }

    @Test
    fun `parseBindingExpiresAtEpochMs returns null for null, blank, or invalid input`() {
        assertNull(parseBindingExpiresAtEpochMs(null))
        assertNull(parseBindingExpiresAtEpochMs(""))
        assertNull(parseBindingExpiresAtEpochMs("   "))
        assertNull(parseBindingExpiresAtEpochMs("not-a-timestamp"))
        assertNull(parseBindingExpiresAtEpochMs("2026-13-45T99:99:99Z"))
    }

    @Test
    fun `resolvePairingCountdown falls back to static copy when expiresAt is missing`() {
        val state = resolvePairingCountdown(expiresAtEpochMs = null, nowEpochMs = 1_000_000L)
        assertEquals(PairingCountdownState.FallbackStatic, state)
        assertEquals("一次性设备绑定码（10 分钟内有效）", formatPairingCountdownHeader(state))
    }

    @Test
    fun `resolvePairingCountdown ticks down and transitions to Expired at zero`() {
        val expiresAt = 1_000_000L + 600_000L

        val full = resolvePairingCountdown(expiresAt, nowEpochMs = 1_000_000L)
        assertEquals(PairingCountdownState.Active(600L), full)
        assertEquals("一次性设备绑定码（剩余 10:00）", formatPairingCountdownHeader(full))

        val partialSecond = resolvePairingCountdown(expiresAt, nowEpochMs = expiresAt - 5_200L)
        assertEquals(PairingCountdownState.Active(6L), partialSecond)
        assertEquals("一次性设备绑定码（剩余 0:06）", formatPairingCountdownHeader(partialSecond))

        val lastMillis = resolvePairingCountdown(expiresAt, nowEpochMs = expiresAt - 1L)
        assertEquals(PairingCountdownState.Active(1L), lastMillis)
        assertEquals("一次性设备绑定码（剩余 0:01）", formatPairingCountdownHeader(lastMillis))

        val exactZero = resolvePairingCountdown(expiresAt, nowEpochMs = expiresAt)
        assertEquals(PairingCountdownState.Expired, exactZero)
        assertEquals("一次性设备绑定码已过期", formatPairingCountdownHeader(exactZero))

        val pastZero = resolvePairingCountdown(expiresAt, nowEpochMs = expiresAt + 5_000L)
        assertEquals(PairingCountdownState.Expired, pastZero)
    }

    @Test
    fun `activeRunnerIds excludes revoked hosts`() {
        val hosts =
            listOf(
                sampleHost("runner-1", revoked = false),
                sampleHost("runner-2", revoked = true),
                sampleHost("runner-3", revoked = false),
            )
        assertEquals(setOf("runner-1", "runner-3"), activeRunnerIds(hosts))
    }

    @Test
    fun `detectNewlyPairedHost detects only new non-revoked hosts`() {
        val baseline = setOf("runner-1")

        // No new host yet, plus a revoked unknown host must be ignored.
        val beforePairing =
            listOf(
                sampleHost("runner-1", deviceName = "MacBook"),
                sampleHost("runner-revoked", deviceName = "Old PC", revoked = true),
            )
        assertNull(detectNewlyPairedHost(beforePairing, baseline))

        // New non-revoked host appears.
        val newHost = sampleHost("runner-2", deviceName = "Studio Desktop", revoked = false)
        val afterPairing = beforePairing + newHost
        assertEquals(newHost, detectNewlyPairedHost(afterPairing, baseline))
        assertEquals("已配对新电脑：Studio Desktop", formatPairedHostBanner(newHost))
    }

    @Test
    fun `formatPairedHostBanner falls back to runnerId suffix when deviceName is absent`() {
        val unnamed = sampleHost("runner-abcdef123456", deviceName = null)
        assertEquals("已配对新电脑：电脑 · 123456", formatPairedHostBanner(unnamed))
    }
}
