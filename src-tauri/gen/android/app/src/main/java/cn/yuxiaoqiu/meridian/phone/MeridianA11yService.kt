package cn.yuxiaoqiu.meridian.phone

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.view.Display
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * On-device Android AccessibilityService powering Meridian Phone Use (Route B).
 *
 * Kept intentionally thin: exposes structured UI hierarchy, raw PNG screenshots,
 * gesture dispatch, text entry (ACTION_SET_TEXT with clipboard ACTION_PASTE
 * fallback), and global navigation actions to Rust via [cn.yuxiaoqiu.meridian.PhoneUseBridge].
 * Set-of-Marks drawing, foreground assertions, and approval gating stay in
 * `meridian-core`.
 */
class MeridianA11yService : AccessibilityService() {
  @Volatile
  var lastForegroundPackage: String = ""
    private set

  override fun onServiceConnected() {
    super.onServiceConnected()
    instance = this
    rootInActiveWindow?.packageName?.toString()?.let {
      if (it.isNotEmpty()) lastForegroundPackage = it
    }
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event == null) return
    if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
      val pkg = event.packageName?.toString()
      if (!pkg.isNullOrBlank()) {
        lastForegroundPackage = pkg
      }
    }
  }

  override fun onInterrupt() = Unit

  override fun onUnbind(intent: android.content.Intent?): Boolean {
    if (instance === this) instance = null
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    super.onDestroy()
  }

  fun currentForegroundPackage(): String {
    val active = try {
      rootInActiveWindow?.packageName?.toString()
    } catch (_: Exception) {
      null
    }
    if (!active.isNullOrBlank()) {
      lastForegroundPackage = active
      return active
    }
    return lastForegroundPackage
  }

  fun dumpUiTree(maxNodes: Int, clickableOnly: Boolean): JSONArray {
    val out = JSONArray()
    val root = rootInActiveWindow ?: return out
    val rect = Rect()
    var nextId = 0

    fun walk(node: AccessibilityNodeInfo, depth: Int) {
      if (out.length() >= maxNodes || depth > 28) return
      if (!node.isVisibleToUser) return

      node.getBoundsInScreen(rect)
      val width = rect.width()
      val height = rect.height()
      val text = node.text?.toString()?.trim().orEmpty()
      val desc = node.contentDescription?.toString()?.trim().orEmpty()
      val resId = node.viewIdResourceName?.substringAfterLast('/')?.trim().orEmpty()
      val cls = node.className?.toString()?.substringAfterLast('.')?.trim().orEmpty()
      val clickable = node.isClickable
      val scrollable = node.isScrollable
      val editable = node.isEditable
      val interactive = clickable || scrollable || editable

      val baseQualifies = width > 0 && height > 0 &&
        (interactive || text.isNotEmpty() || desc.isNotEmpty() || resId.isNotEmpty())

      if (baseQualifies) {
        // Assign IDs over the full base-qualifying tree so an element's ID stays
        // identical between clickable_only=true (phone_capture) and clickable_only=false
        // (phone_inspect_ui / phone_tap resolution).
        val assignedId = nextId
        nextId += 1
        if (!clickableOnly || interactive) {
          val obj = JSONObject()
          obj.put("id", assignedId)
          obj.put("class_name", cls.take(60))
          obj.put("text", text.take(120))
          obj.put("content_desc", desc.take(120))
          obj.put("resource_id", resId.take(80))
          obj.put("x", rect.left)
          obj.put("y", rect.top)
          obj.put("width", width)
          obj.put("height", height)
          obj.put("clickable", clickable)
          obj.put("scrollable", scrollable)
          obj.put("editable", editable)
          obj.put("checked", node.isChecked)
          obj.put("focused", node.isFocused)
          out.put(obj)
        }
      }

      val childCount = node.childCount
      for (i in 0 until childCount) {
        if (out.length() >= maxNodes) break
        val child = node.getChild(i) ?: continue
        walk(child, depth + 1)
      }
    }

    walk(root, 0)
    return out
  }

  fun captureScreenBlocking(maxWidth: Int): JSONObject {
    val fgPkg = currentForegroundPackage()

    // Direct bypass: apps known to blank AccessibilityService.takeScreenshot
    // (e.g. WeChat v8.0.52+) go straight through MediaProjection when granted.
    if (ScreenCaptureManager.isActive() &&
        ScreenCaptureManager.KNOWN_A11Y_CAPTURE_BLOCKED_PACKAGES.contains(fgPkg)) {
      return ScreenCaptureManager.captureLatestJson(maxWidth, fgPkg)
    }

    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      if (ScreenCaptureManager.isActive()) {
        return ScreenCaptureManager.captureLatestJson(maxWidth, fgPkg)
      }
      throw IllegalStateException("Accessibility screenshot requires Android 11 (API 30) or higher.")
    }
    val latch = CountDownLatch(1)
    val resultRef = AtomicReference<Result<Bitmap>>()

    takeScreenshot(
      Display.DEFAULT_DISPLAY,
      captureExecutor,
      object : TakeScreenshotCallback {
        override fun onSuccess(screenshot: ScreenshotResult) {
          val hwBuffer = screenshot.hardwareBuffer
          try {
            val wrapped = Bitmap.wrapHardwareBuffer(hwBuffer, screenshot.colorSpace)
              ?: throw IllegalStateException("Failed to wrap screenshot HardwareBuffer.")
            val soft = wrapped.copy(Bitmap.Config.ARGB_8888, false)
            wrapped.recycle()
            resultRef.set(Result.success(soft))
          } catch (t: Throwable) {
            resultRef.set(Result.failure(t))
          } finally {
            hwBuffer.close()
            latch.countDown()
          }
        }

        override fun onFailure(errorCode: Int) {
          resultRef.set(
            Result.failure(
              IllegalStateException("AccessibilityService.takeScreenshot failed with error code $errorCode.")
            )
          )
          latch.countDown()
        }
      },
    )

    if (!latch.await(6, TimeUnit.SECONDS)) {
      if (ScreenCaptureManager.isActive()) {
        return ScreenCaptureManager.captureLatestJson(maxWidth, fgPkg)
      }
      throw IllegalStateException("Timed out waiting for Android screenshot.")
    }

    val softResult = resultRef.get()
    if (softResult.isFailure) {
      if (ScreenCaptureManager.isActive()) {
        return ScreenCaptureManager.captureLatestJson(maxWidth, fgPkg)
      }
      throw softResult.exceptionOrNull()!!
    }

    val soft = softResult.getOrThrow()
    if (ScreenCaptureManager.isLikelyBlankBitmap(soft)) {
      if (ScreenCaptureManager.isActive()) {
        soft.recycle()
        return ScreenCaptureManager.captureLatestJson(maxWidth, fgPkg)
      }
      if (ScreenCaptureManager.KNOWN_A11Y_CAPTURE_BLOCKED_PACKAGES.contains(fgPkg)) {
        soft.recycle()
        throw IllegalStateException(
          "Accessibility screenshot for `$fgPkg` returned a blank screen (this app blocks accessibility capture). " +
            "Ask the user to enable Screen Projection fallback in Meridian Settings -> Permissions."
        )
      }
    }

    return ScreenCaptureManager.encodeBitmapToJson(soft, maxWidth, fgPkg)
  }

  fun dispatchTapBlocking(x: Int, y: Int, longPressMs: Long) {
    val duration = if (longPressMs > 0L) longPressMs.coerceIn(300L, 3000L) else 50L
    val path = Path().apply { moveTo(x.toFloat(), y.toFloat()) }
    val stroke = GestureDescription.StrokeDescription(path, 0L, duration)
    dispatchGestureBlocking(GestureDescription.Builder().addStroke(stroke).build())
  }

  fun dispatchSwipeBlocking(x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long) {
    val duration = durationMs.coerceIn(80L, 2000L)
    val path = Path().apply {
      moveTo(x1.toFloat(), y1.toFloat())
      lineTo(x2.toFloat(), y2.toFloat())
    }
    val stroke = GestureDescription.StrokeDescription(path, 0L, duration)
    dispatchGestureBlocking(GestureDescription.Builder().addStroke(stroke).build())
  }

  private fun dispatchGestureBlocking(gesture: GestureDescription) {
    val latch = CountDownLatch(1)
    val okRef = AtomicReference(false)
    val dispatched = dispatchGesture(
      gesture,
      object : GestureResultCallback() {
        override fun onCompleted(gestureDescription: GestureDescription?) {
          okRef.set(true)
          latch.countDown()
        }

        override fun onCancelled(gestureDescription: GestureDescription?) {
          okRef.set(false)
          latch.countDown()
        }
      },
      null,
    )
    if (!dispatched) {
      throw IllegalStateException("AccessibilityService.dispatchGesture returned false.")
    }
    if (!latch.await(5, TimeUnit.SECONDS)) {
      throw IllegalStateException("Timed out waiting for Android gesture completion.")
    }
    if (!okRef.get()) {
      throw IllegalStateException("Android gesture was cancelled before completion.")
    }
  }

  fun typeTextIntoFocused(text: String, submit: Boolean) {
    val root = rootInActiveWindow ?: throw IllegalStateException("No active accessibility window.")
    val target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
      ?: findFirstEditable(root)
      ?: throw IllegalStateException("No focused or editable text field found on screen.")

    // Tier 1: ACTION_SET_TEXT (native Android EditText)
    val args = Bundle().apply {
      putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
    }
    var typed = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)

    // Tier 2 fallback: clipboard + ACTION_PASTE (broader compatibility).
    // Run clipboard access on the main looper to avoid non-Looper thread crashes.
    if (!typed) {
      val latch = CountDownLatch(1)
      val pasted = AtomicReference(false)
      mainHandler.post {
        try {
          val cm = getSystemService(ClipboardManager::class.java)
          if (cm != null) {
            val previous = try { cm.primaryClip } catch (_: Exception) { null }
            cm.setPrimaryClip(ClipData.newPlainText("meridian_input", text))
            pasted.set(target.performAction(AccessibilityNodeInfo.ACTION_PASTE))
            if (previous != null) {
              try { cm.setPrimaryClip(previous) } catch (_: Exception) { }
            }
          }
        } catch (_: Exception) {
          pasted.set(false)
        } finally {
          latch.countDown()
        }
      }
      if (latch.await(2, TimeUnit.SECONDS)) {
        typed = pasted.get()
      }
    }

    if (!typed) {
      throw IllegalStateException("Failed to enter text via ACTION_SET_TEXT and ACTION_PASTE.")
    }

    if (submit && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
    }
  }

  fun pressGlobalKey(key: String) {
    val ok = when (key) {
      "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
      "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
      "recents" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
      "notifications" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
      "enter" -> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          val focused = rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
          focused?.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id) == true
        } else {
          false
        }
      }
      else -> throw IllegalArgumentException("Unsupported phone key `$key`")
    }
    if (!ok) {
      throw IllegalStateException("Android global key `$key` was not accepted.")
    }
  }

  private fun findFirstEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
    if (root.isVisibleToUser && root.isEditable) return root
    for (i in 0 until root.childCount) {
      val child = root.getChild(i) ?: continue
      val found = findFirstEditable(child)
      if (found != null) return found
    }
    return null
  }

  companion object {
    @Volatile
    var instance: MeridianA11yService? = null
      private set

    private val captureExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    fun screenSize(context: Context): Pair<Int, Int> {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        try {
          val wm = context.getSystemService(WindowManager::class.java)
          if (wm != null) {
            val bounds = wm.maximumWindowMetrics.bounds
            if (bounds.width() > 0 && bounds.height() > 0) {
              return bounds.width() to bounds.height()
            }
          }
        } catch (_: Throwable) {
          // Fall back to DisplayMetrics when called with a non-visual context.
        }
      }
      val dm = context.resources.displayMetrics
      return dm.widthPixels to dm.heightPixels
    }

    fun isScreenInteractive(context: Context): Boolean {
      val pm = context.getSystemService(PowerManager::class.java) ?: return true
      return pm.isInteractive
    }

    fun isDeviceLocked(context: Context): Boolean {
      val km = context.getSystemService(KeyguardManager::class.java) ?: return false
      return km.isKeyguardLocked
    }
  }
}
