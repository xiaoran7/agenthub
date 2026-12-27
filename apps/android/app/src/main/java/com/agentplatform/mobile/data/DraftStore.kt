package com.agentplatform.mobile.data

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal data class PendingInitialPrompt(val clientCmdId: String, val hostGeneration: String, val action: JSONObject)

internal data class QueuedPromptDraft(
    val text: String,
    val attachments: List<RemoteAttachment> = emptyList(),
    val count: Int = 1,
    val hostGeneration: String = "",
    val clientCmdId: String = UUID.randomUUID().toString(),
    val submission: JSONObject? = null,
    val sendWhenConnected: Boolean = false,
    val isDeclineFeedback: Boolean = false,
)

/**
 * Per-session unsent composer draft persistence with true timestamp-based LRU
 * eviction (capped at 60 sessions, 64 KB per draft) and logout cleanup.
 */
class DraftStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(STORE_NAME, Context.MODE_PRIVATE)
    private val pendingDirectory = File(context.noBackupFilesDir, "initial-prompts")

    @Synchronized
    internal fun initialPrompt(key: String): PendingInitialPrompt? {
        val saved = readPending(initialPromptFile(key)) ?: return null
        return PendingInitialPrompt(saved.getString("id"), saved.getString("generation"), saved.getJSONObject("action"))
    }

    @Synchronized
    internal fun stageInitialPrompt(key: String, generation: String, action: JSONObject) {
        val existing = initialPrompt(key)
        if (existing != null) {
            if (existing.hostGeneration == generation && existing.action.toString() == action.toString()) return
            throw IOException("请先处理此会话中待发的首条任务。")
        }
        val value = JSONObject().put("id", UUID.randomUUID().toString())
            .put("generation", generation).put("action", action)
        writePending(initialPromptFile(key), value)
    }

    @Synchronized
    internal fun clearInitialPrompt(key: String, clientCmdId: String) {
        if (initialPrompt(key)?.clientCmdId == clientCmdId) initialPromptFile(key).delete()
    }

    @Synchronized
    internal fun restoreQueuedPrompt(key: String): QueuedPromptDraft? {
        val queued = queuedPrompt(key)
        val initial = initialPrompt(key) ?: return queued
        if (queued != null) {
            if (queued.clientCmdId == initial.clientCmdId) clearInitialPrompt(key, initial.clientCmdId)
            return queued
        }
        val prompt = QueuedPromptDraft(
            text = initial.action.getString("text"),
            attachments = readAttachments(initial.action.optJSONArray("attachments")),
            hostGeneration = initial.hostGeneration,
            clientCmdId = initial.clientCmdId,
            submission = initial.action,
            sendWhenConnected = true,
        )
        writeQueuedPrompt(queuedPromptFile(key), prompt, initialPromptFile(key).baseFile)
        clearInitialPrompt(key, initial.clientCmdId)
        return prompt
    }

    @Synchronized
    internal fun queuedPrompt(key: String): QueuedPromptDraft? {
        val saved = readPending(queuedPromptFile(key)) ?: return null
        val submission = saved.optJSONObject("submission")
        return QueuedPromptDraft(
            text = saved.getString("text"),
            attachments = readAttachments(submission?.optJSONArray("attachments") ?: saved.optJSONArray("attachments")),
            count = saved.getInt("count"),
            hostGeneration = saved.getString("generation"),
            clientCmdId = saved.getString("id"),
            submission = submission,
            sendWhenConnected = saved.optBoolean("send_when_connected"),
            isDeclineFeedback = saved.optBoolean("is_decline_feedback"),
        )
    }

    private fun readAttachments(items: JSONArray?): List<RemoteAttachment> {
        if (items == null) return emptyList()
        return List(items.length()) { index ->
            val item = items.getJSONObject(index)
            RemoteAttachment(item.getString("name"), item.getString("media_type"), item.getString("data"), item.getString("encoding"))
        }
    }

    @Synchronized
    internal fun saveQueuedPrompt(key: String, prompt: QueuedPromptDraft, replacing: String?) {
        val file = queuedPromptFile(key)
        if (readPending(file)?.getString("id") != replacing) throw IOException("待发队列已更新，请重新打开会话。")
        writeQueuedPrompt(file, prompt)
    }

    private fun writeQueuedPrompt(file: AtomicFile, prompt: QueuedPromptDraft, supersededFile: File? = null) {
        val value = JSONObject()
            .put("id", prompt.clientCmdId)
            .put("generation", prompt.hostGeneration)
            .put("text", prompt.text)
            .put("count", prompt.count)
            .put("send_when_connected", prompt.sendWhenConnected)
            .put("is_decline_feedback", prompt.isDeclineFeedback)
        if (prompt.submission != null) {
            value.put("submission", prompt.submission)
        } else {
            value.put("attachments", JSONArray(prompt.attachments.map(RemoteAttachment::toCommandJson)))
        }
        writePending(file, value, supersededFile)
    }

    @Synchronized
    internal fun clearQueuedPrompt(key: String, clientCmdId: String) {
        val file = queuedPromptFile(key)
        if (readPending(file)?.getString("id") == clientCmdId) file.delete()
    }

    private fun readPending(file: AtomicFile): JSONObject? =
        try {
            JSONObject(file.readFully().toString(Charsets.UTF_8))
        } catch (_: FileNotFoundException) {
            null
        }

    private fun writePending(file: AtomicFile, value: JSONObject, supersededFile: File? = null) {
        val bytes = value.toString().toByteArray(Charsets.UTF_8)
        val storedBytes = pendingDirectory.listFiles()
            ?.filter { it != file.baseFile && it != supersededFile }?.sumOf(File::length) ?: 0L
        if (storedBytes + bytes.size > MAX_PENDING_BYTES) throw IOException("待发任务存储已满。")
        val stream = file.startWrite()
        try {
            stream.write(bytes)
            file.finishWrite(stream)
        } catch (failure: Exception) {
            file.failWrite(stream)
            throw failure
        }
    }

    private fun queuedPromptFile(key: String): AtomicFile = initialPromptFile("queue\n$key")

    private fun initialPromptFile(key: String): AtomicFile {
        val digest = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
        return AtomicFile(File(pendingDirectory, digest.joinToString("") { "%02x".format(it) }))
    }

    @Synchronized
    fun get(sessionKey: String): String {
        if (sessionKey.isBlank()) return ""
        val value = prefs.getString(KEY_PREFIX + sessionKey, "").orEmpty()
        if (value.isNotEmpty()) {
            prefs.edit().putLong(TS_PREFIX + sessionKey, System.currentTimeMillis()).apply()
        }
        return value
    }

    @Synchronized
    fun set(sessionKey: String, text: String) {
        if (sessionKey.isBlank()) return
        val key = KEY_PREFIX + sessionKey
        val tsKey = TS_PREFIX + sessionKey
        val existing = prefs.getString(key, null)
        if (text.isBlank()) {
            if (existing != null) {
                prefs.edit().remove(key).remove(tsKey).apply()
            }
            return
        }
        val capped = if (text.length > MAX_DRAFT_CHARS) text.take(MAX_DRAFT_CHARS) else text
        if (existing == capped) return
        val editor = prefs.edit()
        editor.putString(key, capped)
        editor.putLong(tsKey, System.currentTimeMillis())

        val allEntries = prefs.all
        val draftKeys =
            allEntries.keys
                .filter { it.startsWith(KEY_PREFIX) && it != key }
                .map { k ->
                    val rawKey = k.removePrefix(KEY_PREFIX)
                    val ts = (allEntries[TS_PREFIX + rawKey] as? Long) ?: 0L
                    k to ts
                }
        if (draftKeys.size >= MAX_DRAFTS) {
            val evictCount = draftKeys.size - MAX_DRAFTS + 1
            draftKeys
                .sortedBy { it.second }
                .take(evictCount)
                .forEach { (oldKey, _) ->
                    val oldRaw = oldKey.removePrefix(KEY_PREFIX)
                    editor.remove(oldKey).remove(TS_PREFIX + oldRaw)
                }
        }
        editor.apply()
    }

    @Synchronized
    fun clear(sessionKey: String) {
        if (sessionKey.isBlank()) return
        prefs.edit().remove(KEY_PREFIX + sessionKey).remove(TS_PREFIX + sessionKey).apply()
    }

    @Synchronized
    fun clearAll() {
        prefs.edit().clear().apply()
        pendingDirectory.listFiles()?.forEach { it.delete() }
    }

    private companion object {
        const val STORE_NAME = "agent_platform_drafts"
        const val KEY_PREFIX = "draft:"
        const val TS_PREFIX = "ts:"
        const val MAX_DRAFTS = 60
        const val MAX_DRAFT_CHARS = 64 * 1024
        const val MAX_PENDING_BYTES = 32L * 1024L * 1024L
    }
}
