package com.agentplatform.mobile.data

import com.agentplatform.mobile.AppUiState
import com.agentplatform.mobile.OFFLINE_AFTER_REFRESH_FAILURES
import com.agentplatform.mobile.degradeSnapshotAfterRefreshFailure
import com.agentplatform.mobile.sanitizeDeploymentChange
import java.security.InvalidKeyException
import java.security.ProviderException
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SecureConfigStoreTest {

    @Test
    fun `keystore encryption retries once after resetting key on recoverable key failures`() {
        for (failure in listOf(
            InvalidKeyException("invalidated"),
            UnrecoverableKeyException("wiped"),
        )) {
            var resets = 0
            var attempts = 0
            val result =
                encryptWithSingleKeyReset(resetKey = { resets += 1 }) {
                    attempts += 1
                    if (attempts == 1) throw failure
                    "encrypted-ok"
                }
            assertEquals("encrypted-ok", result)
            assertEquals(1, resets)
            assertEquals(2, attempts)
        }
    }

    @Test
    fun `transient ProviderException does not reset master key during encryption`() {
        assertFalse(isRecoverableKeyFailure(ProviderException("transient binder failure")))
        var resets = 0
        assertThrows(ProviderException::class.java) {
            encryptWithSingleKeyReset(resetKey = { resets += 1 }) {
                throw ProviderException("keystore temporarily unavailable")
            }
        }
        assertEquals(0, resets)
    }

    @Test
    fun `keystore encryption never falls back to plaintext if retry fails or error is non-key`() {
        var resets = 0
        assertThrows(InvalidKeyException::class.java) {
            encryptWithSingleKeyReset(resetKey = { resets += 1 }) {
                throw InvalidKeyException("permanently broken")
            }
        }
        assertEquals(1, resets)

        resets = 0
        assertThrows(IllegalStateException::class.java) {
            encryptWithSingleKeyReset(resetKey = { resets += 1 }) {
                throw IllegalStateException("unexpected")
            }
        }
        assertEquals(0, resets)
    }

    @Test
    fun `load failure classification clears and resets key only on permanent key corruption`() {
        assertTrue(shouldClearBlobOnLoadFailure(AEADBadTagException("bad tag")))
        assertFalse(shouldResetKeyOnLoadFailure(AEADBadTagException("bad tag")))

        assertTrue(shouldClearBlobOnLoadFailure(InvalidKeyException("key invalidated")))
        assertTrue(shouldResetKeyOnLoadFailure(InvalidKeyException("key invalidated")))

        assertTrue(shouldClearBlobOnLoadFailure(UnrecoverableKeyException("key missing")))
        assertTrue(shouldResetKeyOnLoadFailure(UnrecoverableKeyException("key missing")))

        assertFalse(shouldClearBlobOnLoadFailure(RuntimeException("transient binder ipc")))
        assertFalse(shouldResetKeyOnLoadFailure(RuntimeException("transient binder ipc")))
    }

    @Test
    fun `sanitizeDeploymentChange strips sessionCookie and accessToken when switching servers`() {
        val oldServer =
            AppConfig(
                gatewayBase = "https://platform.example.com",
                sessionCookie = "__Host-agent_pulse_session=" + "a".repeat(43),
                accessToken = "secret-bearer",
            )
        val sameServer =
            sanitizeDeploymentChange(
                oldServer,
                oldServer.copy(gatewayBase = "https://platform.example.com/"),
            )
        assertTrue(sameServer.sessionCookie.isNotEmpty())
        assertEquals("secret-bearer", sameServer.accessToken)

        val movedServer =
            sanitizeDeploymentChange(
                oldServer,
                oldServer.copy(gatewayBase = "https://other.example.com"),
            )
        assertEquals("", movedServer.sessionCookie)
        assertEquals("", movedServer.accessToken)
    }

    @Test
    fun `restoringSession is true only while verifying a saved credential`() {
        val cfg = AppConfig(gatewayBase = "https://platform.example.com", sessionCookie = "agent_pulse_session=x")
        val account = AccountView(userId = "u1", email = "a@b.com", displayName = "Tanner", workspaceName = null, plan = "pro")
        assertTrue(AppUiState(config = cfg, account = null, authenticating = true).restoringSession)
        assertFalse(AppUiState(config = cfg, account = null, authenticating = false).restoringSession)
        assertFalse(AppUiState(config = cfg, account = null, authenticating = true, error = "timeout").restoringSession)
        assertFalse(AppUiState(config = cfg, account = null, authenticating = true, loggedOut = true).restoringSession)
        assertFalse(AppUiState(config = cfg, account = account, authenticating = false).restoringSession)
    }

    @Test
    fun `transient refresh failures keep hosts online until consecutive threshold is reached`() {
        val onlineHost =
            HostDevice(
                runnerId = "primary",
                online = true,
                revoked = false,
                hello = HostHello.Empty.copy(hostGeneration = "gen-1", deviceName = "工作电脑"),
            )
        val onlineSession =
            RemoteSessionRow(
                runnerId = "primary",
                online = true,
                binding =
                    RemoteBinding(
                        hubSessionId = "hub-1",
                        providerSessionId = "antigravity_1",
                        workspacePath = "/w",
                        hostGeneration = "gen-1",
                        controlConnected = true,
                        executionState = ExecutionState.IDLE,
                        currentTurnId = null,
                    ),
            )
        val snapshot = Snapshot(cursor = 7, hosts = listOf(onlineHost), sessions = listOf(onlineSession))

        val afterOne = degradeSnapshotAfterRefreshFailure(snapshot, 1)
        assertTrue(afterOne.hosts.single().online)
        assertTrue(afterOne.sessions.single().online)

        val afterTwo = degradeSnapshotAfterRefreshFailure(snapshot, 2)
        assertTrue(afterTwo.hosts.single().online)
        assertTrue(afterTwo.sessions.single().online)

        val afterThree = degradeSnapshotAfterRefreshFailure(snapshot, OFFLINE_AFTER_REFRESH_FAILURES)
        assertFalse(afterThree.hosts.single().online)
        assertFalse(afterThree.sessions.single().online)
    }
}
