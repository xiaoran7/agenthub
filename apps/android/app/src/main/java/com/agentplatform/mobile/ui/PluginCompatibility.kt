package com.agentplatform.mobile.ui

internal data class ParsedSemVer(
    val major: Long,
    val minor: Long,
    val patch: Long,
    val prerelease: List<String> = emptyList(),
)

internal enum class PluginCompatibilityStatus {
    COMPATIBLE,
    INCOMPATIBLE,
    UNKNOWN,
}

internal data class PluginCompatibilityInfo(
    val status: PluginCompatibilityStatus,
    val badgeLabel: String,
    val minRunnerVersion: String? = null,
    val runnerVersion: String? = null,
    val upgradeHint: String? = null,
)

private val SEMVER_PATTERN =
    Regex("""^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$""")

private val DIGITS_ONLY = Regex("""^\d+$""")

private fun stripLeadingV(version: String): String =
    if (version.startsWith("v") || version.startsWith("V")) version.substring(1) else version

internal fun parseSemVer(raw: String?): ParsedSemVer? {
    if (raw == null) return null
    val trimmed = raw.trim()
    if (trimmed.isEmpty() || trimmed.length > 128) return null
    val match = SEMVER_PATTERN.matchEntire(trimmed) ?: return null
    val major = match.groupValues[1].toLongOrNull() ?: return null
    val minor = match.groupValues[2].toLongOrNull() ?: return null
    val patch = match.groupValues[3].toLongOrNull() ?: return null
    val prereleaseRaw = match.groups[4]?.value
    val prerelease =
        if (prereleaseRaw != null) {
            val parts = prereleaseRaw.split('.')
            if (parts.any { it.isEmpty() }) return null
            parts
        } else {
            emptyList()
        }
    return ParsedSemVer(major = major, minor = minor, patch = patch, prerelease = prerelease)
}

private fun comparePrereleasePart(a: String, b: String): Int {
    val aNum = DIGITS_ONLY.matches(a)
    val bNum = DIGITS_ONLY.matches(b)
    if (aNum && bNum) {
        val cmp = a.toBigInteger().compareTo(b.toBigInteger())
        return when {
            cmp < 0 -> -1
            cmp > 0 -> 1
            else -> 0
        }
    }
    if (aNum) return -1
    if (bNum) return 1
    val cmp = a.compareTo(b)
    return when {
        cmp < 0 -> -1
        cmp > 0 -> 1
        else -> 0
    }
}

internal fun compareSemVer(a: ParsedSemVer, b: ParsedSemVer): Int {
    if (a.major != b.major) return if (a.major < b.major) -1 else 1
    if (a.minor != b.minor) return if (a.minor < b.minor) -1 else 1
    if (a.patch != b.patch) return if (a.patch < b.patch) -1 else 1

    val aPre = a.prerelease
    val bPre = b.prerelease
    if (aPre.isEmpty() && bPre.isEmpty()) return 0
    if (aPre.isEmpty()) return 1
    if (bPre.isEmpty()) return -1

    val len = minOf(aPre.size, bPre.size)
    for (i in 0 until len) {
        val cmp = comparePrereleasePart(aPre[i], bPre[i])
        if (cmp != 0) return cmp
    }
    return when {
        aPre.size == bPre.size -> 0
        aPre.size < bPre.size -> -1
        else -> 1
    }
}

internal fun evaluatePluginCompatibility(
    runnerVersion: String?,
    minRunnerVersion: String?,
): PluginCompatibilityInfo {
    val cleanRunner = runnerVersion?.trim()?.takeIf { it.isNotEmpty() }
    val cleanMin = minRunnerVersion?.trim()?.takeIf { it.isNotEmpty() }

    if (cleanMin == null) {
        return PluginCompatibilityInfo(
            status = PluginCompatibilityStatus.UNKNOWN,
            badgeLabel = "未声明最低版本",
            runnerVersion = cleanRunner,
        )
    }

    val displayMin = stripLeadingV(cleanMin)
    val parsedMin = parseSemVer(cleanMin)
    val parsedRunner = parseSemVer(cleanRunner)

    if (parsedMin == null || parsedRunner == null || cleanRunner == null) {
        return PluginCompatibilityInfo(
            status = PluginCompatibilityStatus.UNKNOWN,
            badgeLabel = "需客户端 >= v$displayMin · 版本未知",
            minRunnerVersion = cleanMin,
            runnerVersion = cleanRunner,
        )
    }

    if (compareSemVer(parsedRunner, parsedMin) >= 0) {
        return PluginCompatibilityInfo(
            status = PluginCompatibilityStatus.COMPATIBLE,
            badgeLabel = "兼容 (需 >= v$displayMin)",
            minRunnerVersion = cleanMin,
            runnerVersion = cleanRunner,
        )
    }

    val displayRunner = stripLeadingV(cleanRunner)
    return PluginCompatibilityInfo(
        status = PluginCompatibilityStatus.INCOMPATIBLE,
        badgeLabel = "不兼容 · 需客户端 >= v$displayMin",
        minRunnerVersion = cleanMin,
        runnerVersion = cleanRunner,
        upgradeHint = "当前电脑客户端版本为 v$displayRunner，需升级至 v$displayMin 或更高版本后再安装。",
    )
}
