package cn.yuxiaoqiu.meridian.phone

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Xml
import org.json.JSONArray
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import java.io.StringReader
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Zero-Accessibility Phone Use driver backed by either Shizuku (ADB/Root
 * UserService, with optional hidden [android.hardware.display.VirtualDisplay])
 * or direct Root (`su`).
 *
 * Fail-closed contract: if the selected privileged backend is disconnected or
 * revoked, every method throws an explicit error and NEVER silently falls back
 * to foreground Accessibility.
 */
object PrivilegedPhoneDriver {
  private const val PREFS_NAME = "meridian_phone_use"
  private const val KEY_BACKEND = "backend"
  private const val KEY_VIRTUAL_DISPLAY = "virtual_display_enabled"

  const val BACKEND_ACCESSIBILITY = "accessibility"
  const val BACKEND_SHIZUKU = "shizuku"
  const val BACKEND_ROOT = "root"

  private val mainHandler = Handler(Looper.getMainLooper())
  private val boundsRegex = Regex("""\[(-?\d+),(-?\d+)]\[(-?\d+),(-?\d+)]""")
  private val focusPkgRegex = Regex("""(?:mCurrentFocus|mFocusedApp|topResumedActivity)=[^\n]*?([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)/""")

  @Volatile
  private var lastVirtualPackage: String = ""

  fun getSelectedBackend(context: Context): String {
    val raw = context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(KEY_BACKEND, BACKEND_ACCESSIBILITY)
    return when (raw) {
      BACKEND_SHIZUKU, BACKEND_ROOT -> raw
      else -> BACKEND_ACCESSIBILITY
    }
  }

  fun isVirtualDisplayEnabled(context: Context): Boolean {
    return context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getBoolean(KEY_VIRTUAL_DISPLAY, false)
  }

