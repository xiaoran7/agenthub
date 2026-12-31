package com.agentplatform.mobile.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PluginCompatibilityTest {

    @Test
    fun `parseSemVer and compareSemVer handle v-prefix, prereleases, build metadata, and malformed input`() {
        val v1 = requireNotNull(parseSemVer("v2.8.80"))
        val v2 = requireNotNull(parseSemVer("2.8.81+build.42"))
        val pre1 = requireNotNull(parseSemVer("2.8.81-rc.1"))
        val pre2 = requireNotNull(parseSemVer("2.8.81-rc.2"))
        val pre10 = requireNotNull(parseSemVer("2.8.81-rc.10"))
        val preAlpha = requireNotNull(parseSemVer("2.8.81-alpha"))

        assertEquals(-1, compareSemVer(v1, v2))
        assertEquals(1, compareSemVer(v2, v1))
        assertEquals(-1, compareSemVer(pre1, v2))
        assertEquals(1, compareSemVer(v2, pre1))
        assertEquals(-1, compareSemVer(pre1, pre2))
        assertEquals(-1, compareSemVer(pre2, pre10))
        assertEquals(-1, compareSemVer(preAlpha, pre1))
        assertEquals(0, compareSemVer(requireNotNull(parseSemVer("2.8.81")), v2))

        val invalidInputs =
            listOf(
                null,
                "",
                "   ",
                "2.8",
                "latest",
                "v2.8.80-",
                "v2.8.80-alpha..1",
                "-1.0.0",
                "v" + "1".repeat(130) + ".0.0",
            )
        for (invalid in invalidInputs) {
            assertNull("expected null for $invalid", parseSemVer(invalid))
        }
    }

    @Test
    fun `evaluatePluginCompatibility blocks older release and prerelease below release`() {
        val older = evaluatePluginCompatibility("2.8.81", "2.9.0")
        assertEquals(PluginCompatibilityStatus.INCOMPATIBLE, older.status)
        assertTrue(older.badgeLabel.contains("不兼容"))
        assertFalse(older.badgeLabel.contains("Runner"))
        val olderHint = older.upgradeHint
        assertNotNull(olderHint)
        assertTrue(olderHint!!.contains("v2.8.81"))
        assertTrue(olderHint.contains("v2.9.0"))
        assertFalse(olderHint.contains("Runner"))

        val prereleaseBelow = evaluatePluginCompatibility("2.9.0-rc.1", "v2.9.0")
        assertEquals(PluginCompatibilityStatus.INCOMPATIBLE, prereleaseBelow.status)
        val preHint = prereleaseBelow.upgradeHint
        assertNotNull(preHint)
        assertTrue(preHint!!.contains("v2.9.0-rc.1"))
        assertTrue(preHint.contains("v2.9.0"))
    }

    @Test
    fun `evaluatePluginCompatibility accepts exact match and newer release`() {
        val exact = evaluatePluginCompatibility("2.9.0", "2.9.0")
        assertEquals(PluginCompatibilityStatus.COMPATIBLE, exact.status)
        assertNull(exact.upgradeHint)

        val exactWithV = evaluatePluginCompatibility("v2.9.0", "2.9.0")
        assertEquals(PluginCompatibilityStatus.COMPATIBLE, exactWithV.status)
        assertNull(exactWithV.upgradeHint)

        val newer = evaluatePluginCompatibility("2.9.1", "2.9.0")
        assertEquals(PluginCompatibilityStatus.COMPATIBLE, newer.status)
        assertNull(newer.upgradeHint)
    }

    @Test
    fun `evaluatePluginCompatibility returns UNKNOWN without blocking when versions are missing or malformed`() {
        val missingMin = evaluatePluginCompatibility("2.8.81", null)
        assertEquals(PluginCompatibilityStatus.UNKNOWN, missingMin.status)
        assertNull(missingMin.upgradeHint)

        val missingRunner = evaluatePluginCompatibility(null, "2.9.0")
        assertEquals(PluginCompatibilityStatus.UNKNOWN, missingRunner.status)
        assertNull(missingRunner.upgradeHint)

        val blankRunner = evaluatePluginCompatibility("   ", "2.9.0")
        assertEquals(PluginCompatibilityStatus.UNKNOWN, blankRunner.status)
        assertNull(blankRunner.upgradeHint)

        val malformedRunner = evaluatePluginCompatibility("dev-build", "2.9.0")
        assertEquals(PluginCompatibilityStatus.UNKNOWN, malformedRunner.status)
        assertNull(malformedRunner.upgradeHint)

        val malformedMin = evaluatePluginCompatibility("2.8.81", "next")
        assertEquals(PluginCompatibilityStatus.UNKNOWN, malformedMin.status)
        assertNull(malformedMin.upgradeHint)
    }
}
