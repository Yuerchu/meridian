package cn.yuxiaoqiu.meridian.phone

import android.annotation.SuppressLint
import android.app.UiAutomation
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.PixelFormat
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process
import android.util.Base64
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.annotation.Keep
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.InputStreamReader
import java.io.PrintStream
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.system.exitProcess

/**
 * Persistent UID-0 Java daemon launched via:
 * `su -c "CLASSPATH=<apkPath> app_process / cn.yuxiaoqiu.meridian.phone.RootDaemonMain"`
 *
 * Communicates with [RootDaemonClient] strictly over inherited stdin/stdout
 * line-delimited JSON-RPC (zero sockets -> zero SELinux denials, zero attack
 * surface, automatic teardown on EOF when Meridian exits).
 *
 * Capabilities:
 * - Hidden background [VirtualDisplay] + [ImageReader] direct frame capture (~15ms).
 * - Non-blocking [UiAutomation] live UI hierarchy inspection (~15ms, zero
 *   `waitForIdle` stalls on Douyin/Taobao video & animations, supports both
 *   primary display and hidden VirtualDisplay without enabling Accessibility).
 * - Fast [UiAutomation.takeScreenshot] (~35ms) with `screencap -p` fallback.
 * - Zero-fork UID-0 shell execution for `input tap/swipe/keyevent` & `am start`.
 */
@Keep
object RootDaemonMain {
  private const val VIRTUAL_DISPLAY_FLAG_TRUSTED = 1 shl 10
  private const val FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES = 1

  private val displayLock = Any()
  private var systemContext: Context? = null
  private var uiAutomation: UiAutomation? = null
  private var uiAutoThread: HandlerThread? = null

  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null
  private var vdThread: HandlerThread? = null
  private var activeDisplayId: Int = -1
  private val latestVirtualFrame = AtomicReference<Bitmap?>(null)

  private val focusPkgRegex = Regex(
    """(?:mCurrentFocus|mFocusedApp|topResumedActivity)=[^\n]*?([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)/"""
  )

  @JvmStatic
  @Keep
  fun main(args: Array<String>) {
    // Reserve original stdout exclusively for line-delimited JSON-RPC frames so
    // Android framework / ART log lines never corrupt the protocol stream.
    val rpcOut = System.out
    System.setOut(System.err)

    try {
      @Suppress("DEPRECATION")
      Looper.prepareMainLooper()
    } catch (_: Throwable) {
      // Main looper already prepared by app_process on some ROMs.
    }

    initSystemContext()
    initUiAutomation()

    val rpcThread = Thread({
      runRpcLoop(rpcOut)
      cleanupAll()
      exitProcess(0)
    }, "meridian-root-rpc")
    rpcThread.start()

    try {
      Looper.loop()
    } catch (_: Throwable) {
      cleanupAll()
      exitProcess(0)
    }
  }

  @SuppressLint("PrivateApi")
  private fun initSystemContext() {
    try {
      val atClass = Class.forName("android.app.ActivityThread")
      val at = atClass.getMethod("systemMain").invoke(null)
      val ctx = atClass.getMethod("getSystemContext").invoke(at) as? Context
      systemContext = ctx
    } catch (t: Throwable) {
      System.err.println("[RootDaemon] systemMain failed: ${t.message}")
    }
  }

