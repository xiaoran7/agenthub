package com.agentplatform.mobile.data

/** One flattened item inside a `history/snapshot` frame. */
internal data class ParsedHistoryItem(
    val kind: String,
    val role: String,
    val text: String,
    val label: String?,
    val status: String,
    val background: Boolean = false,
    val images: List<MessageImageData> = emptyList(),
)

internal data class ParsedPlanStep(
    val step: String,
    val status: String,
)

/** Lightweight session entry inside an SSE `ready` frame for notifications. */
internal data class ParsedReadySession(
    val hubSessionId: String,
    val hostGeneration: String,
    val workspacePath: String,
    val title: String,
    val controlConnected: Boolean,
    val executionState: ExecutionState,
)

/** Pre-extracted item body for `item/started` and `item/completed` events. */
internal data class ParsedEventItem(
    val type: String,
    val id: String,
    val text: String,
    val status: String,
    val failureReason: String,
    val command: String,
    val output: String,
    val toolName: String,
    val server: String?,
    val name: String?,
    val fileChangeLabel: String?,
    val fileChangeDiff: String?,
    val description: String = "",
    val background: Boolean = false,
    val backgroundExplicit: Boolean? = null,
    val images: List<MessageImageData> = emptyList(),
)

/**
 * Typed representation of a `RemoteEvent.payload` decoded directly from wire
 * UTF-8 bytes without allocating an `org.json.JSONObject` DOM tree.
 */
internal sealed interface ParsedRemotePayload {
    val payloadType: String
    val hostGeneration: String
    val eventKind: String get() = ""
    val eventHubSessionId: String? get() = null
    val binding: RemoteBinding? get() = null
    val hasNonEmptyHistorySnapshot: Boolean get() = false

    data class Ready(
        override val hostGeneration: String,
        val approvals: List<PendingApproval>?,
        val questions: List<PendingQuestion>?,
        val sessions: List<ParsedReadySession>? = null,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "ready"
    }

    data class HostLost(
        override val hostGeneration: String,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "host_lost"
    }

    data class Receipt(
        override val hostGeneration: String,
        val hubSessionId: String,
        val clientCmdId: String,
        val status: String,
        val responseSent: Boolean,
        val approvalId: String?,
        val questionId: String?,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "receipt"
    }

    data class HistorySnapshot(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val items: List<ParsedHistoryItem>,
        override val hasNonEmptyHistorySnapshot: Boolean,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "history/snapshot"
    }

    data class TurnStarted(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val bindingHubSessionId: String?,
        val turnId: String,
        val eventTurnId: String?,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "turn/started"
    }

    data class TurnCompleted(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val bindingHubSessionId: String?,
        val turnId: String?,
        val turnStatus: String?,
        val execState: String,
        val errorMessage: String?,
        val rawStatusType: String = "",
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "turn/completed"
    }

    data class PlanUpdated(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val steps: List<ParsedPlanStep>,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "turn/plan/updated"
    }

    data class Delta(
        override val eventKind: String,
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val bindingCurrentTurnId: String?,
        val eventTurnId: String?,
        val itemId: String,
        val delta: String,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
    }

    data class ItemLifecycle(
        override val eventKind: String,
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val bindingCurrentTurnId: String?,
        val eventTurnId: String?,
        val itemId: String,
        val item: ParsedEventItem?,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
    }

    data class ApprovalRequested(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val approval: PendingApproval?,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "approval_requested"
    }

    data class ApprovalResolved(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        val approvalId: String,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "approval_resolved"
    }

    data class QuestionRequested(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val question: PendingQuestion?,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "question_requested"
    }

    data class QuestionResolved(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        val questionId: String,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "question_resolved"
    }

    data class ErrorEvent(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val bindingHubSessionId: String?,
        val turnId: String?,
        val message: String?,
        val retrying: Boolean,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "error"
    }

    data class TokenUsage(
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val bindingHubSessionId: String?,
        val used: Long,
        val window: Long?,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
        override val eventKind: String get() = "thread/tokenUsage/updated"
    }

    data class OtherEvent(
        override val eventKind: String,
        override val hostGeneration: String,
        override val eventHubSessionId: String?,
        override val binding: RemoteBinding?,
        val bindingHubSessionId: String? = null,
    ) : ParsedRemotePayload {
        override val payloadType: String get() = "event"
    }

    data class OtherPayload(
        override val payloadType: String,
        override val hostGeneration: String,
    ) : ParsedRemotePayload
}

/**
 * Typed representation of one [RemoteCommandRecord], avoiding upfront JSONObject
 * re-serialization (`command.toString() + receipt.toString()`) on every poll.
 */
internal data class ParsedCommandData(
    val action: String,
    val hubSessionId: String,
    val hostGeneration: String,
    val clientCmdId: String,
    val promptText: String,
    val promptImages: List<MessageImageData> = emptyList(),
    val mode: String,
    val questionId: String,
    val hasReceipt: Boolean,
    val receiptStatus: String,
    val receiptSeq: Long,
    val receiptTurnId: String,
    val receiptCode: String?,
    val receiptMessage: String?,
    val receiptError: String?,
    val rawCommandJson: String?,
    val rawReceiptJson: String?,
    val fingerprintHash1: Long,
    val fingerprintHash2: Long,
    val fingerprintLen: Int,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is ParsedCommandData &&
                fingerprintLen == other.fingerprintLen &&
                fingerprintHash1 == other.fingerprintHash1 &&
                fingerprintHash2 == other.fingerprintHash2 &&
                clientCmdId == other.clientCmdId &&
                receiptStatus == other.receiptStatus &&
                receiptSeq == other.receiptSeq &&
                action == other.action &&
                promptText == other.promptText
            )

    override fun hashCode(): Int {
        var h = fingerprintHash1.hashCode()
        h = 31 * h + fingerprintHash2.hashCode()
        h = 31 * h + fingerprintLen
        return h
    }
}
