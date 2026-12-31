package com.agentplatform.mobile.data

import org.json.JSONArray
import org.json.JSONObject

// =========================================================================
// Remote v3 wire model
//
// One typed Kotlin shape per contract object in
// `packages/contracts/src/remote.ts`. The Gateway allowlist is the authority;
// anything it may omit stays nullable so a Runner that reports less never
// crashes the phone.
// =========================================================================

/** Remote execution and handoff states reported by the Runner. */
enum class ExecutionState(val wire: String, val label: String) {
    UNKNOWN("unknown", "未知"),
    IDLE("idle", "空闲"),
    RUNNING("running", "运行中"),
    AWAITING_PERMISSION("awaiting_permission", "等待授权"),
    AWAITING_INPUT("awaiting_input", "等待输入"),
    RELEASING_CONTROL("releasing_control", "正在归还控制"),
    ERROR("error", "异常"),
    COMPLETED("completed", "已完成"),
    TERMINATED("terminated", "已终止");

    /** The Agent is blocked on the person, not on the machine. */
    val waiting: Boolean
        get() = this == AWAITING_PERMISSION || this == AWAITING_INPUT

    val finished: Boolean
        get() = this == COMPLETED || this == TERMINATED

    val busy: Boolean
        get() = this == RUNNING

    /** Nothing is in flight, so an interrupt would be a no-op. */
    val settled: Boolean
        get() = this == IDLE || this == COMPLETED || this == TERMINATED || this == UNKNOWN

    companion object {
        fun fromWire(value: String): ExecutionState =
            when (value) {
                "idle" -> IDLE
                "running" -> RUNNING
                "awaiting_permission" -> AWAITING_PERMISSION
                "awaiting_input" -> AWAITING_INPUT
                "releasing_control" -> RELEASING_CONTROL
                "error" -> ERROR
                "completed" -> COMPLETED
                "terminated" -> TERMINATED
                "unknown" -> UNKNOWN
                else -> UNKNOWN
            }
    }
}

private fun isAsciiHex(c: Char): Boolean =
    (c in '0'..'9') || (c in 'a'..'f') || (c in 'A'..'F')

fun isCodexThreadId(id: String): Boolean {
    if (id.length != 36) return false
    if (id[8] != '-' || id[13] != '-' || id[18] != '-' || id[23] != '-') return false
    for (i in 0 until 36) {
        if (i == 8 || i == 13 || i == 18 || i == 23) continue
        if (!isAsciiHex(id[i])) return false
    }
    return true
}

data class RemoteBinding(
    val hubSessionId: String,
    val providerSessionId: String,
    val workspacePath: String,
    val hostGeneration: String,
    val controlConnected: Boolean,
    val executionState: ExecutionState,
    val currentTurnId: String?,
    val title: String = "",
) {
    /**
     * A session this phone can actually drive right now.
     *
     * The host flag is a parameter rather than read from a snapshot because a
     * binding can still claim a live control channel for a runner the Gateway
     * has already reported offline; every caller must pass what it knows.
     */
    fun controllable(hostOnline: Boolean): Boolean =
        hostOnline && controlConnected

    companion object {
        fun parse(json: JSONObject): RemoteBinding =
            RemoteBinding(
                hubSessionId = json.optStringOrEmpty("hub_session_id"),
                providerSessionId = json.optStringOrEmpty("provider_session_id"),
                workspacePath = json.optStringOrEmpty("workspace_path"),
                hostGeneration = json.optStringOrEmpty("host_generation"),
                controlConnected = json.optBoolean("control_connected"),
                executionState = ExecutionState.fromWire(json.optNullableString("execution_state").orEmpty()),
                currentTurnId = json.optNullableString("current_turn_id"),
                title = json.optNullableString("title").orEmpty(),
            )
    }
}

