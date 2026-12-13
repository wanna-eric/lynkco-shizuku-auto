package io.github.lkyauto.lynkco.notify

enum class NotifyPriority {
    NORMAL,
    HIGH_ALERT
}

data class ChannelDispatchResult(
    val channel: String,
    val sent: Boolean,
    val skipped: Boolean,
    val error: String = ""
)

interface LocalNotificationSink {
    fun post(title: String, body: String, priority: NotifyPriority)
}
