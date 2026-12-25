package cn.yuxiaoqiu.meridian.phone

import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.util.Base64
import cn.yuxiaoqiu.meridian.live.AgentForegroundService
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicReference

/**
 * Manages an active Android [MediaProjection] session used as a fallback
 * screenshot channel when an app (such as WeChat v8.0.52+) blanks
 * [android.accessibilityservice.AccessibilityService.takeScreenshot].
 *
 * Android 14+ (API 34-36) makes each MediaProjection grant single-use for
 * [MediaProjection.createVirtualDisplay]. We therefore create a single
 * [VirtualDisplay] + [ImageReader] once when granted and pull the latest
 * frame on demand until the user explicitly stops projection or Android
 * revokes it via [MediaProjection.Callback.onStop].
 */
object ScreenCaptureManager {
  private val lock = Any()
  private var projection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null
  private var handlerThread: HandlerThread? = null
  private var widthPx: Int = 0
  private var heightPx: Int = 0
  private val latestFrame = AtomicReference<Bitmap?>(null)

  /** Apps known to blank AccessibilityService screenshots. */
  val KNOWN_A11Y_CAPTURE_BLOCKED_PACKAGES: Set<String> = setOf(
    "com.tencent.mm",
  )

  fun isActive(): Boolean = synchronized(lock) {
    projection != null && virtualDisplay != null && imageReader != null
  }

  /**
   * Start MediaProjection capture. Caller MUST ensure [AgentForegroundService]
   * has already called `startForeground` with
   * `FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION` on Android 14+.
   */
  fun start(context: Context, resultCode: Int, data: android.content.Intent): Boolean {
    val appCtx = context.applicationContext
    val mpm = appCtx.getSystemService(MediaProjectionManager::class.java) ?: return false
    stopInternal(appCtx, notifyService = false)

    val mp = try {
      mpm.getMediaProjection(resultCode, data)
    } catch (_: Throwable) {
      return false
    } ?: return false

    val (w, h) = MeridianA11yService.screenSize(appCtx)
    val captureW = w.coerceAtLeast(320)
    val captureH = h.coerceAtLeast(320)
    val densityDpi = appCtx.resources.displayMetrics.densityDpi.coerceAtLeast(160)

    val thread = HandlerThread("MeridianMediaProjection").apply { start() }
    val handler = Handler(thread.looper)

    val callback = object : MediaProjection.Callback() {
      override fun onStop() {
        stopInternal(appCtx, notifyService = true)
      }
    }

    return try {
      mp.registerCallback(callback, handler)
      val reader = ImageReader.newInstance(captureW, captureH, PixelFormat.RGBA_8888, 2)
      reader.setOnImageAvailableListener({ r ->
        val img = try { r.acquireLatestImage() } catch (_: Throwable) { null }
        if (img != null) {
          try {
            val bmp = imageToBitmap(img, captureW, captureH)
            if (bmp != null) {
              val prev = latestFrame.getAndSet(bmp)
              if (prev != null && !prev.isRecycled) {
                prev.recycle()
              }
            }
          } finally {
            img.close()
          }
        }
      }, handler)

      val vd = mp.createVirtualDisplay(
        "MeridianPhoneUseProjection",
        captureW,
        captureH,
        densityDpi,
        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
        reader.surface,
        null,
        handler,
      )
      if (vd == null) {
        reader.close()
        mp.stop()
        thread.quitSafely()
        return false
      }

      synchronized(lock) {
        projection = mp
        virtualDisplay = vd
        imageReader = reader
        handlerThread = thread
        widthPx = captureW
        heightPx = captureH
      }
      true
    } catch (_: Throwable) {
      try { mp.stop() } catch (_: Throwable) { }
      thread.quitSafely()
      stopInternal(appCtx, notifyService = false)
      false
    }
  }

  fun stop(context: Context) {
    stopInternal(context.applicationContext, notifyService = true)
  }

  private fun stopInternal(appCtx: Context, notifyService: Boolean) {
    val mp: MediaProjection?
    val vd: VirtualDisplay?
    val reader: ImageReader?
    val thread: HandlerThread?
    synchronized(lock) {
      mp = projection
      vd = virtualDisplay
      reader = imageReader
      thread = handlerThread
      projection = null
      virtualDisplay = null
      imageReader = null
      handlerThread = null
      widthPx = 0
      heightPx = 0
    }
    try { vd?.release() } catch (_: Throwable) { }
    try { reader?.close() } catch (_: Throwable) { }
    try { mp?.stop() } catch (_: Throwable) { }
    try { thread?.quitSafely() } catch (_: Throwable) { }
    val prev = latestFrame.getAndSet(null)
    if (prev != null && !prev.isRecycled) {
      prev.recycle()
    }
    if (notifyService) {
      AgentForegroundService.onMediaProjectionStopped(appCtx)
    }
  }