data class RemoteSessionRow(
    val runnerId: String,
    val online: Boolean,
    val binding: RemoteBinding,
    val provider: String? = null,
) {
    val key: String
        get() = "$runnerId/${binding.hubSessionId}"

    companion object {
        fun parse(json: JSONObject): RemoteSessionRow? {
            val binding = json.optJSONObject("binding") ?: return null
            val runnerId = json.optNullableString("runner_id").orEmpty()
            if (runnerId.isBlank()) return null
            if (binding.optNullableString("hub_session_id").isNullOrBlank()) return null
            return RemoteSessionRow(
                runnerId = runnerId,
                online = json.optBoolean("online"),
                binding = RemoteBinding.parse(binding),
                provider = json.optNullableString("provider"),
            )
        }
    }
}

/**
 * A conversation the Host found on disk but does not control.
 *
 * Discovery is metadata only: the phone can show it and ask the Host to
 * resume it, never read its transcript without a resume. The token fields are
 * what the context ring falls back to for a session that has emitted no usage
 * frame yet — a freshly resumed conversation is exactly that case.
 */
data class DiscoverySubagent(
    val id: String,
    val providerSessionId: String? = null,
    val kind: String? = null,
    val description: String? = null,
    val parent: String? = null,
    val depth: Int = 1,
    val executionState: ExecutionState = ExecutionState.IDLE,
    val model: String? = null,
    val lastActivityAtMs: Long? = null,
) {
    companion object {
        fun parse(json: JSONObject): DiscoverySubagent? {
            val id = json.optStringOrEmpty("id").trim()
            if (id.isEmpty()) return null
            val kind = json.optNullableString("kind") ?: json.optNullableString("agent_type")
            val rawState = json.optNullableString("execution_state")
            val state =
                when {
                    rawState != null -> ExecutionState.fromWire(rawState)
                    json.optBoolean("is_running", false) -> ExecutionState.RUNNING
                    else -> ExecutionState.IDLE
                }
            return DiscoverySubagent(
                id = id,
                providerSessionId = json.optNullableString("provider_session_id"),
                kind = kind,
                description = json.optNullableString("description"),
                parent = json.optNullableString("parent"),
                depth = json.optInt("depth", 1).coerceIn(1, 8),
                executionState = state,
                model = json.optNullableString("model"),
                lastActivityAtMs = json.optLongOrNull("last_activity_at_ms"),
            )
        }
    }
}

data class DiscoveryCandidate(
    val providerSessionId: String,
    val workspacePath: String,
    val title: String?,
    val provider: String?,
    val model: String?,
    val totalTokens: Long?,
    val lastActivityAtMs: Long?,
    val resumable: Boolean,
    val executionState: ExecutionState = ExecutionState.IDLE,
    /** Context window the Host measured, never an estimate. */
    val contextWindowTokens: Long? = null,
    /** Tokens already spent in this conversation, as the Host counted them. */
    val contextUsedTokens: Long? = null,
    val promptTokens: Long? = null,
    val requestCount: Long? = null,
    val subagents: List<DiscoverySubagent> = emptyList(),
) {
    /** Engine this conversation belongs to; drives which models may be sent. */
    val engine: EngineKind
        get() = engineOfSession(providerSessionId, provider)

    /**
     * Capacity to size the ring against when no usage frame has arrived.
     *
     * A measured window wins; otherwise the model name is the only honest
     * source, and 0 means "unknown" rather than a fabricated denominator.
     */
    val inferredContextWindow: Long
        get() = contextWindowTokens?.takeIf { it > 0 } ?: inferModelContextWindow(model, provider)
}

data class PendingApproval(
    val approvalId: String,
    val hubSessionId: String,
    val hostGeneration: String,
    val turnId: String,
    val canApprove: Boolean,
    val canDecline: Boolean,
    val toolName: String?,
    val commandPreview: String?,
    val path: String?,
    val diff: String?,
    val description: String?,
    val riskLevel: String?,
) {
    /** What the card shows when every optional field is absent. */
    val summary: String
        get() = listOfNotNull(
            commandPreview?.takeIf { it.isNotBlank() },
            description?.takeIf { it.isNotBlank() },
            path?.takeIf { it.isNotBlank() },
        ).firstOrNull() ?: "Agent 请求执行受保护操作，请确认是否放行。"

    companion object {
        fun parse(json: JSONObject): PendingApproval =
            PendingApproval(
                approvalId = json.optStringOrEmpty("approval_id"),
                hubSessionId = json.optStringOrEmpty("hub_session_id"),
                hostGeneration = json.optStringOrEmpty("host_generation"),
                turnId = json.optStringOrEmpty("turn_id"),
                canApprove = json.optBoolean("can_approve", true),
                canDecline = json.optBoolean("can_decline", true),
                toolName = json.optNullableString("tool_name"),
                commandPreview = json.optNullableString("command_preview"),
                path = json.optNullableString("path"),
                diff = json.optNullableString("diff"),
                description = json.optNullableString("description"),
                riskLevel = json.optNullableString("risk_level"),
            )
    }
}