  @SuppressLint("PrivateApi")
  private fun initUiAutomation() {
    try {
      val thread = HandlerThread("MeridianRootUiAuto").apply { start() }
      val connClass = Class.forName("android.app.UiAutomationConnection")
      val conn = connClass.getDeclaredConstructor().newInstance()
      val iConnClass = Class.forName("android.app.IUiAutomationConnection")
      val ctor = UiAutomation::class.java.getDeclaredConstructor(Looper::class.java, iConnClass)
      ctor.isAccessible = true
      val auto = ctor.newInstance(thread.looper, conn)
      try {
        UiAutomation::class.java
          .getMethod("connect", Int::class.javaPrimitiveType)
          .invoke(auto, FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
      } catch (_: NoSuchMethodException) {
        UiAutomation::class.java.getMethod("connect").invoke(auto)
      }
      // Configure serviceInfo so windows + view IDs + non-important views are available.
      try {
        val info = auto.serviceInfo
        if (info != null) {
          info.flags = info.flags or
            android.accessibilityservice.AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
            android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS or
            android.accessibilityservice.AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
          auto.serviceInfo = info
        }
      } catch (_: Throwable) {
      }
      uiAutoThread = thread
      uiAutomation = auto
    } catch (t: Throwable) {
      System.err.println("[RootDaemon] UiAutomation unavailable: ${t.message}")
      uiAutomation = null
    }
  }

  private fun runRpcLoop(rpcOut: PrintStream) {
    // Emit ready banner immediately so RootDaemonClient knows startup succeeded.
    writeFrame(
      rpcOut,
      JSONObject().apply {
        put("ready", true)
        put("uid", Process.myUid())
        put("ui_automation", uiAutomation != null)
        put("has_context", systemContext != null)
      },
    )

    val reader = BufferedReader(InputStreamReader(System.`in`, Charsets.UTF_8))
    while (true) {
      val line = try {
        reader.readLine()
      } catch (_: Throwable) {
        null
      } ?: break

      if (line.isBlank()) continue
      var reqId = ""
      val response = try {
        val req = JSONObject(line)
        reqId = req.optString("id", "")
        val method = req.optString("method", "")
        val params = req.optJSONObject("params") ?: JSONObject()
        val data = dispatch(method, params)
        JSONObject().apply {
          put("id", reqId)
          put("ok", true)
          put("data", data)
        }
      } catch (t: Throwable) {
        JSONObject().apply {
          put("id", reqId)
          put("ok", false)
          put("error", t.message ?: t.javaClass.simpleName)
        }
      }
      writeFrame(rpcOut, response)
      if (line.contains("\"shutdown\"")) {
        break
      }
    }
  }

  private fun writeFrame(out: PrintStream, obj: JSONObject) {
    synchronized(out) {
      out.println(obj.toString())
      out.flush()
    }
  }

  private fun dispatch(method: String, params: JSONObject): JSONObject = when (method) {
    "ping" -> JSONObject().apply {
      put("uid", Process.myUid())
      put("ui_automation", uiAutomation != null)
      put("active_display_id", activeDisplayId)
    }
    "ensure_virtual_display" -> {
      val id = ensureVirtualDisplay(
        width = params.optInt("width", 1080),
        height = params.optInt("height", 2400),
        densityDpi = params.optInt("dpi", 420),
      )
      JSONObject().apply { put("display_id", id) }
    }
    "release_virtual_display" -> {
      releaseVirtualDisplay()
      JSONObject().apply { put("released", true) }
    }
    "capture_screen" -> captureScreen(
      displayId = params.optInt("display_id", 0),
      maxWidth = params.optInt("max_width", 540),
    )
    "inspect_ui_tree" -> inspectUiTree(
      displayId = params.optInt("display_id", 0),
      maxNodes = params.optInt("max_nodes", 120).coerceIn(10, 400),
      clickableOnly = params.optBoolean("clickable_only", false),
    )
    "exec_shell" -> execShell(
      command = params.optString("command", ""),
      timeoutSec = params.optLong("timeout_sec", 15L).coerceIn(1L, 60L),
    )
    "shutdown" -> {
      cleanupAll()
      JSONObject().apply { put("bye", true) }
    }
    else -> throw IllegalArgumentException("Unknown RootDaemon RPC method `$method`.")
  }

  private fun ensureVirtualDisplay(width: Int, height: Int, densityDpi: Int): Int {
    synchronized(displayLock) {
      if (virtualDisplay != null && activeDisplayId > 0) {
        return activeDisplayId
      }
      val ctx = systemContext
        ?: throw IllegalStateException("System Context unavailable in Root daemon for VirtualDisplay.")
      val dm = ctx.getSystemService(DisplayManager::class.java)
        ?: throw IllegalStateException("DisplayManager unavailable in Root daemon.")

      val w = width.coerceIn(480, 1440)
      val h = height.coerceIn(640, 3200)
      val dpi = densityDpi.coerceIn(160, 640)

      val thread = HandlerThread("MeridianRootVD").apply { start() }
      val handler = Handler(thread.looper)
      val reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
      reader.setOnImageAvailableListener({ r ->
        val img = try {
          r.acquireLatestImage()
        } catch (_: Throwable) {
          null
        }
        if (img != null) {
          try {
            val bmp = imageToBitmap(img, w, h)
            if (bmp != null) {
              val prev = latestVirtualFrame.getAndSet(bmp)
              if (prev != null && !prev.isRecycled) prev.recycle()
            }
          } finally {
            img.close()
          }
        }
      }, handler)

      val baseFlags = DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC or
        DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY or
        DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION
      val trustedFlags = baseFlags or VIRTUAL_DISPLAY_FLAG_TRUSTED

      val vd = try {
        dm.createVirtualDisplay("MeridianHiddenRootVD", w, h, dpi, reader.surface, trustedFlags)
      } catch (_: Throwable) {
        try {
          dm.createVirtualDisplay("MeridianHiddenRootVD", w, h, dpi, reader.surface, baseFlags)
        } catch (t: Throwable) {
          reader.close()
          thread.quitSafely()
          throw IllegalStateException("Failed to create Root hidden VirtualDisplay: ${t.message}", t)
        }
      } ?: run {
        reader.close()
        thread.quitSafely()
        throw IllegalStateException("DisplayManager.createVirtualDisplay returned null.")
      }

      val id = vd.display?.displayId ?: -1
      if (id <= 0) {
        vd.release()
        reader.close()
        thread.quitSafely()
        throw IllegalStateException("Created VirtualDisplay reported invalid displayId=$id.")
      }

      virtualDisplay = vd
      imageReader = reader
      vdThread = thread
      activeDisplayId = id
      return id
    }
  }

  private fun releaseVirtualDisplay() {
    synchronized(displayLock) {
      activeDisplayId = -1
      latestVirtualFrame.getAndSet(null)?.let { if (!it.isRecycled) it.recycle() }
      try { virtualDisplay?.release() } catch (_: Throwable) {}
      virtualDisplay = null
      try { imageReader?.close() } catch (_: Throwable) {}
      imageReader = null
      try { vdThread?.quitSafely() } catch (_: Throwable) {}
      vdThread = null
    }
  }

  private fun captureScreen(displayId: Int, maxWidth: Int): JSONObject {
    val fgPkg = queryForegroundPackage(displayId)
    var bmp: Bitmap? = null

    // 1. Virtual display fast path: direct ImageReader copy (~10ms, zero fork).
    val isActiveVirtual = synchronized(displayLock) {
      displayId > 0 && displayId == activeDisplayId && imageReader != null
    }
    if (isActiveVirtual) {
      bmp = grabVirtualFrame()
    }

    // 2. Primary display fast path: UiAutomation.takeScreenshot (~35ms, zero fork).
    if (bmp == null && displayId == 0) {
      val auto = uiAutomation
      if (auto != null) {
        bmp = try {
          auto.takeScreenshot()
        } catch (_: Throwable) {
          null
        }
      }
    }

    // 3. Universal UID-0 fallback: screencap [-d displayId] -p.
    if (bmp == null) {
      val cmd = if (displayId > 0) {
        arrayOf("screencap", "-d", displayId.toString(), "-p")
      } else {
        arrayOf("screencap", "-p")
      }
      val bytes = execBytes(cmd, timeoutSec = 10L)
      bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        ?: throw IllegalStateException("Failed to decode screencap PNG for displayId=$displayId.")
    }

    return encodeBitmapToJson(bmp, maxWidth, fgPkg)
  }

  private fun grabVirtualFrame(): Bitmap? {
    val cached = latestVirtualFrame.get()
    if (cached != null && !cached.isRecycled) {
      return cached.copy(Bitmap.Config.ARGB_8888, false)
    }
    val reader = synchronized(displayLock) { imageReader } ?: return null
    val img = try {
      reader.acquireLatestImage()
    } catch (_: Throwable) {
      null
    } ?: return null
    return try {
      imageToBitmap(img, img.width, img.height)
    } finally {
      img.close()
    }
  }

  private fun inspectUiTree(displayId: Int, maxNodes: Int, clickableOnly: Boolean): JSONObject {
    val auto = uiAutomation
    if (auto != null) {
      try {
        val roots = collectRootsForDisplay(auto, displayId)
        if (roots.isNotEmpty()) {
          val nodes = dumpNodes(roots, maxNodes, clickableOnly)
          roots.forEach {
            @Suppress("DEPRECATION")
            try { it.recycle() } catch (_: Throwable) {}
          }
          if (nodes.length() > 0) {
            return JSONObject().apply {
              put("source", "ui_automation")
              put("nodes", nodes)
            }
          }
        }
      } catch (t: Throwable) {
        System.err.println("[RootDaemon] UiAutomation dump error: ${t.message}")
      }
    }

    // Bounded fallback if UiAutomation returned no windows.
    val dumpPath = "/data/local/tmp/meridian_ui_${displayId}.xml"
    val cmd = if (displayId > 0) {
      "(timeout 2.5 uiautomator dump --compressed --display-id $displayId $dumpPath 2>&1 || timeout 2.5 uiautomator dump --compressed $dumpPath 2>&1) >/dev/null && cat $dumpPath && rm -f $dumpPath"
    } else {
      "timeout 2.5 uiautomator dump --compressed $dumpPath >/dev/null && cat $dumpPath && rm -f $dumpPath"
    }
    val res = execShell(cmd, timeoutSec = 5L)
    if (res.optInt("exit_code", -1) != 0) {
      throw IllegalStateException("UI tree unavailable (${res.optString("stderr").ifBlank { res.optString("stdout") }})")
    }
    return JSONObject().apply {
      put("source", "uiautomator_xml")
      put("xml", res.optString("stdout", ""))
    }
  }

  private fun collectRootsForDisplay(auto: UiAutomation, displayId: Int): List<AccessibilityNodeInfo> {
    val out = ArrayList<AccessibilityNodeInfo>()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      try {
        val perDisplay = auto.windowsOnAllDisplays
        val windows = perDisplay.get(displayId)
        if (windows != null && windows.isNotEmpty()) {
          // Prefer application/system windows in top-to-bottom layer order.
          val sorted = windows.sortedByDescending { it.layer }
          for (win in sorted) {
            if (win.type == AccessibilityWindowInfo.TYPE_APPLICATION ||
              win.type == AccessibilityWindowInfo.TYPE_SYSTEM
            ) {
              val root = win.root
              if (root != null) out.add(root)
            }
          }
          if (out.isNotEmpty()) return out
        }
      } catch (_: Throwable) {
      }
    }
    if (displayId == 0) {
      try {
        val active = auto.rootInActiveWindow
        if (active != null) out.add(active)
      } catch (_: Throwable) {
      }
    }
    return out
  }

