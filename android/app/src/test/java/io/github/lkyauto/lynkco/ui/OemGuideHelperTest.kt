package io.github.lkyauto.lynkco.ui

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OemGuideHelperTest {

    @Test
    fun guideForManufacturerCoversMajorAndroidBrands() {
        val xiaomi = OemGuideHelper.guideForManufacturer("Xiaomi")
        assertTrue(xiaomi.brandTitle.contains("小米"))
        assertTrue(xiaomi.shizukuTips.contains("安全设置"))

        val redmi = OemGuideHelper.guideForManufacturer("Redmi")
        assertTrue(redmi.brandTitle.contains("小米"))

        val oppo = OemGuideHelper.guideForManufacturer("OnePlus")
        assertTrue(oppo.brandTitle.contains("OPPO") || oppo.brandTitle.contains("一加"))
        assertTrue(oppo.shizukuTips.contains("权限监控"))

        val vivo = OemGuideHelper.guideForManufacturer("vivo")
        assertTrue(vivo.brandTitle.contains("vivo"))

        val huawei = OemGuideHelper.guideForManufacturer("HUAWEI")
        assertTrue(huawei.brandTitle.contains("华为"))
        assertTrue(huawei.keepAliveSteps.any { it.contains("手动管理") })

        val samsung = OemGuideHelper.guideForManufacturer("samsung")
        assertTrue(samsung.brandTitle.contains("三星"))

        val pixel = OemGuideHelper.guideForManufacturer("Google")
        assertTrue(pixel.brandTitle.contains("Pixel") || pixel.brandTitle.contains("原生"))

        val other = OemGuideHelper.guideForManufacturer("SomeUnknownBrand")
        assertTrue(other.keepAliveSteps.isNotEmpty())
    }

    @Test
    fun isMainProcessSkipsShizukuRemoteServiceProcess() {
        val pkg = "io.github.lkyauto.lynkco"
        assertTrue(OemGuideHelper.isMainProcess(pkg, pkg))
        assertTrue(OemGuideHelper.isMainProcess(pkg, null))
        assertFalse(OemGuideHelper.isMainProcess(pkg, "$pkg:shell_service"))
        assertFalse(OemGuideHelper.isMainProcess(pkg, "$pkg:shizuku"))
    }
}