data class QuestionOption(
    val label: String,
    val description: String?,
    val preview: String?,
)

data class PendingQuestion(
    val questionId: String,
    val hubSessionId: String,
    val hostGeneration: String,
    val turnId: String,
    val prompt: String,
    val header: String?,
    val options: List<QuestionOption>,
    val multiSelect: Boolean,
) {
    companion object {
        fun parse(json: JSONObject): PendingQuestion =
            PendingQuestion(
                questionId = json.optStringOrEmpty("question_id"),
                hubSessionId = json.optStringOrEmpty("hub_session_id"),
                hostGeneration = json.optStringOrEmpty("host_generation"),
                turnId = json.optStringOrEmpty("turn_id"),
                prompt = json.optStringOrEmpty("prompt"),
                header = json.optNullableString("header"),
                options = json.optJSONArray("options").objects().map { option ->
                    QuestionOption(
                        label = option.optStringOrEmpty("label"),
                        description = option.optNullableString("description"),
                        preview = option.optNullableString("preview"),
                    )
                },
                multiSelect = json.optBoolean("multi_select"),
            )
    }
}

/** The `ready` frame a Host publishes, as the Gateway stores it in `hello`. */
data class HostHello(
    val hostGeneration: String,
    val deviceName: String?,
    val provider: String?,
    val workspaces: List<String>,
    val candidates: List<DiscoveryCandidate>,
    val workspaceLabels: Map<String, String> = emptyMap(),
    val models: ModelCatalog = ModelCatalog.Empty,
    val pendingApprovals: Int,
    val pendingQuestions: Int,
    val pendingApprovalsList: List<PendingApproval> = emptyList(),
    val pendingQuestionsList: List<PendingQuestion> = emptyList(),
    val plugins: List<AgentPlugin> = emptyList(),
    val availableAgents: List<AvailableAgent> = emptyList(),
    val runnerVersion: String? = null,
) {
    companion object {
        val Empty = HostHello(
            hostGeneration = "",
            deviceName = null,
            provider = null,
            workspaces = emptyList(),
            candidates = emptyList(),
            workspaceLabels = emptyMap(),
            models = ModelCatalog.Empty,
            pendingApprovals = 0,
            pendingQuestions = 0,
        )

        fun parse(json: JSONObject?): HostHello? {
            if (json == null) return null
            val discovery = json.optJSONObject("discovery")
            val approvalsArr = json.optJSONArray("pending_approvals")
            val questionsArr = json.optJSONArray("pending_questions")
            val approvalsList = approvalsArr.objects().map(PendingApproval::parse)
            val questionsList = questionsArr.objects().map(PendingQuestion::parse)
            val pluginsList = json.optJSONArray("plugins").objects().mapNotNull(AgentPlugin::parse)
            val availableAgentsList =
                json.optJSONArray("available_agents").objects().mapNotNull(AvailableAgent::parse)
            return HostHello(
                hostGeneration = json.optStringOrEmpty("host_generation"),
                deviceName = json.optNullableString("device_name")?.trim()?.takeIf { it.isNotEmpty() },
                provider = json.optNullableString("provider"),
                workspaces = json.optJSONArray("workspaces")?.strings().orEmpty(),
                workspaceLabels = json.optStringMap("workspace_labels"),
                candidates = discovery?.optJSONArray("candidates").objects().mapNotNull { candidate ->
                    val providerSessionId = candidate.optStringOrEmpty("provider_session_id")
                    val workspace = candidate.optStringOrEmpty("workspace_path")
                    if (providerSessionId.isBlank() || workspace.isBlank()) return@mapNotNull null
                    DiscoveryCandidate(
                        providerSessionId = providerSessionId,
                        workspacePath = workspace,
                        title = candidate.optNullableString("title"),
                        provider = candidate.optNullableString("provider"),
                        model = candidate.optNullableString("model"),
                        totalTokens = candidate.optLongOrNull("total_tokens"),
                        lastActivityAtMs = candidate.optLongOrNull("last_activity_at_ms"),
                        resumable = candidate.optBoolean("resumable", true),
                        executionState =
                            candidate.optNullableString("execution_state")
                                ?.let(ExecutionState::fromWire)
                                ?: ExecutionState.IDLE,
                        contextWindowTokens = candidate.optLongOrNull("context_window_tokens"),
                        contextUsedTokens = candidate.optLongOrNull("context_used_tokens"),
                        promptTokens = candidate.optLongOrNull("prompt_tokens"),
                        requestCount =
                            candidate.optLongOrNull("request_count")
                                ?: candidate.optLongOrNull("calls"),
                        subagents =
                            candidate.optJSONArray("subagents")
                                .objects()
                                .mapNotNull(DiscoverySubagent::parse),
                    )
                },
                models = ModelCatalog.parse(json.optJSONObject("models")),
                pendingApprovals = approvalsArr?.length() ?: 0,
                pendingQuestions = questionsArr?.length() ?: 0,
                pendingApprovalsList = approvalsList,
                pendingQuestionsList = questionsList,
                plugins = pluginsList,
                availableAgents = availableAgentsList,
                runnerVersion = json.optNullableString("runner_version")?.trim()?.takeIf { it.isNotEmpty() },
            )
        }
    }
}

