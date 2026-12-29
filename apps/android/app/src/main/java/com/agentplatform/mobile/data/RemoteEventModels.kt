package com.agentplatform.mobile.data

import org.json.JSONObject

/**
 * One stored Gateway frame.
 *
 * `payload` stays a raw object on purpose: its inner shape is the Provider's
 * own event vocabulary, which the contract deliberately does not narrow. The
 * typed accessors below are what the rest of the app reads.
 */
class RemoteEvent private constructor(
    val cursor: Long,
    val runnerId: String,
    private val rawPayload: JSONObject?,
    internal val parsed: ParsedRemotePayload?,
    private val lazyRawJson: String? = null,
    private val lazyRawIsEnvelope: Boolean = false,
) {
    constructor(
        cursor: Long,
        runnerId: String,
        payload: JSONObject,
    ) : this(cursor = cursor, runnerId = runnerId, rawPayload = payload, parsed = null, lazyRawJson = null, lazyRawIsEnvelope = false)

    @Volatile
    private var cachedPayload: JSONObject? = rawPayload
    private val cachedPayloadType: String =
        parsed?.payloadType ?: rawPayload?.optStringOrEmpty("type").orEmpty()
    @Volatile
    private var cachedEventObj: JSONObject? =
        if (rawPayload != null && cachedPayloadType == "event") rawPayload.optJSONObject("event") else null
    @Volatile
    private var cachedEventLoaded: Boolean = rawPayload != null || lazyRawJson == null
    private val cachedEventKind: String =
        parsed?.eventKind ?: cachedEventObj?.optStringOrEmpty("kind").orEmpty()
    private var cachedNonEmptyHistorySnapshot: Byte =
        if (parsed != null) (if (parsed.hasNonEmptyHistorySnapshot) 1 else 0) else -1

    private fun materializePayload(): JSONObject {
        cachedPayload?.let { return it }
        val built =
            lazyRawJson?.let { raw ->
                runCatching {
                    val obj = JSONObject(raw)
                    if (lazyRawIsEnvelope) obj.optJSONObject("payload") else obj
                }.getOrNull()
            } ?: JSONObject().put("type", cachedPayloadType)
        cachedPayload = built
        return built
    }

    val payload: JSONObject
        get() = materializePayload()

    val payloadType: String
        get() = cachedPayloadType

    /** The `event` object of a `type: "event"` frame. */
    val event: JSONObject?
        get() {
            if (!cachedEventLoaded) {
                cachedEventObj = if (cachedPayloadType == "event") materializePayload().optJSONObject("event") else null
                cachedEventLoaded = true
            }
            return cachedEventObj
        }

    val eventKind: String
        get() = cachedEventKind

    val receipt: JSONObject?
        get() = if (cachedPayloadType == "receipt") materializePayload().optJSONObject("receipt") else null

    internal val hasNonEmptyHistorySnapshot: Boolean
        get() {
            val c = cachedNonEmptyHistorySnapshot.toInt()
            if (c >= 0) return c == 1
            val nonEmpty =
                cachedEventKind == "history/snapshot" &&
                    paramsOf()?.optJSONArray("items")?.let { it.length() > 0 } == true
            cachedNonEmptyHistorySnapshot = if (nonEmpty) 1 else 0
            return nonEmpty
        }

    internal val eventHubSessionId: String
        get() =
            parsed?.eventHubSessionId
                ?: cachedEventObj?.optNullableString("hub_session_id")
                ?: ""

    internal val receiptHubSessionId: String
        get() =
            (parsed as? ParsedRemotePayload.Receipt)?.hubSessionId
                ?: receipt?.optNullableString("hub_session_id")
                ?: ""

    internal val eventBinding: RemoteBinding?
        get() = parsed?.binding ?: cachedEventObj?.optJSONObject("binding")?.let(RemoteBinding::parse)

    internal val hostGeneration: String
        get() =
            parsed?.hostGeneration
                ?: cachedEventObj?.optStringOrEmpty("host_generation").orEmpty().ifBlank {
                    cachedEventObj?.optJSONObject("binding")?.optStringOrEmpty("host_generation").orEmpty()
                }.ifBlank {
                    receipt?.optJSONObject("result")?.optJSONObject("binding")?.optStringOrEmpty("host_generation").orEmpty()
                }.ifBlank {
                    rawPayload?.optStringOrEmpty("host_generation").orEmpty()
                }

    operator fun component1(): Long = cursor
    operator fun component2(): String = runnerId
    operator fun component3(): JSONObject = payload

    fun copy(
        cursor: Long = this.cursor,
        runnerId: String = this.runnerId,
        payload: JSONObject? = null,
    ): RemoteEvent =
        if (payload != null) RemoteEvent(cursor, runnerId, payload, null, null, false)
        else RemoteEvent(cursor, runnerId, rawPayload, parsed, lazyRawJson, lazyRawIsEnvelope)

    override fun equals(other: Any?): Boolean =
        this === other || (
            other is RemoteEvent &&
                cursor == other.cursor &&
                runnerId == other.runnerId &&
                if (parsed != null && other.parsed != null) parsed == other.parsed
                else payload == other.payload
            )

    override fun hashCode(): Int {
        var r = cursor.hashCode()
        r = 31 * r + runnerId.hashCode()
        r = 31 * r + (parsed?.hashCode() ?: payload.hashCode())
        return r
    }

    override fun toString(): String = "RemoteEvent(cursor=$cursor, runnerId=$runnerId, type=$cachedPayloadType, kind=$cachedEventKind)"

    companion object {
        fun parse(json: JSONObject): RemoteEvent =
            RemoteEvent(
                cursor = json.optLong("cursor", 0),
                runnerId = json.optStringOrEmpty("runner_id"),
                payload = json.optJSONObject("payload") ?: JSONObject(),
            )

        internal fun fromParsed(
            cursor: Long,
            runnerId: String,
            parsed: ParsedRemotePayload,
            lazyRawJson: String? = null,
            lazyRawIsEnvelope: Boolean = false,
        ): RemoteEvent =
            RemoteEvent(
                cursor = cursor,
                runnerId = runnerId,
                rawPayload = null,
                parsed = parsed,
                lazyRawJson = lazyRawJson,
                lazyRawIsEnvelope = lazyRawIsEnvelope,
            )
    }
}

