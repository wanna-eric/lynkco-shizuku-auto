package io.github.lkyauto.lynkco.ui

import io.github.lkyauto.lynkco.state.AppConfig

data class SettingsFormDraft(
    val hourStr: String,
    val minStr: String,
    val pinStr: String,
    val chatStr: String,
    val delaySecStr: String,
    val barkKey: String,
    val barkGroup: String,
    val feishuUrl: String,
    val dingUrl: String,
    val wecomUrl: String
) {
    fun syncFrom(previous: AppConfig, current: AppConfig): SettingsFormDraft = copy(
        hourStr = if (current.scheduleHour != previous.scheduleHour) {
            current.scheduleHour.toString().padStart(2, '0')
        } else {
            hourStr
        },
        minStr = if (current.scheduleMinute != previous.scheduleMinute) {
            current.scheduleMinute.toString().padStart(2, '0')
        } else {
            minStr
        },
        pinStr = if (current.unlockPin != previous.unlockPin) current.unlockPin else pinStr,
        chatStr = if (current.wechatTargetChat != previous.wechatTargetChat) current.wechatTargetChat else chatStr,
        delaySecStr = if (current.protocolEnergyDelaySec != previous.protocolEnergyDelaySec) {
            current.protocolEnergyDelaySec.toString()
        } else {
            delaySecStr
        },
        barkKey = if (current.barkKey != previous.barkKey) current.barkKey else barkKey,
        barkGroup = if (current.barkGroup != previous.barkGroup) current.barkGroup else barkGroup,
        feishuUrl = if (current.feishuWebhook != previous.feishuWebhook) current.feishuWebhook else feishuUrl,
        dingUrl = if (current.dingtalkWebhook != previous.dingtalkWebhook) current.dingtalkWebhook else dingUrl,
        wecomUrl = if (current.wecomWebhook != previous.wecomWebhook) current.wecomWebhook else wecomUrl
    )

    fun applyTo(base: AppConfig): AppConfig = base.copy(
        scheduleHour = hourStr.toIntOrNull()?.coerceIn(0, 23) ?: base.scheduleHour,
        scheduleMinute = minStr.toIntOrNull()?.coerceIn(0, 59) ?: base.scheduleMinute,
        unlockPin = pinStr.filter(Char::isDigit).take(12),
        wechatTargetChat = chatStr.trim().ifEmpty { "文件传输助手" },
        protocolEnergyDelaySec = delaySecStr.toIntOrNull()?.coerceIn(0, 30) ?: base.protocolEnergyDelaySec,
        barkKey = barkKey.trim(),
        barkGroup = barkGroup.trim().ifEmpty { "lynkco" },
        feishuWebhook = feishuUrl.trim(),
        dingtalkWebhook = dingUrl.trim(),
        wecomWebhook = wecomUrl.trim()
    )

    fun applyProtocolOnboardingTo(base: AppConfig): AppConfig = base.copy(
        scheduleHour = hourStr.toIntOrNull()?.coerceIn(0, 23) ?: base.scheduleHour,
        scheduleMinute = minStr.toIntOrNull()?.coerceIn(0, 59) ?: base.scheduleMinute,
        barkKey = barkKey.trim()
    )

    fun applyShizukuOnboardingTo(base: AppConfig): AppConfig = base.copy(
        scheduleHour = hourStr.toIntOrNull()?.coerceIn(0, 23) ?: base.scheduleHour,
        scheduleMinute = minStr.toIntOrNull()?.coerceIn(0, 59) ?: base.scheduleMinute,
        unlockPin = pinStr.filter(Char::isDigit).take(12),
        pinCircuitBreakerTripped = false,
        wechatTargetChat = chatStr.trim().ifEmpty { "文件传输助手" },
        barkKey = barkKey.trim()
    )

    companion object {
        fun fromConfig(cfg: AppConfig): SettingsFormDraft = SettingsFormDraft(
            hourStr = cfg.scheduleHour.toString().padStart(2, '0'),
            minStr = cfg.scheduleMinute.toString().padStart(2, '0'),
            pinStr = cfg.unlockPin,
            chatStr = cfg.wechatTargetChat,
            delaySecStr = cfg.protocolEnergyDelaySec.toString(),
            barkKey = cfg.barkKey,
            barkGroup = cfg.barkGroup,
            feishuUrl = cfg.feishuWebhook,
            dingUrl = cfg.dingtalkWebhook,
            wecomUrl = cfg.wecomWebhook
        )
    }
}