/**
 * Merges a projected `hello` from `GET /v3/remote/sessions` with the richer
 * `hello` cached from `GET /v3/remote/runners/:runner/hello`.
 *
 * `hostGeneration`, `deviceName`, `workspaces`, and `pendingApprovals*` MUST
 * always come from [fresh] so a Runner restart (`host_generation` rotation) or
 * resolved approval is reflected immediately; only `models` and `candidates`
 * (which the list endpoint strips) fall back to [cachedFull].
 */
fun mergeHostHello(fresh: HostHello?, cachedFull: HostHello?): HostHello? {
    if (fresh == null) return cachedFull
    if (cachedFull == null) return fresh
    return fresh.copy(
        workspaceLabels =
            if (fresh.workspaceLabels.isNotEmpty()) fresh.workspaceLabels
            else cachedFull.workspaceLabels,
        models = if (!fresh.models.isEmpty) fresh.models else cachedFull.models,
        candidates = if (fresh.candidates.isNotEmpty()) fresh.candidates else cachedFull.candidates,
        plugins = if (fresh.plugins.isNotEmpty()) fresh.plugins else cachedFull.plugins,
        availableAgents =
            if (fresh.availableAgents.isNotEmpty()) fresh.availableAgents else cachedFull.availableAgents,
        runnerVersion =
            fresh.runnerVersion?.trim()?.takeIf { it.isNotEmpty() } ?: cachedFull.runnerVersion,
    )
}

data class PluginCapabilities(
    val discover: Boolean = true,
    val launch: Boolean = true,
    val resume: Boolean = true,
    val models: Boolean = true,
    val history: Boolean = true,
    val approvals: Boolean = false,
) {
    companion object {
        val Default = PluginCapabilities()
        val Empty = PluginCapabilities(discover = false, launch = false, resume = false, models = false, history = false)

        fun parse(json: JSONObject?, category: String = "agent"): PluginCapabilities {
            val chatDefault = category.trim().equals("agent", ignoreCase = true)
            if (json == null) return if (chatDefault) Default else Empty
            return PluginCapabilities(
                discover = json.optBoolean("discover", chatDefault),
                launch = json.optBoolean("launch", chatDefault),
                resume = json.optBoolean("resume", chatDefault),
                models = json.optBoolean("models", chatDefault),
                history = json.optBoolean("history", chatDefault),
                approvals = json.optBoolean("approvals", false),
            )
        }
    }
}