/**
 * A submitted command and the receipt the Host wrote back, if any.
 *
 * Uses zero-allocation byte-hash equality when parsed via [SessionDetailFastParser],
 * falling back to JSON-text fingerprinting for legacy `JSONObject` construction.
 */
class RemoteCommandRecord private constructor(
    private val rawCommand: JSONObject?,
    private val rawReceipt: JSONObject?,
    internal val parsedData: ParsedCommandData?,
) {
    constructor(
        command: JSONObject,
        receipt: JSONObject?,
    ) : this(rawCommand = command, rawReceipt = receipt, parsedData = null)

    @Volatile
    private var cachedCommand: JSONObject? = rawCommand
    @Volatile
    private var cachedReceipt: JSONObject? = rawReceipt
    private var cachedReceiptLoaded: Boolean = rawCommand != null || parsedData?.hasReceipt != true
    private var cachedLegacyFingerprint: String? =
        if (parsedData == null) rawCommand!!.toString() + "\u0000" + (rawReceipt?.toString() ?: "") else null

    val command: JSONObject
        get() = cachedCommand ?: (parsedData?.rawCommandJson?.let(::JSONObject) ?: JSONObject()).also { cachedCommand = it }

    val receipt: JSONObject?
        get() {
            if (!cachedReceiptLoaded) {
                cachedReceipt = parsedData?.rawReceiptJson?.let(::JSONObject)
                cachedReceiptLoaded = true
            }
            return cachedReceipt
        }

    val action: String
        get() = parsedData?.action ?: command.optJSONObject("command")?.optStringOrEmpty("action").orEmpty()

    val hubSessionId: String
        get() = parsedData?.hubSessionId ?: command.optStringOrEmpty("hub_session_id")

    internal val hostGeneration: String
        get() = parsedData?.hostGeneration ?: command.optStringOrEmpty("host_generation")

    internal val clientCmdId: String
        get() = parsedData?.clientCmdId ?: command.optStringOrEmpty("client_cmd_id")

    internal val commandMode: String
        get() = parsedData?.mode ?: command.optJSONObject("command")?.optStringOrEmpty("mode").orEmpty()

    internal val commandQuestionId: String
        get() = parsedData?.questionId ?: command.optJSONObject("command")?.optStringOrEmpty("question_id").orEmpty()

    internal val hasReceipt: Boolean
        get() = parsedData?.hasReceipt ?: (receipt != null)

    internal val receiptStatus: String
        get() = parsedData?.receiptStatus ?: receipt?.optStringOrEmpty("status").orEmpty()

    internal val receiptSeqOrDefault: Long
        get() = parsedData?.receiptSeq ?: (receipt?.optLong("seq", 0L) ?: 0L)

    internal val receiptTurnId: String
        get() = parsedData?.receiptTurnId ?: receipt?.optJSONObject("result")?.optJSONObject("turn")?.optStringOrEmpty("id").orEmpty()

    internal val receiptCode: String?
        get() = if (parsedData != null) parsedData.receiptCode else receipt?.optNullableString("code")

    internal val receiptMessage: String?
        get() = if (parsedData != null) parsedData.receiptMessage else receipt?.optNullableString("message")

    internal val receiptError: String?
        get() = if (parsedData != null) parsedData.receiptError else receipt?.optNullableString("error")

    private fun legacyFingerprint(): String =
        cachedLegacyFingerprint ?: (command.toString() + "\u0000" + (receipt?.toString() ?: "")).also {
            cachedLegacyFingerprint = it
        }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is RemoteCommandRecord) return false
        if (parsedData != null && other.parsedData != null) return parsedData == other.parsedData
        return legacyFingerprint() == other.legacyFingerprint()
    }

    override fun hashCode(): Int = parsedData?.hashCode() ?: legacyFingerprint().hashCode()

    override fun toString(): String = "RemoteCommandRecord($action)"

    companion object {
        fun parse(json: JSONObject): RemoteCommandRecord =
            RemoteCommandRecord(
                command = json.optJSONObject("command") ?: JSONObject(),
                receipt = json.optJSONObject("receipt"),
            )

        internal fun fromParsed(data: ParsedCommandData): RemoteCommandRecord =
            RemoteCommandRecord(rawCommand = null, rawReceipt = null, parsedData = data)
    }
}

