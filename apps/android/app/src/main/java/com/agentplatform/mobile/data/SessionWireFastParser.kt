package com.agentplatform.mobile.data

/**
 * Direct byte-level wire parsers for `/v3/remote/sessions` and
 * `/v3/remote/runners/:r/hello`, eliminating `org.json.JSONObject` DOM trees and
 * skipping unused nested subtrees (e.g. `models` extended metadata).
 */
internal object SessionWireFastParser {

    fun parseSnapshotBytes(buf: ByteArray, length: Int = buf.size): Snapshot {
        val r = FastJsonReader(buf, 0, length)
        if (!r.beginObject()) throw FastJsonException("Snapshot root is not an object")
        var cursor = 0L
        var hosts: List<HostDevice> = emptyList()
        var sessions: List<RemoteSessionRow> = emptyList()
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("cursor") -> cursor = r.readLong(0L)
                r.keyEquals("runners") -> hosts = readHostDeviceList(r)
                r.keyEquals("sessions") -> sessions = readSessionRowList(r)
                else -> r.skipValue()
            }
        }
        return Snapshot(cursor = cursor, hosts = hosts, sessions = sessions)
    }

    fun parseHostDeviceBytes(buf: ByteArray, length: Int = buf.size): HostDevice? {
        val r = FastJsonReader(buf, 0, length)
        return readHostDevice(r)
    }

    private fun readSessionRowList(r: FastJsonReader): List<RemoteSessionRow> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val out = ArrayList<RemoteSessionRow>(32)
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var runnerId = ""
            var online = false
            var binding: RemoteBinding? = null
            var provider: String? = null
            while (r.nextObjectKey()) {
                when {
                    r.keyEquals("runner_id") -> runnerId = r.readNullableNonBlankString().orEmpty()
                    r.keyEquals("online") -> online = r.readBoolean(false)
                    r.keyEquals("binding") -> binding = SessionDetailFastParser.readBindingOrNull(r)
                    r.keyEquals("provider") -> provider = r.readNullableNonBlankString()
                    else -> r.skipValue()
                }
            }
            if (runnerId.isNotBlank() && binding != null && binding.hubSessionId.isNotBlank()) {
                out.add(RemoteSessionRow(runnerId = runnerId, online = online, binding = binding, provider = provider))
            }
        }
        return out
    }

    private fun readHostDeviceList(r: FastJsonReader): List<HostDevice> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val out = ArrayList<HostDevice>(4)
        while (r.nextArrayElement()) readHostDevice(r)?.let(out::add)
        return out
    }

    private fun readHostDevice(r: FastJsonReader): HostDevice? {
        if (!r.beginObject()) {
            r.skipValue()
            return null
        }
        var runnerId = ""
        var online = false
        var revoked = false
        var hello: HostHello? = null
        var codexControl = false
        var universalPreview = false
        var remoteFs = false
        var sessionRelease = false
        var connectInitialPrompt = false
        var pluginsV2: Boolean? = null
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("runner_id") -> runnerId = r.readStringOrEmpty()
                r.keyEquals("online") -> online = r.readBoolean(false)
                r.keyEquals("revoked") -> revoked = r.readBoolean(false)
                r.keyEquals("hello") -> hello = readHostHelloOrNull(r)
                r.keyEquals("codex_session_control") -> codexControl = r.readBoolean(false)
                r.keyEquals("universal_preview") -> universalPreview = r.readBoolean(false)
                r.keyEquals("remote_fs") -> remoteFs = r.readBoolean(false)
                r.keyEquals("session_release") -> sessionRelease = r.readBoolean(false)
                r.keyEquals("connect_initial_prompt") -> connectInitialPrompt = r.readBoolean(false)
                r.keyEquals("plugins_v2") -> pluginsV2 = r.readNullableBoolean()
                else -> r.skipValue()
            }
        }
        if (runnerId.isBlank()) return null
        return HostDevice(
            runnerId = runnerId,
            online = online,
            revoked = revoked,
            hello = hello,
            codexSessionControl = codexControl,
            universalPreview = universalPreview,
            remoteFs = remoteFs,
            sessionRelease = sessionRelease,
            connectInitialPrompt = connectInitialPrompt,
            pluginsV2 = pluginsV2,
        )
    }

    private fun readHostHelloOrNull(r: FastJsonReader): HostHello? {
        if (!r.beginObject()) {
            r.skipValue()
            return null
        }
        var hostGeneration = ""
        var deviceName: String? = null
        var provider: String? = null
        var workspaces: List<String> = emptyList()
        var workspaceLabels: Map<String, String> = emptyMap()
        var candidates: List<DiscoveryCandidate> = emptyList()
        var models: ModelCatalog = ModelCatalog.Empty
        var approvalsList: List<PendingApproval> = emptyList()
        var approvalsCount = 0
        var questionsList: List<PendingQuestion> = emptyList()
        var questionsCount = 0
        var pluginsList: List<AgentPlugin> = emptyList()
        var availableAgentsList: List<AvailableAgent> = emptyList()
        var runnerVersion: String? = null

        while (r.nextObjectKey()) {
            when {
                r.keyEquals("host_generation") -> hostGeneration = r.readStringOrEmpty()
                r.keyEquals("device_name") -> deviceName = r.readNullableNonBlankString()?.trim()?.takeIf { it.isNotEmpty() }
                r.keyEquals("provider") -> provider = r.readNullableNonBlankString()
                r.keyEquals("runner_version") -> runnerVersion = r.readNullableNonBlankString()?.trim()?.takeIf { it.isNotEmpty() }
                r.keyEquals("workspaces") -> workspaces = r.readStringList()
                r.keyEquals("workspace_labels") -> workspaceLabels = r.readStringMap()
                r.keyEquals("discovery") -> candidates = readDiscoveryCandidates(r)
                r.keyEquals("models") -> models = readModelCatalog(r)
                r.keyEquals("pending_approvals") -> {
                    val res = SessionDetailFastParser.readApprovalsArrayWithRawCount(r)
                    approvalsList = res.first
                    approvalsCount = res.second
                }
                r.keyEquals("pending_questions") -> {
                    val res = SessionDetailFastParser.readQuestionsArrayWithRawCount(r)
                    questionsList = res.first
                    questionsCount = res.second
                }
                r.keyEquals("plugins") -> pluginsList = readAgentPluginsList(r)
                r.keyEquals("available_agents") -> availableAgentsList = readAvailableAgentsList(r)
                else -> r.skipValue()
            }
        }
        return HostHello(
            hostGeneration = hostGeneration,
            deviceName = deviceName,
            provider = provider,
            workspaces = workspaces,
            candidates = candidates,
            workspaceLabels = workspaceLabels,
            models = models,
            pendingApprovals = approvalsCount,
            pendingQuestions = questionsCount,
            pendingApprovalsList = approvalsList,
            pendingQuestionsList = questionsList,
            plugins = pluginsList,
            availableAgents = availableAgentsList,
            runnerVersion = runnerVersion,
        )
    }

    private fun readDiscoveryCandidates(r: FastJsonReader): List<DiscoveryCandidate> {
        if (!r.beginObject()) {
            r.skipValue()
            return emptyList()
        }
        var out: List<DiscoveryCandidate> = emptyList()
        while (r.nextObjectKey()) {
            if (r.keyEquals("candidates") && r.beginArray()) {
                val list = ArrayList<DiscoveryCandidate>(64)
                var cachedWs: String? = null
                var cachedProvider: String? = null
                var cachedModel: String? = null
                while (r.nextArrayElement()) {
                    if (!r.beginObject()) {
                        r.skipValue()
                        continue
                    }
                    var providerSessionId = ""
                    var workspacePath = ""
                    var title: String? = null
                    var provider: String? = null
                    var model: String? = null
                    var totalTokens: Long? = null
                    var lastActivityAtMs: Long? = null
                    var resumable = true
                    var executionState = ExecutionState.IDLE
                    var contextWindowTokens: Long? = null
                    var contextUsedTokens: Long? = null
                    var promptTokens: Long? = null
                    var requestCount: Long? = null
                    var calls: Long? = null
                    var subagents: List<DiscoverySubagent> = emptyList()
                    while (r.nextObjectKey()) {
                        when (r.keyLength()) {
                            5 -> when {
                                r.keyEquals("title") -> title = r.readNullableNonBlankString()
                                r.keyEquals("model") -> {
                                    val m = r.readStringCached(cachedModel)
                                    model = m.takeIf { it.isNotBlank() }
                                    if (model != null) cachedModel = model
                                }
                                r.keyEquals("calls") -> calls = r.readLongOrNull()
                                else -> r.skipValue()
                            }
                            8 -> if (r.keyEquals("provider")) {
                                val p = r.readStringCached(cachedProvider)
                                provider = p.takeIf { it.isNotBlank() }
                                if (provider != null) cachedProvider = provider
                            } else r.skipValue()
                            9 -> when {
                                r.keyEquals("resumable") -> resumable = r.readBoolean(true)
                                r.keyEquals("subagents") -> subagents = readDiscoverySubagents(r)
                                else -> r.skipValue()
                            }
                            12 -> if (r.keyEquals("total_tokens")) totalTokens = r.readLongOrNull() else r.skipValue()
                            13 -> when {
                                r.keyEquals("prompt_tokens") -> promptTokens = r.readLongOrNull()
                                r.keyEquals("request_count") -> requestCount = r.readLongOrNull()
                                else -> r.skipValue()
                            }
                            14 -> if (r.keyEquals("workspace_path")) {
                                workspacePath = r.readStringCached(cachedWs)
                                if (workspacePath.isNotEmpty()) cachedWs = workspacePath
                            } else r.skipValue()
                            15 -> if (r.keyEquals("execution_state")) {
                                executionState = r.readNullableNonBlankString()?.let(ExecutionState::fromWire) ?: ExecutionState.IDLE
                            } else r.skipValue()
                            19 -> when {
                                r.keyEquals("provider_session_id") -> providerSessionId = r.readStringOrEmpty()
                                r.keyEquals("last_activity_at_ms") -> lastActivityAtMs = r.readLongOrNull()
                                r.keyEquals("context_used_tokens") -> contextUsedTokens = r.readLongOrNull()
                                else -> r.skipValue()
                            }
                            21 -> if (r.keyEquals("context_window_tokens")) contextWindowTokens = r.readLongOrNull() else r.skipValue()
                            else -> r.skipValue()
                        }
                    }
                    if (providerSessionId.isNotBlank() && workspacePath.isNotBlank()) {
                        list.add(
                            DiscoveryCandidate(
                                providerSessionId = providerSessionId,
                                workspacePath = workspacePath,
                                title = title,
                                provider = provider,
                                model = model,
                                totalTokens = totalTokens,
                                lastActivityAtMs = lastActivityAtMs,
                                resumable = resumable,
                                executionState = executionState,
                                contextWindowTokens = contextWindowTokens,
                                contextUsedTokens = contextUsedTokens,
                                promptTokens = promptTokens,
                                requestCount = requestCount ?: calls,
                                subagents = subagents,
                            ),
                        )
                    }
                }
                out = list
            } else {
                r.skipValue()
            }
        }
        return out
    }

    private fun readModelCatalog(r: FastJsonReader): ModelCatalog {
        if (!r.beginObject()) {
            r.skipValue()
            return ModelCatalog.Empty
        }
        var flat: List<CatalogModel> = emptyList()
        var agents: MutableMap<String, List<CatalogModel>>? = null
        while (r.nextObjectKey()) {
            when {
                r.keyEquals("data") -> flat = readCatalogModelList(r)
                r.keyEquals("agents") -> {
                    if (r.beginObject()) {
                        val map = LinkedHashMap<String, List<CatalogModel>>()
                        while (r.nextObjectKey()) {
                            val key = r.readCurrentKeyString()
                            val list = readCatalogModelList(r)
                            if (list.isNotEmpty()) map[key] = list
                        }
                        agents = map
                    } else r.skipValue()
                }
                else -> r.skipValue()
            }
        }
        return ModelCatalog(flat = flat, agents = agents ?: emptyMap())
    }

    private fun readCatalogModelList(r: FastJsonReader): List<CatalogModel> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val out = ArrayList<CatalogModel>()
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var id: String? = null
            var model: String? = null
            var displayName: String? = null
            var displayNameSnake: String? = null
            var name: String? = null
            while (r.nextObjectKey()) {
                when (r.keyLength()) {
                    2 -> if (r.keyEquals("id")) id = r.readNullableNonBlankString()?.trim() else r.skipValue()
                    4 -> if (r.keyEquals("name")) name = r.readNullableNonBlankString()?.trim() else r.skipValue()
                    5 -> if (r.keyEquals("model")) model = r.readNullableNonBlankString()?.trim() else r.skipValue()
                    11 -> if (r.keyEquals("displayName")) displayName = r.readNullableNonBlankString()?.trim() else r.skipValue()
                    12 -> if (r.keyEquals("display_name")) displayNameSnake = r.readNullableNonBlankString()?.trim() else r.skipValue()
                    else -> r.skipValue()
                }
            }
            val resolvedId = id ?: model ?: continue
            val resolvedDisplay = displayName ?: displayNameSnake ?: name ?: resolvedId
            out.add(CatalogModel(id = resolvedId, displayName = resolvedDisplay))
        }
        return out
    }

    private fun readAgentPluginsList(r: FastJsonReader): List<AgentPlugin> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val out = ArrayList<AgentPlugin>()
        while (r.nextArrayElement()) {
            val slice = r.captureValueSlice()
            r.sliceToJsonObject(slice)?.let(AgentPlugin::parse)?.let(out::add)
        }
        return out
    }

    private fun readDiscoverySubagents(r: FastJsonReader): List<DiscoverySubagent> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val list = ArrayList<DiscoverySubagent>(4)
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var id = ""
            var providerSessionId: String? = null
            var kind: String? = null
            var description: String? = null
            var parent: String? = null
            var depth = 1
            var executionState = ExecutionState.IDLE
            var model: String? = null
            var lastActivityAtMs: Long? = null
            while (r.nextObjectKey()) {
                when (r.keyLength()) {
                    2 -> if (r.keyEquals("id")) id = r.readStringOrEmpty().trim() else r.skipValue()
                    4 -> if (r.keyEquals("kind")) kind = r.readNullableNonBlankString() else r.skipValue()
                    5 -> when {
                        r.keyEquals("depth") -> depth = (r.readLongOrNull()?.toInt() ?: 1).coerceIn(1, 8)
                        r.keyEquals("model") -> model = r.readNullableNonBlankString()
                        else -> r.skipValue()
                    }
                    6 -> if (r.keyEquals("parent")) parent = r.readNullableNonBlankString() else r.skipValue()
                    10 -> when {
                        r.keyEquals("agent_type") -> if (kind == null) kind = r.readNullableNonBlankString() else r.skipValue()
                        r.keyEquals("is_running") -> if (r.readBoolean(false)) executionState = ExecutionState.RUNNING
                        else -> r.skipValue()
                    }
                    11 -> if (r.keyEquals("description")) description = r.readNullableNonBlankString() else r.skipValue()
                    15 -> if (r.keyEquals("execution_state")) {
                        executionState = r.readNullableNonBlankString()?.let(ExecutionState::fromWire) ?: ExecutionState.IDLE
                    } else r.skipValue()
                    19 -> when {
                        r.keyEquals("provider_session_id") -> providerSessionId = r.readNullableNonBlankString()
                        r.keyEquals("last_activity_at_ms") -> lastActivityAtMs = r.readLongOrNull()
                        else -> r.skipValue()
                    }
                    else -> r.skipValue()
                }
            }
            if (id.isNotEmpty()) {
                list.add(
                    DiscoverySubagent(
                        id = id,
                        providerSessionId = providerSessionId,
                        kind = kind,
                        description = description,
                        parent = parent,
                        depth = depth,
                        executionState = executionState,
                        model = model,
                        lastActivityAtMs = lastActivityAtMs,
                    ),
                )
            }
        }
        return list
    }

    private fun readAvailableAgentsList(r: FastJsonReader): List<AvailableAgent> {
        if (!r.beginArray()) {
            r.skipValue()
            return emptyList()
        }
        val out = ArrayList<AvailableAgent>()
        while (r.nextArrayElement()) {
            if (!r.beginObject()) {
                r.skipValue()
                continue
            }
            var id = ""
            var label = ""
            var kind = ""
            var available = false
            var launchable = false
            var reason: String? = null
            while (r.nextObjectKey()) {
                when {
                    r.keyEquals("id") -> id = r.readNullableNonBlankString()?.trim().orEmpty()
                    r.keyEquals("label") -> label = r.readNullableNonBlankString()?.trim().orEmpty()
                    r.keyEquals("kind") -> kind = r.readNullableNonBlankString()?.trim().orEmpty()
                    r.keyEquals("available") -> available = r.readBoolean(false)
                    r.keyEquals("launchable") -> launchable = r.readBoolean(false)
                    r.keyEquals("reason") -> reason = r.readNullableNonBlankString()?.trim()?.takeIf { it.isNotEmpty() }
                    else -> r.skipValue()
                }
            }
            if (id.isNotEmpty()) {
                out.add(
                    AvailableAgent(
                        id = id,
                        label = label.ifEmpty { id },
                        kind = kind.ifEmpty { "native" },
                        available = available,
                        launchable = launchable,
                        reason = reason,
                    ),
                )
            }
        }
        return out
    }
}
