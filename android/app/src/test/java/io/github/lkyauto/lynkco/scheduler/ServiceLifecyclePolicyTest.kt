package io.github.lkyauto.lynkco.scheduler

import android.app.Service
import io.github.lkyauto.lynkco.state.AppConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ServiceLifecyclePolicyTest {

    @Test
    fun keepAliveDisabledByDefaultInAppConfig() {
        val cfg = AppConfig()
        assertFalse("keepAliveEnabled must default to false for zero idle overhead on AOSP/Pixel", cfg.keepAliveEnabled)
    }

    @Test
    fun runDailyActionAlwaysTriggersWorkflowRegardlessOfKeepAlive() {
        assertEquals(
            ServiceLifecyclePolicy.CommandMode.RUN_WORKFLOW,
            ServiceLifecyclePolicy.resolveCommandMode(
                action = AutomationForegroundService.ACTION_RUN_DAILY,
                keepAliveEnabled = false,
                activeJobCount = 0
            )
        )
        assertEquals(
            ServiceLifecyclePolicy.CommandMode.RUN_WORKFLOW,
            ServiceLifecyclePolicy.resolveCommandMode(
                action = AutomationForegroundService.ACTION_RUN_DAILY,
                keepAliveEnabled = true,
                activeJobCount = 0
            )
        )
    }

    @Test
    fun nullRestartIntentWithKeepAliveEnabledEntersKeepAliveWithoutRunningWorkflow() {
        assertEquals(
            ServiceLifecyclePolicy.CommandMode.ENTER_KEEP_ALIVE,
            ServiceLifecyclePolicy.resolveCommandMode(
                action = null,
                keepAliveEnabled = true,
                activeJobCount = 0
            )
        )
        assertEquals(
            ServiceLifecyclePolicy.CommandMode.ENTER_KEEP_ALIVE,
            ServiceLifecyclePolicy.resolveCommandMode(
                action = AutomationForegroundService.ACTION_SYNC_KEEP_ALIVE,
                keepAliveEnabled = true,
                activeJobCount = 0
            )
        )
    }

    @Test
    fun syncWithKeepAliveDisabledStopsImmediatelyWhenIdle() {
        assertEquals(
            ServiceLifecyclePolicy.CommandMode.STOP_IMMEDIATELY,
            ServiceLifecyclePolicy.resolveCommandMode(
                action = AutomationForegroundService.ACTION_SYNC_KEEP_ALIVE,
                keepAliveEnabled = false,
                activeJobCount = 0
            )
        )
        assertEquals(
            ServiceLifecyclePolicy.CommandMode.ENTER_KEEP_ALIVE,
            ServiceLifecyclePolicy.resolveCommandMode(
                action = AutomationForegroundService.ACTION_SYNC_KEEP_ALIVE,
                keepAliveEnabled = false,
                activeJobCount = 1
            )
        )
    }

    @Test
    fun workflowFinishAndStickyModeFollowKeepAliveFlag() {
        assertTrue(ServiceLifecyclePolicy.shouldStopAfterWorkflowFinished(remainingActiveJobs = 0, keepAliveEnabled = false))
        assertFalse(ServiceLifecyclePolicy.shouldStopAfterWorkflowFinished(remainingActiveJobs = 0, keepAliveEnabled = true))
        assertFalse(ServiceLifecyclePolicy.shouldStopAfterWorkflowFinished(remainingActiveJobs = 1, keepAliveEnabled = false))

        assertEquals(Service.START_NOT_STICKY, ServiceLifecyclePolicy.startStickyMode(keepAliveEnabled = false))
        assertEquals(Service.START_STICKY, ServiceLifecyclePolicy.startStickyMode(keepAliveEnabled = true))
    }
}
