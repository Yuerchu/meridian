# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# JNI bridges are only called via ClassLoader.loadClass + CallStaticXxxMethod;
# R8 sees no Java-side references and would strip/obfuscate them.
-keep class cn.yuxiaoqiu.meridian.FileBridge {
  public static <methods>;
}
-keep class cn.yuxiaoqiu.meridian.LiveUpdateBridge {
  public static <methods>;
}
-keep class cn.yuxiaoqiu.meridian.PhoneUseBridge {
  public static <methods>;
}
-keep class cn.yuxiaoqiu.meridian.BiometricVaultBridge {
  public static <methods>;
}
-keep class cn.yuxiaoqiu.meridian.voice.VoiceAssistBridge {
  public static <methods>;
}
-keep class cn.yuxiaoqiu.meridian.MeridianApplication { *; }
-keep class cn.yuxiaoqiu.meridian.assist.** { *; }

# Shizuku UserService & Root app_process daemon entry points under R8.
-keep class cn.yuxiaoqiu.meridian.phone.ShizukuShellService { *; }
-keep class cn.yuxiaoqiu.meridian.phone.RootDaemonMain { *; }
-keep interface cn.yuxiaoqiu.meridian.phone.IPhoneShellService { *; }
-keep class cn.yuxiaoqiu.meridian.phone.IPhoneShellService$* { *; }