/** Extension plugin entry from `/v3/remote/plugins`. */
data class AgentPlugin(
    val id: String,
    val name: String,
    val displayName: String? = null,
    val version: String,
    val description: String,
    val category: String,
    val enabled: Boolean,
    val installed: Boolean = false,
    val installedVersion: String? = null,
    val available: Boolean = false,
    val runtimeStatus: String?,
    val error: String?,
    val sessionPrefix: String? = null,
    val sessionPrefixes: List<String> = emptyList(),
    val aliases: List<String> = emptyList(),
    val capabilities: PluginCapabilities = PluginCapabilities.parse(null, category),
    val runnerId: String? = null,
    val minRunnerVersion: String? = null,
) {
    val label: String
        get() = displayName?.takeIf { it.isNotBlank() } ?: name.ifBlank { id }
    val isAgent: Boolean
        get() = category.trim().equals("agent", ignoreCase = true)
    val allSessionPrefixes: List<String>
        get() = (sessionPrefixes + listOfNotNull(sessionPrefix?.takeIf { it.isNotBlank() })).distinct()

    companion object {
        fun parse(json: JSONObject): AgentPlugin? {
            val id = json.optNullableString("id")?.trim().orEmpty()
            if (id.isEmpty()) return null
            val runtimeStatus =
                json.optNullableString("runtimeStatus")
                    ?: json.optNullableString("runtime_status")
            val installed =
                if (json.has("installed")) json.optBoolean("installed", false)
                else runtimeStatus != "not_installed"
            val category = json.optNullableString("category") ?: "agent"
            return AgentPlugin(
                id = id,
                name = json.optNullableString("name") ?: id,
                displayName = json.optNullableString("display_name") ?: json.optNullableString("displayName"),
                version = json.optNullableString("version") ?: "1.0.0",
                description = json.optNullableString("description").orEmpty(),
                category = category,
                enabled = json.optBoolean("enabled", false),
                installed = installed,
                installedVersion = json.optNullableString("installed_version") ?: json.optNullableString("installedVersion"),
                available = json.optBoolean("available", false),
                runtimeStatus = runtimeStatus,
                error = json.optNullableString("error"),
                sessionPrefix = json.optNullableString("session_prefix") ?: json.optNullableString("sessionPrefix"),
                sessionPrefixes = (json.optJSONArray("sessionPrefixes") ?: json.optJSONArray("session_prefixes"))?.strings().orEmpty(),
                aliases = json.optJSONArray("aliases")?.strings().orEmpty(),
                capabilities = PluginCapabilities.parse(json.optJSONObject("capabilities"), category),
                runnerId = json.optNullableString("runner_id") ?: json.optNullableString("runner"),
                minRunnerVersion =
                    (json.optNullableString("minRunnerVersion")
                        ?: json.optNullableString("min_runner_version"))
                        ?.trim()
                        ?.takeIf { it.isNotEmpty() },
            )
        }
    }
}

data class RunnerPluginSnapshot(
    val runnerId: String,
    val deviceName: String?,
    val online: Boolean,
    val registryUrl: String?,
    val updatedAt: String?,
    val plugins: List<AgentPlugin>,
) {
    companion object {
        fun parse(json: JSONObject): RunnerPluginSnapshot? {
            val runnerId = json.optStringOrEmpty("runner").trim().ifEmpty { json.optStringOrEmpty("runner_id").trim() }
            if (runnerId.isEmpty()) return null
            return RunnerPluginSnapshot(
                runnerId = runnerId,
                deviceName = json.optNullableString("device_name"),
                online = json.optBoolean("online", false),
                registryUrl = json.optNullableString("registry_url"),
                updatedAt = json.optNullableString("updated_at"),
                plugins = json.optJSONArray("plugins").objects().mapNotNull(AgentPlugin::parse),
            )
        }
    }
}

data class RemotePluginsResponse(
    val plugins: List<AgentPlugin>,
    val runners: List<RunnerPluginSnapshot> = emptyList(),
) {
    companion object {
        fun parse(json: JSONObject): RemotePluginsResponse {
            return RemotePluginsResponse(
                plugins = json.optJSONArray("plugins").objects().mapNotNull(AgentPlugin::parse),
                runners = json.optJSONArray("runners").objects().mapNotNull(RunnerPluginSnapshot::parse),
            )
        }
    }
}

