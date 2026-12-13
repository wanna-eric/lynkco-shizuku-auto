# Keep Shizuku UserService entry point & AIDL Binder stubs
-keep class io.github.lkyauto.lynkco.shizuku.ShellUserService { *; }
-keep class io.github.lkyauto.lynkco.shizuku.IShellUserService { *; }
-keep class io.github.lkyauto.lynkco.shizuku.IShellUserService$** { *; }
-keep class rikka.shizuku.** { *; }

# Keep AccessibilityService & Receivers referenced from Manifest
-keep class io.github.lkyauto.lynkco.a11y.LynkCoAccessibilityService { *; }
-keep class io.github.lkyauto.lynkco.scheduler.** { *; }
-keep class io.github.lkyauto.lynkco.calibration.CalibrationActionReceiver { *; }

# Kotlinx Serialization
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.lkyauto.lynkco.**$$serializer { *; }
-keepclassmembers class io.github.lkyauto.lynkco.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.lkyauto.lynkco.** {
    kotlinx.serialization.KSerializer serializer(...);
}
