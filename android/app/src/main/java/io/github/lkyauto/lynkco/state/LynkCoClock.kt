package io.github.lkyauto.lynkco.state

import java.time.Clock
import java.time.LocalDate
import java.time.ZoneId

object LynkCoClock {
    val CHINA_ZONE: ZoneId = ZoneId.of("Asia/Shanghai")

    fun today(clock: Clock = Clock.system(CHINA_ZONE)): LocalDate {
        return LocalDate.now(clock.withZone(CHINA_ZONE))
    }
}
