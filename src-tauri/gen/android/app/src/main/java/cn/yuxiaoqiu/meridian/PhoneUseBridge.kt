package cn.yuxiaoqiu.meridian

import android.Manifest
import android.app.role.RoleManager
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
import cn.yuxiaoqiu.meridian.phone.PrivilegedPhoneDriver
import cn.yuxiaoqiu.meridian.phone.RootShellChannel
import cn.yuxiaoqiu.meridian.phone.ScreenCaptureManager
import cn.yuxiaoqiu.meridian.phone.ShizukuManager
import cn.yuxiaoqiu.meridian.phone.TouchFeedbackOverlay
import org.json.JSONArray
import org.json.JSONObject

/**
 * Static JNI bridge called from `src-tauri/src/phone_bridge.rs`.
 * Routes Phone Use operations to the user-selected backend (`accessibility`,
 * `shizuku`, or `root`) without silent fallback, and reports live OS / manager
 * permission states as a single source of truth.
 */
object PhoneUseBridge {
  @JvmStatic
  fun getStatusJson(context: Context): String {
    val backend = PrivilegedPhoneDriver.getSelectedBackend(context)
    if (backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY) {
      return PrivilegedPhoneDriver.getStatusJson(context, backend)
    }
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
   * Single-source-of-truth snapshot of live OS / Shizuku / Root permission
   * grants consumed by Settings -> Permissions.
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

    val shizukuInstalled = ShizukuManager.isInstalled(context)
    val shizukuRunning = ShizukuManager.isRunning()
    val shizukuGranted = ShizukuManager.isGranted()
    val shizukuUid = ShizukuManager.getUid()
    val rootGranted = RootShellChannel.ensureProbedIfOptedIn(context)
    val defaultAssistantGranted = isDefaultAssistant(context)

    return JSONObject().apply {
      put("accessibility_enabled", MeridianA11yService.instance != null)
      put("media_projection_active", ScreenCaptureManager.isActive())
      put("notifications_granted", LiveUpdateManager.canPostNotifications(context))
      put("promoted_notifications_granted", LiveUpdateManager.canPostPromotedNotifications(context))
      put("manage_storage_granted", manageStorage)
      put("microphone_granted", micGranted)
      put("camera_granted", cameraGranted)
      put("api_level", Build.VERSION.SDK_INT)
      put("shizuku_installed", shizukuInstalled)
      put("shizuku_running", shizukuRunning)
      put("shizuku_granted", shizukuGranted)
      put("shizuku_uid", shizukuUid ?: JSONObject.NULL)
      put("root_granted", rootGranted ?: JSONObject.NULL)
      put("phone_use_backend", PrivilegedPhoneDriver.getSelectedBackend(context))
      put("virtual_display_enabled", PrivilegedPhoneDriver.isVirtualDisplayEnabled(context))
      put("default_assistant_granted", defaultAssistantGranted)
    }.toString()
  }

