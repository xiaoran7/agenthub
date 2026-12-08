package com.agentplatform.mobile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.agentplatform.mobile.data.AccountView
import com.agentplatform.mobile.data.AgentGateway
import com.agentplatform.mobile.data.AgentPlugin
import com.agentplatform.mobile.data.AppConfig
import com.agentplatform.mobile.data.AppearancePreferences
import com.agentplatform.mobile.data.AppearanceStore
import com.agentplatform.mobile.data.AppearanceTheme
import com.agentplatform.mobile.data.CommandLedger
import com.agentplatform.mobile.data.CommandReceipt
import com.agentplatform.mobile.data.DraftStore
import com.agentplatform.mobile.data.GatewayException
import com.agentplatform.mobile.data.GatewayProbeResult
import com.agentplatform.mobile.data.probeGatewayHealth
import com.agentplatform.mobile.data.HostDevice
import com.agentplatform.mobile.data.ApprovalSuppressionTracker
import com.agentplatform.mobile.data.RemoteBinding
import com.agentplatform.mobile.data.RemoteEvent
import com.agentplatform.mobile.data.applyLiveApprovalEvent
import com.agentplatform.mobile.data.removeSnapshotApproval
import com.agentplatform.mobile.data.upsertSnapshotBinding
import com.agentplatform.mobile.data.RemoteUsageSummaryResponse
import com.agentplatform.mobile.data.RunnerPluginSnapshot
import com.agentplatform.mobile.data.SecureConfigStore
import com.agentplatform.mobile.data.ServerAddressStore
import com.agentplatform.mobile.data.Snapshot
import com.agentplatform.mobile.data.UsagePeriod
import com.agentplatform.mobile.data.describeGatewayError
import com.agentplatform.mobile.data.mergeHostHello
import com.agentplatform.mobile.data.optNullableString
import com.agentplatform.mobile.data.withCancellableGatewayCall
import com.agentplatform.mobile.notify.NotificationPrefsStore
import com.agentplatform.mobile.notify.NotificationSettings
import com.agentplatform.mobile.ui.SessionPreloadStore
import com.agentplatform.mobile.ui.preloadRecentSessionsAsync
import java.io.Closeable
import java.time.Instant
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