  private fun dumpNodes(
    roots: List<AccessibilityNodeInfo>,
    maxNodes: Int,
    clickableOnly: Boolean,
  ): JSONArray {
    val out = JSONArray()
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
      val interactive = node.isClickable || node.isLongClickable || node.isScrollable || node.isEditable
      val meaningful = interactive || text.isNotEmpty() || desc.isNotEmpty()

      if (width > 0 && height > 0 && meaningful && (!clickableOnly || interactive)) {
        out.put(
          JSONObject().apply {
            put("id", nextId++)
            put("class_name", node.className?.toString().orEmpty())
            put("text", text)
            put("content_desc", desc)
            put("resource_id", resId)
            put("x", rect.left)
            put("y", rect.top)
            put("width", width)
            put("height", height)
            put("clickable", node.isClickable || node.isLongClickable)
            put("scrollable", node.isScrollable)
            put("editable", node.isEditable)
            @Suppress("DEPRECATION")
            put("checked", node.isChecked)
            put("focused", node.isFocused)
          },
        )
      }

      val count = node.childCount
      for (i in 0 until count) {
        if (out.length() >= maxNodes) break
        val child = try {
          node.getChild(i)
        } catch (_: Throwable) {
          null
        } ?: continue
        try {
          walk(child, depth + 1)
        } finally {
          @Suppress("DEPRECATION")
          try { child.recycle() } catch (_: Throwable) {}
        }
      }
    }

