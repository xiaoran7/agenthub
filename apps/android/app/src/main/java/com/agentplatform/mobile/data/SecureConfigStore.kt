package com.agentplatform.mobile.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.InvalidKeyException
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

internal fun isRecoverableKeyFailure(failure: Throwable): Boolean =
    failure is KeyPermanentlyInvalidatedException ||
        failure is InvalidKeyException ||
        failure is UnrecoverableKeyException

internal fun shouldResetKeyOnLoadFailure(failure: Throwable): Boolean =
    failure is InvalidKeyException || failure is UnrecoverableKeyException

internal fun shouldClearBlobOnLoadFailure(failure: Throwable): Boolean =
    failure is AEADBadTagException || shouldResetKeyOnLoadFailure(failure)

internal fun <T> encryptWithSingleKeyReset(
    resetKey: () -> Unit,
    encrypt: () -> T,
): T =
    try {
        encrypt()
    } catch (failure: Exception) {
        if (isRecoverableKeyFailure(failure)) {
            resetKey()
            encrypt()
        } else {
            throw failure
        }
    }

/**
 * Keeps the deployment credential encrypted with a non-exportable Android
 * Keystore key. Nothing is written to logs or backups.
 *
 * An undecryptable blob (wiped Keystore, restored backup, changed alias) is
 * treated as "not configured" and cleared, so the phone asks again instead of
 * repeatedly failing every request.
 */
class SecureConfigStore(context: Context) {
    private val preferences =
        context.getSharedPreferences(STORE_NAME, Context.MODE_PRIVATE)

    @Synchronized
    fun load(): AppConfig? {
        val iv = preferences.getString(KEY_IV, null) ?: return null
        val ciphertext = preferences.getString(KEY_CIPHERTEXT, null) ?: return null
        return runCatching {
                val cipher = Cipher.getInstance(TRANSFORMATION)
                cipher.init(
                    Cipher.DECRYPT_MODE,
                    getOrCreateKey(),
                    GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)),
                )
                val json =
                    JSONObject(
                        String(
                            cipher.doFinal(Base64.decode(ciphertext, Base64.NO_WRAP)),
                            StandardCharsets.UTF_8,
                        ),
                    )
                AppConfig(
                    gatewayBase = json.getString("gateway_base"),
                    accessToken = json.optNullableString("access_token").orEmpty(),
                    developmentUserId = json.optNullableString("development_user_id").orEmpty(),
                    sessionCookie = json.optNullableString("session_cookie").orEmpty(),
                    fallbackGatewayBase = json.optNullableString("fallback_gateway_base").orEmpty(),
                )
            }
            .getOrElse { failure ->
                // Only clear stored credentials when the Keystore key or cipher
                // blob is permanently unrecoverable. Transient binder/IPC errors
                // must leave config intact so the next launch recovers cleanly.
                if (shouldClearBlobOnLoadFailure(failure)) {
                    clear()
                }
                if (shouldResetKeyOnLoadFailure(failure)) {
                    resetKey()
                }
                null
            }
    }

    @Synchronized
    fun save(config: AppConfig) {
        val normalized = config.normalized()
        check(normalized.validationError() == null) { "invalid app configuration" }
        val plaintext =
            JSONObject()
                .put("gateway_base", normalized.gatewayBase)
                .put("access_token", normalized.accessToken)
                .put("development_user_id", normalized.developmentUserId)
                .put("session_cookie", normalized.sessionCookie)
                .put("fallback_gateway_base", normalized.fallbackGatewayBase)
                .toString()
                .toByteArray(StandardCharsets.UTF_8)
        val (iv, ciphertext) =
            encryptWithSingleKeyReset(resetKey = ::resetKey) {
                val cipher = Cipher.getInstance(TRANSFORMATION)
                cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
                cipher.iv to cipher.doFinal(plaintext)
            }
        preferences
            .edit()
            .putString(KEY_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString(KEY_CIPHERTEXT, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            .apply()
    }

    @Synchronized
    fun clear() {
        preferences.edit().clear().commit()
    }

    @Synchronized
    fun saveAuxiliarySecret(name: String, value: String) {
        val ivKey = "aux_iv_$name"
        val ctKey = "aux_ct_$name"
        if (value.isBlank()) {
            preferences.edit().remove(ivKey).remove(ctKey).apply()
            return
        }
        runCatching {
            val plaintext = value.toByteArray(StandardCharsets.UTF_8)
            val (iv, ciphertext) =
                encryptWithSingleKeyReset(resetKey = ::resetKey) {
                    val cipher = Cipher.getInstance(TRANSFORMATION)
                    cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
                    cipher.iv to cipher.doFinal(plaintext)
                }
            preferences
                .edit()
                .putString(ivKey, Base64.encodeToString(iv, Base64.NO_WRAP))
                .putString(ctKey, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
                .apply()
        }
    }

    @Synchronized
    fun loadAuxiliarySecret(name: String): String {
        val iv = preferences.getString("aux_iv_$name", null) ?: return ""
        val ciphertext = preferences.getString("aux_ct_$name", null) ?: return ""
        return runCatching {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(
                Cipher.DECRYPT_MODE,
                getOrCreateKey(),
                GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)),
            )
            String(cipher.doFinal(Base64.decode(ciphertext, Base64.NO_WRAP)), StandardCharsets.UTF_8)
        }.getOrDefault("")
    }

    @Synchronized
    fun clearAuxiliarySecret(name: String) {
        preferences.edit().remove("aux_iv_$name").remove("aux_ct_$name").apply()
    }

    private fun resetKey() {
        runCatching {
            val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
            keyStore.deleteEntry(KEY_ALIAS)
        }
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null)
        if (existing is SecretKey) {
            return existing
        }
        val generator =
            KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        generator.init(
            KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val STORE_NAME = "agent_platform_secure_config"
        const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        const val KEY_ALIAS = "agent_platform_gateway_v1"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val KEY_IV = "iv"
        const val KEY_CIPHERTEXT = "ciphertext"
    }
}