class AppController(
    private val configStore: SecureConfigStore,
    private val appearanceStore: AppearanceStore? = null,
    private val serverAddressStore: ServerAddressStore? = null,
    private val notificationPrefsStore: NotificationPrefsStore? = null,
    val draftStore: DraftStore? = null,
    private val onSnapshotUpdated: ((Snapshot) -> Unit)? = null,
    private val onNotificationSettingsChanged: ((NotificationSettings) -> Unit)? = null,
    private val onSessionReset: (() -> Unit)? = null,
) : Closeable {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    internal val controllerScope: CoroutineScope get() = scope
    private val ledger = CommandLedger()
    private val pollGeneration = AtomicLong(0L)
    private val sessionEpoch = AtomicLong(0L)
    private val configMutex = Mutex()
    private val lastPersistedEpoch = AtomicLong(0L)
    private val pluginsRequestSeq = AtomicLong(0L)
    private var authJob: Job? = null
    private var authVerifyJob: Job? = null
    private var activeRefresh: Pair<Long, CompletableDeferred<Boolean>>? = null

    @Volatile
    private var gatewayHolder: Pair<AppConfig, AgentGateway>? = null
    @Volatile
    private var configPendingSave = false
    internal fun currentSessionEpoch(): Long = sessionEpoch.get()

    private val helloFetchedAtMs = HashMap<String, Long>()
    private val helloFetchedRunners = HashSet<String>()
    private val helloSeqByRunner = HashMap<String, Long>()
    private val usageFetchedAtMs = HashMap<UsagePeriod, Long>()
    private val usageInFlightPeriods = HashSet<UsagePeriod>()
    private var pluginsFetchedAtMs = 0L
    private var activePluginsFetchSeq = 0L
    private var consecutiveRefreshFailures = 0
    private val suppressedApprovals = ApprovalSuppressionTracker()
    internal val sessionPreloadStore = SessionPreloadStore()

    internal fun bumpPluginsFetched(plugins: List<AgentPlugin>, runners: List<RunnerPluginSnapshot>) {
        pluginsRequestSeq.incrementAndGet(); pluginsFetchedAtMs = System.currentTimeMillis()
        state = state.copy(plugins = plugins, pluginRunners = runners)
    }
    internal fun invalidateRunnerHelloCache(runnerId: String) { helloFetchedAtMs.remove(runnerId) }
    internal fun lastHelloFetchedAtMs(runnerId: String): Long = helloFetchedAtMs[runnerId] ?: 0L
    internal fun usageSummaryFetchedAt(period: UsagePeriod): Long = usageFetchedAtMs[period] ?: 0L
    internal fun isUsagePeriodInFlight(period: UsagePeriod): Boolean = period in usageInFlightPeriods
    internal fun hasAnyUsagePeriodInFlight(): Boolean = usageInFlightPeriods.isNotEmpty()
    internal fun markUsagePeriodInFlight(period: UsagePeriod, active: Boolean) {
        if (active) usageInFlightPeriods.add(period) else usageInFlightPeriods.remove(period)
    }
    internal fun updateUsagePreloading(active: Boolean) {
        if (state.usagePreloading != active) state = state.copy(usagePreloading = active)
    }
    internal fun storeUsageSummary(period: UsagePeriod, summary: RemoteUsageSummaryResponse, epoch: Long) {
        if (epoch != sessionEpoch.get()) return
        usageFetchedAtMs[period] = System.currentTimeMillis()
        state = state.copy(usageSummaryByPeriod = state.usageSummaryByPeriod + (period to summary))
    }

    var state by mutableStateOf(
        configStore.load().let { saved ->
            AppUiState(
                config = saved,
                authenticating = saved != null && (saved.hasCredential || saved.developmentUserId.isNotBlank()),
                appearancePrefs = appearanceStore?.loadPreferences() ?: AppearancePreferences(),
                notificationSettings = notificationPrefsStore?.load() ?: NotificationSettings(),
            )
        },
    )
        private set

    val savedGatewayBase: String
        get() = serverAddressStore?.loadGatewayBase()?.takeIf { it.isNotBlank() }
            ?: state.config?.gatewayBase.orEmpty()

    val savedEmail: String get() = serverAddressStore?.loadEmail().orEmpty()

    val savedDevUser: String
        get() = serverAddressStore?.loadDevUser()?.takeIf { it.isNotBlank() }
            ?: state.config?.developmentUserId.orEmpty()

    fun rememberServerAddress(gatewayBase: String, email: String, devUser: String = "") {
        if (gatewayBase.isNotBlank()) serverAddressStore?.saveGatewayBase(gatewayBase)
        if (email.isNotBlank()) serverAddressStore?.saveEmail(email)
        if (devUser.isNotBlank()) serverAddressStore?.saveDevUser(devUser)
    }

    fun updateHostDevice(updated: HostDevice) = mergeRunnerHelloIntoSnapshot(updated, preservePresence = false)

    fun applyLiveRemoteEvent(runnerId: String, event: RemoteEvent, liveBinding: RemoteBinding?) {
        if (event.payloadType == "ready") scheduleReadyHelloRefresh(runnerId)
        var next = state.snapshot
        if (liveBinding != null) next = upsertSnapshotBinding(next, runnerId, liveBinding)
        next = suppressedApprovals.filter(applyLiveApprovalEvent(next, runnerId, event))
        if (next !== state.snapshot) { state = state.copy(snapshot = next, lastUpdatedAt = Instant.now()); onSnapshotUpdated?.invoke(next) }
    }

    fun markApprovalResolvedOptimistically(runnerId: String, approvalId: String) {
        suppressedApprovals.markResolved(runnerId, approvalId)
        val next = removeSnapshotApproval(state.snapshot, runnerId, approvalId)
        if (next !== state.snapshot) { state = state.copy(snapshot = next, lastUpdatedAt = Instant.now()); onSnapshotUpdated?.invoke(next) }
    }

    private fun mergeRunnerHelloIntoSnapshot(updated: HostDevice, preservePresence: Boolean) {
        val current = state.snapshot
        val existing = current.hosts
        val idx = existing.indexOfFirst { it.runnerId == updated.runnerId }
        val newHosts =
            if (idx >= 0) {
                val prev = existing[idx]
                val mergedHello = mergeHostHello(updated.hello, prev.hello)
                val merged =
                    if (preservePresence) prev.copy(hello = mergedHello)
                    else updated.copy(hello = mergedHello)
                existing.toMutableList().apply { set(idx, merged) }
            } else if (preservePresence) {
                existing
            } else {
                existing + updated
            }
        val nextSnapshot = current.copy(hosts = newHosts)
        state = state.copy(snapshot = nextSnapshot)
        onSnapshotUpdated?.invoke(nextSnapshot)
    }

    fun refreshRunnerHelloAsync(runnerId: String, force: Boolean = true) {
        scope.launch { loadRunnerHello(runnerId, force = force) }
    }

    suspend fun loadRunnerHello(runnerId: String, force: Boolean = true): HostDevice? =
        withContext(Dispatchers.Main.immediate) {
            val gw = gateway ?: return@withContext null
            val epoch = sessionEpoch.get()
            val now = System.currentTimeMillis()
            if (!force) {
                val last = helloFetchedAtMs[runnerId] ?: 0L
                if (runnerId in helloFetchedRunners && now - last < HELLO_TTL_MS) {
                    return@withContext state.snapshot.host(runnerId)
                }
                if ((helloSeqByRunner[runnerId] ?: 0L) < 0L) return@withContext state.snapshot.host(runnerId)
            }
            val seq = (kotlin.math.abs(helloSeqByRunner[runnerId] ?: 0L)) + 1L
            val startedPollGen = pollGeneration.get()
            helloSeqByRunner[runnerId] = -seq
            try {
                val device = withCancellableGatewayCall { gw.fetchRunnerHello(runnerId, cancellation = it) }
                if (epoch != sessionEpoch.get()) return@withContext null
                if (kotlin.math.abs(helloSeqByRunner[runnerId] ?: 0L) != seq) {
                    return@withContext state.snapshot.host(runnerId)
                }
                helloFetchedAtMs[runnerId] = System.currentTimeMillis()
                helloFetchedRunners.add(runnerId)
                device?.also {
                    mergeRunnerHelloIntoSnapshot(it, preservePresence = pollGeneration.get() != startedPollGen)
                }
                preloadRecentSessionsAsync(force = false)
                device
            } finally {
                if (epoch == sessionEpoch.get() && helloSeqByRunner[runnerId] == -seq) {
                    helloSeqByRunner[runnerId] = seq
                }
            }
        }

    suspend fun loadPlugins(force: Boolean = false): List<AgentPlugin>? =
        withContext(Dispatchers.Main.immediate) {
            val gw = gateway ?: return@withContext null
            val epoch = sessionEpoch.get()
            val now = System.currentTimeMillis()
            if (!force && state.plugins != null && now - pluginsFetchedAtMs < PLUGINS_TTL_MS) {
                return@withContext state.plugins
            }
            if (!force && activePluginsFetchSeq != 0L && activePluginsFetchSeq == pluginsRequestSeq.get()) {
                return@withContext state.plugins
            }
            val seq = pluginsRequestSeq.incrementAndGet()
            activePluginsFetchSeq = seq
            try {
                val resp = runCatching { withContext(Dispatchers.IO) { gw.fetchPluginsResponse() } }.getOrNull()
                if (epoch != sessionEpoch.get() || seq != pluginsRequestSeq.get()) return@withContext state.plugins
                resp?.also {
                    pluginsFetchedAtMs = System.currentTimeMillis()
                    state = state.copy(plugins = it.plugins, pluginRunners = it.runners)
                }?.plugins
            } finally {
                if (epoch == sessionEpoch.get() && activePluginsFetchSeq == seq) {
                    activePluginsFetchSeq = 0L
                }
            }
        }

    val gateway: AgentGateway?
        get() {
            if (configPendingSave) return null
            val config = state.config ?: return null
            val held = gatewayHolder
            if (held != null && held.first == config) return held.second
            val created = AgentGateway(config)
            gatewayHolder = config to created
            return created
        }

    init {
        val config = state.config
        if (config != null && (config.hasCredential || config.developmentUserId.isNotBlank())) {
            signInWithSavedCredential()
        }
    }

    private suspend fun persistConfig(config: AppConfig, epoch: Long): Result<Boolean> =
        configMutex.withLock {
            if (epoch != sessionEpoch.get()) return@withLock Result.success(false)
            withContext(Dispatchers.IO) {
                runCatching {
                    if (epoch != sessionEpoch.get()) return@runCatching false
                    configStore.save(config)
                    lastPersistedEpoch.set(epoch)
                    true
                }
            }
        }

    private fun enqueueClearStore(clearEpoch: Long) {
        scope.launch {
            configMutex.withLock {
                if (clearEpoch < lastPersistedEpoch.get()) return@withLock
                withContext(Dispatchers.IO) {
                    runCatching { configStore.clear() }
                    Unit
                }
            }
        }
    }

    private fun clearTransientSessionCaches() {
        gatewayHolder = null
        configPendingSave = false
        helloFetchedAtMs.clear()
        helloFetchedRunners.clear()
        helloSeqByRunner.clear()
        usageFetchedAtMs.clear()
        usageInFlightPeriods.clear()
        activeRefresh?.second?.complete(false)
        activeRefresh = null
        pluginsFetchedAtMs = 0L
        activePluginsFetchSeq = 0L
        consecutiveRefreshFailures = 0; suppressedApprovals.clear(); sessionPreloadStore.clear(); com.agentplatform.mobile.ui.clearDecodedImageCache()
        pluginsRequestSeq.incrementAndGet()
    }

    private fun resetSessionState(clearStore: Boolean = false) {
        val epoch = sessionEpoch.incrementAndGet()
        pollGeneration.incrementAndGet()
        clearTransientSessionCaches()
        state =
            state.copy(
                config = if (clearStore) null else state.config,
                snapshot = Snapshot.Empty,
                plugins = null,
                pluginRunners = emptyList(),
                lastUpdatedAt = null,
                usageSummaryByPeriod = emptyMap(),
                usagePreloading = false,
            )
        if (clearStore) {
            onSessionReset?.invoke()
            enqueueClearStore(epoch)
        }
    }

    private suspend fun probeSavedCredential(config: AppConfig, epoch: Long) {
        val probeClient = AgentGateway(config)
        try {
            val res = runCatching { withCancellableGatewayCall { probeClient.account(cancellation = it) } }
            if (res.exceptionOrNull() is CancellationException || epoch != sessionEpoch.get()) return
            res
                .onSuccess { account ->
                    // Reuse the proven client so active endpoint failover carries into refresh().
                    gatewayHolder = config to probeClient
                    state = state.copy(account = account, authenticating = false, error = null)
                    refresh()
                }
                .onFailure { failure ->
                    if ((failure as? GatewayException)?.status == 401) {
                        resetSessionState(clearStore = true)
                        state =
                            state.copy(
                                config = null,
                                account = null,
                                authenticating = false,
                                loading = false,
                                error = describeGatewayError(failure),
                            )
                    } else {
                        state = state.copy(authenticating = false, error = describeGatewayError(failure))
                    }
                }
        } finally {
            if (epoch == sessionEpoch.get() && state.authenticating) {
                state = state.copy(authenticating = false)
            }
        }
    }

    fun signInWithSavedCredential() {
        val config = state.config ?: return
        authJob?.cancel()
        val epoch = sessionEpoch.get()
        state = state.copy(authenticating = true, error = null, loggedOut = false)
        authJob = scope.launch { probeSavedCredential(config, epoch) }
    }

    fun login(email: String, password: String, gatewayBase: String) {
        val trimmedEmail = email.trim()
        serverAddressStore?.saveGatewayBase(gatewayBase)
        serverAddressStore?.saveEmail(trimmedEmail)
        if (password.isEmpty()) {
            state = state.copy(error = "请输入密码。")
            return
        }
        val normalizedBase = gatewayBase.trim().trimEnd('/')
        val preservedFallback =
            state.config
                ?.normalized()
                ?.takeIf { it.gatewayBase == normalizedBase }
                ?.fallbackGatewayBase
                .orEmpty()
        val draft = AppConfig(gatewayBase = gatewayBase, fallbackGatewayBase = preservedFallback)
        draft.gatewayError()?.let { message ->
            state = state.copy(error = message)
            return
        }
        val loginClient = AgentGateway(draft.normalized())
        authJob?.cancel()
        val epoch = sessionEpoch.incrementAndGet()
        pollGeneration.incrementAndGet()
        gatewayHolder = null
        configPendingSave = false
        state = state.copy(authenticating = true, error = null, loggedOut = false)
        authJob =
            scope.launch {
                try {
                    val res =
                        runCatching {
                            withCancellableGatewayCall { loginClient.login(trimmedEmail, password, cancellation = it) }
                        }
                    if (res.exceptionOrNull() is CancellationException || epoch != sessionEpoch.get()) {
                        return@launch
                    }
                    res
                        .onSuccess { result ->
                            val saved = draft.normalized().copy(sessionCookie = result.sessionCookie)
                            val saveRes = persistConfig(saved, epoch)
                            if (saveRes.exceptionOrNull() is CancellationException || epoch != sessionEpoch.get()) {
                                return@launch
                            }
                            if (saveRes.isSuccess && saveRes.getOrNull() != true) {
                                return@launch
                            }
                            val persistWarning = if (saveRes.isFailure) STORAGE_RETRY_NOTICE else null
                            clearTransientSessionCaches()
                            val authedClient = AgentGateway(saved)
                            loginClient.copyActiveEndpointTo(authedClient)
                            gatewayHolder = saved to authedClient
                            state =
                                state.copy(
                                    config = saved,
                                    account = result.account,
                                    snapshot = Snapshot.Empty,
                                    plugins = null,
                                    pluginRunners = emptyList(),
                                    lastUpdatedAt = null,
                                    usageSummaryByPeriod = emptyMap(),
                                    usagePreloading = false,
                                    authenticating = false,
                                    error = persistWarning,
                                    loggedOut = false,
                                )
                            if (saveRes.isFailure) {
                                // Retry Keystore persistence once in background without trapping a valid login.
                                scope.launch {
                                    delay(2_000L)
                                    if (epoch == sessionEpoch.get()) {
                                        val retry = persistConfig(saved, epoch)
                                        if (retry.getOrNull() == true && state.error == STORAGE_RETRY_NOTICE) {
                                            state = state.copy(error = null)
                                        }
                                    }
                                }
                            }
                            refresh()
                        }
                        .onFailure { failure ->
                            state = state.copy(authenticating = false, error = describeGatewayError(failure))
                        }
                } finally {
                    if (epoch == sessionEpoch.get() && state.authenticating) {
                        state = state.copy(authenticating = false)
                    }
                }
            }
    }

    fun logout(errorMessage: String? = null) {
        val config = state.config
        authJob?.cancel(); authJob = null
        authVerifyJob?.cancel(); authVerifyJob = null
        resetSessionState(clearStore = true)
        if (config != null && config.sessionCookie.isNotBlank()) {
            val logoutClient = AgentGateway(config)
            scope.launch { withContext(Dispatchers.IO) { logoutClient.logout() } }
        }
        state =
            state.copy(
                config = null,
                account = null,
                authenticating = false,
                loading = false,
                error = errorMessage,
                loggedOut = true,
            )
    }

    /** Saves Gateway address and credentials, stripping cross-origin cookies on server switch. */
    fun saveConfig(config: AppConfig): String? {
        val previousConfig = state.config
        val sanitized = sanitizeDeploymentChange(previousConfig, config)
        val movedDeployment =
            previousConfig != null &&
                previousConfig.normalized().gatewayBase != sanitized.gatewayBase
        if (movedDeployment && !sanitized.hasCredential && sanitized.developmentUserId.isBlank()) {
            sanitized.gatewayError()?.let { return it }
            if (previousConfig.sessionCookie.isNotBlank()) {
                val oldClient = AgentGateway(previousConfig)
                scope.launch { withContext(Dispatchers.IO) { oldClient.logout() } }
            }
            serverAddressStore?.saveGatewayBase(sanitized.gatewayBase)
            authJob?.cancel()
            authJob = null
            resetSessionState(clearStore = true)
            state =
                state.copy(
                    config = null,
                    account = null,
                    authenticating = false,
                    loading = false,
                    error = null,
                    loggedOut = true,
                )
            return null
        }
        sanitized.validationError()?.let { return it }
        if (movedDeployment && previousConfig.sessionCookie.isNotBlank()) {
            val oldClient = AgentGateway(previousConfig)
            scope.launch { withContext(Dispatchers.IO) { oldClient.logout() } }
        }
        serverAddressStore?.saveGatewayBase(sanitized.gatewayBase)
        if (sanitized.developmentUserId.isNotBlank()) {
            serverAddressStore?.saveDevUser(sanitized.developmentUserId)
        }
        authJob?.cancel()
        val epoch = sessionEpoch.incrementAndGet()
        pollGeneration.incrementAndGet()
        gatewayHolder = null
        if (movedDeployment) {
            clearTransientSessionCaches()
        }
        configPendingSave = true
        state =
            state.copy(
                config = if (movedDeployment) null else state.config,
                account = if (movedDeployment) null else state.account,
                snapshot = Snapshot.Empty,
                plugins = if (movedDeployment) null else state.plugins,
                pluginRunners = if (movedDeployment) emptyList() else state.pluginRunners,
                lastUpdatedAt = if (movedDeployment) null else state.lastUpdatedAt,
                usageSummaryByPeriod = if (movedDeployment) emptyMap() else state.usageSummaryByPeriod,
                authenticating = true,
                error = null,
                loggedOut = false,
            )
        if (movedDeployment) onSessionReset?.invoke()
        authJob =
            scope.launch {
                try {
                    val saveRes =
                        try {
                            persistConfig(sanitized, epoch)
                        } finally {
                            if (epoch == sessionEpoch.get()) {
                                configPendingSave = false
                            }
                        }
                    if (saveRes.exceptionOrNull() is CancellationException || epoch != sessionEpoch.get()) {
                        return@launch
                    }
                    if (saveRes.isFailure) {
                        state = state.copy(authenticating = false, error = STORAGE_SAVE_ERROR)
                        return@launch
                    }
                    if (saveRes.getOrNull() != true) return@launch
                    state = state.copy(config = sanitized, error = null)
                    probeSavedCredential(sanitized, epoch)
                } finally {
                    if (epoch == sessionEpoch.get() && state.authenticating) {
                        state = state.copy(authenticating = false)
                    }
                }
            }
        return null
    }

    suspend fun refresh(): Boolean =
        withContext(Dispatchers.Main.immediate) {
            val gw = gateway ?: return@withContext false
            if (state.account == null && state.config?.developmentUserId.isNullOrBlank()) {
                return@withContext false
            }
            val epoch = sessionEpoch.get()
            // Coalesce concurrent refresh storms (e.g. login + LaunchedEffect + SSE Resync).
            val inflight = activeRefresh
            if (inflight != null && inflight.first == epoch && !inflight.second.isCompleted) {
                return@withContext inflight.second.await()
            }
            val deferred = CompletableDeferred<Boolean>()
            activeRefresh = epoch to deferred
            val generation = pollGeneration.incrementAndGet()
            if (state.snapshot === Snapshot.Empty && epoch == sessionEpoch.get()) {
                state = state.copy(loading = true)
            }
            var ok = false
            try {
                val result = runCatching { withCancellableGatewayCall { gw.fetchSnapshot(cancellation = it) } }
                if (generation != pollGeneration.get() || epoch != sessionEpoch.get()) {
                    return@withContext false
                }
                var newlyOnlineRunners: Set<String> = emptySet()
                ok =
                    result.fold(
                        onSuccess = { snapshot ->
                            consecutiveRefreshFailures = 0
                            val previousHosts = state.snapshot.hosts.associateBy { it.runnerId }
                            newlyOnlineRunners =
                                snapshot.hosts
                                    .filter { it.online && previousHosts[it.runnerId]?.online == false }
                                    .mapTo(HashSet()) { it.runnerId }
                            val mergedHosts =
                                snapshot.hosts.map { host ->
                                    host.copy(
                                        hello = mergeHostHello(host.hello, previousHosts[host.runnerId]?.hello),
                                    )
                                }
                            val mergedSnapshot = suppressedApprovals.filter(snapshot.copy(hosts = mergedHosts))
                            state =
                                state.copy(
                                    snapshot = mergedSnapshot,
                                    loading = false,
                                    error = if (state.error == STORAGE_RETRY_NOTICE) state.error else null,
                                    lastUpdatedAt = Instant.now(),
                                )
                            onSnapshotUpdated?.invoke(mergedSnapshot)
                            true
                        },
                        onFailure = { failure ->
                            if ((failure as? GatewayException)?.status == 401) {
                                val confirm = withContext(Dispatchers.IO) { runCatching { gw.account() } }
                                if (epoch != sessionEpoch.get()) return@withContext false
                                if ((confirm.exceptionOrNull() as? GatewayException)?.status == 401) {
                                    logout(errorMessage = describeGatewayError(failure))
                                    return@withContext false
                                }
                                if (confirm.isSuccess) {
                                    state = state.copy(loading = false, error = null)
                                    return@withContext false
                                }
                            }
                            consecutiveRefreshFailures += 1
                            val stale = state.snapshot
                            state =
                                state.copy(
                                    loading = false,
                                    snapshot = degradeSnapshotAfterRefreshFailure(stale, consecutiveRefreshFailures),
                                    error = describeGatewayError(failure),
                                )
                            false
                        },
                    )
                if (ok) {
                    hydrateFleetMetadata(newlyOnlineRunners)
                }
                ok
            } finally {
                if (activeRefresh?.second === deferred) {
                    activeRefresh = null
                }
                if (epoch == sessionEpoch.get() && generation == pollGeneration.get() && state.loading) {
                    state = state.copy(loading = false)
                }
                deferred.complete(ok)
            }
        }

    /**
     * Coalesced 401 confirmation used by SSE / session-sync paths so a single
     * transient proxy hiccup never kicks the user back to the login screen.
     */
    fun handleSuspectedAuthExpired(errorMessage: String? = null) {
        val gw = gateway ?: return
        if (authVerifyJob?.isActive == true) return
        val epoch = sessionEpoch.get()
        authVerifyJob =
            scope.launch {
                val confirm = withContext(Dispatchers.IO) { runCatching { gw.account() } }
                if (epoch != sessionEpoch.get()) return@launch
                if ((confirm.exceptionOrNull() as? GatewayException)?.status == 401) {
                    logout(errorMessage = errorMessage ?: describeGatewayError(confirm.exceptionOrNull()!!))
                }
            }
    }

    suspend fun probeConnectionStatus(): GatewayProbeResult {
        val cfg = state.config
        val snap = state.snapshot
        val active = gateway?.activeGatewayBase
        return withContext(Dispatchers.IO) {
            probeGatewayHealth(config = cfg, snapshot = snap, activeBase = active)
        }
    }

    private fun hydrateFleetMetadata(newlyOnlineRunners: Set<String> = emptySet()) {
        val now = System.currentTimeMillis()
        for (host in state.snapshot.hosts) {
            if (host.revoked) continue
            val forceHello = host.runnerId in newlyOnlineRunners
            val last = helloFetchedAtMs[host.runnerId] ?: 0L
            if (forceHello || host.runnerId !in helloFetchedRunners || now - last >= HELLO_TTL_MS) {
                scope.launch { loadRunnerHello(host.runnerId, force = forceHello) }
            }
        }
        if (state.plugins == null || now - pluginsFetchedAtMs >= PLUGINS_TTL_MS) {
            scope.launch { loadPlugins(force = false) }
        }
        if (state.snapshot.hosts.any { !it.revoked }) {
            if (newlyOnlineRunners.isNotEmpty()) usageFetchedAtMs.clear()
            preloadUsageSummaryAsync(force = false)
            val awaitingHello = state.snapshot.hosts.any { !it.revoked && it.online && it.runnerId !in helloFetchedRunners }
            if (!awaitingHello) preloadRecentSessionsAsync(force = false)
        }
    }

    internal fun forgetCommandClientId(clientCmdId: String) = ledger.forgetClientCmdId(clientCmdId)

    fun dispatch(
        runnerId: String,
        hubSessionId: String,
        hostGeneration: String?,
        action: JSONObject,
        onClientCmdId: ((String) -> Unit)? = null,
        fixedClientCmdId: String? = null,
        onResult: (Result<CommandReceipt>) -> Unit,
    ) {
        val gw = gateway
        if (gw == null) {
            onResult(Result.failure(GatewayException(0, "not_configured")))
            return
        }
        val epoch = sessionEpoch.get()
        scope.launch {
            val (hash, clientCmdId) =
                withContext(Dispatchers.Default) {
                    val payload = action.toString()
                    val actionName = action.optNullableString("action").orEmpty()
                    val scopeKey = "$runnerId/$hubSessionId/${hostGeneration.orEmpty()}"
                    val computedHash = ledger.computeHash(scopeKey, actionName, payload)
                    computedHash to (fixedClientCmdId ?: ledger.keyForHash(computedHash))
                }
            if (epoch != sessionEpoch.get()) {
                onResult(Result.failure(CancellationException("session_changed")))
                return@launch
            }
            onClientCmdId?.invoke(clientCmdId)
            val result =
                withContext(Dispatchers.IO) {
                    runCatching {
                        gw.submitCommand(
                            runnerId = runnerId,
                            hubSessionId = hubSessionId,
                            hostGeneration = hostGeneration,
                            clientCmdId = clientCmdId,
                            command = action,
                        )
                    }
                }
            if (result.exceptionOrNull() is CancellationException) {
                onResult(result)
                return@launch
            }
            if (fixedClientCmdId == null) result
                .onSuccess { ledger.forgetHash(hash) }
                .onFailure {
                    val gwErr = it as? GatewayException
                    ledger.forgetHashIfPermanent(hash, gwErr?.status ?: 0, gwErr?.code.orEmpty())
                }
            if (epoch != sessionEpoch.get()) {
                onResult(Result.failure(CancellationException("session_changed")))
                return@launch
            }
            onResult(result)
        }
    }

    fun reportError(message: String) { state = state.copy(error = message) }
    fun clearError() { if (state.error != null) state = state.copy(error = null) }
    fun setAppearance(theme: AppearanceTheme) = updateAppearancePrefs { it.copy(theme = theme) }

    fun updateAppearancePrefs(transform: (AppearancePreferences) -> AppearancePreferences) {
        val next = transform(state.appearancePrefs)
        if (next == state.appearancePrefs) return
        appearanceStore?.savePreferences(next)
        state = state.copy(appearancePrefs = next)
    }

    fun updateNotificationSettings(transform: (NotificationSettings) -> NotificationSettings) {
        val next = transform(state.notificationSettings)
        if (next == state.notificationSettings) return
        notificationPrefsStore?.save(next)
        state = state.copy(notificationSettings = next)
        onNotificationSettingsChanged?.invoke(next)
    }

    override fun close() {
        authJob?.cancel(); authJob = null
        sessionEpoch.incrementAndGet(); pollGeneration.incrementAndGet()
        sessionPreloadStore.clear(); scope.cancel()
    }

    private companion object {
        const val HELLO_TTL_MS = 30_000L
        const val PLUGINS_TTL_MS = 60_000L
        const val STORAGE_SAVE_ERROR = "本机安全存储写入失败，请重启应用后重试。"
        const val STORAGE_RETRY_NOTICE = "已登录，但本机安全存储暂不可用，正在后台重试保存。"
    }
}
