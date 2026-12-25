package cn.yuxiaoqiu.meridian.phone

import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import androidx.annotation.Keep
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.system.exitProcess

/**
 * Privileged Shizuku UserService running under UID 2000 (ADB) or UID 0 (Root).
 *
 * Provides shell command execution, raw PNG display capture, and an invisible
 * background [VirtualDisplay] so Phone Use can operate apps off-screen without
 * stealing the user's foreground screen.
 */
class ShizukuShellService @Keep constructor(private val serviceContext: Context?) : IPhoneShellService.Stub() {
  @Keep
  constructor() : this(null)

  private val displayLock = Any()
  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null
  private var handlerThread: HandlerThread? = null
  private var virtualWidth: Int = 0
  private var virtualHeight: Int = 0
  private var activeDisplayId: Int = -1
  private val latestVirtualFrame = AtomicReference<Bitmap?>(null)

  override fun getUid(): Int = Process.myUid()

  override fun execShell(command: String): String {
    val pb = ProcessBuilder("sh", "-c", command)
    val proc = pb.start()
    val stdoutBuf = ByteArrayOutputStream()
    val stderrBuf = ByteArrayOutputStream()
    val outThread = Thread { proc.inputStream.copyTo(stdoutBuf) }.apply { start() }
    val errThread = Thread { proc.errorStream.copyTo(stderrBuf) }.apply { start() }
    val finished = proc.waitFor(15, TimeUnit.SECONDS)
    if (!finished) {
      proc.destroyForcibly()
      outThread.join(500)
      errThread.join(500)
      return JSONObject().apply {
        put("exit_code", -1)
        put("stdout", stdoutBuf.toString("UTF-8"))
        put("stderr", "command timed out after 15s")
      }.toString()
    }
    outThread.join(2000)
    errThread.join(2000)
    return JSONObject().apply {
      put("exit_code", proc.exitValue())
      put("stdout", stdoutBuf.toString("UTF-8"))
      put("stderr", stderrBuf.toString("UTF-8"))
    }.toString()
  }

  override fun ensureVirtualDisplay(width: Int, height: Int, densityDpi: Int): Int {
    synchronized(displayLock) {
      if (virtualDisplay != null && activeDisplayId > 0) {
        return activeDisplayId
      }
      val ctx = serviceContext
        ?: throw IllegalStateException("Shizuku UserService has no Context for VirtualDisplay creation.")
      val dm = ctx.getSystemService(DisplayManager::class.java)
        ?: throw IllegalStateException("DisplayManager unavailable in Shizuku UserService.")

      val w = width.coerceIn(480, 1440)
      val h = height.coerceIn(640, 3200)
      val dpi = densityDpi.coerceIn(160, 640)

      val thread = HandlerThread("MeridianShizukuVD").apply { start() }
      val handler = Handler(thread.looper)
      val reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
      reader.setOnImageAvailableListener({ r ->
        val img = try { r.acquireLatestImage() } catch (_: Throwable) { null }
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
      val trustedFlags = baseFlags or (1 shl 10) // VIRTUAL_DISPLAY_FLAG_TRUSTED

      val vd = try {
        dm.createVirtualDisplay("MeridianHiddenPhoneUse", w, h, dpi, reader.surface, trustedFlags)
      } catch (_: Throwable) {
        try {
          dm.createVirtualDisplay("MeridianHiddenPhoneUse", w, h, dpi, reader.surface, baseFlags)
        } catch (t: Throwable) {
          reader.close()
          thread.quitSafely()
          throw IllegalStateException("Failed to create hidden VirtualDisplay: ${t.message}", t)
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
      handlerThread = thread
      virtualWidth = w
      virtualHeight = h
      activeDisplayId = id
      return id
    }
  }

  override fun captureDisplayPng(displayId: Int): ByteArray {
    // Fast path: capture directly from the hidden VirtualDisplay's ImageReader.
    val isActiveVirtual = synchronized(displayLock) {
      displayId > 0 && displayId == activeDisplayId && imageReader != null
    }
    if (isActiveVirtual) {
      val bmp = captureVirtualFrame()
      if (bmp != null) {
        val baos = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, baos)
        bmp.recycle()
        return baos.toByteArray()
      }
    }

    val cmd = if (displayId > 0) {
      arrayOf("screencap", "-d", displayId.toString(), "-p")
    } else {
      arrayOf("screencap", "-p")
    }
    val proc = ProcessBuilder(*cmd).start()
    val stdoutBuf = ByteArrayOutputStream()
    val stderrBuf = ByteArrayOutputStream()
    val outThread = Thread { proc.inputStream.copyTo(stdoutBuf) }.apply { start() }
    val errThread = Thread { proc.errorStream.copyTo(stderrBuf) }.apply { start() }
    val finished = proc.waitFor(10, TimeUnit.SECONDS)
    if (!finished) {
      proc.destroyForcibly()
      throw IllegalStateException("screencap timed out for displayId=$displayId.")
    }
    outThread.join(2000)
    errThread.join(2000)
    val bytes = stdoutBuf.toByteArray()
    if (proc.exitValue() != 0 || bytes.isEmpty()) {
      val err = stderrBuf.toString("UTF-8").trim()
      throw IllegalStateException("screencap failed (exit=${proc.exitValue()}): $err")
    }
    return bytes
  }

  override fun releaseVirtualDisplay() {
    synchronized(displayLock) {
      try { virtualDisplay?.release() } catch (_: Throwable) { }
      try { imageReader?.close() } catch (_: Throwable) { }
      try { handlerThread?.quitSafely() } catch (_: Throwable) { }
      virtualDisplay = null
      imageReader = null
      handlerThread = null
      virtualWidth = 0
      virtualHeight = 0
      activeDisplayId = -1
    }
    val prev = latestVirtualFrame.getAndSet(null)
    if (prev != null && !prev.isRecycled) prev.recycle()
  }

  override fun destroy() {
    releaseVirtualDisplay()
    exitProcess(0)
  }

  private fun captureVirtualFrame(): Bitmap? {
    for (attempt in 0 until 8) {
      val cached = latestVirtualFrame.get()
      if (cached != null && !cached.isRecycled) {
        val copy = try { cached.copy(Bitmap.Config.ARGB_8888, false) } catch (_: Throwable) { null }
        if (copy != null) return copy
      }
      val direct = synchronized(displayLock) {
        val reader = imageReader ?: return@synchronized null
        val img = try { reader.acquireLatestImage() } catch (_: Throwable) { null } ?: return@synchronized null
        try {
          imageToBitmap(img, virtualWidth, virtualHeight)
        } finally {
          img.close()
        }
      }
      if (direct != null) return direct
      if (attempt < 7) {
        try { Thread.sleep(50L) } catch (_: InterruptedException) { break }
      }
    }
    return null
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
    if (paddedWidth == width) return padded
    val cropped = Bitmap.createBitmap(padded, 0, 0, width, height)
    padded.recycle()
    return cropped
  }
}
