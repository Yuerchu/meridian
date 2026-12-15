package cn.yuxiaoqiu.meridian

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import cn.yuxiaoqiu.meridian.phone.MeridianA11yService
import org.json.JSONArray
import org.json.JSONObject

/**
 * Static JNI bridge called from `src-tauri/src/phone_bridge.rs`.
 * Errors are surfaced to Rust by throwing Java exceptions (converted into
 * `Result::Err` by the JNI wrapper).
 */
object PhoneUseBridge {
  @JvmStatic
  fun getStatusJson(context: Context): String {
    val svc = MeridianA11yService.instance
    val (w, h) = MeridianA11yService.screenSize(context)
    return JSONObject().apply {
      put("accessibility_ready", svc != null)
      put("screen_interactive", MeridianA11yService.isScreenInteractive(context))
      put("device_locked", MeridianA11yService.isDeviceLocked(context))
      put("foreground_package", svc?.currentForegroundPackage().orEmpty())
      put("screen_width", w)
      put("screen_height", h)
      put("self_package", context.packageName)
    }.toString()
  }

  @JvmStatic
  fun listAppsJson(context: Context, filter: String): String {
    val pm = context.packageManager
    val queryIntent = Intent(Intent.ACTION_MAIN).apply {
      addCategory(Intent.CATEGORY_LAUNCHER)
    }
    val activities = if (Build.VERSION.SDK_INT >= 33) {
      pm.queryIntentActivities(queryIntent, PackageManager.ResolveInfoFlags.of(0))
    } else {
      @Suppress("DEPRECATION")
      pm.queryIntentActivities(queryIntent, 0)
    }
    val q = filter.trim().lowercase()
    val seen = HashSet<String>()
    val out = JSONArray()
    for (ri in activities) {
      val pkg = ri.activityInfo?.packageName ?: continue
      if (!seen.add(pkg)) continue
      val label = ri.loadLabel(pm)?.toString()?.trim().orEmpty()
      if (q.isNotEmpty() && !label.lowercase().contains(q) && !pkg.lowercase().contains(q)) {
        continue
      }
      out.put(JSONObject().apply {
        put("package_name", pkg)
        put("label", label)
      })
    }
    return out.toString()
  }

  @JvmStatic
  fun captureScreenJson(context: Context, maxWidth: Int): String {
    val svc = requireService()
    return svc.captureScreenBlocking(maxWidth).toString()
  }

  @JvmStatic
  fun inspectUiTreeJson(context: Context, maxNodes: Int, clickableOnly: Boolean): String {
    val svc = requireService()
    return svc.dumpUiTree(maxNodes, clickableOnly).toString()
  }

  @JvmStatic
  fun launchApp(context: Context, packageName: String) {
    val launchIntent = context.packageManager.getLaunchIntentForPackage(packageName)
      ?: throw IllegalArgumentException("No launchable activity found for package `$packageName`.")
    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
    // Prefer the active AccessibilityService context so Android 14+ BAL exemptions apply
    // when Meridian is in the background.
    (MeridianA11yService.instance ?: context).startActivity(launchIntent)
  }

  @JvmStatic
  fun tap(context: Context, x: Int, y: Int, longPressMs: Long) {
    requireService().dispatchTapBlocking(x, y, longPressMs)
  }

  @JvmStatic
  fun swipe(context: Context, x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long) {
    requireService().dispatchSwipeBlocking(x1, y1, x2, y2, durationMs)
  }

  @JvmStatic
  fun typeText(context: Context, text: String, submit: Boolean) {
    requireService().typeTextIntoFocused(text, submit)
  }

  @JvmStatic
  fun pressKey(context: Context, key: String) {
    requireService().pressGlobalKey(key)
  }

  @JvmStatic
  fun openAccessibilitySettings(context: Context) {
    val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(intent)
  }

  private fun requireService(): MeridianA11yService =
    MeridianA11yService.instance
      ?: throw IllegalStateException(
        "Meridian Accessibility Service is not enabled. Please enable it in Android Accessibility Settings."
      )
}