  /**
   * Capture the latest frame from the active MediaProjection session as JSON
   * matching `RawCapturePayload` in `phone_bridge.rs`.
   */
  fun captureLatestJson(maxWidth: Int, foregroundPackage: String): JSONObject {
    if (!isActive()) {
      throw IllegalStateException(
        "MediaProjection fallback is not active. Grant Screen Projection in Meridian Settings -> Permissions."
      )
    }

    // Wait briefly for the first frame right after MediaProjection starts.
    var frame: Bitmap? = null
    for (attempt in 0 until 12) {
      val candidate = latestFrame.get()
      if (candidate != null && !candidate.isRecycled) {
        frame = try {
          candidate.copy(Bitmap.Config.ARGB_8888, false)
        } catch (_: Throwable) {
          null
        }
        if (frame != null) break
      }
      // Also try pulling directly in case listener hasn't drained the queue yet.
      val direct = synchronized(lock) {
        val r = imageReader ?: return@synchronized null
        val w = widthPx
        val h = heightPx
        val img = try { r.acquireLatestImage() } catch (_: Throwable) { null } ?: return@synchronized null
        try {
          imageToBitmap(img, w, h)
        } finally {
          img.close()
        }
      }
      if (direct != null) {
        frame = direct
        break
      }
      if (attempt < 11) {
        try { Thread.sleep(50L) } catch (_: InterruptedException) { break }
      }
    }

    val soft = frame ?: throw IllegalStateException(
      "MediaProjection is active but no screen frame has arrived yet. Try again after the screen updates."
    )
    return encodeBitmapToJson(soft, maxWidth, foregroundPackage)
  }

  /**
   * Fast (<1ms) heuristic detecting solid white / solid black / uniform blanked
   * frames (e.g. WeChat v8.0.52+ blanking AccessibilityService.takeScreenshot).
   */
  fun isLikelyBlankBitmap(bitmap: Bitmap): Boolean {
    val w = bitmap.width
    val h = bitmap.height
    if (w < 16 || h < 16) return true
    var minR = 255
    var maxR = 0
    var minG = 255
    var maxG = 0
    var minB = 255
    var maxB = 0
    // Sample an 8x8 interior grid (skipping status/nav bar margins).
    val xStart = w / 10
    val xSpan = (w * 8) / 10
    val yStart = h / 10
    val ySpan = (h * 8) / 10
    for (gy in 0 until 8) {
      val py = (yStart + (ySpan * gy) / 7).coerceIn(0, h - 1)
      for (gx in 0 until 8) {
        val px = (xStart + (xSpan * gx) / 7).coerceIn(0, w - 1)
        val pixel = bitmap.getPixel(px, py)
        val r = (pixel shr 16) and 0xFF
        val g = (pixel shr 8) and 0xFF
        val b = pixel and 0xFF
        if (r < minR) minR = r
        if (r > maxR) maxR = r
        if (g < minG) minG = g
        if (g > maxG) maxG = g
        if (b < minB) minB = b
        if (b > maxB) maxB = b
        if ((maxR - minR) > 4 || (maxG - minG) > 4 || (maxB - minB) > 4) {
          return false
        }
      }
    }
    return true
  }

  fun encodeBitmapToJson(soft: Bitmap, maxWidth: Int, foregroundPackage: String): JSONObject {
    val origW = soft.width
    val origH = soft.height
    val clampedMax = maxWidth.coerceIn(320, 1440)
    val finalBmp = if (origW > clampedMax) {
      val targetH = ((origH.toLong() * clampedMax.toLong()) / origW.toLong()).toInt().coerceAtLeast(1)
      val scaled = Bitmap.createScaledBitmap(soft, clampedMax, targetH, true)
      soft.recycle()
      scaled
    } else {
      soft
    }

    val imgW = finalBmp.width
    val imgH = finalBmp.height
    val baos = ByteArrayOutputStream()
    // JPEG Q80 is ~25x smaller and ~15x faster to encode than lossless PNG on
    // mobile while keeping text and UI edges sharp for Vision LLMs + SoM.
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
    val padded = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
    padded.copyPixelsFromBuffer(buffer)
    if (paddedWidth == width) {
      return padded
    }
    val cropped = Bitmap.createBitmap(padded, 0, 0, width, height)
    padded.recycle()
    return cropped
  }
}