    for (root in roots) {
      if (out.length() >= maxNodes) break
      walk(root, 0)
    }
    return out
  }

  private fun queryForegroundPackage(displayId: Int): String {
    val auto = uiAutomation
    if (auto != null) {
      try {
        val roots = collectRootsForDisplay(auto, displayId)
        val pkg = roots.firstOrNull()?.packageName?.toString().orEmpty()
        roots.forEach {
          @Suppress("DEPRECATION")
          try { it.recycle() } catch (_: Throwable) {}
        }
        if (pkg.isNotEmpty()) return pkg
      } catch (_: Throwable) {
      }
    }
    return try {
      val cmd = if (displayId > 0) {
        "dumpsys activity activities | grep -A 6 'Display #$displayId' | grep -E 'topResumedActivity|mResumedActivity' | head -n 2"
      } else {
        "dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' | head -n 3"
      }
      val out = execShell(cmd, timeoutSec = 4L).optString("stdout", "")
      focusPkgRegex.find(out)?.groupValues?.getOrNull(1).orEmpty()
    } catch (_: Throwable) {
      ""
    }
  }

  private fun encodeBitmapToJson(src: Bitmap, maxWidth: Int, foregroundPackage: String): JSONObject {
    val origW = src.width
    val origH = src.height
    val clampedMax = maxWidth.coerceIn(320, 1440)
    val finalBmp = if (origW > clampedMax) {
      val targetH = ((origH.toLong() * clampedMax.toLong()) / origW.toLong()).toInt().coerceAtLeast(1)
      val scaled = Bitmap.createScaledBitmap(src, clampedMax, targetH, true)
      src.recycle()
      scaled
    } else {
      src
    }
    val imgW = finalBmp.width
    val imgH = finalBmp.height
    val baos = ByteArrayOutputStream()
    finalBmp.compress(Bitmap.CompressFormat.JPEG, 80, baos)
    finalBmp.recycle()

    return JSONObject().apply {
      put("orig_width", origW)
      put("orig_height", origH)
      put("image_width", imgW)
      put("image_height", imgH)
      put("foreground_package", foregroundPackage)
      put("png_base64", Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP))
    }
  }

  private fun imageToBitmap(image: Image, width: Int, height: Int): Bitmap? {
    val plane = image.planes.firstOrNull() ?: return null
    val buffer = plane.buffer ?: return null
    val pixelStride = plane.pixelStride
    val rowStride = plane.rowStride
    if (pixelStride <= 0 || rowStride <= 0) return null
    val rowPadding = rowStride - pixelStride * width
    val paddedWidth = width + rowPadding / pixelStride
    val raw = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
    raw.copyPixelsFromBuffer(buffer)
    return if (paddedWidth != width) {
      val cropped = Bitmap.createBitmap(raw, 0, 0, width, height)
      raw.recycle()
      cropped
    } else {
      raw
    }
  }

  private fun execShell(command: String, timeoutSec: Long): JSONObject {
    val proc = ProcessBuilder("sh", "-c", command).start()
    val stdoutBuf = ByteArrayOutputStream()
    val stderrBuf = ByteArrayOutputStream()
    val outThread = Thread { proc.inputStream.copyTo(stdoutBuf) }.apply { start() }
    val errThread = Thread { proc.errorStream.copyTo(stderrBuf) }.apply { start() }
    val finished = proc.waitFor(timeoutSec, TimeUnit.SECONDS)
    if (!finished) {
      proc.destroyForcibly()
      outThread.join(500)
      errThread.join(500)
      return JSONObject().apply {
        put("exit_code", -1)
        put("stdout", stdoutBuf.toString("UTF-8"))
        put("stderr", "command timed out after ${timeoutSec}s")
      }
    }
    outThread.join(2000)
    errThread.join(2000)
    return JSONObject().apply {
      put("exit_code", proc.exitValue())
      put("stdout", stdoutBuf.toString("UTF-8"))
      put("stderr", stderrBuf.toString("UTF-8"))
    }
  }

  private fun execBytes(cmd: Array<String>, timeoutSec: Long): ByteArray {
    val proc = ProcessBuilder(*cmd).start()
    val stdoutBuf = ByteArrayOutputStream()
    val stderrBuf = ByteArrayOutputStream()
    val outThread = Thread { proc.inputStream.copyTo(stdoutBuf) }.apply { start() }
    val errThread = Thread { proc.errorStream.copyTo(stderrBuf) }.apply { start() }
    val finished = proc.waitFor(timeoutSec, TimeUnit.SECONDS)
    if (!finished) {
      proc.destroyForcibly()
      throw IllegalStateException("Root daemon command timed out after ${timeoutSec}s.")
    }
    outThread.join(2000)
    errThread.join(2000)
    val bytes = stdoutBuf.toByteArray()
    if (proc.exitValue() != 0 || bytes.isEmpty()) {
      throw IllegalStateException(
        "Root daemon command failed (exit=${proc.exitValue()}): ${stderrBuf.toString("UTF-8").trim()}"
      )
    }
    return bytes
  }

  private fun cleanupAll() {
    releaseVirtualDisplay()
    try {
      uiAutomation?.let { auto ->
        UiAutomation::class.java.getMethod("disconnect").invoke(auto)
      }
    } catch (_: Throwable) {
    }
    uiAutomation = null
    try { uiAutoThread?.quitSafely() } catch (_: Throwable) {}
    uiAutoThread = null
  }
}
