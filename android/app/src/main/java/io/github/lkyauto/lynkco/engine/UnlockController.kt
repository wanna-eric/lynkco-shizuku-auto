package io.github.lkyauto.lynkco.engine

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.BouncerTrigger
import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import io.github.lkyauto.lynkco.state.UnlockMode

open class DeviceLockedException(message: String) : RuntimeException(message)

class UnlockFailedException(message: String) : DeviceLockedException(message)

data class UnlockOutcome(
    val mode: UnlockMode,
    val attempted: Boolean,
    val unlockedByScript: Boolean,
    val detail: String
)

class UnlockController(
    private val device: DeviceController,
    private val configStore: EncryptedConfigStore,
    private val delayFn: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) }
) {
    suspend fun unlockIfNeeded(config: AppConfig): UnlockOutcome {
        val status = device.checkLockStatus()
        if (!status.isLocked) {
            return UnlockOutcome(
                mode = config.unlockMode,
                attempted = false,
                unlockedByScript = false,
                detail = "设备已处于亮屏解锁态，跳过解锁"
            )
        }

        return when (config.unlockMode) {
            UnlockMode.ABORT -> {
                throw DeviceLockedException("设备当前处于锁屏/息屏状态（${status.reason}），解锁模式为「锁屏跳过」，已安全中止")
            }

            UnlockMode.SWIPE -> {
                device.wakeScreen()
                delayFn(800L)
                device.swipeUpToUnlock()
                delayFn(1_200L)
                val recheck = device.checkLockStatus()
                if (recheck.isLocked) {
                    throw UnlockFailedException("滑动解锁后设备仍处于锁屏态（${recheck.reason}），已中止任务")
                }
                UnlockOutcome(
                    mode = UnlockMode.SWIPE,
                    attempted = true,
                    unlockedByScript = true,
                    detail = "已自动亮屏并滑动解锁"
                )
            }

            UnlockMode.PIN -> {
                if (config.pinCircuitBreakerTripped) {
                    val reason = config.pinCircuitBreakerReason.ifBlank { "上次自动 PIN 解锁失败" }
                    throw DeviceLockedException(
                        "PIN 自动解锁已触发跨天安全熔断（$reason），已自动降级为锁屏跳过且未注入任何按键；请进入 App 确认密码后手动解除熔断"
                    )
                }

                val pin = config.unlockPin.trim()
                if (pin.isEmpty() || !pin.all { it in '0'..'9' }) {
                    throw DeviceLockedException("PIN 解锁模式未配置有效的纯数字解锁码，已安全中止")
                }

                device.wakeScreen()
                delayFn(800L)
                when (config.bouncerTrigger) {
                    BouncerTrigger.KEYCODE_ENTER -> device.openPinBouncerByEnter()
                    BouncerTrigger.SWIPE_UP -> device.swipeUpToUnlock()
                }
                delayFn(1_000L)

                try {
                    device.inputPinKeyevents(pin, pressEnter = config.pressEnterAfterPin)
                } catch (e: Exception) {
                    val reason = "PIN 注入异常: ${e.message ?: e::class.simpleName}"
                    tripPinCircuitBreaker(reason)
                    throw UnlockFailedException("$reason，已触发跨天安全熔断并中止（绝不重试）")
                }

                delayFn(1_500L)
                val recheck = device.checkLockStatus()
                if (recheck.isLocked) {
                    val reason = "单次 PIN 尝试后设备仍锁屏（${recheck.reason}）"
                    tripPinCircuitBreaker(reason)
                    throw UnlockFailedException("$reason，已触发跨天安全熔断并中止（绝不重试）")
                }

                UnlockOutcome(
                    mode = UnlockMode.PIN,
                    attempted = true,
                    unlockedByScript = true,
                    detail = "单次 PIN 自动解锁成功"
                )
            }
        }
    }

    suspend fun lockAfterRunIfNeeded(config: AppConfig, outcome: UnlockOutcome?): Boolean {
        if (!config.lockAfterRun) return false
        if (outcome?.unlockedByScript != true) return false
        device.sleepScreen()
        return true
    }

    fun resetPinCircuitBreaker() {
        configStore.update {
            it.copy(
                pinCircuitBreakerTripped = false,
                pinCircuitBreakerReason = ""
            )
        }
    }

    private fun tripPinCircuitBreaker(reason: String) {
        configStore.update {
            it.copy(
                pinCircuitBreakerTripped = true,
                pinCircuitBreakerReason = reason
            )
        }
    }
}
