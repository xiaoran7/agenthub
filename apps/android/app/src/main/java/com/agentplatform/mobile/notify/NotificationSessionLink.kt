package com.agentplatform.mobile.notify

import android.content.Context
import android.util.Base64
import com.agentplatform.mobile.data.AppConfig
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray

internal object NotificationSessionLink {
    private const val STORE = "agenthub_notification_links"
    private const val SEAL_KEY = "seal"

    fun sign(context: Context, config: AppConfig, sessionKey: String): String? =
        seal(context, create = true)?.let { signature(it, config, sessionKey) }

    fun verify(context: Context, config: AppConfig, sessionKey: String, token: String): Boolean {
        val secret = seal(context, create = false) ?: return false
        return MessageDigest.isEqual(
            signature(secret, config, sessionKey).toByteArray(),
            token.toByteArray(),
        )
    }

    @Synchronized
    fun reset(context: Context) {
        context.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit().remove(SEAL_KEY).commit()
    }

    @Synchronized
    private fun seal(context: Context, create: Boolean): ByteArray? {
        val prefs = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
        val existing = prefs.getString(SEAL_KEY, null)
        if (existing != null) return Base64.decode(existing, Base64.NO_WRAP)
        if (!create) return null
        val secret = ByteArray(32).also(SecureRandom()::nextBytes)
        return secret.takeIf {
            prefs.edit().putString(SEAL_KEY, Base64.encodeToString(secret, Base64.NO_WRAP)).commit()
        }
    }

    private fun signature(secret: ByteArray, config: AppConfig, sessionKey: String): String {
        val normalized = config.normalized()
        val payload = JSONArray()
            .put(normalized.gatewayBase)
            .put(normalized.accessToken)
            .put(normalized.sessionCookie)
            .put(normalized.developmentUserId)
            .put(sessionKey)
            .toString()
        val mac = Mac.getInstance("HmacSHA256").apply {
            init(SecretKeySpec(secret, "HmacSHA256"))
        }
        return Base64.encodeToString(mac.doFinal(payload.toByteArray()), Base64.NO_WRAP)
    }
}