  fun setConfig(context: Context, backend: String, virtualDisplayEnabled: Boolean) {
    when (backend) {
      BACKEND_ACCESSIBILITY -> {
        if (virtualDisplayEnabled) {
          throw IllegalArgumentException("Hidden VirtualDisplay requires the Shizuku backend.")
        }
      }
      BACKEND_SHIZUKU -> {
        if (!ShizukuManager.isGranted()) {
          throw IllegalStateException("Grant Shizuku authorization before selecting the Shizuku backend.")
        }
      }
      BACKEND_ROOT -> {
        if (RootShellChannel.lastKnownGrant() != true) {
          throw IllegalStateException("Authorize Root (`su`) before selecting the Root backend.")
        }
        if (virtualDisplayEnabled) {
          throw IllegalArgumentException("Hidden VirtualDisplay is currently supported under the Shizuku backend.")
        }
      }
      else -> throw IllegalArgumentException("Unsupported phone_use_backend `$backend`.")
    }

    if (backend != BACKEND_SHIZUKU || !virtualDisplayEnabled) {
      ShizukuManager.releaseVirtualDisplayIfBound()
      lastVirtualPackage = ""
    }

    context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_BACKEND, backend)
      .putBoolean(KEY_VIRTUAL_DISPLAY, backend == BACKEND_SHIZUKU && virtualDisplayEnabled)
      .apply()
  }

  fun getStatusJson(context: Context, backend: String): String {
    val (w, h) = MeridianA11yService.screenSize(context)
    val useVirtual = backend == BACKEND_SHIZUKU && isVirtualDisplayEnabled(context)
    val ready = when (backend) {
      BACKEND_SHIZUKU -> ShizukuManager.isGranted()
      BACKEND_ROOT -> RootShellChannel.lastKnownGrant() == true
      else -> false
    }
    val fgPkg = if (ready) {
      if (useVirtual) {
        queryVirtualDisplayForeground(context, w, h)
      } else {
        queryPrimaryForeground(backend)
      }
    } else {
      ""
    }
    return JSONObject().apply {
      // `accessibility_ready` represents "active PhoneDriver ready" in meridian-core.
      put("accessibility_ready", ready)
      put("screen_interactive", if (useVirtual) true else MeridianA11yService.isScreenInteractive(context))
      put("device_locked", if (useVirtual) false else MeridianA11yService.isDeviceLocked(context))
      put("foreground_package", fgPkg)
      put("screen_width", w)
      put("screen_height", h)
      put("self_package", context.packageName)
    }.toString()
  }

  fun captureScreenJson(context: Context, backend: String, maxWidth: Int): String {
    val (w, h) = MeridianA11yService.screenSize(context)
    val displayId = resolveDisplayId(context, backend, w, h)
    val fgPkg = if (displayId > 0) {
      queryVirtualDisplayForeground(context, w, h)
    } else {
      queryPrimaryForeground(backend)
    }
    val pngBytes = when (backend) {
      BACKEND_SHIZUKU -> ShizukuManager.requireService().captureDisplayPng(displayId)
      BACKEND_ROOT -> RootShellChannel.execBytes(
        if (displayId > 0) "screencap -d $displayId -p" else "screencap -p"
      )
      else -> throw IllegalStateException("Unsupported privileged backend `$backend`.")
    }
    val decoded = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size)
      ?: throw IllegalStateException("Failed to decode PNG from privileged screencap.")
    return ScreenCaptureManager.encodeBitmapToJson(decoded, maxWidth, fgPkg).toString()
  }

  fun inspectUiTreeJson(context: Context, backend: String, maxNodes: Int, clickableOnly: Boolean): String {
    val (w, h) = MeridianA11yService.screenSize(context)
    val displayId = resolveDisplayId(context, backend, w, h)
    val dumpPath = "/data/local/tmp/meridian_ui_${displayId}.xml"
    // Android 12+ supports `uiautomator dump --display-id`; fall back cleanly on older ROMs.
    val dumpCmd = if (displayId > 0) {
      "(uiautomator dump --display-id $displayId $dumpPath 2>/dev/null || uiautomator dump $dumpPath) && cat $dumpPath && rm -f $dumpPath"
    } else {
      "uiautomator dump $dumpPath >/dev/null && cat $dumpPath && rm -f $dumpPath"
    }
    val out = execShell(backend, dumpCmd)
    val xmlStart = out.indexOf("<?xml")
    val xml = if (xmlStart >= 0) out.substring(xmlStart) else out
    if (!xml.contains("<hierarchy")) {
      return JSONArray().toString()
    }
    return parseUiAutomatorXml(xml, maxNodes, clickableOnly).toString()
  }

  fun launchApp(context: Context, backend: String, packageName: String) {
    val launchIntent = context.packageManager.getLaunchIntentForPackage(packageName)
      ?: throw IllegalArgumentException("No launchable activity found for package `$packageName`.")
    val component = launchIntent.component
      ?: throw IllegalArgumentException("Could not resolve launcher component for `$packageName`.")
    val (w, h) = MeridianA11yService.screenSize(context)
    val displayId = resolveDisplayId(context, backend, w, h)
    val componentArg = shellQuote("${component.packageName}/${component.className}")
    val cmd = if (displayId > 0) {
      "am start --display $displayId -n $componentArg"
    } else {
      "am start -n $componentArg"
    }
    execShell(backend, cmd)
    if (displayId > 0) {
      lastVirtualPackage = packageName
    }
  }

  fun tap(context: Context, backend: String, x: Int, y: Int, longPressMs: Long) {
    val (w, h) = MeridianA11yService.screenSize(context)
    val displayId = resolveDisplayId(context, backend, w, h)
    val dFlag = if (displayId > 0) "-d $displayId " else ""
    val cmd = if (longPressMs > 0L) {
      val dur = longPressMs.coerceIn(300L, 3000L)
      "input ${dFlag}swipe $x $y $x $y $dur"
    } else {
      "input ${dFlag}tap $x $y"
    }
    execShell(backend, cmd)
  }

  fun swipe(context: Context, backend: String, x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long) {
    val (w, h) = MeridianA11yService.screenSize(context)
    val displayId = resolveDisplayId(context, backend, w, h)
    val dFlag = if (displayId > 0) "-d $displayId " else ""
    val dur = durationMs.coerceIn(80L, 2000L)
    execShell(backend, "input ${dFlag}swipe $x1 $y1 $x2 $y2 $dur")
  }

  fun typeText(context: Context, backend: String, text: String, submit: Boolean) {
    val (w, h) = MeridianA11yService.screenSize(context)
    val displayId = resolveDisplayId(context, backend, w, h)
    val dFlag = if (displayId > 0) "-d $displayId " else ""
    val isPureAsciiSimple = text.isNotEmpty() && text.all { ch ->
      ch.code in 0x20..0x7E && ch != '\'' && ch != '"' && ch != '\\' && ch != '$' && ch != '`'
    }
    if (isPureAsciiSimple) {
      val escaped = text.replace(" ", "%s")
      execShell(backend, "input ${dFlag}text ${shellQuote(escaped)}")
    } else {
      // Unicode / CJK: write clipboard on main looper and dispatch KEYCODE_PASTE (279).
      setClipboardBlocking(context, text)
      execShell(backend, "input ${dFlag}keyevent 279")
    }
    if (submit) {
      execShell(backend, "input ${dFlag}keyevent 66")
    }
  }

  fun pressKey(context: Context, backend: String, key: String) {
    val (w, h) = MeridianA11yService.screenSize(context)
    val displayId = resolveDisplayId(context, backend, w, h)
    val dFlag = if (displayId > 0) "-d $displayId " else ""
    val cmd = when (key) {
      "back" -> "input ${dFlag}keyevent 4"
      "home" -> "input ${dFlag}keyevent 3"
      "recents" -> "input ${dFlag}keyevent 187"
      "notifications" -> "cmd statusbar expand-notifications"
      "enter" -> "input ${dFlag}keyevent 66"
      else -> throw IllegalArgumentException("Unsupported phone key `$key`.")
    }
    execShell(backend, cmd)
  }

  private fun resolveDisplayId(context: Context, backend: String, width: Int, height: Int): Int {
    if (backend != BACKEND_SHIZUKU || !isVirtualDisplayEnabled(context)) {
      return 0
    }
    val dpi = context.resources.displayMetrics.densityDpi.coerceAtLeast(160)
    return ShizukuManager.requireService().ensureVirtualDisplay(width, height, dpi)
  }

  private fun queryPrimaryForeground(backend: String): String {
    return try {
      val out = execShell(backend, "dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' | head -n 3")
      focusPkgRegex.find(out)?.groupValues?.getOrNull(1).orEmpty().ifEmpty {
        val win = execShell(backend, "dumpsys window windows | grep -E 'mCurrentFocus|mFocusedApp' | head -n 3")
        focusPkgRegex.find(win)?.groupValues?.getOrNull(1).orEmpty()
      }
    } catch (_: Throwable) {
      ""
    }
  }

  private fun queryVirtualDisplayForeground(context: Context, w: Int, h: Int): String {
    return try {
      val displayId = resolveDisplayId(context, BACKEND_SHIZUKU, w, h)
      val out = execShell(
        BACKEND_SHIZUKU,
        "dumpsys activity activities | grep -A 6 'Display #$displayId' | grep -E 'topResumedActivity|mResumedActivity' | head -n 2"
      )
      val detected = focusPkgRegex.find(out)?.groupValues?.getOrNull(1).orEmpty()
      if (detected.isNotEmpty()) {
        lastVirtualPackage = detected
        detected
      } else {
        lastVirtualPackage
      }
    } catch (_: Throwable) {
      lastVirtualPackage
    }
  }

  private fun execShell(backend: String, command: String): String {
    return when (backend) {
      BACKEND_SHIZUKU -> {
        val raw = ShizukuManager.requireService().execShell(command)
        val obj = JSONObject(raw)
        val code = obj.optInt("exit_code", -1)
        val stdout = obj.optString("stdout", "")
        val stderr = obj.optString("stderr", "")
        if (code != 0) {
          throw IllegalStateException("Shizuku shell command failed (exit=$code): ${stderr.ifBlank { stdout }}")
        }
        stdout
      }
      BACKEND_ROOT -> {
        val res = RootShellChannel.exec(command)
        if (res.exitCode != 0) {
          throw IllegalStateException("Root shell command failed (exit=${res.exitCode}): ${res.stderr.ifBlank { res.stdout }}")
        }
        res.stdout
      }
      else -> throw IllegalStateException("Unsupported privileged backend `$backend`.")
    }
  }

  private fun setClipboardBlocking(context: Context, text: String) {
    val latch = CountDownLatch(1)
    mainHandler.post {
      try {
        val cm = context.applicationContext.getSystemService(ClipboardManager::class.java)
        cm?.setPrimaryClip(ClipData.newPlainText("meridian_input", text))
      } catch (_: Throwable) {
      } finally {
        latch.countDown()
      }
    }
    latch.await(2, TimeUnit.SECONDS)
  }

  private fun shellQuote(s: String): String = "'" + s.replace("'", "'\\''") + "'"

  /**
   * Parse `uiautomator dump` XML into the same deterministic `PhoneUiNode` JSON
   * array as [MeridianA11yService.dumpUiTree] (element IDs invariant across
   * `clickable_only`).
   */
  private fun parseUiAutomatorXml(xml: String, maxNodes: Int, clickableOnly: Boolean): JSONArray {
    val out = JSONArray()
    val parser = Xml.newPullParser()
    parser.setInput(StringReader(xml))
    var nextId = 0
    var event = parser.eventType
    while (event != XmlPullParser.END_DOCUMENT && out.length() < maxNodes) {
      if (event == XmlPullParser.START_TAG && parser.name == "node") {
        val bounds = parser.getAttributeValue(null, "bounds").orEmpty()
        val match = boundsRegex.find(bounds)
        if (match != null) {
          val left = match.groupValues[1].toIntOrNull() ?: 0
          val top = match.groupValues[2].toIntOrNull() ?: 0
          val right = match.groupValues[3].toIntOrNull() ?: 0
          val bottom = match.groupValues[4].toIntOrNull() ?: 0
          val width = right - left
          val height = bottom - top

          val text = parser.getAttributeValue(null, "text")?.trim().orEmpty()
          val desc = parser.getAttributeValue(null, "content-desc")?.trim().orEmpty()
          val resId = parser.getAttributeValue(null, "resource-id")?.substringAfterLast('/')?.trim().orEmpty()
          val cls = parser.getAttributeValue(null, "class")?.substringAfterLast('.')?.trim().orEmpty()
          val clickable = parser.getAttributeValue(null, "clickable") == "true"
          val scrollable = parser.getAttributeValue(null, "scrollable") == "true"
          val editable = cls.contains("EditText", ignoreCase = true) ||
            parser.getAttributeValue(null, "editable") == "true"
          val interactive = clickable || scrollable || editable

          val baseQualifies = width > 0 && height > 0 &&
            (interactive || text.isNotEmpty() || desc.isNotEmpty() || resId.isNotEmpty())
          if (baseQualifies) {
            val assignedId = nextId
            nextId += 1
            if (!clickableOnly || interactive) {
              out.put(JSONObject().apply {
                put("id", assignedId)
                put("class_name", cls.take(60))
                put("text", text.take(120))
                put("content_desc", desc.take(120))
                put("resource_id", resId.take(80))
                put("x", left)
                put("y", top)
                put("width", width)
                put("height", height)
                put("clickable", clickable)
                put("scrollable", scrollable)
                put("editable", editable)
                put("checked", parser.getAttributeValue(null, "checked") == "true")
                put("focused", parser.getAttributeValue(null, "focused") == "true")
              })
            }
          }
        }
      }
      event = parser.next()
    }
    return out
  }
}
