package cn.yuxiaoqiu.meridian

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import androidx.core.content.ContextCompat
import cn.yuxiaoqiu.meridian.live.LiveUpdateManager
import cn.yuxiaoqiu.meridian.phone.MeridianA11yService
import cn.yuxiaoqiu.meridian.phone.ScreenCaptureManager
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

  /**
   * Single-source-of-truth snapshot of live OS/session permission grants
   * consumed by Settings -> Permissions.
   */
  @JvmStatic
  fun getPermissionsJson(context: Context): String {
    val manageStorage = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      Environment.isExternalStorageManager()
    } else {
      ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
        PackageManager.PERMISSION_GRANTED
    }
    val micGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED
    val cameraGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
      PackageManager.PERMISSION_GRANTED

    return JSONObject().apply {
      put("accessibility_enabled", MeridianA11yService.instance != null)
      put("media_projection_active", ScreenCaptureManager.isActive())
      put("notifications_granted", LiveUpdateManager.canPostNotifications(context))
      put("promoted_notifications_granted", LiveUpdateManager.canPostPromotedNotifications(context))
      put("manage_storage_granted", manageStorage)
      put("microphone_granted", micGranted)
      put("camera_granted", cameraGranted)
      put("api_level", Build.VERSION.SDK_INT)
    }.toString()
  }

  @JvmStatic
  fun openPermissionSettings(context: Context, target: String) {
    val intent = when (target) {
      "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
      "notifications" -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      }
      "promoted_notifications" -> {
        if (Build.VERSION.SDK_INT >= 36) {
          Intent("android.settings.MANAGE_APP_PROMOTED_NOTIFICATIONS").apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            data = Uri.parse("package:${context.packageName}")
          }
        } else {
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          }
        }
      }
      "manage_storage" -> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
            data = Uri.parse("package:${context.packageName}")
          }
        } else {
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:${context.packageName}")
          }
        }
      }
      "app_details" -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${context.packageName}")
      }
      else -> throw IllegalArgumentException("Unsupported permission settings target `$target`")
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      context.startActivity(intent)
    } catch (_: Throwable) {
      // OEM ROMs occasionally lack a dedicated promoted-notifications or
      // per-app storage activity; fall back to app details rather than crashing.
      val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${context.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(fallback)
    }
  }

  @JvmStatic
  fun requestMediaProjection(reqId: Int) {
    val activity = MainActivity.instance
      ?: throw IllegalStateException("MainActivity is not active; open Meridian to grant screen projection.")
    activity.launchMediaProjection(reqId)
  }

  @JvmStatic
  fun stopMediaProjection(context: Context) {
    ScreenCaptureManager.stop(context)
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

  private fun requireService(): MeridianA11yService =
    MeridianA11yService.instance
      ?: throw IllegalStateException(
        "Meridian Accessibility Service is not enabled. Please enable it in Android Accessibility Settings."
      )
}