/** One-time pairing token from `POST /v1/device-bindings`. */
data class DeviceBinding(
    val bindingCode: String,
    val expiresAt: String?,
) {
    companion object {
        fun parse(json: JSONObject): DeviceBinding? {
            val code = json.optStringOrEmpty("binding_code").trim()
            if (code.isEmpty()) return null
            return DeviceBinding(
                bindingCode = code,
                expiresAt = json.optNullableString("expires_at"),
            )
        }
    }
}

data class HostDevice(
    val runnerId: String,
    val online: Boolean,
    val revoked: Boolean,
    val hello: HostHello?,
    val codexSessionControl: Boolean = false,
    val universalPreview: Boolean = false,
    val remoteFs: Boolean = false,
    val sessionRelease: Boolean = false,
    val connectInitialPrompt: Boolean = false,
    val pluginsV2: Boolean? = null,
) {
    val hostGeneration: String
        get() = hello?.hostGeneration.orEmpty()

    val workspaces: List<String>
        get() = hello?.workspaces.orEmpty()

    val workspaceLabels: Map<String, String>
        get() = hello?.workspaceLabels.orEmpty()

    /** Engines' model lists this Host advertised; empty for an older Runner. */
    val models: ModelCatalog
        get() = hello?.models ?: ModelCatalog.Empty

    companion object {
        fun parse(json: JSONObject): HostDevice? {
            val runnerId = json.optStringOrEmpty("runner_id")
            if (runnerId.isBlank()) return null
            val pluginsV2 =
                if (json.has("plugins_v2") && !json.isNull("plugins_v2")) {
                    json.opt("plugins_v2") as? Boolean
                } else {
                    null
                }
            return HostDevice(
                runnerId = runnerId,
                online = json.optBoolean("online"),
                revoked = json.optBoolean("revoked"),
                hello = HostHello.parse(json.optJSONObject("hello")),
                codexSessionControl = json.optBoolean("codex_session_control"),
                universalPreview = json.optBoolean("universal_preview"),
                remoteFs = json.optBoolean("remote_fs"),
                sessionRelease = json.optBoolean("session_release"),
                connectInitialPrompt = json.optBoolean("connect_initial_prompt"),
                pluginsV2 = pluginsV2,
            )
        }
    }
}

/** `GET /v3/remote/sessions`. */
data class Snapshot(
    val cursor: Long,
    val hosts: List<HostDevice>,
    val sessions: List<RemoteSessionRow>,
) {
    fun host(runnerId: String): HostDevice? = hosts.firstOrNull { it.runnerId == runnerId }

    fun session(runnerId: String, hubSessionId: String): RemoteSessionRow? =
        sessions.firstOrNull {
            it.runnerId == runnerId && it.binding.hubSessionId == hubSessionId
        }

    /**
     * The discovery record for one provider session, if the Host published it.
     *
     * This is the only source of a session's model name and measured context
     * window: the Gateway stores neither, and a session that has emitted no
     * usage frame yet would otherwise show nothing.
     */
    fun candidate(runnerId: String, providerSessionId: String): DiscoveryCandidate? =
        host(runnerId)?.hello?.candidates?.firstOrNull {
            it.providerSessionId == providerSessionId
        }

    val onlineHostCount: Int
        get() = hosts.count { it.online && !it.revoked }

    val waitingCount: Int
        get() = sessions.count { it.binding.executionState.waiting && it.online }

    val runningCount: Int
        get() = sessions.count { it.binding.executionState.busy && it.online }

    companion object {
        val Empty = Snapshot(0, emptyList(), emptyList())

        fun parse(json: JSONObject): Snapshot =
            Snapshot(
                cursor = json.optLong("cursor", 0),
                hosts = json.optJSONArray("runners").objects().mapNotNull(HostDevice::parse),
                sessions = json.optJSONArray("sessions").objects().mapNotNull(RemoteSessionRow::parse),
            )
    }
}

// RemoteEvent, RemoteCommandRecord, SessionDetail, CommandReceipt, AccountView live in RemoteEventModels.kt