  private fun isDefaultAssistant(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      try {
        val roleManager = context.getSystemService(RoleManager::class.java)
        if (roleManager != null && roleManager.isRoleAvailable(RoleManager.ROLE_ASSISTANT)) {
          return roleManager.isRoleHeld(RoleManager.ROLE_ASSISTANT)
        }
      } catch (_: Throwable) {
      }
    }
    return try {
      val assistant = Settings.Secure.getString(context.contentResolver, "assistant").orEmpty()
      assistant.startsWith("${context.packageName}/")
    } catch (_: Throwable) {
      false
    }
  }

  @JvmStatic
  fun openPermissionSettings(context: Context, target: String) {
    if (target == "shizuku_app") {
      val launch = context.packageManager.getLaunchIntentForPackage(ShizukuManager.SHIZUKU_PACKAGE)
        ?: throw IllegalStateException("Shizuku app is not installed on this device.")
      launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(launch)
      return
    }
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
      "default_assistant" -> Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)
      else -> throw IllegalArgumentException("Unsupported permission settings target `$target`")
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      context.startActivity(intent)
    } catch (_: Throwable) {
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
  fun requestShizukuAuthorization(): Boolean {
    return ShizukuManager.requestPermissionBlocking(MainActivity.instance?.applicationContext)
  }

  @JvmStatic
  fun testRootAccess(): Boolean {
    return RootShellChannel.probeAndRequestRoot(MainActivity.instance?.applicationContext)
  }

  @JvmStatic
  fun setPhoneUseConfigJson(context: Context, backend: String, virtualDisplayEnabled: Boolean): String {
    PrivilegedPhoneDriver.setConfig(context, backend, virtualDisplayEnabled)
    return getPermissionsJson(context)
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
    val backend = PrivilegedPhoneDriver.getSelectedBackend(context)
    if (backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY) {
      return PrivilegedPhoneDriver.captureScreenJson(context, backend, maxWidth)
    }
    return requireService().captureScreenBlocking(maxWidth).toString()
  }

  @JvmStatic
  fun inspectUiTreeJson(context: Context, maxNodes: Int, clickableOnly: Boolean): String {
    val backend = PrivilegedPhoneDriver.getSelectedBackend(context)
    if (backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY) {
      return PrivilegedPhoneDriver.inspectUiTreeJson(context, backend, maxNodes, clickableOnly)
    }
    return requireService().dumpUiTree(maxNodes, clickableOnly).toString()
  }

  @JvmStatic
  fun launchApp(context: Context, packageName: String) {
    val backend = PrivilegedPhoneDriver.getSelectedBackend(context)
    if (backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY) {
      PrivilegedPhoneDriver.launchApp(context, backend, packageName)
      return
    }
    val launchIntent = context.packageManager.getLaunchIntentForPackage(packageName)
      ?: throw IllegalArgumentException("No launchable activity found for package `$packageName`.")
    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
    (MeridianA11yService.instance ?: context).startActivity(launchIntent)
  }

  @JvmStatic
  fun tap(context: Context, x: Int, y: Int, longPressMs: Long) {
    val backend = PrivilegedPhoneDriver.getSelectedBackend(context)
    val isHiddenVirtual = backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY &&
      PrivilegedPhoneDriver.isVirtualDisplayEnabled(context)
    if (!isHiddenVirtual) {
      TouchFeedbackOverlay.showTap(context, x, y, longPressMs)
    }
    if (backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY) {
      PrivilegedPhoneDriver.tap(context, backend, x, y, longPressMs)
      return
    }
    requireService().dispatchTapBlocking(x, y, longPressMs)
  }

  @JvmStatic
  fun swipe(context: Context, x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long) {
    val backend = PrivilegedPhoneDriver.getSelectedBackend(context)
    val isHiddenVirtual = backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY &&
      PrivilegedPhoneDriver.isVirtualDisplayEnabled(context)
    if (!isHiddenVirtual) {
      TouchFeedbackOverlay.showSwipe(context, x1, y1, x2, y2, durationMs)
    }
    if (backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY) {
      PrivilegedPhoneDriver.swipe(context, backend, x1, y1, x2, y2, durationMs)
      return
    }
    requireService().dispatchSwipeBlocking(x1, y1, x2, y2, durationMs)
  }

  @JvmStatic
  fun typeText(context: Context, text: String, submit: Boolean) {
    val backend = PrivilegedPhoneDriver.getSelectedBackend(context)
    if (backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY) {
      PrivilegedPhoneDriver.typeText(context, backend, text, submit)
      return
    }
    requireService().typeTextIntoFocused(text, submit)
  }

  @JvmStatic
  fun pressKey(context: Context, key: String) {
    val backend = PrivilegedPhoneDriver.getSelectedBackend(context)
    if (backend != PrivilegedPhoneDriver.BACKEND_ACCESSIBILITY) {
      PrivilegedPhoneDriver.pressKey(context, backend, key)
      return
    }
    requireService().pressGlobalKey(key)
  }

  private fun requireService(): MeridianA11yService =
    MeridianA11yService.instance
      ?: throw IllegalStateException(
        "Meridian Accessibility Service is not enabled. Please enable it in Android Accessibility Settings."
      )
}