/**
 * `GET /v3/remote/sessions/:runner/:hub`.
 *
 * `resumeTranscript` / `resumeApprovals` point at the newest history snapshot
 * and the newest frame carrying pending approvals. A fresh reader can start
 * just before the earlier checkpoint when both are present.
 */
data class SessionDetail(
    val binding: RemoteBinding?,
    val cursor: Long,
    val resumeTranscript: Long?,
    val resumeApprovals: Long?,
    val commands: List<RemoteCommandRecord>,
    val provider: String? = null,
    val replayEpoch: String? = null,
    val embeddedEvents: List<RemoteEvent>? = null,
    val eventsStartCursor: Long? = null,
    val eventsHasMore: Boolean = false,
    val eventsTruncated: Boolean = false,
) {
    /** Cursor a new reader should start after, or null to read everything. */
    val resumeAfter: Long?
        get() {
            val transcript = resumeTranscript?.takeIf { it > 0 } ?: return null
            val approvals = resumeApprovals?.takeIf { it > 0 } ?: return null
            return minOf(transcript, approvals)
        }

    companion object {
        fun parse(json: JSONObject): SessionDetail {
            val binding = json.optJSONObject("binding")
            val resume = json.optJSONObject("resume")
            val eventsArray = json.optJSONArray("events")
            return SessionDetail(
                binding = binding?.let(RemoteBinding::parse),
                cursor = json.optLong("cursor", 0),
                resumeTranscript = resume?.optLongOrNull("transcript"),
                resumeApprovals = resume?.optLongOrNull("approvals"),
                commands = json.optJSONArray("commands").objects().map(RemoteCommandRecord::parse),
                provider = json.optNullableString("provider"),
                replayEpoch = json.optNullableString("replay_epoch"),
                embeddedEvents = eventsArray?.objects()?.mapNotNull(RemoteEvent::parse),
                eventsStartCursor = json.optLongOrNull("events_start_cursor"),
                eventsHasMore = json.optBoolean("events_has_more", false),
                eventsTruncated = json.optBoolean("events_truncated", false),
            )
        }
    }
}

data class CommandReceipt(
    val status: String,
    val seq: Long,
    val clientCmdId: String,
)

/** `GET /v1/auth/me` plus the login response: only the fields the phone shows. */
data class AccountView(
    val userId: String,
    val email: String,
    val displayName: String,
    val workspaceName: String?,
    val plan: String?,
) {
    companion object {
        fun parse(json: JSONObject): AccountView {
            val user = json.optJSONObject("user") ?: JSONObject()
            val workspace = json.optJSONObject("workspace")
            val subscription = json.optJSONObject("workspace_subscription")
                ?: json.optJSONObject("subscription")
            return AccountView(
                userId = user.optNullableString("user_id").orEmpty(),
                email = user.optNullableString("email").orEmpty(),
                displayName = user.optNullableString("display_name") ?: user.optNullableString("email").orEmpty(),
                workspaceName = workspace?.optNullableString("name"),
                plan = subscription?.optNullableString("plan"),
            )
        }
    }
}

// AppConfig lives in AppConfig.kt; JSON helpers live in JsonHelpers.kt
